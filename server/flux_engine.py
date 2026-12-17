# -*- coding: utf-8 -*-
"""
Photo AI — Yerel FLUX.1-schnell GPU Motoru (GGUF Q4_K_S + T5-XXL Q5_K_M · 8 GB VRAM Optimize)
- Mevcut Fooocus SDXL ortamından tamamen bağımsız (port 8789)
- Yalnızca models/flux/loras klasöründeki FLUX uyumlu LoRA'ları yükler
- Canlı adım önizlemesi, çoklu üretim şeridi, anında durdurma/atlama ve tam piksel eşleme
"""
import argparse
import base64
import gc
import io
import json
import os
import random
import re
import struct
import threading
import time
import traceback

parser = argparse.ArgumentParser()
parser.add_argument('--models-dir', required=True)
parser.add_argument('--port', type=int, default=8789)
cli_args, _ = parser.parse_known_args()

MODELS_ROOT = os.path.abspath(cli_args.models_dir)
FLUX_DIR = os.path.join(MODELS_ROOT, 'flux')
FLUX_BASE_DIR = os.path.join(FLUX_DIR, 'base')
FLUX_GGUF = os.path.join(FLUX_DIR, 'flux1-schnell-Q4_K_S.gguf')
FLUX_DEV_GGUF = os.path.join(FLUX_DIR, 'flux1-dev-Q4_K_M.gguf')
T5_GGUF = os.path.join(FLUX_DIR, 't5-v1_1-xxl-encoder-Q5_K_M.gguf')
# Yeni düzen: models/flux/loras (eski: models/flux_loras)
FLUX_LORA_DIR = os.path.join(MODELS_ROOT, 'flux', 'loras')
if not os.path.isdir(FLUX_LORA_DIR) and os.path.isdir(os.path.join(MODELS_ROOT, 'flux_loras')):
    FLUX_LORA_DIR = os.path.join(MODELS_ROOT, 'flux_loras')
os.makedirs(FLUX_LORA_DIR, exist_ok=True)

import numpy as np
from PIL import Image, ImageFilter
import torch
from fastapi import FastAPI, HTTPException
from fastapi.responses import JSONResponse, Response
import uvicorn
from diffusers import FluxPipeline, FluxImg2ImgPipeline, FluxInpaintPipeline, FluxTransformer2DModel, GGUFQuantizationConfig, FlowMatchEulerDiscreteScheduler
from diffusers.hooks import apply_group_offloading
from transformers import T5EncoderModel

current_variant = 'schnell'

FLUX_T5_NF4_DIR = os.path.join(FLUX_DIR, 't5_nf4')

if torch.cuda.is_available():
    torch.backends.cuda.matmul.allow_tf32 = True
    torch.backends.cudnn.allow_tf32 = True

GPU_NAME = torch.cuda.get_device_name(0) if torch.cuda.is_available() else 'CPU'

# FLUX 16-kanallı latent -> RGB yaklaşık canlı önizleme matrisi (VAE yüklemeden <3ms önizleme)
FLUX_LATENT_RGB = torch.tensor([
    [-0.0346,  0.0244,  0.0119],
    [ 0.0030,  0.0410,  0.0085],
    [ 0.0659,  0.0381,  0.0131],
    [-0.0322, -0.0285, -0.0217],
    [ 0.0169,  0.0049, -0.0067],
    [-0.0218, -0.0148, -0.0213],
    [ 0.0309,  0.0134,  0.0185],
    [-0.0472, -0.0209, -0.0405],
    [ 0.0079, -0.0297,  0.0056],
    [ 0.0108,  0.0082,  0.0411],
    [-0.0063,  0.0147, -0.0124],
    [-0.0248,  0.0167,  0.0285],
    [-0.0249, -0.0382, -0.0011],
    [ 0.0414,  0.0201,  0.0040],
    [-0.0128, -0.0226, -0.0355],
    [-0.0180, -0.0308, -0.0293],
], dtype=torch.float32)

lock = threading.Lock()
stop_event = threading.Event()
skip_event = threading.Event()

pipe_txt = None
pipe_i2i = None
loaded_loras_sig = ()

state = {
    'ready': False,
    'busy': False,
    'progress': 0,
    'step': 0,
    'totalSteps': 0,
    'imageIndex': 1,
    'imageTotal': 1,
    'status': 'FLUX.1-schnell hazırlanıyor…',
    'etaSec': 0.0,
    'previewBytes': None,
    'previewRev': 0,
    'completedImages': [],
    'completedCount': 0,
    'workspaceId': None,
}


