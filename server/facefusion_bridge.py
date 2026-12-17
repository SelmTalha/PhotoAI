# -*- coding: utf-8 -*-
"""Photo AI <-> FaceFusion köprüsü (FaceFusion'ın kendi Python ortamında çalışır: engines/facefusion/venv).

Komutlar:
  detect --input img.png --out faces.json
      FaceFusion'ın yüz bulucusuyla tüm yüzleri bulur, soldan sağa sıralar:
      [{"index":0,"box":[x0,y0,x1,y1],"score":0.97}, ...]

  swap --input img.png --source face.jpg --box x0,y0,x1,y1 --out patch.png [--enhance 1] [--model hyperswap_1a_256]
      Yalnızca verilen kutudaki yüzü değiştirir: yüzün çevresi kırpılır, FaceFusion o kırpıntıda
      en büyük yüzü değiştirir (+ isteğe bağlı yüz iyileştirme), sonuç yumuşak kenarlı saydam bir yama
      olarak belge boyutunda yazılır (yüzün dışı tamamen saydam). Diğer yüzlere dokunulmaz.

FaceFusion'ın içerik güvenlik denetimi (content analyser) olduğu gibi çalışır; kapatılmaz.
"""
import argparse
import json
import os
import subprocess
import sys
import tempfile

FF_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', 'engines', 'facefusion'))


def _boot_facefusion(extra_args):
    """FaceFusion'ın kendi argüman ayrıştırıcısıyla durumunu kurar (varsayılanlar facefusion.ini'den)."""
    sys.path.insert(0, FF_DIR)
    os.chdir(FF_DIR)
    import onnxruntime
    try:
        onnxruntime.preload_dlls()  # pip ile gelen CUDA/cuDNN DLL'leri (sistemde CUDA kurulu olmasa da)
    except Exception:
        pass
    from facefusion import state_manager
    from facefusion.args import apply_args
    from facefusion.program import create_program
    args = vars(create_program().parse_args(extra_args))
    apply_args(args, state_manager.init_item)
    _safe_downloads()
    return state_manager


def _safe_downloads():
    """FaceFusion'ın curl indiricisi takılabildiği için zaman aşımlı Python indiricisini kullan."""
    if FF_DIR not in sys.path:
        sys.path.insert(0, FF_DIR)
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    import ff_prefetch
    ff_prefetch.patch_downloads()
    return ff_prefetch


def cmd_detect(a):
    import cv2
    tmp_out = os.path.join(tempfile.gettempdir(), 'pai_ff_detect_out.png')
    _boot_facefusion(['headless-run', '-s', a.input, '-t', a.input, '-o', tmp_out,
                      '--execution-providers', 'cuda', 'cpu', '--face-detector-score', str(a.score)])
    from facefusion import face_classifier, face_detector, face_landmarker, face_recognizer
    from facefusion.face_creator import get_many_faces
    # Yüz bulucu + yüz noktaları + tanıma + sınıflandırma modelleri (ilk seferde models/facefusion'a iner)
    for mod in (face_detector, face_landmarker, face_recognizer, face_classifier):
        if not mod.pre_check():
            raise RuntimeError('Yüz analizi modelleri indirilemedi (internet bağlantısını kontrol edin).')
    frame = cv2.imread(a.input, cv2.IMREAD_COLOR)
    if frame is None:
        raise RuntimeError('Görsel okunamadı.')
    faces = get_many_faces([frame])
    out = []
    for f in sorted(faces, key=lambda f: float(f.bounding_box[0])):
        x0, y0, x1, y1 = (float(v) for v in f.bounding_box)
        score = float(f.score_set.get('detector', 0)) if hasattr(f, 'score_set') else 0.0
        item = {'box': [round(x0), round(y0), round(x1), round(y1)], 'score': round(score, 3)}
        try:
            item['gender'] = str(f.gender) if f.gender else None
            item['age'] = [int(f.age.start), int(f.age.stop)] if f.age is not None else None
            item['angle'] = int(f.angle) if f.angle is not None else 0
        except Exception:
            pass
        out.append(item)
    for i, f in enumerate(out):
        f['index'] = i
    with open(a.out, 'w', encoding='utf-8') as fh:
        json.dump(out, fh)


