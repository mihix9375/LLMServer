import json
import os
import re
import time
import urllib.parse
import urllib.request

from ocr_preprocess import (
    MAX_IMAGE_DIM,
    PRIMARY_MAX_DIM,
    apply_cw_rotation,
    build_aux_views,
    detect_osd_rotation,
    encode_jpeg_base64,
    encode_jpeg_data_url,
    encode_png_data_url,
    prepare_rgb_pil,
    shrink_pil,
)

DEFAULT_VLM_URL = 'http://127.0.0.1:8084'
DEFAULT_VLM_TIMEOUT_SEC = 30.0
OCR_PROMPT = '日本語の文字をそのまま正確に文字起こししてください。\nText Recognition:'
_BROKEN_CJK_ASCII_RE = re.compile(r'(?:^|[\s])[a-z](?=[\u30a0-\u30ff\u4e00-\u9fff])')
_REPEAT_NOISE_RE = re.compile(r'(.{1,5})\1{5,}')
_UPSCALE_MAX_DIM = 2048
_MULTIVIEW_SPARSE_CHARS = 80
_MULTIVIEW_DEADLINE_SEC = 4.5
_encode_png_data_url = encode_png_data_url


def resolve_vlm_url(explicit_url=None):
    """Resolve and validate the OpenAI-compatible VLM OCR base URL, or empty if disabled."""
    raw = os.environ.get('QWEN_OCR_VLM_URL', DEFAULT_VLM_URL) if explicit_url is None else explicit_url
    text = str(raw or '').strip().rstrip('/')
    if text.endswith('/v1'):
        text = text[:-3]
    if not text or text.lower() in ('off', 'none', 'disabled', 'false', '0'):
        return ''
    parsed = urllib.parse.urlparse(text)
    if parsed.scheme not in ('http', 'https') or not parsed.netloc:
        return ''
    return text


def _post_ocr_completion(endpoint, data_url, timeout_sec):
    payload = {
        'model': 'glm-ocr',
        'messages': [{
            'role': 'user',
            'content': [
                {'type': 'text', 'text': OCR_PROMPT},
                {'type': 'image_url', 'image_url': {'url': data_url}},
            ],
        }],
        'max_tokens': 1024,
        'temperature': 0.0,
        'repeat_penalty': 1.12,
        'repeat_last_n': 32,
    }
    req = urllib.request.Request(
        f'{endpoint}/v1/chat/completions',
        data=json.dumps(payload).encode('utf-8'),
        headers={'Content-Type': 'application/json'},
    )
    with urllib.request.urlopen(req, timeout=timeout_sec) as resp:
        body = json.loads(resp.read().decode('utf-8'))
    choices = body.get('choices') or []
    if not choices:
        raise RuntimeError('VLM OCR returned no choices')
    content = choices[0].get('message', {}).get('content', '')
    return str(content or '').strip()


def _needs_upscale_retry(text):
    stripped = text.strip()
    if not stripped:
        return True
    return len(_compact_text(stripped)) < _MULTIVIEW_SPARSE_CHARS and bool(_BROKEN_CJK_ASCII_RE.search(stripped))


def _compact_text(text):
    return re.sub(r'\s+', '', str(text or ''))


def _is_repetitive_noise(text):
    compact = _compact_text(text)
    return len(compact) >= 12 and bool(_REPEAT_NOISE_RE.search(compact))


def _needs_multiview(text):
    compact = _compact_text(text)
    return len(compact) < _MULTIVIEW_SPARSE_CHARS or _needs_upscale_retry(text) or _is_repetitive_noise(text)


def _encode_primary(pil_img):
    primary = shrink_pil(pil_img, PRIMARY_MAX_DIM)
    if max(primary.size) <= 800:
        return encode_png_data_url(primary)
    return encode_jpeg_data_url(primary, quality=92)


def run_vlm_ocr_on_pil(pil_img, vlm_url=None, timeout_sec=None, multi_view=False, return_upright=False):
    """Run GLM-OCR over HTTP with OSD upright fix, 1.5x broken-CJK retry, and adaptive multi-view."""
    from PIL import Image

    endpoint = resolve_vlm_url(vlm_url)
    if not endpoint:
        return None
    rgb_img, size = prepare_rgb_pil(pil_img)
    rotated_deg = detect_osd_rotation(rgb_img)
    if rotated_deg:
        rgb_img = apply_cw_rotation(rgb_img, rotated_deg)
        size['width'], size['height'] = rgb_img.size

    timeout = float(timeout_sec if timeout_sec is not None else os.environ.get('QWEN_OCR_VLM_TIMEOUT_SEC', DEFAULT_VLM_TIMEOUT_SEC))
    text = _post_ocr_completion(endpoint, _encode_primary(rgb_img), timeout)
    scale = 1.0
    if _needs_upscale_retry(text) and max(size['width'], size['height']) * 1.5 <= _UPSCALE_MAX_DIM:
        up_w, up_h = max(1, int(round(rgb_img.width * 1.5))), max(1, int(round(rgb_img.height * 1.5)))
        up_img = rgb_img.resize((up_w, up_h), Image.Resampling.BICUBIC)
        retry_text = _post_ocr_completion(endpoint, encode_png_data_url(up_img), timeout)
        not_shrunk = not text.strip() or len(retry_text.strip()) >= len(text.strip()) * 0.6
        if retry_text.strip() and not_shrunk and (not text.strip() or not _needs_upscale_retry(retry_text)):
            text = retry_text
            scale = 1.5

    views = []
    if multi_view:
        seen = set()
        if text.strip() and not _is_repetitive_noise(text):
            seen.add(_compact_text(text))
            views.append({'view': '通常', 'text': text})
        if _needs_multiview(text):
            deadline = time.monotonic() + min(timeout, _MULTIVIEW_DEADLINE_SEC)
            for label, aux_img in build_aux_views(rgb_img):
                rem = deadline - time.monotonic()
                if rem <= 0.4:
                    break
                try:
                    aux_text = _post_ocr_completion(endpoint, encode_jpeg_data_url(aux_img, quality=90), min(rem, 3.0))
                except Exception:
                    continue
                norm = _compact_text(aux_text)
                if not norm or norm in seen or _is_repetitive_noise(aux_text):
                    continue
                seen.add(norm)
                views.append({'view': label, 'text': aux_text})
        if not text.strip() and views:
            text = views[0]['text']

    lines = [{'text': line} for line in text.splitlines() if line]
    out = {'text': text, 'lines': lines, 'width': size['width'], 'height': size['height'], 'scale': scale}
    if rotated_deg:
        out['rotatedDegrees'] = rotated_deg
    if views:
        out['views'] = views
    if return_upright and (rotated_deg or size.get('exifRotated')):
        out['uprightBase64'] = encode_jpeg_base64(rgb_img, quality=90, max_dim=1920)
        out['uprightMime'] = 'image/jpeg'
    return out
