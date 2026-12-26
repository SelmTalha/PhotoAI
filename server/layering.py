# -*- coding: utf-8 -*-
"""
Photo AI — Katmanlı üretim yardımcıları (tüm modeller için ortak, yalnızca CPU: numpy + OpenCV)

Üretilen bir sahneyi bağımsız katmanlara ayırır:
  1. Temiz arka plan  : özne(ler)in yeri inpaint ile doldurulmuş, öznesiz sahne
  2. Gölge            : öznenin zemine düşen temas gölgesi (ayrı, saydam katman)
  3. Özne 1..N        : her ayrı özne (insan, hayvan, araba…) kendi saydam katmanında

Böylece özne sürüklendiğinde arkasında kopyası kalmaz; gölge ayrı tutulduğu için
ayakların yere bastığı yer de bozulmaz (gölge özneyle birlikte taşınabilir ya da silinebilir).

İki kullanım yolu:
  - fooocus_engine.py içinden doğrudan içe aktarılır (SDXL modelleri).
  - Komut satırından (FLUX için, Fooocus python'u ile, CPU'da):
        python layering.py prep    --fooocus-dir D --input in.png --workdir W
        python layering.py compose --workdir W --plate plate.png
"""
import json
import os

import cv2
import numpy as np


def plate_kernel_size(h: int, w: int) -> int:
    return max(31, int(min(h, w) * 0.045)) | 1


def split_components(mask_2d: np.ndarray, min_frac: float = 0.006, max_layers: int = 6):
    """Yumuşak özne maskesini bağımsız öznelere böler (büyükten küçüğe). Çok küçük parçalar atlanır."""
    h, w = mask_2d.shape[:2]
    binary = (mask_2d > 110).astype(np.uint8)
    # Aynı öznenin kopuk parçalarını (ör. kol ile gövde arası) birleştir
    k = max(5, int(min(h, w) * 0.012)) | 1
    joined = cv2.morphologyEx(binary, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k, k)))
    n, labels, stats, _ = cv2.connectedComponentsWithStats(joined, connectivity=8)
    comps = []
    for i in range(1, n):
        area = int(stats[i, cv2.CC_STAT_AREA])
        if area < min_frac * h * w:
            continue
        region = (labels == i).astype(np.uint8) * 255
        region = cv2.dilate(region, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (7, 7)))
        soft = np.minimum(mask_2d, region).astype(np.uint8)
        x, y, cw, ch = (int(stats[i, j]) for j in (cv2.CC_STAT_LEFT, cv2.CC_STAT_TOP, cv2.CC_STAT_WIDTH, cv2.CC_STAT_HEIGHT))
        comps.append({'mask': soft, 'area': area, 'bbox': (x, y, cw, ch)})
    comps.sort(key=lambda c: -c['area'])
    return comps[:max_layers]


def union_mask(comps, shape) -> np.ndarray:
    m = np.zeros(shape[:2], dtype=np.uint8)
    for c in comps:
        m = np.maximum(m, c['mask'])
    return m


def plate_mask(union: np.ndarray) -> np.ndarray:
    """Temiz arka plan için doldurulacak alan: özne + çevresindeki kenar halesi ve temas gölgesi."""
    h, w = union.shape[:2]
    k = plate_kernel_size(h, w)
    base = cv2.dilate((union > 40).astype(np.uint8) * 255, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k, k)))
    # Gölge çoğunlukla öznenin altına düşer: alt kenarı biraz daha aşağı uzat
    ys, xs = np.where(union > 110)
    if len(ys):
        y1 = int(ys.max())
        x0, x1 = int(xs.min()), int(xs.max())
        sh = int(max(k, (y1 - int(ys.min())) * 0.06))
        foot = np.zeros_like(base)
        band = (union[max(0, y1 - sh * 2):y1 + 1] > 110).any(axis=0)
        cols = np.where(band)[0]
        if len(cols):
            cx0, cx1 = max(0, int(cols.min()) - k), min(w, int(cols.max()) + k)
            cv2.ellipse(foot, (int((cx0 + cx1) / 2), y1), (int((cx1 - cx0) / 2 + k * 0.6), sh), 0, 0, 360, 255, -1)
        else:
            cv2.ellipse(foot, (int((x0 + x1) / 2), y1), (int((x1 - x0) / 2), sh), 0, 0, 360, 255, -1)
        base = np.maximum(base, foot)
    return base


