import base64
import contextlib
import io
import json
import logging
import os
import sys
import time
from PIL import Image, ImageFile, ImageFilter
from ocr_vlm import _encode_png_data_url, _post_ocr_completion, prepare_rgb_pil, resolve_vlm_url, run_vlm_ocr_on_pil

Image.MAX_IMAGE_PIXELS = 25_000_000
ImageFile.LOAD_TRUNCATED_IMAGES = True
REAL_STDOUT = sys.stdout
_OCR_ENGINE = None

def _get_ocr():
    global _OCR_ENGINE
    if _OCR_ENGINE is None:
        logging.disable(logging.WARNING)
        from rapidocr import LangRec, RapidOCR
        _OCR_ENGINE = RapidOCR(params={
            'Global.log_level': 'error', 'Global.use_cls': False,
            'Rec.lang_type': LangRec.JAPAN, 'Det.limit_side_len': 960,
            'EngineConfig.onnxruntime.intra_op_num_threads': 4 if sys.platform.startswith('linux') else 8,
        })
    return _OCR_ENGINE

def _clamp(val, lo, hi):
    return max(lo, min(hi, float(val)))

def _poly_bounds(poly, w, h):
    xs, ys = [float(pt[0]) for pt in poly], [float(pt[1]) for pt in poly]
    x0, y0 = _clamp(min(xs), 0.0, float(w)), _clamp(min(ys), 0.0, float(h))
    return x0, y0, _clamp(max(xs), x0 + 1.0, float(w)), _clamp(max(ys), y0 + 1.0, float(h))

def _refine_crop(rgb_img, box, endpoint, timeout_sec):
    x0, y0, x1, y1 = box
    pad = max(6.0, (y1 - y0) * 0.25)
    cx0, cy0 = max(0, int(round(x0 - pad))), max(0, int(round(y0 - pad)))
    cx1, cy1 = min(rgb_img.width, int(round(x1 + pad))), min(rgb_img.height, int(round(y1 + pad)))
    if cx1 - cx0 < 12 or cy1 - cy0 < 10:
        return None
    crop = rgb_img.crop((cx0, cy0, cx1, cy1))
    scale = 2.0 if crop.height < 36 else (1.5 if crop.height < 64 else 1.0)
    if scale > 1.0:
        crop = crop.resize((max(1, int(round(crop.width * scale))), max(1, int(round(crop.height * scale)))), Image.Resampling.BICUBIC)
    crop = crop.filter(ImageFilter.UnsharpMask(radius=1.0, percent=110, threshold=2))
    out = _post_ocr_completion(endpoint, _encode_png_data_url(crop), timeout_sec)
    cleaned = ' '.join(line.strip() for line in str(out or '').splitlines() if line.strip()).strip()
    return cleaned or None

def _encode_jpeg_data_url(pil_img, quality=85):
    buf = io.BytesIO(); pil_img.save(buf, format='JPEG', quality=quality)
    return 'data:image/jpeg;base64,' + base64.b64encode(buf.getvalue()).decode('ascii')

def handle_screen_ocr(req):
    t0 = time.monotonic()
    image_path = req.get('image') or ''
    if not image_path or not os.path.isfile(image_path):
        return {'ok': False, 'code': 'NOT_FOUND', 'error': 'screen image not found'}
    endpoint = resolve_vlm_url(req.get('vlm_url'))
    if endpoint and str(req.get('engine') or '').strip().lower() != 'rapidocr':
        try:
            with Image.open(image_path) as im:
                orig_w, orig_h = im.size
                rgb_img, _ = prepare_rgb_pil(im, max_dim=int(req.get('max_dim', 960)))
                data_url = _encode_jpeg_data_url(rgb_img, quality=85)
            text = _post_ocr_completion(endpoint, data_url, timeout_sec=float(req.get('vlm_timeout', 2.2)))
            lines = [' '.join(ln.split()).strip()[:60] for ln in str(text or '').splitlines() if ln.strip()]
            return {'ok': True, 'engine': 'glm-ocr', 'width': orig_w, 'height': orig_h, 'items': [{'t': ln} for ln in lines[:28]], 'elapsedMs': int((time.monotonic() - t0) * 1000)}
        except Exception:
            pass
    import numpy as np
    with Image.open(image_path) as im:
        rgb_img, size = prepare_rgb_pil(im, max_dim=1920)
        rgb_img.load()
        bgr = np.asarray(rgb_img)[:, :, ::-1].copy()
    w, h = float(size['width']), float(size['height'])
    res = _get_ocr()(bgr)
    raw_boxes, raw_txts, raw_scores = getattr(res, 'boxes', None), getattr(res, 'txts', None), getattr(res, 'scores', None)
    boxes = list(raw_boxes) if raw_boxes is not None else []
    txts = list(raw_txts) if raw_txts is not None else []
    scores = list(raw_scores) if raw_scores is not None else []
    raw_rows = []
    for i, raw_txt in enumerate(txts):
        txt = ' '.join(str(raw_txt or '').split()).strip()
        if not txt or i >= len(boxes):
            continue
        score = float(scores[i]) if i < len(scores) else 0.0
        x0, y0, x1, y1 = _poly_bounds(boxes[i], w, h)
        raw_rows.append({
            't': txt, 'score': score, 'box': (x0, y0, x1, y1),
            'cx': round(((x0 + x1) * 0.5) / w, 3), 'cy': round(((y0 + y1) * 0.5) / h, 3),
            'bw': x1 - x0, 'bh': y1 - y0,
        })
    endpoint = resolve_vlm_url(req.get('vlm_url')) if req.get('roi_refine', True) else ''
    roi_limit, vlm_timeout, refined = max(0, min(3, int(req.get('roi_limit', 2)))), float(req.get('vlm_timeout', 1.6)), 0
    if endpoint and roi_limit > 0:
        cands = [idx for idx, r in enumerate(raw_rows) if 0.42 <= r['score'] < 0.88 and 10 <= r['bh'] <= h * 0.25 and 16 <= r['bw'] <= w * 0.65]
        cands.sort(key=lambda idx: raw_rows[idx]['score'])
        deadline = time.monotonic() + 1.8
        for idx in cands[:roi_limit]:
            rem = deadline - time.monotonic()
            if rem <= 0.35:
                break
            try:
                better = _refine_crop(rgb_img, raw_rows[idx]['box'], endpoint, min(vlm_timeout, rem))
                if better:
                    raw_rows[idx]['t'], raw_rows[idx]['refined'] = better[:60], True
                    refined += 1
            except Exception:
                break
    kept = [r for r in raw_rows if r.get('refined') or r['score'] >= 0.50]
    kept.sort(key=lambda r: (round(r['cy'] * 20), r['cx']))
    return {
        'ok': True, 'engine': 'rapidocr+glm-ocr' if refined else 'rapidocr',
        'width': size['width'], 'height': size['height'], 'refinedCount': refined,
        'items': [{'t': r['t'][:60], 'x': r['cx'], 'y': r['cy']} for r in kept[:28]],
        'elapsedMs': int((time.monotonic() - t0) * 1000),
    }

