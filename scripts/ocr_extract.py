import argparse
import contextlib
import json
import logging
import os
import re
import subprocess
import sys
import tempfile
import time

from ocr_preprocess import apply_cw_rotation, detect_osd_rotation, encode_jpeg_base64
from ocr_vlm import prepare_rgb_pil, run_vlm_ocr_on_pil

IMAGE_EXTS = {'.png', '.jpg', '.jpeg', '.webp', '.bmp', '.tif', '.tiff', '.gif'}
PDF_EXT = '.pdf'
DEFAULT_MAX_PAGES = 5
HARD_MAX_PAGES = 10
REAL_STDOUT = sys.stdout


def fail(code, message, exit_code=1):
    REAL_STDOUT.write(json.dumps({'ok': False, 'code': code, 'error': message}, ensure_ascii=False))
    REAL_STDOUT.flush()
    sys.exit(exit_code)


def parse_pages_spec(spec, total_pages):
    raw = (spec or '').strip()
    if not raw:
        return list(range(1, min(total_pages, DEFAULT_MAX_PAGES) + 1))
    if not re.fullmatch(r'\d+(?:-\d+)?(?:\s*,\s*\d+(?:-\d+)?)*', raw):
        fail('OCR_INVALID_PAGES', f'pages の指定が不正です: "{raw}"（例: "", "1", "1-3", "1,3,5"）', 2)
    selected = []
    seen = set()
    for part in raw.split(','):
        token = part.strip()
        if '-' in token:
            a_str, b_str = token.split('-', 1)
            start, end = int(a_str), int(b_str)
            if start < 1 or end < start:
                fail('OCR_INVALID_PAGES', f'ページ範囲が不正です: {token}', 2)
            pages_iter = range(start, end + 1)
        else:
            p = int(token)
            if p < 1:
                fail('OCR_INVALID_PAGES', f'ページ番号は 1 以上を指定してください: {token}', 2)
            pages_iter = (p,)
        for p in pages_iter:
            if p > total_pages:
                fail('OCR_INVALID_PAGES', f'ページ {p} は PDF の総ページ数 ({total_pages}) を超えています', 2)
            if p not in seen:
                seen.add(p)
                selected.append(p)
            if len(selected) > HARD_MAX_PAGES:
                fail('OCR_INVALID_PAGES', f'1 回に処理できる PDF ページ数は最大 {HARD_MAX_PAGES} ページまでです（範囲を分けて指定してください）', 2)
    return selected


def load_ocr_engine():
    logging.disable(logging.WARNING)
    from rapidocr import RapidOCR, LangRec
    return RapidOCR(params={'Global.log_level': 'error', 'Rec.lang_type': LangRec.JAPAN})


def run_rapidocr_on_pil(ocr, pil_img, return_upright=False):
    import numpy as np

    img, size = prepare_rgb_pil(pil_img)
    rotated_deg = detect_osd_rotation(img)
    if rotated_deg:
        img = apply_cw_rotation(img, rotated_deg)
        size['width'], size['height'] = img.size
    bgr = np.asarray(img)[:, :, ::-1].copy()
    result = ocr(bgr)

    txts = list(getattr(result, 'txts', None) or ())
    scores = list(getattr(result, 'scores', None) or ())
    lines = [{'text': str(t), 'confidence': round(float(scores[i]) if i < len(scores) else 0.0, 4)} for i, t in enumerate(txts)]
    avg = round(sum(row['confidence'] for row in lines) / len(lines), 4) if lines else 0.0
    extra = {}
    if rotated_deg:
        extra['rotatedDegrees'] = rotated_deg
    if return_upright and (rotated_deg or size.get('exifRotated')):
        extra['uprightBase64'] = encode_jpeg_base64(img, quality=90, max_dim=1920)
        extra['uprightMime'] = 'image/jpeg'
    return '\n'.join(row['text'] for row in lines), lines, avg, size, extra