def prefill(rgb: np.ndarray, pmask: np.ndarray) -> np.ndarray:
    """Doldurulacak alanı çevre renkleriyle ön-doldur: model öznenin rengini/biçimini görüp yeniden çizmesin."""
    small_k = 1.0
    h, w = rgb.shape[:2]
    if max(h, w) > 1400:
        small_k = 1400.0 / max(h, w)
    if small_k < 1.0:
        sw, sh = int(w * small_k), int(h * small_k)
        bgr = cv2.resize(cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR), (sw, sh), interpolation=cv2.INTER_AREA)
        pm = cv2.resize(pmask, (sw, sh), interpolation=cv2.INTER_NEAREST)
        filled = cv2.inpaint(bgr, pm, 9, cv2.INPAINT_TELEA)
        filled = cv2.resize(filled, (w, h), interpolation=cv2.INTER_CUBIC)
    else:
        filled = cv2.inpaint(cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR), pmask, 9, cv2.INPAINT_TELEA)
    filled = cv2.cvtColor(filled, cv2.COLOR_BGR2RGB)
    m = (pmask > 0)[..., None]
    return np.where(m, filled, rgb).astype(np.uint8)


def _lum(rgb: np.ndarray) -> np.ndarray:
    f = rgb.astype(np.float32)
    return 0.299 * f[..., 0] + 0.587 * f[..., 1] + 0.114 * f[..., 2]


def compose_layers(orig: np.ndarray, plate: np.ndarray, comps, pmask: np.ndarray):
    """Orijinal sahne + temiz arka plandan: son arka plan, gölge katmanı (RGBA) ve özne katmanları (RGBA)."""
    h, w = orig.shape[:2]
    if plate.shape[:2] != (h, w):
        plate = cv2.resize(plate, (w, h), interpolation=cv2.INTER_LANCZOS4)

    # Doldurulan alanın dışı birebir orijinal kalsın (yumuşak geçişle)
    k = plate_kernel_size(h, w)
    a = cv2.GaussianBlur(pmask.astype(np.float32) / 255.0, (0, 0), max(2.0, k * 0.12))
    a = a[..., None]
    background = np.clip(orig.astype(np.float32) * (1.0 - a) + plate.astype(np.float32) * a, 0, 255).astype(np.uint8)

    union = union_mask(comps, orig.shape)
    subj_bin = cv2.dilate((union > 60).astype(np.uint8), cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5)))

    # Gölge: orijinalde olup temiz arka planda olmayan kararma (yalnızca doldurulan bölgede, öznenin dışında)
    ratio = (_lum(orig) + 6.0) / (_lum(background) + 6.0)
    dark = np.clip((1.0 - ratio - 0.05) / 0.95, 0.0, 0.88)
    zone = ((pmask > 0) & (subj_bin == 0)).astype(np.float32)
    shadow_a = cv2.GaussianBlur(dark * zone, (0, 0), 1.6)
    # Çok hafif farklar gürültüdür, gölge sayılmaz
    shadow_a[shadow_a < 0.035] = 0.0
    shadow = None
    if float(shadow_a.sum()) > 0.0015 * h * w:
        sh = np.zeros((h, w, 4), dtype=np.uint8)
        # Gölge rengi: arka planın koyulaştırılmış tonu (saf siyahtan daha doğal)
        tint = (background.astype(np.float32) * 0.18).astype(np.uint8)
        sh[..., :3] = tint
        sh[..., 3] = np.clip(shadow_a * 255.0, 0, 255).astype(np.uint8)
        shadow = sh

    subjects = []
    for c in comps:
        rgba = np.dstack([orig, solid_alpha(c['mask'])]).astype(np.uint8)
        subjects.append(rgba)
    return background, shadow, subjects


def solid_alpha(mask: np.ndarray) -> np.ndarray:
    """Özne maskesini katman saydamlığına çevirir: gövdenin içi tamamen opak, yalnızca dış kenar yumuşak.

    Ayırma modellerinin maskesi öznenin içinde de 255'ten düşük değerler verebilir (kol, saç, ince detay).
    Bu değerler doğrudan saydamlık olarak kullanılırsa arka plan katmanı özneden sızar
    (ör. arkadaki lambanın detayı kolun üzerinde görünür). Burada:
      1. Eşiklenmiş maskedeki küçük delikler kapatılır (gerçek boşluklar — kolla gövde arası gibi — korunur),
      2. Kenardan birkaç piksel içerisi tamamen opak yapılır,
      3. Kalan yarı saydam kenar daha sıkı bir eğriyle keskinleştirilir.
    """
    m = mask.astype(np.uint8)
    h, w = m.shape[:2]
    binary = (m > 110).astype(np.uint8)
    area = int(binary.sum())
    if area == 0:
        return m
    # 1) Küçük delikleri doldur (öznenin alanının %0.4'ünden küçük kapalı boşluklar)
    inv = (1 - binary).astype(np.uint8)
    n, labels, stats, _ = cv2.connectedComponentsWithStats(inv, connectivity=4)
    filled = binary.copy()
    max_hole = max(16, int(area * 0.004))
    for i in range(1, n):
        x, y, cw, ch, a = (int(stats[i, j]) for j in range(5))
        touches_edge = x == 0 or y == 0 or x + cw >= w or y + ch >= h
        if not touches_edge and a <= max_hole:
            filled[labels == i] = 1
    # 2) Kenardan içerisi tamamen opak
    edge = max(2, int(min(h, w) * 0.004))
    core = cv2.erode(filled, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (edge * 2 + 1, edge * 2 + 1)))
    # 3) Kenar bandı: yumuşak değeri sıkı eğriyle (40→0, 190→255) keskinleştir
    soft = np.clip((m.astype(np.float32) - 40.0) * (255.0 / 150.0), 0, 255)
    soft = np.maximum(soft, filled.astype(np.float32) * np.minimum(255.0, soft + 90.0))
    out = np.where(core > 0, 255.0, soft)
    return np.clip(out, 0, 255).astype(np.uint8)