def cmd_swap(a):
    import cv2
    import numpy as np
    img = cv2.imread(a.input, cv2.IMREAD_COLOR)
    if img is None:
        raise RuntimeError('Görsel okunamadı.')
    H, W = img.shape[:2]
    x0, y0, x1, y1 = (int(round(float(v))) for v in a.box.split(','))
    bw, bh = max(1, x1 - x0), max(1, y1 - y0)
    # Yüzün çevresinden geniş bir pencere: model yüzü bağlamıyla görsün, ama başka yüz kadraja az girsin
    pad = int(max(bw, bh) * 0.9)
    cx0, cy0 = max(0, x0 - pad), max(0, y0 - pad)
    cx1, cy1 = min(W, x1 + pad), min(H, y1 + pad)
    crop = img[cy0:cy1, cx0:cx1].copy()
    orig_crop = crop.copy()
    covered = np.zeros(crop.shape[:2], np.uint8)
    # Kadraja giren diğer yüzleri düz renkle kapat: FaceFusion yalnızca hedef yüzü görsün
    tcx, tcy = (x0 + x1) / 2 - cx0, (y0 + y1) / 2 - cy0
    for ob in (a.others or '').split(';'):
        try:
            ox0, oy0, ox1, oy1 = (float(v) for v in ob.split(','))
        except ValueError:
            continue
        ow, oh = ox1 - ox0, oy1 - oy0
        ex0, ey0 = int(ox0 - ow * 0.15) - cx0, int(oy0 - oh * 0.15) - cy0
        ex1, ey1 = int(ox1 + ow * 0.15) - cx0, int(oy1 + oh * 0.15) - cy0
        # hedef yüzün merkezini asla kapatma
        if ex0 <= tcx <= ex1 and ey0 <= tcy <= ey1:
            continue
        ex0, ey0, ex1, ey1 = max(0, ex0), max(0, ey0), min(crop.shape[1], ex1), min(crop.shape[0], ey1)
        if ex1 > ex0 and ey1 > ey0:
            crop[ey0:ey1, ex0:ex1] = crop[ey0:ey1, ex0:ex1].reshape(-1, 3).mean(axis=0).astype(np.uint8)
            covered[ey0:ey1, ex0:ex1] = 255

    work = tempfile.mkdtemp(prefix='pai_ff_')
    crop_path = os.path.join(work, 'target.png')
    out_path = os.path.join(work, 'swapped.png')
    cv2.imwrite(crop_path, crop)

    processors = ['face_swapper'] + (['face_enhancer'] if a.enhance else [])
    cmd = [sys.executable, os.path.join(FF_DIR, 'facefusion.py'), 'headless-run',
           '-s', a.source, '-t', crop_path, '-o', out_path,
           '--processors', *processors,
           '--face-swapper-model', a.model,
           '--face-selector-mode', 'one', '--face-selector-order', 'large-small',
           '--execution-providers', 'cuda', 'cpu',
           '--output-image-quality', '100']
    if a.pixel_boost:
        cmd += ['--face-swapper-pixel-boost', a.pixel_boost]
    q05 = lambda v: f'{round(max(0.0, min(1.0, v)) * 20) / 20:.2f}'.rstrip('0').rstrip('.') or '0'
    cmd += ['--face-swapper-weight', q05(a.weight)]
    mask_types = [t for t in (a.mask_types or 'box').split(',') if t in ('box', 'occlusion', 'area', 'region')] or ['box']
    cmd += ['--face-mask-types', *mask_types, '--face-mask-blur', q05(a.mask_blur)]
    pad = max(0, min(100, int(a.mask_padding)))
    cmd += ['--face-mask-padding', str(pad), str(pad), str(pad), str(pad)]
    if 'occlusion' in mask_types and a.occluder in ('xseg_1', 'xseg_2', 'xseg_3', 'many'):
        cmd += ['--face-occluder-model', a.occluder]
    regions = [r for r in (a.regions or '').split(',') if r]
    if 'region' in mask_types and regions:
        cmd += ['--face-mask-regions', *regions]
    if a.enhance:
        cmd += ['--face-enhancer-model', a.enhancer, '--face-enhancer-blend', str(a.enhance_blend)]
    # Modelleri önce güvenli indiriciyle hazırla; FaceFusion alt süreci sonra yalnızca doğrular.
    model_args = cmd[cmd.index('--face-swapper-model'):]
    failed = _safe_downloads().prefetch(FF_DIR, processors, model_args)
    if failed:
        raise RuntimeError('FaceFusion modelleri indirilemedi (' + ', '.join(failed) + '). İnternet bağlantısını kontrol edin.')
    env = dict(os.environ)
    r = subprocess.run(cmd, cwd=FF_DIR, env=env, capture_output=True, text=True, encoding='utf-8', errors='replace')
    if r.returncode != 0 or not os.path.isfile(out_path):
        tail = (r.stdout + '\n' + r.stderr).strip().splitlines()[-6:]
        raise RuntimeError('FaceFusion yüz değiştirme başarısız: ' + ' | '.join(tail))
    swapped = cv2.imread(out_path, cv2.IMREAD_COLOR)
    if swapped is None or swapped.shape[:2] != crop.shape[:2]:
        swapped = cv2.resize(swapped, (crop.shape[1], crop.shape[0]), interpolation=cv2.INTER_LANCZOS4)

    # Yalnızca değişen pikseller + yüz kutusu çevresi: yumuşak kenarlı alfa
    diff = cv2.absdiff(swapped, crop).max(axis=2)
    changed = (diff > 6).astype(np.uint8) * 255
    # Yalnızca hedef yüzün çevresi (kutunun 1.6 katı elips) — kapatılan diğer yüzler asla yamaya girmez
    region = np.zeros(changed.shape, np.uint8)
    cv2.ellipse(region, (int(tcx), int(tcy)), (int(bw * 0.8), int(bh * 0.85)), 0, 0, 360, 255, -1)
    changed = cv2.bitwise_and(changed, region)
    # Kapatılan yüz alanlarında orijinal pikseller kalsın (yama oraya hiç dokunmasın)
    if covered.any():
        swapped[covered > 0] = orig_crop[covered > 0]
        changed[cv2.dilate(covered, np.ones((9, 9), np.uint8)) > 0] = 0
    if (changed > 0).sum() < bw * bh * 0.05:
        raise RuntimeError('Seçilen yüz değiştirilemedi (kaynak fotoğrafta net bir yüz bulunamamış olabilir).')
    k = max(3, int(max(bw, bh) * 0.04)) | 1
    changed = cv2.morphologyEx(changed, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k * 3, k * 3)))
    changed = cv2.dilate(changed, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k, k)))
    alpha = cv2.GaussianBlur(changed, (0, 0), k * 0.6)

    patch = np.zeros((H, W, 4), dtype=np.uint8)
    patch[cy0:cy1, cx0:cx1, :3] = swapped
    patch[cy0:cy1, cx0:cx1, 3] = alpha
    cv2.imwrite(a.out, patch)
    with open(a.out + '.json', 'w', encoding='utf-8') as fh:
        json.dump({'changedPixels': int((changed > 0).sum()), 'crop': [cx0, cy0, cx1, cy1]}, fh)


