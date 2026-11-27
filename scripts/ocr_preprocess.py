import base64
import io
import subprocess
from PIL import Image, ImageFilter, ImageOps

MAX_IMAGE_DIM = 4096
PRIMARY_MAX_DIM = 1600
AUX_MAX_DIM = 1024
OSD_MAX_DIM = 1024
OSD_MIN_CONF = 3.5


def _preshrink_pil(img, max_dim):
    w, h = img.size
    if max(w, h) <= max_dim:
        return img
    scale = max_dim / float(max(w, h))
    target = (max(1, int(w * scale)), max(1, int(h * scale)))
    for resample in (Image.Resampling.LANCZOS, Image.Resampling.NEAREST):
        try:
            resized = img.resize(target, resample)
            if 'transparency' in img.info and 'transparency' not in resized.info:
                resized.info['transparency'] = img.info['transparency']
            return resized
        except Exception:
            pass
    return img


def prepare_rgb_pil(pil_img, max_dim=MAX_IMAGE_DIM):
    """Normalize EXIF orientation, alpha/16-bit pixel modes, and bounds to RGB."""
    import numpy as np

    if max(pil_img.size) > max_dim and getattr(pil_img, 'format', None) == 'JPEG':
        try: pil_img.draft('RGB', (max_dim, max_dim))
        except Exception: pass
    try: orientation = pil_img.getexif().get(0x0112, 1)
    except Exception: orientation = 1
    exif_rotated = orientation in (2, 3, 4, 5, 6, 7, 8)
    if exif_rotated:
        try: img = ImageOps.exif_transpose(pil_img)
        except Exception: img, exif_rotated = pil_img, False
    else:
        img = pil_img
    img = _preshrink_pil(img, max_dim)
    if img.mode in ('RGBA', 'LA', 'PA') or (img.mode == 'P' and 'transparency' in img.info):
        rgba = img.convert('RGBA')
        bg = Image.new('RGB', rgba.size, (255, 255, 255))
        bg.paste(rgba, mask=rgba.split()[3])
        img = bg
    elif img.mode in ('I', 'I;16', 'I;16L', 'I;16B', 'I;16N', 'F'):
        arr = np.asarray(img, dtype=np.float32)
        mn, mx = float(arr.min()), float(arr.max())
        u8 = ((arr - mn) * (255.0 / (mx - mn))).clip(0, 255).astype(np.uint8) if mx > mn else np.zeros(arr.shape, dtype=np.uint8)
        img = Image.fromarray(u8).convert('RGB')
    elif img.mode != 'RGB':
        img = img.convert('RGB')
    w, h = img.size
    if max(w, h) > max_dim:
        scale = max_dim / float(max(w, h))
        img = img.resize((max(1, int(w * scale)), max(1, int(h * scale))), Image.Resampling.LANCZOS)
        w, h = img.size
    if w < 32 or h < 32:
        padded = Image.new('RGB', (max(w, 32), max(h, 32)), (255, 255, 255))
        padded.paste(img, (0, 0))
        img = padded
    return img, {'width': w, 'height': h, 'exifRotated': exif_rotated}


def shrink_pil(pil_img, max_dim):
    w, h = pil_img.size
    if max(w, h) <= max_dim:
        return pil_img
    scale = max_dim / float(max(w, h))
    return pil_img.resize((max(1, int(round(w * scale))), max(1, int(round(h * scale)))), Image.Resampling.LANCZOS)


def encode_png_data_url(pil_img):
    buf = io.BytesIO(); pil_img.save(buf, format='PNG')
    return 'data:image/png;base64,' + base64.b64encode(buf.getvalue()).decode('ascii')


def encode_jpeg_data_url(pil_img, quality=92):
    buf = io.BytesIO(); pil_img.save(buf, format='JPEG', quality=quality)
    return 'data:image/jpeg;base64,' + base64.b64encode(buf.getvalue()).decode('ascii')


def encode_jpeg_base64(pil_img, quality=90, max_dim=1920):
    buf = io.BytesIO(); shrink_pil(pil_img, max_dim).save(buf, format='JPEG', quality=quality)
    return base64.b64encode(buf.getvalue()).decode('ascii')


def detect_osd_rotation(rgb_img, max_dim=OSD_MAX_DIM, min_conf=OSD_MIN_CONF, timeout_sec=3.0):
    """Detect 90/180/270 clockwise rotation needed to make text upright via tesseract OSD."""
    w, h = rgb_img.size
    if min(w, h) < 80 or max(w, h) < 200:
        return 0
    buf = io.BytesIO(); shrink_pil(rgb_img, max_dim).convert('L').save(buf, format='PNG')
    try:
        proc = subprocess.run(['tesseract', 'stdin', 'stdout', '--psm', '0'], input=buf.getvalue(), capture_output=True, timeout=timeout_sec, check=False)
    except Exception:
        return 0
    if proc.returncode != 0:
        return 0
    deg, conf = 0, 0.0
    for line in proc.stdout.decode('utf-8', 'replace').splitlines():
        if line.startswith('Rotate:'):
            try: deg = int(line.split(':', 1)[1].strip())
            except ValueError: deg = 0
        elif line.startswith('Orientation confidence:'):
            try: conf = float(line.split(':', 1)[1].strip())
            except ValueError: conf = 0.0
    return deg if deg in (90, 180, 270) and conf >= min_conf else 0


def apply_cw_rotation(rgb_img, deg):
    table = {90: Image.Transpose.ROTATE_270, 180: Image.Transpose.ROTATE_180, 270: Image.Transpose.ROTATE_90}
    return rgb_img.transpose(table[deg]) if deg in table else rgb_img


def enhance_clahe_unsharp(pil_img, clip_limit=2.5):
    try:
        import cv2, numpy as np
        l_ch, a_ch, b_ch = cv2.split(cv2.cvtColor(np.asarray(pil_img), cv2.COLOR_RGB2LAB))
        cl = cv2.createCLAHE(clipLimit=clip_limit, tileGridSize=(8, 8)).apply(l_ch)
        out = Image.fromarray(cv2.cvtColor(cv2.merge((cl, a_ch, b_ch)), cv2.COLOR_LAB2RGB))
    except Exception:
        out = ImageOps.autocontrast(pil_img, cutoff=2)
    return out.filter(ImageFilter.UnsharpMask(radius=1.2, percent=140, threshold=2))


def rotate_tilt(pil_img, angle_deg):
    fill = (24, 24, 30)
    try:
        import numpy as np
        arr = np.asarray(pil_img)
        med = np.median(np.concatenate([arr[0, :], arr[-1, :], arr[:, 0], arr[:, -1]], axis=0), axis=0)
        fill = (int(med[0]), int(med[1]), int(med[2]))
    except Exception:
        pass
    return pil_img.rotate(angle_deg, resample=Image.Resampling.BICUBIC, expand=True, fillcolor=fill)


def build_aux_views(rgb_img, aux_max_dim=AUX_MAX_DIM):
    base = shrink_pil(rgb_img, aux_max_dim)
    return [('傾き補正+18°', rotate_tilt(base, 18)), ('傾き補正-18°', rotate_tilt(base, -18)), ('コントラスト補正', enhance_clahe_unsharp(base))]