# Bilinen FLUX LoRA profilleri (RTX 3060 Ti canlı testi + safetensors üstbilgi analizi ile kalibre edildi)
KNOWN_FLUX_LORA_PROFILES = {
    'FLUX_Super_Realism.safetensors': {
        'title': 'Süper Gerçekçi Cilt ve Portre Dokusu (Super Realism)',
        'role': 'FLUX.1 çıktılarındaki yapay pürüzsüzlüğü kaldırıp doğal cilt gözenekleri, gerçekçi ışık ve 35mm fotoğraf dokusu verir.',
        'optimalWeight': 0.55,
        'safeMin': 0.0,
        'safeMax': 0.85,
        'warnAt': 0.95,
        'dangerAt': 1.25,
        'triggerWords': 'Super Realism',
        'civitaiNote': 'Önerilen ağırlık 0.45–0.70. 1.0+ ağırlıkta kontrast sertleşip ciltte aşırı kumlanma başlayabilir.',
    },
    'FLUX_UltraRealism_v2.safetensors': {
        'title': 'Sinematik Atmosfer ve Ultra Gerçekçilik v2 (Canopus)',
        'role': 'Derin gece/gün ışığı atmosferi, zengin renk tonlaması ve profesyonel fotoğraf makinesi derinliği katar.',
        'optimalWeight': 0.55,
        'safeMin': 0.0,
        'safeMax': 0.85,
        'warnAt': 0.95,
        'dangerAt': 1.25,
        'triggerWords': 'Ultra Realism',
        'civitaiNote': 'Önerilen ağırlık 0.45–0.75. Şehir gecesi, sinematik portre ve mimari sahnelerde çok etkilidir.',
    },
    'FLUX_AntiBlur_Sharpness.safetensors': {
        'title': 'Bulanıklık Giderici ve Optik Keskinlik (AntiBlur)',
        'role': 'FLUX.1’in arka planı aşırı bulanıklaştırma eğilimini azaltır; göz, saç, kıyafet ve çevre dokusunu cam gibi netleştirir.',
        'optimalWeight': 0.45,
        'safeMin': 0.0,
        'safeMax': 0.80,
        'warnAt': 0.95,
        'dangerAt': 1.25,
        'triggerWords': '',
        'civitaiNote': 'Önerilen ağırlık 0.35–0.65. Diğer FLUX LoRA’larıyla (cilt/vücut/ışık) çok uyumlu çalışır.',
    },
    'FLUX_XLabs_Realism.safetensors': {
        'title': 'Doğal Fotoğraf Gerçekçiliği (XLabs Realism)',
        'role': 'Hafif (21 MB) doğal ışık ve gerçekçi kamera tonlaması LoRA’sı; yumuşak ve doğal fotoğraf estetiği verir.',
        'optimalWeight': 0.60,
        'safeMin': 0.0,
        'safeMax': 0.90,
        'warnAt': 1.05,
        'dangerAt': 1.35,
        'triggerWords': '',
        'civitaiNote': 'Önerilen ağırlık 0.50–0.80. Çok hafif olduğu için sahneyi bozmadan doğal fotoğraf dokusu katar.',
    },
    'FLUX_FrostingLane_Artistic.safetensors': {
        'title': 'Masalsı Atmosfer ve Sanatsal Işık (Frosting Lane)',
        'role': 'Fantastik, rüyamsı, sinematik illüstrasyon ve sıcak büyülü ışık atmosferi oluşturur.',
        'optimalWeight': 0.65,
        'safeMin': 0.0,
        'safeMax': 0.95,
        'warnAt': 1.10,
        'dangerAt': 1.40,
        'triggerWords': 'frstngln',
        'civitaiNote': 'Önerilen ağırlık 0.55–0.85. Gerçekçi sokak fotoğraflarında kapalı tutun; fantastik/konsept sahnelerde açın.',
    },
}

_LORA_META_CACHE = {}


def inspect_flux_lora(fname: str) -> dict:
    p = os.path.join(FLUX_LORA_DIR, fname)
    try:
        mtime = os.path.getmtime(p)
    except Exception:
        mtime = 0
    cached = _LORA_META_CACHE.get(fname)
    if cached and cached.get('_mtime') == mtime:
        return cached

    compatible = True
    arch = 'FLUX.1'
    arch_note = ''
    rank = ''
    try:
        with open(p, 'rb') as f:
            n = struct.unpack('<Q', f.read(8))[0]
            hdr = json.loads(f.read(n).decode('utf-8'))
        meta = hdr.get('__metadata__', {})
        keys = [k for k in hdr.keys() if k != '__metadata__']
        base = str(meta.get('ss_base_model_version') or meta.get('modelspec.architecture') or '').lower()
        rank = str(meta.get('ss_network_dim') or meta.get('network_dim') or '')
        has_flux_keys = any(
            ('double_blocks' in k or 'single_blocks' in k or 'single_transformer_blocks' in k or 'transformer_blocks' in k)
            for k in keys[:40]
        )
        has_sdxl_keys = ('sdxl' in base) or any(('lora_te1_' in k or 'lora_te2_' in k) for k in keys[:40])
        has_krea_keys = ('krea' in base) or any(k.startswith('diffusion_model.blocks.') for k in keys[:40])
        if has_sdxl_keys and not has_flux_keys:
            compatible = False
            arch = 'SDXL 1.0 (UYUMSUZ)'
            arch_note = '⚠ Bu dosya aslında SDXL 1.0 LoRA’sıdır (adında Flux geçse de). FLUX motorunda çalışmaz; kullanmak için Photo AI\\models\\sdxl\\loras klasörüne taşıyabilirsiniz.'
        elif has_krea_keys and not has_flux_keys:
            compatible = False
            arch = 'Krea2 (UYUMSUZ)'
            arch_note = '⚠ Bu dosya Krea2 mimarisine aittir — FLUX.1-schnell ile uyumsuzdur ve güvenlik için otomatik devre dışı bırakılır.'
        elif not has_flux_keys:
            compatible = False
            arch = 'Bilinmeyen Mimari (UYUMSUZ)'
            arch_note = '⚠ FLUX.1 katman anahtarları bulunamadı — bu dosya FLUX.1-schnell ile uyumsuz.'
    except Exception as e:
        compatible = False
        arch = 'Okunamadı'
        arch_note = f'Dosya başlığı okunamadı: {e}'

    known = KNOWN_FLUX_LORA_PROFILES.get(fname)
    if known:
        prof = {**known, 'compatible': compatible, 'arch': arch, 'archNote': arch_note, 'rank': rank, '_mtime': mtime}
    else:
        clean_title = os.path.splitext(fname)[0].replace('_', ' ').replace('-', ' ')
        prof = {
            'title': clean_title,
            'role': arch_note if not compatible else f'Kullanıcı FLUX.1 LoRA dosyası{f" (Rank {rank})" if rank else ""}.',
            'optimalWeight': 0.55 if compatible else 0.0,
            'safeMin': 0.0,
            'safeMax': 0.85,
            'warnAt': 0.95,
            'dangerAt': 1.25,
            'triggerWords': '',
            'civitaiNote': arch_note if not compatible else 'Önerilen başlangıç aralığı 0.45–0.75; 1.0+ ağırlıkta bozulma artabilir.',
            'compatible': compatible,
            'arch': arch,
            'archNote': arch_note,
            'rank': rank,
            '_mtime': mtime,
        }
    _LORA_META_CACHE[fname] = prof
    return prof