def extract_pil_text(pil_img, ocr_cache, engine='auto', vlm_url=None, multi_view=False, return_upright=False):
    if engine != 'rapidocr':
        try:
            vlm_res = run_vlm_ocr_on_pil(pil_img, vlm_url=vlm_url, multi_view=multi_view, return_upright=return_upright)
            if vlm_res is not None:
                return {'engine': 'glm-ocr', 'avgConfidence': None, **vlm_res}
            if engine == 'glm-ocr':
                fail('OCR_UNAVAILABLE', 'GLM-OCR エンドポイントが無効に設定されています')
        except Exception as exc:
            if engine == 'glm-ocr':
                fail('OCR_FAILED', f'GLM-OCR 呼び出しに失敗しました: {exc}')
            sys.stderr.write(f'[ocr_extract] GLM-OCR fallback to rapidocr: {exc}\n')

    ocr = ocr_cache.get('rapidocr')
    if ocr is None:
        ocr = load_ocr_engine()
        ocr_cache['rapidocr'] = ocr
    text, lines, avg, size, extra = run_rapidocr_on_pil(ocr, pil_img, return_upright=return_upright)
    return {'engine': 'rapidocr', 'text': text, 'lines': lines, 'avgConfidence': avg, 'width': size['width'], 'height': size['height'], **extra}


def run_poppler(cmd, timeout=60):
    try:
        return subprocess.run(cmd, capture_output=True, text=True, encoding='utf-8', errors='replace', check=False, timeout=timeout)
    except subprocess.TimeoutExpired:
        fail('OCR_FAILED', f'PDF 処理がタイムアウトしました ({timeout}s)')


def pdf_total_pages(path):
    proc = run_poppler(['pdfinfo', path])
    if proc.returncode != 0:
        fail('OCR_FAILED', f'PDF 情報の取得に失敗しました: {proc.stderr.strip() or "pdfinfo error"}')
    m = re.search(r'^Pages:\s*(\d+)', proc.stdout, re.MULTILINE)
    if not m:
        fail('OCR_FAILED', 'PDF のページ数を読み取れませんでした')
    return int(m.group(1))


def extract_pdf_page_text(path, page_num):
    proc = run_poppler(['pdftotext', '-f', str(page_num), '-l', str(page_num), path, '-'])
    return proc.stdout.strip() if proc.returncode == 0 else ''


def render_pdf_page(path, page_num, prefix):
    proc = run_poppler(['pdftoppm', '-png', '-r', '200', '-f', str(page_num), '-l', str(page_num), '-singlefile', path, prefix])
    if proc.returncode != 0:
        fail('OCR_FAILED', f'PDF ページ {page_num} の画像化に失敗しました: {proc.stderr.strip()}')
    return prefix + '.png'