def handle_zoom(req):
    t0 = time.monotonic()
    image_path, out_path = req.get('image') or '', req.get('out') or ''
    if not image_path or not os.path.isfile(image_path):
        return {'ok': False, 'code': 'NOT_FOUND', 'error': '元画像が見つかりません'}
    if not out_path:
        return {'ok': False, 'code': 'OCR_FAILED', 'error': '出力パスが未指定です'}
    rx, ry = _clamp(req.get('x', 0.0), 0.0, 0.96), _clamp(req.get('y', 0.0), 0.0, 0.96)
    rw, rh = _clamp(req.get('w', 0.25), 0.04, 1.0 - rx), _clamp(req.get('h', 0.25), 0.04, 1.0 - ry)
    with Image.open(image_path) as im:
        rgb_img, size = prepare_rgb_pil(im, max_dim=4096)
        rgb_img.load()
        w, h = size['width'], size['height']
        px0, py0 = max(0, min(w - 1, int(round(rx * w)))), max(0, min(h - 1, int(round(ry * h))))
        px1, py1 = max(px0 + 16, min(w, int(round((rx + rw) * w)))), max(py0 + 16, min(h, int(round((ry + rh) * h))))
        crop = rgb_img.crop((px0, py0, px1, py1))
    if max(crop.width, crop.height) < 720:
        scale = min(2.0, 720.0 / float(max(1, max(crop.width, crop.height))))
        if scale > 1.05:
            crop = crop.resize((max(1, int(round(crop.width * scale))), max(1, int(round(crop.height * scale)))), Image.Resampling.BICUBIC)
        crop = crop.filter(ImageFilter.UnsharpMask(radius=1.0, percent=105, threshold=2))
    os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
    tmp_path = f'{out_path}.tmp.{os.getpid()}'
    crop.save(tmp_path, format='JPEG', quality=88)
    os.replace(tmp_path, out_path)
    ocr_text, ocr_engine = '', 'none'
    try:
        vlm = run_vlm_ocr_on_pil(crop, vlm_url=req.get('vlm_url'), timeout_sec=float(req.get('vlm_timeout', 3.0)))
        if vlm is not None:
            ocr_text, ocr_engine = vlm.get('text', ''), 'glm-ocr'
    except Exception:
        ocr_text = ''
    if not ocr_text:
        try:
            import numpy as np
            raw_txts = getattr(_get_ocr()(np.asarray(crop)[:, :, ::-1].copy()), 'txts', None)
            txts = [str(t).strip() for t in (list(raw_txts) if raw_txts is not None else []) if str(t).strip()]
            ocr_text = '\n'.join(txts)
            if txts:
                ocr_engine = 'rapidocr'
        except Exception:
            pass
    return {
        'ok': True, 'width': crop.width, 'height': crop.height,
        'cropBox': [round(rx, 3), round(ry, 3), round(rw, 3), round(rh, 3)],
        'ocrEngine': ocr_engine, 'ocrText': ocr_text[:1500],
        'elapsedMs': int((time.monotonic() - t0) * 1000),
    }

def main():
    for raw in sys.stdin:
        line = raw.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
            cmd = req.get('cmd')
            if cmd == 'ping':
                out = {'ok': True, 'pong': True}
            elif cmd == 'screen_ocr':
                out = handle_screen_ocr(req)
            elif cmd == 'zoom':
                out = handle_zoom(req)
            else:
                out = {'ok': False, 'code': 'BAD_CMD', 'error': f'unknown cmd: {cmd}'}
        except Exception as exc:
            msg = str(exc) or type(exc).__name__
            out = {'ok': False, 'code': 'OCR_FAILED', 'error': msg[:300]}
        REAL_STDOUT.write(json.dumps(out, ensure_ascii=False) + '\n')
        REAL_STDOUT.flush()

if __name__ == '__main__':
    with contextlib.redirect_stdout(sys.stderr):
        main()