def get_flux_lora_profiles() -> dict:
    out = {}
    for fn in list_flux_loras():
        p = inspect_flux_lora(fn)
        out[fn] = {k: v for k, v in p.items() if not k.startswith('_')}
    return out


def list_flux_loras():
    if not os.path.isdir(FLUX_LORA_DIR):
        return []
    return sorted([f for f in os.listdir(FLUX_LORA_DIR) if f.lower().endswith('.safetensors')])


def get_vram_info():
    if not torch.cuda.is_available():
        return 0.0, 0.0
    try:
        free_b, total_b = torch.cuda.mem_get_info(0)
        return round(free_b / (1024 ** 3), 2), round(total_b / (1024 ** 3), 2)
    except Exception:
        return 0.0, 0.0


def load_pipeline(variant: str = 'schnell'):
    global pipe_txt, pipe_i2i, current_variant, loaded_loras_sig
    want = 'dev' if str(variant).lower() == 'dev' else 'schnell'
    gguf_path = FLUX_DEV_GGUF if want == 'dev' else FLUX_GGUF
    tr_cfg_dir = os.path.join(FLUX_BASE_DIR, 'transformer_dev' if want == 'dev' else 'transformer')
    sch_sub = 'scheduler_dev' if want == 'dev' else 'scheduler'
    label = 'FLUX.1-dev Q4_K_M' if want == 'dev' else 'FLUX.1-schnell Q4_K_S'

    if pipe_txt is not None and current_variant == want:
        return pipe_txt
    if not os.path.isfile(gguf_path):
        raise RuntimeError(f'{label} GGUF bulunamadı: {gguf_path}')

    # Hızlı varyant geçişi: T5-XXL NF4 + CLIP-L + VAE bellekte kalır, yalnızca transformer değiştirilir!
    if pipe_txt is not None and current_variant != want:
        print(f'[Photo AI FLUX] Varyant değiştiriliyor: {current_variant} -> {want} ({os.path.basename(gguf_path)}) ...', flush=True)
        state['status'] = f'{label} yükleniyor…'
        try:
            pipe_txt.unload_lora_weights()
        except Exception:
            pass
        loaded_loras_sig = None
        old_tr = pipe_txt.transformer
        pipe_txt.transformer = None
        pipe_i2i = None
        del old_tr
        gc.collect()
        if torch.cuda.is_available():
            torch.cuda.empty_cache()

        new_tr = FluxTransformer2DModel.from_single_file(
            gguf_path,
            config=tr_cfg_dir,
            quantization_config=GGUFQuantizationConfig(compute_dtype=torch.bfloat16),
            torch_dtype=torch.bfloat16,
        )
        apply_group_offloading(
            new_tr,
            onload_device=torch.device('cuda'),
            offload_device=torch.device('cpu'),
            offload_type='block_level',
            num_blocks_per_group=1,
            use_stream=False,
            low_cpu_mem_usage=True,
        )
        pipe_txt.transformer = new_tr
        pipe_txt.scheduler = FlowMatchEulerDiscreteScheduler.from_pretrained(
            FLUX_BASE_DIR, subfolder=sch_sub, local_files_only=True
        )
        pipe_i2i = FluxImg2ImgPipeline(**pipe_txt.components)
        current_variant = want
        state['ready'] = True
        state['status'] = 'Hazır'
        print(f'[Photo AI FLUX] Hazır ({label}) · FLUX LoRA: {len(list_flux_loras())}', flush=True)
        return pipe_txt

    print(f'[Photo AI FLUX] Yükleniyor: {os.path.basename(gguf_path)} + T5-XXL NF4 ...', flush=True)
    state['status'] = f'{label} yükleniyor…'

    transformer = FluxTransformer2DModel.from_single_file(
        gguf_path,
        config=tr_cfg_dir,
        quantization_config=GGUFQuantizationConfig(compute_dtype=torch.bfloat16),
        torch_dtype=torch.bfloat16,
    )

    if os.path.isdir(FLUX_T5_NF4_DIR) and os.path.isfile(os.path.join(FLUX_T5_NF4_DIR, 'config.json')):
        text_encoder_2 = T5EncoderModel.from_pretrained(
            FLUX_T5_NF4_DIR,
            dtype=torch.bfloat16,
            device_map={'': 0},
            local_files_only=True,
        )
    else:
        if not os.path.isfile(T5_GGUF):
            raise RuntimeError(f'T5-XXL bulunamadı: {FLUX_T5_NF4_DIR}')
        text_encoder_2 = T5EncoderModel.from_pretrained(
            os.path.join(FLUX_BASE_DIR, 'text_encoder_2'),
            gguf_file=T5_GGUF,
            dtype=torch.bfloat16,
        )

    scheduler = FlowMatchEulerDiscreteScheduler.from_pretrained(
        FLUX_BASE_DIR, subfolder=sch_sub, local_files_only=True
    )
    pipe = FluxPipeline.from_pretrained(
        FLUX_BASE_DIR,
        transformer=transformer,
        text_encoder_2=text_encoder_2,
        scheduler=scheduler,
        torch_dtype=torch.bfloat16,
        local_files_only=True,
    )
    # 8 GB VRAM (RTX 3060 Ti) için sıfır taşma:
    # T5-NF4 (~3.1 GB) + CLIP (~0.25 GB) + VAE (~0.17 GB) GPU'da hazır bekler,
    # 6.45 GB'lık FLUX transformer blok-blok GPU'ya akar (toplam pik VRAM ~5.8 GB!)
    pipe.text_encoder.to('cuda')
    pipe.vae.to('cuda')
    pipe.vae.enable_slicing()
    pipe.vae.enable_tiling()
    apply_group_offloading(
        pipe.transformer,
        onload_device=torch.device('cuda'),
        offload_device=torch.device('cpu'),
        offload_type='block_level',
        num_blocks_per_group=1,
        use_stream=False,
        low_cpu_mem_usage=True,
    )

    pipe_txt = pipe
    pipe_i2i = FluxImg2ImgPipeline(**pipe.components)
    current_variant = want
    state['ready'] = True
    state['status'] = 'Hazır'
    print(f'[Photo AI FLUX] Hazır ({label}) · Cihaz: {GPU_NAME} · FLUX LoRA: {len(list_flux_loras())}', flush=True)
    return pipe_txt