def _read_rgb(p):
    return cv2.cvtColor(cv2.imread(p, cv2.IMREAD_COLOR), cv2.COLOR_BGR2RGB)


def _write_rgba(p, rgba):
    cv2.imwrite(p, cv2.cvtColor(rgba, cv2.COLOR_RGBA2BGRA))


def _write_rgb(p, rgb):
    cv2.imwrite(p, cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR))


def cli():
    import argparse
    ap = argparse.ArgumentParser()
    ap.add_argument('mode', choices=['prep', 'compose'])
    ap.add_argument('--fooocus-dir', default='')
    ap.add_argument('--input', default='')
    ap.add_argument('--workdir', required=True)
    ap.add_argument('--plate', default='')
    args = ap.parse_args()
    wd = args.workdir
    os.makedirs(wd, exist_ok=True)

    if args.mode == 'prep':
        # Gömülü Python (python310._pth) script klasörünü arama yoluna eklemez; model_paths için elle eklenir.
        import sys
        sys.path.insert(1, os.path.dirname(os.path.abspath(__file__)))
        import model_paths
        os.environ['U2NET_HOME'] = model_paths.sdxl_dir('inpaint', os.path.abspath(args.fooocus_dir))
        from rembg import new_session, remove
        sess = new_session('isnet-general-use', providers=['CPUExecutionProvider'])
        rgb = _read_rgb(args.input)
        m = remove(rgb, session=sess, only_mask=True)
        m = np.array(m)
        if m.ndim == 3:
            m = m[..., 0]
        m = m.astype(np.uint8)
        m[m < 10] = 0
        cov = float(np.mean(m > 127))
        comps = split_components(m) if 0.02 < cov < 0.9 else []
        info = {'subjects': len(comps), 'coverage': cov}
        _write_rgb(os.path.join(wd, 'orig.png'), rgb)
        if comps:
            for i, c in enumerate(comps):
                cv2.imwrite(os.path.join(wd, f'm{i}.png'), c['mask'])
            pm = plate_mask(union_mask(comps, rgb.shape))
            cv2.imwrite(os.path.join(wd, 'pmask.png'), pm)
            _write_rgb(os.path.join(wd, 'prefill.png'), prefill(rgb, pm))
        with open(os.path.join(wd, 'prep.json'), 'w', encoding='utf-8') as f:
            json.dump(info, f)
        print(json.dumps(info))
        return

    with open(os.path.join(wd, 'prep.json'), encoding='utf-8') as f:
        info = json.load(f)
    orig = _read_rgb(os.path.join(wd, 'orig.png'))
    plate = _read_rgb(args.plate)
    comps = [{'mask': cv2.imread(os.path.join(wd, f'm{i}.png'), cv2.IMREAD_GRAYSCALE)} for i in range(info['subjects'])]
    pm = cv2.imread(os.path.join(wd, 'pmask.png'), cv2.IMREAD_GRAYSCALE)
    background, shadow, subjects = compose_layers(orig, plate, comps, pm)
    _write_rgb(os.path.join(wd, 'out_bg.png'), background)
    out = {'background': 'out_bg.png', 'shadow': None, 'subjects': []}
    if shadow is not None:
        _write_rgba(os.path.join(wd, 'out_shadow.png'), shadow)
        out['shadow'] = 'out_shadow.png'
    for i, s in enumerate(subjects):
        _write_rgba(os.path.join(wd, f'out_s{i}.png'), s)
        out['subjects'].append(f'out_s{i}.png')
    with open(os.path.join(wd, 'compose.json'), 'w', encoding='utf-8') as f:
        json.dump(out, f)
    print(json.dumps(out))


if __name__ == '__main__':
    cli()