def process_pdf(path, pages_spec, engine='auto', vlm_url=None):
    from PIL import Image, ImageFile

    Image.MAX_IMAGE_PIXELS = 25_000_000
    ImageFile.LOAD_TRUNCATED_IMAGES = True
    total = pdf_total_pages(path)
    targets = parse_pages_spec(pages_spec, total)
    ocr_cache = {}
    used_engines = set()
    page_rows, chunks = [], []
    with tempfile.TemporaryDirectory(prefix='qwen-ocr-') as tmpdir:
        for p in targets:
            embedded = extract_pdf_page_text(path, p)
            if len(''.join(embedded.split())) >= 20:
                page_rows.append({'page': p, 'source': 'pdftotext', 'lineCount': len(embedded.splitlines()), 'textLength': len(embedded)})
                chunks.append(f'--- Page {p} (text) ---\n{embedded}')
                continue
            png_path = render_pdf_page(path, p, os.path.join(tmpdir, f'p{p}'))
            try:
                with Image.open(png_path) as im:
                    res = extract_pil_text(im, ocr_cache, engine=engine, vlm_url=vlm_url)
            except Image.DecompressionBombError as exc:
                fail('OCR_FAILED', f'画像サイズが大きすぎるため処理できません: {exc}', 1)
            used_engines.add(res['engine'])
            row = {'page': p, 'source': 'ocr', 'engine': res['engine'], 'lineCount': len(res['lines']), 'textLength': len(res['text'])}
            if res['avgConfidence'] is not None:
                row['avgConfidence'] = res['avgConfidence']
            page_rows.append(row)
            chunks.append(f'--- Page {p} (ocr) ---\n{res["text"]}')
    ocr_label = '+'.join(sorted(used_engines)) if used_engines else 'none'
    return {'ok': True, 'kind': 'pdf', 'engine': f'{ocr_label}+pdftotext' if used_engines else 'pdftotext', 'totalPages': total, 'pagesProcessed': targets, 'pages': page_rows, 'text': '\n\n'.join(chunks)}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('file')
    parser.add_argument('--pages', default='')
    parser.add_argument('--engine', choices=['auto', 'glm-ocr', 'rapidocr'], default=os.environ.get('QWEN_OCR_ENGINE') or 'auto')
    parser.add_argument('--vlm-url', default=None)
    parser.add_argument('--multi-view', action='store_true')
    parser.add_argument('--return-upright', action='store_true')
    args = parser.parse_args()

    t0 = time.monotonic()
    if os.path.getsize(args.file) == 0:
        fail('OCR_FAILED', '対象ファイルが空（0 バイト）のため文字を抽出できません', 1)
    ext = os.path.splitext(args.file)[1].lower()
    if ext == PDF_EXT:
        payload = process_pdf(args.file, args.pages, engine=args.engine, vlm_url=args.vlm_url)
    elif ext in IMAGE_EXTS:
        from PIL import Image, ImageFile, UnidentifiedImageError

        Image.MAX_IMAGE_PIXELS = 25_000_000
        ImageFile.LOAD_TRUNCATED_IMAGES = True
        try:
            with Image.open(args.file) as im:
                res = extract_pil_text(im, {}, engine=args.engine, vlm_url=args.vlm_url, multi_view=args.multi_view, return_upright=args.return_upright)
        except Image.DecompressionBombError as exc:
            fail('OCR_FAILED', f'画像サイズが大きすぎるため処理できません: {exc}', 1)
        except (UnidentifiedImageError, OSError) as exc:
            fail('OCR_FAILED', f'画像を開けませんでした（破損または未対応形式の可能性があります）: {exc}', 1)
        payload = {
            'ok': True, 'kind': 'image', 'engine': res['engine'], 'width': res['width'], 'height': res['height'],
            'lineCount': len(res['lines']), 'lines': res['lines'][:200], 'linesTruncated': len(res['lines']) > 200, 'text': res['text'],
            **({'avgConfidence': res['avgConfidence']} if res['avgConfidence'] is not None else {}),
            **({'scale': res['scale']} if 'scale' in res else {}),
            **({'views': res['views']} if res.get('views') else {}),
            **({'rotatedDegrees': res['rotatedDegrees']} if res.get('rotatedDegrees') else {}),
            **({'uprightBase64': res['uprightBase64'], 'uprightMime': res.get('uprightMime', 'image/jpeg')} if res.get('uprightBase64') else {}),
        }
    else:
        fail('OCR_UNSUPPORTED_FILE', f'未対応のファイル形式です ({ext or "拡張子なし"})。画像（png/jpg/webp/bmp/tiff/gif）または PDF を指定してください', 2)

    payload['elapsedMs'] = int((time.monotonic() - t0) * 1000)
    REAL_STDOUT.write(json.dumps(payload, ensure_ascii=False))
    REAL_STDOUT.flush()


if __name__ == '__main__':
    try:
        with contextlib.redirect_stdout(sys.stderr):
            main()
    except SystemExit:
        raise
    except Exception as exc:
        fail('OCR_FAILED', str(exc), 1)