def apply_flux_loras(pipe, req_loras):
    global loaded_loras_sig
    avail = set(list_flux_loras())
    active = []
    for item in (req_loras or []):
        try:
            fname = item.get('name')
            if item.get('enabled') and fname in avail:
                info = inspect_flux_lora(fname)
                if not info.get('compatible', True):
                    print(f'[Photo AI FLUX] Uyumsuz LoRA atlandı: {fname} ({info.get("arch")})', flush=True)
                    continue
                w = float(item.get('weight', 0.55))
                if abs(w) > 0.001:
                    active.append((fname, round(w, 3)))
        except Exception:
            pass
    sig = tuple(active)
    if sig == loaded_loras_sig:
        return
    try:
        pipe.unload_lora_weights()
    except Exception:
        pass
    loaded_names = []
    loaded_weights = []
    for idx, (fname, w) in enumerate(active):
        adapter = f'fl_{idx}'
        try:
            pipe.load_lora_weights(FLUX_LORA_DIR, weight_name=fname, adapter_name=adapter)
            loaded_names.append(adapter)
            loaded_weights.append(w)
        except Exception as e:
            print(f'[Photo AI FLUX] LoRA yükleme uyarısı ({fname}): {e}', flush=True)
    if loaded_names:
        pipe.set_adapters(loaded_names, adapter_weights=loaded_weights)
    loaded_loras_sig = sig


def choose_flux_dims(req_w: int, req_h: int) -> tuple[int, int]:
    w = max(256, int(req_w or 1024))
    h = max(256, int(req_h or 1024))
    r = w / max(1, h)
    # 8 GB VRAM'de hızlı ve OOM'suz tavan alan (~1024*1024)
    max_area = 1024 * 1024
    if w * h > max_area:
        scale = (max_area / (w * h)) ** 0.5
        w = int(round(w * scale))
        h = int(round(h * scale))
    # FLUX için 16'nın katı zorunlu
    gw = max(256, min(1344, int(round(w / 16.0) * 16)))
    gh = max(256, min(1344, int(round(h / 16.0) * 16)))
    return gw, gh


def fit_exact_dimensions(pil_img: Image.Image, target_w: int, target_h: int) -> Image.Image:
    if target_w < 64 or target_h < 64:
        return pil_img
    w, h = pil_img.size
    if w == target_w and h == target_h:
        return pil_img
    cur_r = w / max(1, h)
    tgt_r = target_w / max(1, target_h)
    if abs(cur_r - tgt_r) > 0.002:
        if cur_r > tgt_r:
            nw = max(1, int(round(h * tgt_r)))
            x0 = (w - nw) // 2
            pil_img = pil_img.crop((x0, 0, x0 + nw, h))
        else:
            nh = max(1, int(round(w / tgt_r)))
            y0 = (h - nh) // 2
            pil_img = pil_img.crop((0, y0, w, y0 + nh))
    return pil_img.resize((target_w, target_h), Image.Resampling.LANCZOS)


