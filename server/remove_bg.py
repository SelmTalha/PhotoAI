# -*- coding: utf-8 -*-
"""
Photo AI — Hızlı CPU Arka Plan Kaldırıcı (IS-Net · rembg)
- Fooocus'taki mevcut isnet-general-use.onnx modelini CPU üzerinde çalıştırır.
- Ekran kartı belleğine (VRAM) hiç dokunmadığı için FLUX.1-schnell GPU oturumu bozulmaz.
- Saydam Obje üretimi, Özne Katmanı Ayırma ve Arka Plan Kaldırma işlemlerinde kullanılır.
"""
import argparse
import sys
import os
import numpy as np
from PIL import Image

parser = argparse.ArgumentParser()
parser.add_argument('--fooocus-dir', required=True)
parser.add_argument('--input', required=True)
parser.add_argument('--output', required=True)
args = parser.parse_args()

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import model_paths
os.environ['U2NET_HOME'] = model_paths.sdxl_dir('inpaint', os.path.abspath(args.fooocus_dir))

from rembg import new_session, remove

sess = new_session('isnet-general-use', providers=['CPUExecutionProvider'])
src = Image.open(args.input).convert('RGBA')
rgb = np.array(src.convert('RGB'))
mask_img = remove(rgb, session=sess, only_mask=True)
if mask_img is None:
    src.save(args.output, format='PNG')
    raise SystemExit(0)

mask_2d = np.array(mask_img)
if mask_2d.ndim == 3:
    mask_2d = mask_2d[:, :, 0]

# Çok hafif 0-12 arası yarı-saydam gürültü kalıntılarını temizle, kenarları pürüzsüz koru
mask_f = mask_2d.astype(np.float32)
mask_f[mask_f < 10.0] = 0.0
rgba = np.array(src)
rgba[:, :, 3] = (rgba[:, :, 3].astype(np.float32) * (mask_f / 255.0)).clip(0, 255).astype(np.uint8)
Image.fromarray(rgba, mode='RGBA').save(args.output, format='PNG')
print('OK')