def main():
    p = argparse.ArgumentParser()
    sub = p.add_subparsers(dest='cmd', required=True)
    d = sub.add_parser('detect')
    d.add_argument('--input', required=True)
    d.add_argument('--out', required=True)
    d.add_argument('--score', type=float, default=0.5)
    s = sub.add_parser('swap')
    s.add_argument('--input', required=True)
    s.add_argument('--source', required=True)
    s.add_argument('--box', required=True)
    s.add_argument('--out', required=True)
    s.add_argument('--model', default='hyperswap_1a_256')
    s.add_argument('--others', default='')
    s.add_argument('--weight', type=float, default=0.5)
    s.add_argument('--mask-types', default='box')
    s.add_argument('--mask-blur', type=float, default=0.3)
    s.add_argument('--mask-padding', type=int, default=0)
    s.add_argument('--occluder', default='xseg_1')
    s.add_argument('--regions', default='')
    s.add_argument('--pixel-boost', default='512x512')
    s.add_argument('--enhance', type=int, default=1)
    s.add_argument('--enhancer', default='gfpgan_1.4')
    s.add_argument('--enhance-blend', type=int, default=70)
    a = p.parse_args()
    try:
        cmd_detect(a) if a.cmd == 'detect' else cmd_swap(a)
    except Exception as e:  # Node tarafına okunur hata
        print('PAI_ERROR: ' + str(e), file=sys.stderr, flush=True)
        sys.exit(3)


if __name__ == '__main__':
    main()