def pil_to_b64_png(img: Image.Image) -> str:
    buf = io.BytesIO()
    img.save(buf, format='PNG')
    return base64.b64encode(buf.getvalue()).decode('ascii')


def pil_to_jpeg_bytes(img: Image.Image, max_side: int = 960, quality: int = 82) -> bytes:
    im = img.convert('RGB')
    if max(im.size) > max_side:
        im.thumbnail((max_side, max_side), Image.Resampling.BILINEAR)
    buf = io.BytesIO()
    im.save(buf, format='JPEG', quality=quality)
    return buf.getvalue()


def latent_preview_bytes(latents: torch.Tensor, gw: int, gh: int) -> bytes | None:
    try:
        with torch.no_grad():
            # Packed FLUX latents: [B, (H/16)*(W/16), 64] -> unpack to [H/8, W/8, 16]
            b, seq, c = latents.shape
            lh = gh // 16
            lw = gw // 16
            if seq != lh * lw or c != 64:
                return None
            x = latents[0].float().cpu().view(lh, lw, 16, 2, 2)
            x = x.permute(0, 3, 1, 4, 2).reshape(lh * 2, lw * 2, 16)
            rgb = torch.einsum('hwc,cd->hwd', x, FLUX_LATENT_RGB)
            rgb = ((rgb - rgb.min()) / (rgb.max() - rgb.min() + 1e-5) * 255.0).clamp(0, 255).byte().numpy()
            im = Image.fromarray(rgb, mode='RGB').resize((gw // 2, gh // 2), Image.Resampling.BILINEAR)
            return pil_to_jpeg_bytes(im, max_side=720, quality=72)
    except Exception:
        return None


# ---------- Seçili Bölgeyi Yeniden Üretme (maskeli inpaint) ----------
# İki mod birbirinden açıkça ayrılır:
#  clothes = Kıyafet / Detay: maske sıkı, alttaki duruş/biçim/kıvrımlar korunur (güç 0.90), yakın kırpma = daha çok detay
#  replace = Karakter / Obje: maske geniş, içerik tamamen yeniden çizilir (güç 1.0), geniş bağlam
REGEN_PROFILES = {
    'clothes': {'dilate': 0.008, 'context': 2.6, 'strength': 0.85, 'feather': 0.6,
                'suffix': 'only this item, fitted exactly to the existing shape and position, natural texture, matching scene lighting, color temperature and perspective, photorealistic detail, seamless'},
    'replace': {'dilate': 0.022, 'context': 2.4, 'strength': 1.0, 'feather': 0.8,
                'suffix': 'naturally placed in the scene, consistent scale, matching lighting, shadows, color temperature and perspective, photorealistic, seamless'},
    # Katmanlı üretim: özne(ler)in yeri boş ve temiz arka planla doldurulur (maske zaten genişletilmiş gelir)
    'cleanplate': {'dilate': 0.0, 'context': 1.35, 'strength': 1.0, 'feather': 0.5,
                   'suffix': ''},
}
CLEAN_PLATE_PROMPT = ('empty background scene with nobody and nothing in the foreground, vacant space, '
                      'seamless natural continuation of the surrounding environment, ground, floor and architecture, '
                      'matching lighting, perspective and depth of field, photorealistic, sharp, clean')


def _dilate_bool(mask: np.ndarray, px: int) -> np.ndarray:
    if px <= 0:
        return mask.copy()
    im = Image.fromarray((mask * 255).astype(np.uint8), mode='L').filter(ImageFilter.GaussianBlur(px / 2.0))
    return np.array(im) > 8


def prepare_regen_region(req: dict, mode: str):
    src = Image.open(io.BytesIO(base64.b64decode(req['image']))).convert('RGB')
    W, H = src.size
    m_im = Image.open(io.BytesIO(base64.b64decode(req['mask'])))
    if m_im.mode in ('RGBA', 'LA') and np.array(m_im.convert('L')).max() < 16:
        m_im = m_im.getchannel('A')
    else:
        m_im = m_im.convert('L')
    if m_im.size != (W, H):
        m_im = m_im.resize((W, H), Image.Resampling.BILINEAR)
    base_mask = np.array(m_im) > 127
    if not base_mask.any():
        raise RuntimeError('Seçili obje maskesi boş. Maske Fırçası (M) ile bir alan boyayın.')
    prof = REGEN_PROFILES.get(mode, REGEN_PROFILES['clothes'])
    dil_px = int(round(min(W, H) * prof['dilate']))
    dil_px = max(4, dil_px) if prof['dilate'] > 0 else 0
    mask_d = _dilate_bool(base_mask, dil_px)

    ys, xs = np.where(mask_d)
    x0, x1, y0, y1 = int(xs.min()), int(xs.max()) + 1, int(ys.min()), int(ys.max()) + 1
    bw, bh = x1 - x0, y1 - y0
    min_side = min(768, W, H)
    cw = int(min(W, max(bw * prof['context'], min_side)))
    ch = int(min(H, max(bh * prof['context'], min_side)))
    cx, cy = (x0 + x1) / 2.0, (y0 + y1) / 2.0
    left = int(round(min(max(0, cx - cw / 2.0), W - cw)))
    top = int(round(min(max(0, cy - ch / 2.0), H - ch)))
    box = (left, top, left + cw, top + ch)

    # Kırpılan bölge her zaman ~1 MP'de üretilir: küçük seçimler büyütülür (detay artar), büyükler küçülür
    scale = (1024 * 1024 / float(cw * ch)) ** 0.5
    gw = max(256, min(1536, int(round(cw * scale / 16.0) * 16)))
    gh = max(256, min(1536, int(round(ch * scale / 16.0) * 16)))

    crop = src.crop(box)
    crop_mask = mask_d[top:top + ch, left:left + cw]
    feather = max(2, int(round(max(dil_px, 6) * prof['feather'])))
    alpha_full = np.array(
        Image.fromarray((mask_d * 255).astype(np.uint8), mode='L').filter(ImageFilter.GaussianBlur(feather))
    ).astype(np.float32) / 255.0
    alpha_full = np.maximum(alpha_full, base_mask.astype(np.float32))
    return {
        'src': src, 'W': W, 'H': H, 'box': box, 'cw': cw, 'ch': ch, 'gw': gw, 'gh': gh,
        'crop': crop.resize((gw, gh), Image.Resampling.LANCZOS),
        'crop_mask': Image.fromarray((crop_mask * 255).astype(np.uint8), mode='L').resize((gw, gh), Image.Resampling.NEAREST),
        'alpha': alpha_full, 'profile': prof,
    }


def composite_regen_region(info: dict, gen_img: Image.Image):
    left, top, right, bottom = info['box']
    patch = np.array(gen_img.convert('RGB').resize((info['cw'], info['ch']), Image.Resampling.LANCZOS)).astype(np.float32)
    full = np.array(info['src']).astype(np.float32)
    a = info['alpha'][top:bottom, left:right][..., None]
    region = full[top:bottom, left:right]
    full[top:bottom, left:right] = region * (1.0 - a) + patch * a
    out_rgb = Image.fromarray(np.clip(full, 0, 255).astype(np.uint8), mode='RGB')
    # Saydam yama katmanı: yalnızca değişen bölge (belge boyutunda, konumu birebir)
    rgba = np.zeros((info['H'], info['W'], 4), dtype=np.uint8)
    rgba[top:bottom, left:right, :3] = np.clip(patch, 0, 255).astype(np.uint8)
    rgba[top:bottom, left:right, 3] = np.clip(a[..., 0] * 255.0, 0, 255).astype(np.uint8)
    return out_rgb, Image.fromarray(rgba, mode='RGBA')


app = FastAPI()


@app.on_event('startup')
def _startup():
    def _boot():
        try:
            load_pipeline()
        except Exception as e:
            state['status'] = f'FLUX başlatma hatası: {e}'
            traceback.print_exc()
    threading.Thread(target=_boot, daemon=True).start()


@app.get('/health')
def health():
    free_gb, total_gb = get_vram_info()
    return {
        'ready': state['ready'],
        'busy': state['busy'],
        'progress': state['progress'],
        'step': state['step'],
        'totalSteps': state['totalSteps'],
        'imageIndex': state['imageIndex'],
        'imageTotal': state['imageTotal'],
        'etaSec': state['etaSec'],
        'status': state['status'],
        'gpu': GPU_NAME,
        'vramFreeGb': free_gb,
        'vramTotalGb': total_gb,
        'previewRev': state['previewRev'],
        'completedCount': state['completedCount'],
        'workspaceId': state['workspaceId'],
        'fluxLoras': list_flux_loras(),
        'fluxLoraProfiles': get_flux_lora_profiles(),
    }


@app.get('/preview')
def preview():
    data = state['previewBytes']
    if not data:
        return Response(status_code=204)
    return Response(content=data, media_type='image/jpeg', headers={'Cache-Control': 'no-store'})


@app.get('/completed/{idx}')
def completed(idx: int):
    arr = state['completedImages']
    if idx < 0 or idx >= len(arr):
        return Response(status_code=204)
    return Response(content=arr[idx], media_type='image/jpeg', headers={'Cache-Control': 'no-store'})


@app.post('/stop')
def stop():
    stop_event.set()
    if pipe_txt is not None:
        pipe_txt._interrupt = True
    if pipe_i2i is not None:
        pipe_i2i._interrupt = True
    state['status'] = 'Durduruluyor…'
    return {'ok': True}


@app.post('/skip')
def skip():
    skip_event.set()
    if pipe_txt is not None:
        pipe_txt._interrupt = True
    if pipe_i2i is not None:
        pipe_i2i._interrupt = True
    state['status'] = 'Sonraki görsele geçiliyor…'
    return {'ok': True}


def sanitize_flux_prompt(raw: str) -> str:
    p = str(raw or '').strip()
    if not p:
        return p
    m_meta = re.search(r'(?:^|\n)\s*Steps\s*:\s*\d+\b[\s\S]*$', p, re.IGNORECASE)
    if m_meta:
        p = p[:m_meta.start()].strip()
    m_neg = re.search(r'(?:^|\n)\s*Negative\s+prompt\s*:\s*[\s\S]*$', p, re.IGNORECASE)
    if m_neg:
        p = p[:m_neg.start()].strip()
    p = re.sub(r'<[^>]+>', ' ', p)
    p = re.sub(r'\[\s*\(([^()\[\]]+)\)\s*:\s*[\d.]+\s*\]', r'\1', p)
    p = re.sub(r'\[\s*([^\[\]:]+?)\s*:\s*[\d.]+\s*\]', r'\1', p)
    p = re.sub(r'[\r\n]+', ', ', p)
    p = re.sub(r',\s*,+', ', ', p)
    p = re.sub(r'\s{2,}', ' ', p)
    return p.strip(' ,')


@app.post('/run')
def run_op(req: dict):
    if not lock.acquire(blocking=False):
        raise HTTPException(status_code=409, detail='FLUX motoru şu an başka bir işlem yürütüyor.')

    stop_event.clear()
    skip_event.clear()

    try:
        ckpt_req = str(req.get('checkpoint') or '').lower()
        variant = 'dev' if ('dev' in ckpt_req or str(req.get('fluxVariant') or '').lower() == 'dev') else 'schnell'
        is_dev = variant == 'dev'
        model_label = 'FLUX.1-dev (GGUF Q4_K_M)' if is_dev else 'FLUX.1-schnell (GGUF Q4)'
        short_label = 'FLUX.1-dev' if is_dev else 'FLUX.1-schnell'

        pipe = load_pipeline(variant)
        op = req.get('op') or 'generate'
        prompt = sanitize_flux_prompt(req.get('prompt') or '')
        if not prompt and op == 'generate':
            raise RuntimeError('Önce bir istem yazın.')

        bg_mode = str(req.get('backgroundMode') or 'white').lower()
        if op == 'generate' and bg_mode == 'transparent':
            prompt = f'{prompt}, isolated single subject centered on a clean solid flat light studio background, full object clearly visible, no background clutter, sharp clean edges'

        perf = str(req.get('performance') or ('Speed' if is_dev else 'Lightning'))
        if is_dev:
            if perf in ('Lightning', 'Flux15'):
                steps = 15
            elif perf in ('Quality', 'Flux30'):
                steps = 30
            elif perf in ('Extreme Speed', 'Flux12'):
                steps = 12
            else:
                steps = 20
            guidance = float(req.get('fluxGuidance') or 3.5)
            guidance = max(1.5, min(6.0, guidance))
            max_seq = 512
        else:
            steps = 8 if perf in ('Extreme Speed', 'Flux8', 'Speed', 'Quality') else 4
            guidance = 0.0
            max_seq = 256

        count = max(1, min(100, int(req.get('imageNumber') or req.get('count') or 1)))
        req_w = int(req.get('width') or 1024)
        req_h = int(req.get('height') or 1024)
        gw, gh = choose_flux_dims(req_w, req_h)

        regen = None
        pipe_inp = None
        if op in ('regenObject', 'cleanPlate'):
            if not req.get('image') or not req.get('mask'):
                raise RuntimeError('Yeniden üretmek için görsel ve obje maskesi gerekli.')
            if op == 'cleanPlate':
                regen = prepare_regen_region(req, 'cleanplate')
                short_label = f'{short_label} · Özne arkası temizleniyor'
                prompt = CLEAN_PLATE_PROMPT
                apply_flux_loras(pipe, [])  # temiz arka planda karakter LoRA'ları özneyi geri çizmesin
            else:
                if not prompt:
                    raise RuntimeError('Seçili bölge için bir istem yazın.')
                regen_mode = 'replace' if str(req.get('regenMode') or 'clothes') == 'replace' else 'clothes'
                regen = prepare_regen_region(req, regen_mode)
                # Kısa nesne istemi ("kırmızı gözlük") tek başına verilirse FLUX maskeye yeni bir kişi çizer:
                # istemi "mevcut fotoğraftaki nesne" olarak çerçevele
                prompt = f"close-up photo detail, {prompt}, {regen['profile']['suffix']}"
            gw, gh = regen['gw'], regen['gh']
            count = 1
            if not is_dev:
                steps = 8  # schnell inpaint 4 adımda bulanık kalır
            try:
                user_steps = int(req.get('regenSteps') or 0) if op == 'regenObject' else 0
            except (TypeError, ValueError):
                user_steps = 0
            if user_steps > 0:
                steps = max(4, min(50, user_steps))  # "Yeniden üret" penceresinde elle seçilen adım
            pipe_inp = FluxInpaintPipeline(**pipe.components)
        base_seed = int(req.get('seed', -1))
        if base_seed < 0:
            base_seed = random.randint(1, 2_147_483_647)

        state.update({
            'busy': True,
            'progress': 3,
            'step': 0,
            'totalSteps': steps,
            'imageIndex': 1,
            'imageTotal': count,
            'status': f'{short_label} LoRA ve istem hazırlanıyor…',
            'etaSec': float(steps * 12 * count),
            'previewBytes': None,
            'previewRev': state['previewRev'] + 1,
            'completedImages': [],
            'completedCount': 0,
            'workspaceId': req.get('workspaceId'),
        })

        if op != 'cleanPlate':
            apply_flux_loras(pipe, req.get('fluxLoras'))

        out_images = []
        out_cutouts = []
        t_start = time.perf_counter()

        for i in range(count):
            if stop_event.is_set():
                break
            skip_event.clear()
            pipe._interrupt = False
            if pipe_i2i is not None:
                pipe_i2i._interrupt = False
            if pipe_inp is not None:
                pipe_inp._interrupt = False

            cur_seed = base_seed + i
            state['imageIndex'] = i + 1
            state['step'] = 0
            state['status'] = f'{short_label} · Görsel {i + 1}/{count} hazırlanıyor…'
            step_t0 = [time.perf_counter()]

            def on_step_end(_pipe, step_idx, _timestep, cb_kwargs):
                cur_s = step_idx + 1
                now = time.perf_counter()
                dt = max(0.2, now - step_t0[0])
                step_t0[0] = now
                state['step'] = cur_s
                global_frac = ((i * steps) + cur_s) / max(1, count * steps)
                state['progress'] = max(5, min(96, int(10 + global_frac * 85)))
                rem_steps = (count - i - 1) * steps + max(0, steps - cur_s)
                state['etaSec'] = round(rem_steps * dt + 3.0, 1)
                state['status'] = f'{short_label} · Adım {cur_s}/{steps}'
                lat = cb_kwargs.get('latents')
                if lat is not None:
                    pb = latent_preview_bytes(lat, gw, gh)
                    if pb:
                        state['previewBytes'] = pb
                        state['previewRev'] += 1
                if stop_event.is_set() or skip_event.is_set():
                    _pipe._interrupt = True
                return cb_kwargs

            gen = torch.Generator(device='cpu').manual_seed(cur_seed)

            if regen is not None:
                state['status'] = f'{short_label} · Seçili bölge yeniden üretiliyor…'
                res = pipe_inp(
                    prompt=prompt,
                    image=regen['crop'],
                    mask_image=regen['crop_mask'],
                    strength=regen['profile']['strength'],
                    width=gw,
                    height=gh,
                    num_inference_steps=steps,
                    guidance_scale=guidance,
                    max_sequence_length=max_seq,
                    generator=gen,
                    callback_on_step_end=on_step_end,
                    callback_on_step_end_tensor_inputs=['latents'],
                )
            elif op == 'edit' and req.get('image'):
                src_raw = base64.b64decode(req['image'])
                src_pil = Image.open(io.BytesIO(src_raw)).convert('RGB').resize((gw, gh), Image.Resampling.LANCZOS)
                strength = float(req.get('inpaintStrength') or 0.72)
                res = pipe_i2i(
                    prompt=prompt,
                    image=src_pil,
                    strength=max(0.2, min(0.95, strength)),
                    width=gw,
                    height=gh,
                    num_inference_steps=steps,
                    guidance_scale=guidance,
                    max_sequence_length=max_seq,
                    generator=gen,
                    callback_on_step_end=on_step_end,
                    callback_on_step_end_tensor_inputs=['latents'],
                )
            else:
                res = pipe(
                    prompt=prompt,
                    width=gw,
                    height=gh,
                    num_inference_steps=steps,
                    guidance_scale=guidance,
                    max_sequence_length=max_seq,
                    generator=gen,
                    callback_on_step_end=on_step_end,
                    callback_on_step_end_tensor_inputs=['latents'],
                )

            if stop_event.is_set():
                break
            if skip_event.is_set():
                continue

            img = res.images[0].convert('RGB')
            if regen is not None:
                # Maskenin dışı piksel piksel orijinal kalır; çıktı tam olarak orijinal boyuttadır
                img, patch_rgba = composite_regen_region(regen, img)
                if op == 'regenObject' and req.get('extractCutout', True):
                    out_cutouts.append({'mime': 'image/png', 'data': pil_to_b64_png(patch_rgba)})
            elif req_w >= 64 and req_h >= 64:
                img = fit_exact_dimensions(img, req_w, req_h)

            out_images.append({'mime': 'image/png', 'data': pil_to_b64_png(img)})
            jb = pil_to_jpeg_bytes(img)
            state['completedImages'].append(jb)
            state['completedCount'] = len(state['completedImages'])
            state['previewBytes'] = jb
            state['previewRev'] += 1

        if stop_event.is_set() and not out_images:
            raise RuntimeError('İşlem durduruldu.')
        if not out_images:
            raise RuntimeError(f'{short_label} görsel üretemedi.')

        state['progress'] = 100
        state['status'] = 'Tamamlandı'
        return JSONResponse({
            'images': out_images,
            'cutouts': out_cutouts,
            'mask': None,
            'text': f'{short_label} · {steps} adım · {(time.perf_counter() - t_start):.1f} sn',
            'model': model_label,
        })
    except Exception as e:
        traceback.print_exc()
        raise HTTPException(status_code=400, detail=str(e))
    finally:
        state['busy'] = False
        state['progress'] = 0
        state['status'] = 'Hazır' if state['ready'] else state['status']
        state['workspaceId'] = None
        if torch.cuda.is_available():
            torch.cuda.empty_cache()
        gc.collect()
        lock.release()


if __name__ == '__main__':
    uvicorn.run(app, host='127.0.0.1', port=cli_args.port, log_level='warning')
