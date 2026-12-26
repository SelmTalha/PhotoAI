# -*- coding: utf-8 -*-
"""
Photo AI — Yüksek Hızlı RTX GPU Motoru (Fooocus Çekirdeği)
- FP8 UNet + BF16 VAE + FP16 CLIP + PyTorch Flash/SDP Attention ile 8 GB GPU'da tam bellek yerleşimi
- Gerçek katmanlı üretim: Özne katmanı + öznesiz temiz arka plan (inpaint ile boşaltılmış)
- Akıllı obje silme (arka planı otomatik tamamlama) ve seçili objeyi yerinde yeniden üretme (kıyafet/karakter değiştirme)
- 1K / 2K / 4K / 8K çok kademeli nöral süper çözünürlük ve kalite yönlendirmesi
"""
import argparse
import base64
import io
import os
import random
import re
import sys
import threading
import time
import traceback

parser = argparse.ArgumentParser()
parser.add_argument('--fooocus-dir', required=True)
parser.add_argument('--port', type=int, default=8788)
cli_args, _ = parser.parse_known_args()

FOOOCUS_DIR = os.path.abspath(cli_args.fooocus_dir)
if not os.path.isdir(FOOOCUS_DIR):
    raise SystemExit(f'Fooocus klasörü bulunamadı: {FOOOCUS_DIR}')

# RTX 3060 Ti (Ampere · 8 GB VRAM) için en dengeli ve bozulmasız GPU yapılandırması:
# Yerel FP16 UNet (LoRA ve ince dokuları bozan FP8 nicemlemesi olmadan!) + BF16 VAE + FP16 CLIP + PyTorch SDP Attention
sys.argv = [
    'fooocus_engine.py',
    '--disable-preset-download',
    '--disable-image-log',
    '--disable-metadata',
    '--vae-in-bf16',
    '--clip-in-fp16',
    '--attention-pytorch',
    '--async-cuda-allocation',
]
sys.path.insert(0, FOOOCUS_DIR)
os.chdir(FOOOCUS_DIR)

import cv2
import numpy as np
from PIL import Image, ImageFilter
import torch
from fastapi import FastAPI, HTTPException
from fastapi.responses import JSONResponse, Response
import uvicorn

if torch.cuda.is_available():
    torch.backends.cudnn.benchmark = False
    try:
        torch.backends.cuda.matmul.allow_tf32 = True
        torch.backends.cudnn.allow_tf32 = True
    except Exception:
        pass

# Model klasörleri: Photo AI/models/sdxl (varsa) — config.txt'deki eski/yabancı yolların önüne geçer
sys.path.insert(1, os.path.dirname(os.path.abspath(__file__)))
import model_paths
model_paths.apply_fooocus_env()

# Fooocus yapılandırmasını yükle ve eksik/eski varsayılanları düzelt (async_worker'dan ÖNCE!)
import modules.config as fconfig
os.environ['U2NET_HOME'] = fconfig.path_inpaint
os.environ['GRADIO_TEMP_DIR'] = fconfig.temp_path
os.makedirs(fconfig.temp_path, exist_ok=True)
fconfig.update_files()


def pick_default_checkpoint():
    if fconfig.default_base_model_name in fconfig.model_filenames:
        return fconfig.default_base_model_name
    for pref in [
        'juggernautXL_ragnarok.safetensors',
        'juggernautXL_v8Rundiffusion.safetensors',
        'intorealismUltra_v20.safetensors',
        'realisticStockPhoto_v20.safetensors',
        'cyberrealisticponybuyuk.safetensors',
        'naturalBeautiesREAL_nbREAL250629.safetensors',
    ]:
        if pref in fconfig.model_filenames:
            return pref
    return fconfig.model_filenames[0] if fconfig.model_filenames else 'None'


def get_saved_fooocus_loras():
    out = []
    available = set(fconfig.lora_filenames)
    for item in getattr(fconfig, 'default_loras', []):
        try:
            enabled, name, weight = item[0], item[1], float(item[2])
            if enabled and name and name != 'None' and name in available:
                out.append({'enabled': True, 'name': name, 'weight': weight})
        except Exception:
            pass
    return out


SAVED_FOOOCUS_LORAS = get_saved_fooocus_loras()
VALID_DEFAULT_CKPT = pick_default_checkpoint()

fconfig.default_base_model_name = VALID_DEFAULT_CKPT
fconfig.default_refiner_model_name = 'None'
fconfig.default_loras = [[False, 'None', 1.0] for _ in range(fconfig.default_max_lora_number)]

import modules.flags as flags
from modules.flags import Performance, MetadataScheme
from modules.sdxl_styles import legal_style_names
from modules.upscaler import perform_upscale
import modules.async_worker as worker
from extras.inpaint_mask import generate_mask_from_image, SAMOptions
import ldm_patched.modules.model_management as model_management


def get_sam_models():
    available = []
    sam_map = {
        'vit_b': 'sam_vit_b_01ec64.pth',
        'vit_l': 'sam_vit_l_0b3195.pth',
        'vit_h': 'sam_vit_h_4b8939.pth',
    }
    for k, fname in sam_map.items():
        if os.path.isfile(os.path.join(fconfig.path_sam, fname)):
            available.append(k)
    return available or ['vit_b']


INTERNAL_SPEED_LORAS = {
    'sdxl_lcm_lora.safetensors',
    'sdxl_lightning_4step_lora.safetensors',
    'sdxl_hyper_sd_4step_lora.safetensors',
}

# Civitai açıklamaları ve RTX 3060 Ti canlı testleriyle kalibre edilmiş LoRA profilleri
LORA_PROFILES = {
    'add-detail-xl.safetensors': {
        'title': 'Mikro Detay Artırıcı (Detail Tweaker XL)',
        'role': 'Zırh, tüy, pul, kumaş dokusu, saç teli ve mimari mikro detayları belirginleştirir.',
        'optimalWeight': 0.55,
        'safeMin': -0.5,
        'safeMax': 1.0,
        'warnAt': 1.1,
        'dangerAt': 1.5,
        'defaultEnabled': True,
        'civitaiNote': 'RTX 3060 Ti testi: 0.45–0.85 arası en keskin detay; 1.4+ ağırlıkta yüz/doku bozulması başlar.',
    },
    'JuggerCineXL2.safetensors': {
        'title': 'Juggernaut Sinematik Işık ve Atmosfer v2',
        'role': 'Juggernaut XL geliştiricisinin resmî LoRA’sı: sinematik ışık, derinlik ve film renk tonu verir.',
        'optimalWeight': 0.45,
        'safeMin': 0.0,
        'safeMax': 0.85,
        'warnAt': 0.95,
        'dangerAt': 1.3,
        'defaultEnabled': True,
        'civitaiNote': 'Juggernaut XL ile tam uyumlu; 0.35–0.75 arası ideal sinematik derinlik, 1.1+ aşırı kontrast.',
    },
    'DetailedEyes_V3.safetensors': {
        'title': 'Keskin Göz, Yüz ve Cilt İyileştirici v3',
        'role': 'Göz iris detayını, yüz simetrisini ve cilt netliğini artırır.',
        'optimalWeight': 0.40,
        'safeMin': 0.0,
        'safeMax': 0.75,
        'warnAt': 0.85,
        'dangerAt': 1.2,
        'defaultEnabled': True,
        'civitaiNote': 'Tüm SDXL modellerle uyumlu; 0.30–0.65 arası doğal göz ve cilt netliği sağlar.',
    },
    'polyhedron_skin_hands_eyes_xl.safetensors': {
        'title': 'Gerçekçi Cilt ve Vücut Dokusu (Polyhedron XL)',
        'role': 'Plastik yapay zekâ cildini kaldırıp gerçekçi gözenek, çil ve doğal vücut dokusu verir.',
        'optimalWeight': 0.35,
        'safeMin': 0.0,
        'safeMax': 0.65,
        'warnAt': 0.75,
        'dangerAt': 1.05,
        'defaultEnabled': True,
        'civitaiNote': 'RTX 3060 Ti testi: 0.30–0.55 arası en doğal cilt dokusu; 0.9+ ağırlıkta yüzde leke ve deformasyon oluşur.',
    },
    'detailed_hands_xl.safetensors': {
        'title': 'El ve Parmak Kusur Düzeltici (Hand Detail XL)',
        'role': 'El, parmak ve bilek anatomisini keskinleştirir; çok hafif (55 MB) ve hızlıdır.',
        'optimalWeight': 0.35,
        'safeMin': 0.0,
        'safeMax': 0.75,
        'warnAt': 0.9,
        'dangerAt': 1.25,
        'defaultEnabled': True,
        'civitaiNote': 'Civitai önerisi: 0.30–0.60 arası el kusurlarını belirgin biçimde azaltır.',
    },
    'great_lighting.safetensors': {
        'title': 'Doğal Gün Işığı ve Parlama (Great Lighting)',
        'role': 'Güneş süzmesi, kenar ışığı (rim light) ve dengeli stüdyo aydınlatması ekler.',
        'optimalWeight': 0.30,
        'safeMin': -0.5,
        'safeMax': 0.8,
        'warnAt': 0.95,
        'dangerAt': 1.3,
        'defaultEnabled': True,
        'civitaiNote': 'Hafif ışık kaydırıcısı; 0.25–0.65 arası yumuşak ve etkileyici ışık dengesi verir.',
    },
    'SDXLFaeTastic2400.safetensors': {
        'title': 'Fantastik Atmosfer ve Zengin Detay (FaeTastic XL)',
        'role': 'Büyülü, fantastik, zırhlı, ejderha ve konsept sahnelerde olağanüstü ışık ve doku zenginliği verir.',
        'optimalWeight': 0.45,
        'safeMin': 0.0,
        'safeMax': 0.85,
        'warnAt': 1.0,
        'dangerAt': 1.35,
        'defaultEnabled': False,
        'civitaiNote': 'Fantastik / epik sahnelerde açın (0.35–0.70); gerçekçi günlük fotoğraflarda kapalı tutulması daha doğaldır.',
    },
    'dark_chiaroscuro_xl.safetensors': {
        'title': 'Dramatik Gölge ve Kontrast (Chiaroscuro)',
        'role': 'Karanlık fantastik, bilimkurgu ve parlayan kılıç/neon sahnelerinde dramatik ışık-gölge derinliği verir.',
        'optimalWeight': 0.35,
        'safeMin': -0.5,
        'safeMax': 0.8,
        'warnAt': 0.95,
        'dangerAt': 1.3,
        'defaultEnabled': False,
        'civitaiNote': 'Karanlık/epik sahneler için isteğe bağlı 0.30–0.65 arası açın; 1.0+ sahneyi aşırı karartır.',
    },
}


def get_embeddings():
    out = []
    try:
        emb_dir = getattr(fconfig, 'path_embeddings', '')
        if emb_dir and os.path.isdir(emb_dir):
            for fn in sorted(os.listdir(emb_dir)):
                if fn.lower().endswith(('.safetensors', '.pt', '.bin')):
                    out.append(os.path.splitext(fn)[0])
    except Exception:
        pass
    return out


def build_recommended_loras(user_loras: list[str]) -> list[dict]:
    avail = set(user_loras)
    out = []
    for fname, prof in LORA_PROFILES.items():
        if fname in avail:
            out.append({
                'enabled': bool(prof.get('defaultEnabled', False)),
                'name': fname,
                'weight': float(prof['optimalWeight']),
            })
    return out


def build_default_negative(embeds: list[str]) -> str:
    emb_set = set(embeds)
    parts = []
    if 'negativeXL_D' in emb_set:
        parts.append('embedding:negativeXL_D')
    if 'NEGATIVE_HANDS' in emb_set:
        parts.append('embedding:NEGATIVE_HANDS')
    if 'DeepNegative_xl_v1' in emb_set:
        parts.append('embedding:DeepNegative_xl_v1')
    parts.append('lowres, blurry, plastic skin, airbrushed, waxy, jpeg artifacts, watermark, text, signature, deformed, bad anatomy, extra fingers, mutated hands')
    return ', '.join(parts)


CACHED_CHECKPOINTS = list(fconfig.model_filenames)
ALL_LORAS = list(fconfig.lora_filenames)
CACHED_LORAS = [x for x in ALL_LORAS if x not in INTERNAL_SPEED_LORAS]
CACHED_EMBEDDINGS = get_embeddings()
CACHED_STYLES = list(legal_style_names)
CACHED_SAM = get_sam_models()
DEFAULT_STYLES = [s for s in ['Fooocus V2', 'Fooocus Enhance', 'Fooocus Sharp'] if s in CACHED_STYLES]


def get_available_performances():
    lora_set = set(ALL_LORAS)
    out = []
    for p in Performance:
        need = p.lora_filename()
        if need is None or need in lora_set:
            out.append(p.value)
    return out


CACHED_PERFORMANCES = get_available_performances()
CACHED_ASPECTS = list(getattr(fconfig, 'available_aspect_ratios', []) or [])
if '1920*1080' not in CACHED_ASPECTS:
    CACHED_ASPECTS.append('1920*1080')

HAS_LIGHTNING_LORA = 'sdxl_lightning_4step_lora.safetensors' in set(ALL_LORAS)

lock = threading.Lock()
stop_event = threading.Event()
STEP_RE = re.compile(r'step\s+(\d+)\s*/\s*(\d+)', re.IGNORECASE)
IMG_RE = re.compile(r'image\s+(\d+)\s*/\s*(\d+)', re.IGNORECASE)

state = {
    'ready': True,
    'busy': False,
    'progress': 0.0,
    'reportedPct': 0,
    'step': 0,
    'totalSteps': 0,
    'imageIndex': 1,
    'imageTotal': 1,
    'status': 'Hazır',
    'stage': 'idle',
    'startedAt': 0.0,
    'stageStartedAt': 0.0,
    'lastStepAt': 0.0,
    'avgStepSec': 0.75,
    'etaSec': 0.0,
    'previewBytes': None,
    'previewRev': 0,
    'completedImages': [],  # Çoklu üretimde biten her görselin anlık JPEG önizlemesi
    'completedCount': 0,
    'task': None,
    'workspaceId': None,
}

GPU_NAME = torch.cuda.get_device_name(0) if torch.cuda.is_available() else 'CPU'
print(
    f'[Photo AI Fooocus] Hazır (FP16/BF16 Ampere Optimize) · Cihaz: {GPU_NAME} · Varsayılan: {VALID_DEFAULT_CKPT} · '
    f'{len(CACHED_CHECKPOINTS)} model · {len(CACHED_LORAS)} LoRA',
    flush=True,
)


def get_vram_info():
    if not torch.cuda.is_available():
        return 0.0, 0.0
    try:
        free_b, total_b = torch.cuda.mem_get_info(0)
        return round(free_b / (1024 ** 3), 2), round(total_b / (1024 ** 3), 2)
    except Exception:
        return 0.0, 0.0


def translate_status(txt: str) -> str:
    low = txt.lower()
    if 'loading model' in low:
        return 'Model ve LoRA’lar yükleniyor…'
    if 'moving model' in low:
        return 'Ekran kartına aktarılıyor…'
    if 'preparing fooocus' in low or 'processing prompt' in low or 'encoding positive' in low or 'encoding negative' in low:
        return 'İstem işleniyor…'
    if 'vae' in low and 'inpaint' in low:
        return 'Maskeli alan kodlanıyor…'
    if 'vae' in low:
        return 'Görsel çözümleniyor…'
    if 'sampling' in low or 'step' in low:
        m = STEP_RE.search(txt)
        if m:
            return f'Örnekleme · Adım {m.group(1)}/{m.group(2)}'
        return 'Görsel oluşturuluyor…'
    if 'upscal' in low:
        return 'Çözünürlük artırılıyor…'
    if 'saving' in low:
        return 'Görsel hazırlanıyor…'
    return txt


def compute_smooth_progress():
    if not state['busy']:
        return 0, 0
    now = time.perf_counter()
    elapsed = max(0.0, now - state['startedAt'])
    stage_elapsed = max(0.0, now - state['stageStartedAt'])
    step = state['step']
    total = state['totalSteps']
    img_idx = max(1, state['imageIndex'])
    img_tot = max(1, state['imageTotal'])
    avg_step = max(0.15, min(8.0, state['avgStepSec']))

    if state['stage'] == 'post':
        target = min(99.0, max(state['progress'], 90.0 + min(9.0, (now - state['lastStepAt']) * 1.4)))
        eta = max(0.5, (100.0 - target) * 0.4)
    elif total > 0 and step > 0:
        sub = min(0.92, max(0.0, (now - state['lastStepAt']) / avg_step))
        done_steps_global = (img_idx - 1) * total + min(total, step + sub)
        total_steps_global = img_tot * total
        frac = min(1.0, done_steps_global / max(1.0, total_steps_global))
        base_start = max(14.0, min(22.0, state['progress'] if step == 1 else 16.0))
        target = base_start + frac * (90.0 - base_start)
        rem_steps = max(0.0, total_steps_global - done_steps_global)
        eta = rem_steps * avg_step + 1.5
    elif state['stage'] == 'gpu':
        target = min(20.0, max(state['progress'], 12.0 + (1.0 - np.exp(-stage_elapsed / 12.0)) * 8.0))
        eta = max(2.0, (total or 24) * avg_step * img_tot + 2.5)
    elif state['stage'] == 'encode':
        target = min(12.0, max(state['progress'], 8.0 + min(4.0, stage_elapsed * 1.4)))
        eta = max(2.0, (total or 24) * avg_step * img_tot + 4.0)
    else:
        target = min(11.0, 1.0 + (1.0 - np.exp(-elapsed / 12.0)) * 10.0)
        est_total = max(5.0, (total or 24) * avg_step * img_tot + 6.0)
        eta = max(2.0, est_total - elapsed)

    cur = state['reportedPct']
    tgt_int = max(1, min(99, int(target)))
    if tgt_int > cur:
        nxt = cur + 1 if (tgt_int - cur) <= 4 else min(tgt_int, cur + 2)
        state['reportedPct'] = nxt
    state['progress'] = max(state['progress'], target)
    state['etaSec'] = round(eta, 1)
    return state['reportedPct'], state['etaSec']


# ---------- Kalite yönlendirmesi & 2K / 4K / 8K süper çözünürlük ----------
QUALITY_SUFFIX = {
    '1K': 'high quality, sharp focus, crisp natural details, realistic lighting',
    '2K': 'ultra detailed 2K clarity, razor sharp focus, intricate natural textures, realistic lighting, crisp edges',
    '4K': 'masterpiece 4K ultra-high resolution photography, hyper-detailed fine textures, optical sharpness, pristine lighting, zero blur',
    '8K': 'masterpiece 8K cinema-grade ultra resolution, extraordinary micro-details, lifelike skin and fabric texture, optical lens clarity, zero artifacts',
}
QUALITY_LONG_EDGE = {'1K': 0, '2K': 2560, '4K': 3840, '8K': 7680}


def sanitize_civitai_prompt(raw_prompt: str, raw_neg: str = '') -> tuple[str, str]:
    """Civitai/A1111'den kopyalanan tam metadata bloklarını (Negative prompt:, Steps:, [(hand):3], <lora:...>)
    Fooocus'un hata vermeden işleyeceği temiz olumlu ve olumsuz isteme ayırır."""
    p = str(raw_prompt or '').strip()
    n = str(raw_neg or '').strip()
    if not p:
        return p, n

    # "Steps: 20, CFG scale: ..." ile başlayan teknik metadata kuyruğunu kes
    m_meta = re.search(r'(?:^|\n)\s*Steps\s*:\s*\d+\b[\s\S]*$', p, re.IGNORECASE)
    if m_meta:
        p = p[:m_meta.start()].strip()

    # İstem kutusunun içine yapıştırılmış "Negative prompt: ..." bölümünü ayırıp olumsuz isteme aktar
    m_neg = re.search(r'(?:^|\n)\s*Negative\s+prompt\s*:\s*([\s\S]*)$', p, re.IGNORECASE)
    if m_neg:
        extra_neg = m_neg.group(1).strip()
        p = p[:m_neg.start()].strip()
        if extra_neg:
            n = f'{n}, {extra_neg}' if n else extra_neg

    def clean_tokens(txt: str) -> str:
        # <lora:...> etiketlerini kaldır (LoRA'lar arayüzden yönetiliyor)
        txt = re.sub(r'<[^>]+>', ' ', txt)
        # [(hand):3] veya [a:b:0.5] gibi A1111 zamanlama köşeli parantezlerini güvenli hâle getir
        txt = re.sub(r'\[\s*\(([^()\[\]]+)\)\s*:\s*[\d.]+\s*\]', r'(\1)', txt)
        txt = re.sub(r'\[\s*([^\[\]:]+?)\s*:\s*[\d.]+\s*\]', r'\1', txt)
        # Satır sonlarını virgüle çevir ki Fooocus her satırı ayrı çoklu istem dizisi sanmasın
        txt = re.sub(r'[\r\n]+', ', ', txt)
        txt = re.sub(r',\s*,+', ', ', txt)
        txt = re.sub(r'\s{2,}', ' ', txt)
        return txt.strip(' ,')

    p_clean = clean_tokens(p)
    n_clean = clean_tokens(n)
    return p_clean, n_clean


def enhance_prompt_for_quality(prompt: str, tier: str) -> str:
    p = (prompt or '').strip()
    if not p:
        return p
    suf = QUALITY_SUFFIX.get(tier, QUALITY_SUFFIX['1K'])
    # Kullanıcının zaten detaylı kalite etiketi varsa çift ekleme yapma
    if any(k in p.lower() for k in ['8k', '4k', 'masterpiece', 'ultra detailed', 'ultra-high']):
        return p
    return f'{p}, {suf}'


def upscale_to_tier(arr: np.ndarray, tier: str, status_prefix: str = 'Çözünürlük artırılıyor') -> np.ndarray:
    """RGB veya saydam RGBA görseli bellek güvenli parçalı ESRGAN ile 2K / 4K / 8K hedefine yükseltir."""
    target_long = QUALITY_LONG_EDGE.get(str(tier or '1K').upper(), 0)
    if target_long <= 0:
        return arr

    has_alpha = (arr.ndim == 3 and arr.shape[2] == 4)
    rgb = arr[:, :, :3].copy() if has_alpha else arr.copy()
    alpha = arr[:, :, 3].copy() if has_alpha else None

    h, w = rgb.shape[:2]
    cur_long = max(w, h)
    scale_total = target_long / max(1, cur_long)
    out_w = max(64, int(round(w * scale_total)))
    out_h = max(64, int(round(h * scale_total)))

    if cur_long >= target_long:
        return arr

    # Saydam RGBA katmanlarda ESRGAN kenar kararmasını önlemek için saydam pikselleri kenar rengiyle doldur
    if has_alpha and alpha is not None:
        trans_mask = (alpha < 10).astype(np.uint8) * 255
        if np.any(trans_mask > 0) and np.any(trans_mask == 0):
            rgb = cv2.cvtColor(
                cv2.inpaint(cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR), trans_mask, 3, cv2.INPAINT_TELEA),
                cv2.COLOR_BGR2RGB,
            )

    # 8 GB VRAM'de SDXL UNet/VAE ile ESRGAN çakışmasını (OOM / yarıda kesilme) önlemek için GPU belleğini boşalt
    try:
        model_management.unload_all_models()
        model_management.soft_empty_cache()
    except Exception:
        pass
    if torch.cuda.is_available():
        torch.cuda.empty_cache()

    # Fooocus ESRGAN modeli tek geçişte 4x büyütür:
    # 2K (2560) ve 4K (3840) için tek geçişte süper-örnekleme (supersampling) ile cam gibi keskin sonuç verir;
    # 8K (7680) için ikinci geçişten önce bellek taşmasını önlemek amacıyla hedef/4 ara boyutuna hazırlanır.
    passes = 2 if scale_total > 4.05 else 1

    cur = rgb
    for idx in range(passes):
        if stop_event.is_set():
            raise RuntimeError('İşlem durduruldu.')
        state['status'] = f'{status_prefix} ({tier} · geçiş {idx + 1}/{passes})…'
        state['stage'] = 'post'
        state['lastStepAt'] = time.perf_counter()
        if idx > 0:
            # İkinci 4x geçişi tam olarak target_long'a ulaşsın (20.000px RAM taşmasını engelle)
            mid_scale = (target_long / 4.0) / max(1, max(cur.shape[1], cur.shape[0]))
            if mid_scale < 0.98:
                mw = max(64, int(round(cur.shape[1] * mid_scale)))
                mh = max(64, int(round(cur.shape[0] * mid_scale)))
                cur = np.array(Image.fromarray(cur).resize((mw, mh), Image.Resampling.LANCZOS), dtype=np.uint8)
        if torch.cuda.is_available():
            torch.cuda.empty_cache()
        with torch.inference_mode():
            cur = perform_upscale(np.ascontiguousarray(cur))
        if max(cur.shape[1], cur.shape[0]) >= target_long:
            break

    pil_rgb = Image.fromarray(cur)
    if pil_rgb.size != (out_w, out_h):
        pil_rgb = pil_rgb.resize((out_w, out_h), Image.Resampling.LANCZOS)
    # Doğal optik keskinleştirme (aşırı yapay kenar oluşturmadan netlik verir)
    pil_rgb = pil_rgb.filter(ImageFilter.UnsharpMask(radius=0.8, percent=35, threshold=3))
    out_rgb = np.array(pil_rgb, dtype=np.uint8)

    if has_alpha and alpha is not None:
        pil_a = Image.fromarray(alpha).resize((out_w, out_h), Image.Resampling.LANCZOS)
        out_a = np.array(pil_a, dtype=np.uint8)
        return np.dstack([out_rgb, out_a])
    return out_rgb


# ---------- Görsel yardımcıları ----------
def b64_to_rgba(b64_str: str) -> np.ndarray:
    raw = base64.b64decode(b64_str)
    img = Image.open(io.BytesIO(raw)).convert('RGBA')
    return np.array(img)


def b64_to_rgb(b64_str: str) -> np.ndarray:
    raw = base64.b64decode(b64_str)
    img = Image.open(io.BytesIO(raw)).convert('RGB')
    return np.array(img)


def b64_to_mask(b64_str: str, target_hw: tuple[int, int]) -> np.ndarray:
    raw = base64.b64decode(b64_str)
    img = Image.open(io.BytesIO(raw)).convert('L')
    h, w = target_hw
    if img.size != (w, h):
        img = img.resize((w, h), Image.Resampling.BILINEAR)
    arr = np.array(img, dtype=np.uint8)
    return np.where(arr > 25, 255, 0).astype(np.uint8)


def arr_to_b64_png(arr: np.ndarray) -> str:
    img = Image.fromarray(arr)
    buf = io.BytesIO()
    img.save(buf, format='PNG')
    return base64.b64encode(buf.getvalue()).decode('ascii')


def file_or_arr_to_arr(item) -> np.ndarray:
    if isinstance(item, str) and os.path.isfile(item):
        img = Image.open(item).convert('RGB')
        arr = np.array(img)
        try:
            os.remove(item)
        except Exception:
            pass
        return arr
    if isinstance(item, np.ndarray):
        return item
    raise RuntimeError('Beklenmeyen çıktı biçimi.')


def fit_exact_dimensions(arr: np.ndarray, target_w: int, target_h: int) -> np.ndarray:
    """Görseli esnetmeden (orantılı merkez kırpma + Lanczos) tam istenen target_w x target_h piksele oturtur."""
    if target_w < 64 or target_h < 64:
        return arr
    h, w = arr.shape[:2]
    if w == target_w and h == target_h:
        return arr
    cur_r = w / max(1, h)
    tgt_r = target_w / max(1, target_h)
    # 64'ün katı SDXL yuvarlamasından kaynaklanan %1–3 oran farkını esnetmeden merkezden kırp (yanlarda boşluk kalmaz)
    if abs(cur_r - tgt_r) > 0.002:
        if cur_r > tgt_r:
            new_w = max(1, int(round(h * tgt_r)))
            x0 = (w - new_w) // 2
            arr = arr[:, x0:x0 + new_w]
        else:
            new_h = max(1, int(round(w / tgt_r)))
            y0 = (h - new_h) // 2
            arr = arr[y0:y0 + new_h, :]
    pil = Image.fromarray(arr).resize((target_w, target_h), Image.Resampling.LANCZOS)
    return np.array(pil, dtype=np.uint8)


def closest_sdxl_size(w: int, h: int) -> tuple[int, int]:
    if not w or not h:
        return 1024, 1024
    r = w / max(1, h)
    target_area = 1024 * 1024
    nw = max(512, min(1728, int(round((target_area * r) ** 0.5 / 64.0) * 64)))
    nh = max(512, min(1728, int(round((target_area / r) ** 0.5 / 64.0) * 64)))
    return nw, nh


def build_task(req: dict) -> worker.AsyncTask:
    task = worker.AsyncTask([])
    task.args = []
    task.yields = []
    task.results = []
    task.last_stop = False
    task.processing = False
    task.performance_loras = []

    task.generate_image_grid = False
    clean_p, clean_n = sanitize_civitai_prompt(
        str(req.get('prompt') or ''),
        str(req.get('negativePrompt') if req.get('negativePrompt') is not None else fconfig.default_prompt_negative),
    )
    task.prompt = clean_p
    task.negative_prompt = clean_n
    styles = req.get('styles')
    task.style_selections = [s for s in styles if s in CACHED_STYLES] if isinstance(styles, list) else []

    perf_val = str(req.get('performance') or 'Speed')
    try:
        task.performance_selection = Performance(perf_val)
    except Exception:
        task.performance_selection = Performance.SPEED
    task.steps = task.performance_selection.steps()
    task.original_steps = task.steps

    w, h = closest_sdxl_size(int(req.get('width') or 1024), int(req.get('height') or 1024))
    task.aspect_ratios_selection = f'{w}×{h}'
    task.image_number = max(1, min(100, int(req.get('imageNumber') or 1)))
    task.output_format = 'png'

    seed = req.get('seed')
    if seed is None or str(seed).strip() == '' or int(seed) < 0:
        task.seed = random.randint(0, 2**31 - 1)
    else:
        task.seed = int(seed)

    task.read_wildcards_in_order = False
    task.sharpness = float(req.get('sharpness') if req.get('sharpness') is not None else fconfig.default_sample_sharpness)
    task.cfg_scale = float(req.get('cfgScale') if req.get('cfgScale') is not None else fconfig.default_cfg_scale)

    ckpt = str(req.get('checkpoint') or '').strip()
    task.base_model_name = ckpt if ckpt in CACHED_CHECKPOINTS else VALID_DEFAULT_CKPT
    refiner = str(req.get('refiner') or 'None').strip()
    task.refiner_model_name = refiner if (refiner != 'None' and refiner in CACHED_CHECKPOINTS) else 'None'
    task.refiner_switch = float(req.get('refinerSwitch') if req.get('refinerSwitch') is not None else 0.75)

    avail_loras = set(CACHED_LORAS)
    req_loras = req.get('loras')
    task.loras = []
    if isinstance(req_loras, list):
        for item in req_loras:
            if isinstance(item, dict) and item.get('enabled', False):
                lname = str(item.get('name') or '')
                if lname and lname != 'None' and lname in avail_loras:
                    task.loras.append((lname, float(item.get('weight', 1.0))))

    task.input_image_checkbox = False
    task.current_tab = ''
    task.uov_method = flags.disabled
    task.uov_input_image = None
    task.outpaint_selections = []
    task.inpaint_input_image = None
    task.inpaint_additional_prompt = ''
    task.inpaint_mask_image_upload = None

    task.disable_preview = False
    task.disable_intermediate_results = True
    task.disable_seed_increment = False
    task.black_out_nsfw = False
    task.adm_scaler_positive = 1.5
    task.adm_scaler_negative = 0.8
    task.adm_scaler_end = 0.3
    task.adaptive_cfg = 7.0
    task.clip_skip = 1  # Juggernaut XL Ragnarok / SDXL resmî önerisi: Clip Skip 1 (en keskin yüz ve doku sadakati)
    task.sampler_name = getattr(fconfig, 'default_sampler', 'dpmpp_2m_sde_gpu')
    task.scheduler_name = getattr(fconfig, 'default_scheduler', 'karras')
    task.vae_name = flags.default_vae
    task.overwrite_step = int(req['overwriteStep']) if req.get('overwriteStep') else -1

    # DMD / DMD2 damıtmalı modeller yalnızca 4 veya 8 adım ve düşük CFG destekler!
    # Ek hız LoRA'sı (sdxl_lcm/lightning) üstüne binmesin diye performance_selection=SPEED tutulur, adım ve örnekleyici doğrudan ayarlanır.
    if 'dmd' in task.base_model_name.lower():
        req_perf = str(req.get('performance') or '').lower()
        dmd_steps = 4 if 'lightning' in req_perf else 8
        if req.get('overwriteStep'):
            dmd_steps = max(4, min(12, int(req['overwriteStep'])))
        task.performance_selection = Performance.SPEED
        task.sampler_name = 'lcm'
        task.scheduler_name = 'karras'
        task.cfg_scale = min(float(task.cfg_scale), 1.3)
        task.overwrite_step = dmd_steps
        task.steps = dmd_steps
        task.original_steps = dmd_steps
        task.clip_skip = 2
    task.overwrite_switch = -1
    task.overwrite_width = -1
    task.overwrite_height = -1
    task.overwrite_vary_strength = -1
    task.overwrite_upscale_strength = -1
    task.mixing_image_prompt_and_vary_upscale = False
    task.mixing_image_prompt_and_inpaint = False
    task.debugging_cn_preprocessor = False
    task.skipping_cn_preprocessor = False
    task.canny_low_threshold = 64
    task.canny_high_threshold = 128
    task.refiner_swap_method = flags.refiner_swap_method
    task.controlnet_softness = 0.25
    task.freeu_enabled = False
    task.freeu_b1 = 1.01
    task.freeu_b2 = 1.02
    task.freeu_s1 = 0.99
    task.freeu_s2 = 0.95
    task.debugging_inpaint_preprocessor = False
    task.inpaint_disable_initial_latent = False
    task.inpaint_engine = 'v2.6'
    task.inpaint_strength = float(req.get('inpaintStrength') if req.get('inpaintStrength') is not None else 1.0)
    task.inpaint_respective_field = 0.618
    task.inpaint_advanced_masking_checkbox = False
    task.invert_mask_checkbox = bool(req.get('invertMask', False))
    task.inpaint_erode_or_dilate = int(req.get('erodeDilate') or 0)
    task.save_final_enhanced_image_only = False
    task.save_metadata_to_images = False
    task.metadata_scheme = MetadataScheme.FOOOCUS
    task.cn_tasks = {x: [] for x in flags.ip_list}
    # Kompozisyon kılavuzu (Görselden İstem): yalnızca kaba biçim/derinlik (CPDS) ilk adımlarda yön verir,
    # sonrası istemle serbestçe çizilir; yüz, kıyafet ve doku kaynaktan alınmaz.
    if str(req.get('op') or 'generate') == 'generate' and req.get('compositionImage'):
        strength = max(0.1, min(1.0, float(req.get('compositionStrength') or 0.7)))
        guide = b64_to_rgb(req['compositionImage'])
        task.input_image_checkbox = True
        task.current_tab = 'ip'
        task.cn_tasks[flags.cn_cpds].append([guide, 0.25 + 0.35 * strength, strength])
    task.debugging_dino = False
    task.dino_erode_or_dilate = 0
    task.debugging_enhance_masks_checkbox = False
    task.enhance_input_image = None
    task.enhance_checkbox = False
    task.enhance_uov_method = flags.disabled
    task.enhance_uov_processing_order = flags.enhancement_uov_before
    task.enhance_uov_prompt_type = flags.enhancement_uov_prompt_type_original
    task.enhance_ctrls = []
    task.should_enhance = False
    task.images_to_enhance_count = 0
    task.enhance_stats = {}
    return task


def encode_preview_jpeg(arr: np.ndarray) -> bytes | None:
    try:
        img = Image.fromarray(arr)
        buf = io.BytesIO()
        img.save(buf, format='JPEG', quality=80)
        return buf.getvalue()
    except Exception:
        return None


def execute_async_task(
    task: worker.AsyncTask,
    reset_progress: bool = True,
    status_prefix: str = '',
    batch_index: int | None = None,
    batch_total: int | None = None,
) -> list[np.ndarray]:
    if reset_progress:
        stop_event.clear()
        now0 = time.perf_counter()
        state['startedAt'] = now0
        state['stageStartedAt'] = now0
        state['lastStepAt'] = now0
        state['progress'] = 1.0
        state['reportedPct'] = 1
        state['step'] = 0
        state['totalSteps'] = int(task.steps or 30)
        state['imageIndex'] = batch_index if batch_index is not None else 1
        state['imageTotal'] = batch_total if batch_total is not None else int(task.image_number or 1)
        state['stage'] = 'prep'
        state['status'] = status_prefix or 'Model ve LoRA’lar hazırlanıyor…'
        state['previewBytes'] = None
    elif batch_index is not None:
        now0 = time.perf_counter()
        state['stageStartedAt'] = now0
        state['lastStepAt'] = now0
        state['step'] = 0
        state['totalSteps'] = int(task.steps or 30)
        state['imageIndex'] = batch_index
        state['imageTotal'] = batch_total or state['imageTotal']
        state['stage'] = 'prep'
        state['status'] = status_prefix or f'Görsel {batch_index}/{state["imageTotal"]} hazırlanıyor…'
        state['previewBytes'] = None
    else:
        state['stage'] = 'post'
        state['lastStepAt'] = time.perf_counter()
        if status_prefix:
            state['status'] = status_prefix

    track_sampling = reset_progress or (batch_index is not None)
    state['task'] = task
    if torch.cuda.is_available():
        torch.cuda.empty_cache()

    worker.async_tasks.append(task)
    finished = False
    last_step_num = 0
    while not finished:
        if stop_event.is_set():
            task.last_stop = 'stop'
            try:
                model_management.interrupt_current_processing()
            except Exception:
                pass
        time.sleep(0.04)
        while len(task.yields) > 0:
            flag, product = task.yields.pop(0)
            if flag == 'preview':
                _, txt, prev_img = product
                txt_s = str(txt)
                low_s = txt_s.lower()
                now = time.perf_counter()
                if track_sampling and isinstance(prev_img, np.ndarray) and prev_img.ndim == 3:
                    jb = encode_preview_jpeg(prev_img)
                    if jb:
                        state['previewBytes'] = jb
                        state['previewRev'] += 1
                if track_sampling:
                    if batch_index is None:
                        m_img = IMG_RE.search(txt_s)
                        if m_img:
                            new_idx = int(m_img.group(1))
                            if new_idx != state['imageIndex']:
                                state['imageIndex'] = new_idx
                                state['imageTotal'] = int(m_img.group(2))
                                last_step_num = 0
                                state['step'] = 0
                    m_step = STEP_RE.search(txt_s)
                    if m_step:
                        st_cur = int(m_step.group(1))
                        st_tot = int(m_step.group(2))
                        if st_cur > last_step_num and state['step'] > 0:
                            dt = now - state['lastStepAt']
                            if 0.04 < dt < 30.0:
                                state['avgStepSec'] = state['avgStepSec'] * 0.65 + (dt / max(1, st_cur - last_step_num)) * 0.35
                        last_step_num = st_cur
                        state['step'] = st_cur
                        state['totalSteps'] = st_tot
                        state['stage'] = 'sampling'
                        state['lastStepAt'] = now
                    elif 'moving model' in low_s:
                        state['stage'] = 'gpu'
                        state['stageStartedAt'] = now
                    elif 'encoding' in low_s or 'processing prompt' in low_s:
                        state['stage'] = 'encode'
                        state['stageStartedAt'] = now
                    elif 'vae' in low_s or 'saving' in low_s:
                        state['stage'] = 'post'
                        state['lastStepAt'] = now
                    lbl = translate_status(txt_s)
                    if batch_total and batch_total > 1 and batch_index:
                        state['status'] = f'Görsel {batch_index}/{batch_total} · {lbl}'
                    else:
                        state['status'] = lbl
            elif flag == 'finish':
                finished = True
                break
        if stop_event.is_set() and not task.processing and len(worker.async_tasks) == 0:
            finished = True
            break

    state['task'] = None
    if track_sampling:
        state['previewBytes'] = None
    if stop_event.is_set() or task.last_stop == 'stop':
        for r in task.results:
            if isinstance(r, str) and os.path.isfile(r):
                try:
                    os.remove(r)
                except Exception:
                    pass
        raise RuntimeError('İşlem durduruldu.')
    if not task.results:
        if task.last_stop == 'skip':
            return []
        raise RuntimeError('Yerel motor görsel üretemedi.')
    return [file_or_arr_to_arr(r) for r in task.results]


def inpaint_clean_background(rgb: np.ndarray, mask_2d: np.ndarray, base_req: dict, reset_progress: bool = False,
                             dilated: np.ndarray | None = None, pre_rgb: np.ndarray | None = None,
                             status_prefix: str = 'Temiz arka plan oluşturuluyor…') -> np.ndarray:
    """Maskeli objeyi sahneden tamamen temizleyip arkasındaki boş arka planı gerçek CFG destekli inpaint ile doldurur."""
    h, w = rgb.shape[:2]
    if dilated is None:
        k = max(31, int(min(h, w) * 0.045)) | 1
        kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k, k))
        dilated = cv2.dilate((mask_2d > 40).astype(np.uint8) * 255, kernel)
    mask_rgb = np.stack([dilated, dilated, dilated], axis=2)

    # Kenar ve gölge sızmasını engellemek için maskeli alanı ön-doldur (koyu kıyafet izi kalmaz)
    if pre_rgb is None:
        pre_bgr = cv2.inpaint(cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR), dilated, 9, cv2.INPAINT_TELEA)
        pre_rgb = cv2.cvtColor(pre_bgr, cv2.COLOR_BGR2RGB)

    bg_req = dict(base_req)
    bg_req['prompt'] = 'completely empty clean background scene, vacant space, seamless natural continuation of architecture, ground and environment, matching lighting and depth of field, photorealistic, razor sharp'
    bg_req['negativePrompt'] = 'person, woman, man, human, body, legs, silhouette, ghost, shadow, foreground subject, statue, mannequin, blurry, smudge, artifacts, text, watermark'
    bg_req['imageNumber'] = 1
    bg_req['loras'] = []  # Temiz arka plan doldurmada ekstra LoRA yükü olmasın
    # Lightning/Extreme Speed CFG=1.0 kullandığı için olumsuz istemi yok sayar; gerçek CFG=5.0 + 14 adım Speed çok daha temiz arka plan verir
    bg_req['performance'] = 'Speed'
    bg_req['cfgScale'] = 5.0
    task = build_task(bg_req)
    task.overwrite_step = 14
    task.steps = 14
    task.original_steps = 14
    task.input_image_checkbox = True
    task.current_tab = 'inpaint'
    task.inpaint_input_image = {'image': pre_rgb, 'mask': mask_rgb}
    task.inpaint_engine = 'v2.6'
    task.inpaint_disable_initial_latent = True
    task.inpaint_strength = 1.0
    task.inpaint_respective_field = 1.0
    bg_arrs = execute_async_task(task, reset_progress=reset_progress, status_prefix=status_prefix)
    return bg_arrs[0]


# Önbellekli rembg oturumu (CPU üzerinde çalışır, 8GB GPU VRAM'inden SDXL modelini atmaz!)
_REMBG_SESSION = None


sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import layering  # noqa: E402  (katmanlı üretim: temiz arka plan + gölge + özne katmanları)


def build_layer_set(arr: np.ndarray, req: dict, idx: int, total: int):
    """Üretilen sahneyi bağımsız katmanlara ayırır. Özne bulunamazsa None döner."""
    lbl = f' ({idx + 1}/{total})' if total > 1 else ''
    state['status'] = f'Özneler ayrılıyor{lbl}…'
    is_dmd = 'dmd' in str(req.get('checkpoint') or '').lower()
    state['etaSec'] = float((8 + (12 if is_dmd else 20)) * (total - idx))
    m, _ = compute_mask(arr, 'subject')
    if m is None:
        return None
    cov = float(np.mean(m > 127))
    if not (0.02 < cov < 0.9):
        return None
    comps = layering.split_components(m)
    if not comps:
        return None
    union = layering.union_mask(comps, arr.shape)
    pm = layering.plate_mask(union)
    pre = layering.prefill(arr, pm)
    plate = inpaint_clean_background(arr, union, req, reset_progress=False, dilated=pm, pre_rgb=pre,
                                     status_prefix=f'Özne arkası temizleniyor{lbl}…')
    background, shadow, subjects = layering.compose_layers(arr, plate, comps, pm)
    return {'background': background, 'shadow': shadow, 'subjects': subjects}


def get_isnet_session():
    global _REMBG_SESSION
    if _REMBG_SESSION is None:
        from rembg import new_session
        _REMBG_SESSION = new_session('isnet-general-use', providers=['CPUExecutionProvider'])
    return _REMBG_SESSION


def compute_mask(rgb: np.ndarray, mode: str, object_prompt: str = '', sam_model: str = 'vit_b',
                 box_threshold: float = 0.3, text_threshold: float = 0.25, erode_dilate: int = 0):
    if mode == 'object' and object_prompt.strip():
        sm = sam_model if sam_model in CACHED_SAM else CACHED_SAM[0]
        opts = SAMOptions(
            dino_prompt=object_prompt.strip(),
            dino_box_threshold=box_threshold,
            dino_text_threshold=text_threshold,
            dino_erode_or_dilate=erode_dilate,
            max_detections=0,
            model_type=sm,
        )
        mask_img, dino_cnt, sam_cnt, _ = generate_mask_from_image(rgb, mask_model='sam', sam_options=opts)
        if mask_img is None or dino_cnt == 0:
            return None, 0
        mask_2d = mask_img[:, :, 0] if mask_img.ndim == 3 else mask_img
        return (mask_2d > 127).astype(np.uint8) * 255, int(sam_cnt or dino_cnt)
    else:
        from rembg import remove
        mask_img = remove(rgb, session=get_isnet_session(), only_mask=True)
        if mask_img is None:
            return None, 0
        mask_2d = mask_img[:, :, 0] if mask_img.ndim == 3 else mask_img
        if erode_dilate != 0:
            k = abs(int(erode_dilate))
            kernel = np.ones((k * 2 + 1, k * 2 + 1), np.uint8)
            mask_2d = cv2.dilate(mask_2d, kernel) if erode_dilate > 0 else cv2.erode(mask_2d, kernel)
        return mask_2d.astype(np.uint8), 1


def extract_rgba_with_mask(rgba: np.ndarray, mask_2d: np.ndarray) -> np.ndarray:
    if rgba.shape[2] == 3:
        rgba = np.dstack([rgba, np.full(rgba.shape[:2], 255, dtype=np.uint8)])
    else:
        rgba = rgba.copy()
    alpha = (rgba[:, :, 3].astype(np.float32) * (mask_2d.astype(np.float32) / 255.0)).clip(0, 255).astype(np.uint8)
    rgba[:, :, 3] = alpha
    return rgba


# ---------- FastAPI uygulaması ----------
app = FastAPI()


@app.get('/health')
def health():
    pct, eta = compute_smooth_progress()
    vfree, vtot = get_vram_info()
    return {
        'ready': state['ready'],
        'busy': state['busy'],
        'progress': pct,
        'step': state['step'],
        'totalSteps': state['totalSteps'],
        'imageIndex': state['imageIndex'],
        'imageTotal': state['imageTotal'],
        'etaSec': eta,
        'status': state['status'],
        'previewRev': state['previewRev'] if state['previewBytes'] else 0,
        'completedCount': state['completedCount'],
        'workspaceId': state['workspaceId'],
        'gpu': GPU_NAME,
        'vramFreeGb': vfree,
        'vramTotalGb': vtot,
        'cuda': torch.cuda.is_available(),
        'checkpoints': CACHED_CHECKPOINTS,
        'loras': CACHED_LORAS,
        'loraProfiles': LORA_PROFILES,
        'embeddings': CACHED_EMBEDDINGS,
        'styles': CACHED_STYLES,
        'samModels': CACHED_SAM,
        'performances': CACHED_PERFORMANCES,
        'aspectRatios': CACHED_ASPECTS,
        'defaults': {
            'checkpoint': VALID_DEFAULT_CKPT,
            'loras': build_recommended_loras(CACHED_LORAS),
            'savedFooocusLoras': build_recommended_loras(CACHED_LORAS),
            'prompt': '',
            'negativePrompt': build_default_negative(CACHED_EMBEDDINGS),
            'cfgScale': 4.5,
            'sharpness': 2.0,
            'performance': 'Speed',
            'styles': DEFAULT_STYLES,
        },
    }


@app.get('/preview')
def get_preview():
    data = state.get('previewBytes')
    if not data:
        return Response(status_code=204)
    return Response(content=data, media_type='image/jpeg', headers={'Cache-Control': 'no-store'})


@app.get('/completed/{index}')
def get_completed_preview(index: int):
    items = state.get('completedImages') or []
    if index < 0 or index >= len(items) or not items[index]:
        return Response(status_code=204)
    return Response(content=items[index], media_type='image/jpeg', headers={'Cache-Control': 'no-store'})


@app.post('/refresh')
def refresh_files():
    global CACHED_CHECKPOINTS, ALL_LORAS, CACHED_LORAS, CACHED_EMBEDDINGS, CACHED_SAM, CACHED_PERFORMANCES
    fconfig.update_files()
    CACHED_CHECKPOINTS = list(fconfig.model_filenames)
    ALL_LORAS = list(fconfig.lora_filenames)
    CACHED_LORAS = [x for x in ALL_LORAS if x not in INTERNAL_SPEED_LORAS]
    CACHED_EMBEDDINGS = get_embeddings()
    CACHED_SAM = get_sam_models()
    CACHED_PERFORMANCES = get_available_performances()
    return {'ok': True, 'checkpoints': CACHED_CHECKPOINTS, 'loras': CACHED_LORAS, 'embeddings': CACHED_EMBEDDINGS}


@app.post('/stop')
def stop_current():
    stop_event.set()
    worker.async_tasks.clear()
    t = state.get('task')
    if t is not None:
        t.last_stop = 'stop'
    try:
        model_management.interrupt_current_processing()
    except Exception:
        pass
    state['status'] = 'Durduruldu'
    return {'ok': True}


@app.post('/skip')
def skip_current():
    t = state.get('task')
    if t is not None:
        t.last_stop = 'skip'
    try:
        model_management.interrupt_current_processing()
    except Exception:
        pass
    return {'ok': True}


@app.post('/mask')
def api_mask(req: dict):
    if not req.get('image'):
        raise HTTPException(status_code=400, detail='Görsel verisi eksik.')
    with lock:
        state['busy'] = True
        state['startedAt'] = time.perf_counter()
        state['stageStartedAt'] = state['startedAt']
        state['lastStepAt'] = state['startedAt']
        state['reportedPct'] = 5
        state['progress'] = 5.0
        state['step'] = 0
        state['totalSteps'] = 0
        state['stage'] = 'prep'
        state['status'] = 'Otomatik maske çıkarılıyor…'
        try:
            rgb = b64_to_rgb(req['image'])
            mode = str(req.get('mode') or 'subject')
            obj_prompt = str(req.get('objectPrompt') or '')
            sam_model = str(req.get('samModel') or 'vit_b')
            box_th = float(req.get('boxThreshold') or 0.3)
            txt_th = float(req.get('textThreshold') or 0.25)
            erode = int(req.get('erodeDilate') or 0)
            mask_2d, count = compute_mask(rgb, mode, obj_prompt, sam_model, box_th, txt_th, erode)
            if mask_2d is None or not np.any(mask_2d > 20):
                raise RuntimeError('Hedef nesne otomatik bulunamadı. Maske Fırçası (M) ile elle boyayabilirsiniz.')
            return {
                'mask': arr_to_b64_png(mask_2d),
                'detections': count,
                'width': int(mask_2d.shape[1]),
                'height': int(mask_2d.shape[0]),
            }
        except Exception as e:
            traceback.print_exc()
            return JSONResponse(status_code=400, content={'error': str(e)})
        finally:
            state['busy'] = False
            state['reportedPct'] = 0
            state['progress'] = 0.0
            state['step'] = 0
            state['totalSteps'] = 0
            state['status'] = 'Hazır'


@app.post('/run')
def api_run(req: dict):
    op = str(req.get('op') or 'generate')
    with lock:
        stop_event.clear()
        now0 = time.perf_counter()
        state['busy'] = True
        state['workspaceId'] = req.get('workspaceId')
        state['startedAt'] = now0
        state['stageStartedAt'] = now0
        state['lastStepAt'] = now0
        state['reportedPct'] = 1
        state['progress'] = 1.0
        state['step'] = 0
        state['totalSteps'] = 0
        state['stage'] = 'prep'
        state['status'] = 'Başlatılıyor…'
        state['completedImages'] = []
        state['completedCount'] = 0
        try:
            images_out = []
            cutouts_out = []
            layer_sets_out = []
            mask_out = None
            text_out = ''
            quality_tier = str(req.get('qualityTier') or '1K').upper()

            if op == 'removeBg':
                if not req.get('image'):
                    raise RuntimeError('Görsel verisi eksik.')
                state['status'] = 'Arka plan kaldırılıyor…'
                rgba = b64_to_rgba(req['image'])
                rgb = rgba[:, :, :3]
                mask_2d, _ = compute_mask(rgb, 'subject')
                if mask_2d is None:
                    raise RuntimeError('Ana nesne tespit edilemedi.')
                cut = extract_rgba_with_mask(rgba, mask_2d)
                images_out = [{'mime': 'image/png', 'data': arr_to_b64_png(cut)}]
                mask_out = arr_to_b64_png(mask_2d)

            elif op == 'segment':
                if not req.get('image'):
                    raise RuntimeError('Görsel verisi eksik.')
                obj_prompt = str(req.get('objectPrompt') or req.get('prompt') or '').strip()
                if not obj_prompt:
                    raise RuntimeError('Ayırmak istediğiniz nesnenin adını yazın (örn. "person", "dog", "jacket").')
                state['status'] = f'Nesne aranıyor: {obj_prompt}…'
                rgba = b64_to_rgba(req['image'])
                rgb = rgba[:, :, :3]
                sam_model = str(req.get('samModel') or 'vit_b')
                mask_2d, count = compute_mask(rgb, 'object', obj_prompt, sam_model)
                if mask_2d is None or count == 0 or not np.any(mask_2d > 20):
                    raise RuntimeError(f'"{obj_prompt}" otomatik bulunamadı. Maske Fırçası (M) ile elle boyayıp ayırabilirsiniz.')
                cut = extract_rgba_with_mask(rgba, mask_2d)
                images_out = [{'mime': 'image/png', 'data': arr_to_b64_png(cut)}]
                mask_out = arr_to_b64_png(mask_2d)
                text_out = f'{count} bölge tespit edildi'

            elif op == 'removeObject':
                # Bir objeyi veya maskeli alanı kaldır ve arkasındaki boşluğu temiz arka planla doldur!
                if not req.get('image') or not req.get('mask'):
                    raise RuntimeError('Objeyi kaldırmak için sahne görseli ve obje maskesi gerekli.')
                rgb = b64_to_rgb(req['image'])
                mask_2d = b64_to_mask(req['mask'], rgb.shape[:2])
                if not np.any(mask_2d > 20):
                    raise RuntimeError('Kaldırılacak obje maskesi boş.')
                clean_bg = inpaint_clean_background(rgb, mask_2d, req, reset_progress=True)
                images_out = [{'mime': 'image/png', 'data': arr_to_b64_png(clean_bg)}]

            elif op == 'regenObject':
                # Seçili obje veya maskeli bölgeyi sahne ışığıyla uyumlu yeni istemle yeniden üret (kıyafet / karakter değiştirme)
                if not req.get('image') or not req.get('mask'):
                    raise RuntimeError('Yeniden üretmek için görsel ve obje maskesi gerekli.')
                rgb = b64_to_rgb(req['image'])
                mask_2d = b64_to_mask(req['mask'], rgb.shape[:2])
                if not np.any(mask_2d > 20):
                    raise RuntimeError('Seçili obje maskesi boş.')
                regen_mode = str(req.get('regenMode') or 'clothes')  # 'clothes' | 'replace'
                k_sz = 19 if regen_mode == 'replace' else 13
                kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k_sz, k_sz))
                dilated = cv2.dilate(mask_2d, kernel)
                mask_rgb = np.stack([dilated, dilated, dilated], axis=2)

                r_req = dict(req)
                regen_suffix = (
                    'same person, same pose and body shape, natural fabric folds and texture, matching scene lighting and perspective, seamless'
                    if regen_mode == 'clothes'
                    else 'naturally placed in the scene, consistent scale, matching lighting, shadows and perspective, seamless'
                )
                r_req['prompt'] = enhance_prompt_for_quality(f"{str(req.get('prompt') or '').strip()}, {regen_suffix}", quality_tier)
                r_req['imageNumber'] = 1
                # inpaint_v26 gerçek CFG ile çok daha keskin ve isteme sadık çalışır; CFG=1.0 modları 16 adımlı Speed'e yükseltilir
                perf_in = str(r_req.get('performance') or 'Speed')
                # DMD damıtmalı modeller kendi 4–8 adım / düşük CFG ayarını build_task'ta alır; 16 adıma zorlanmaz
                is_dmd = 'dmd' in str(r_req.get('checkpoint') or '').lower()
                fast_inpaint = perf_in in ('Lightning', 'Extreme Speed') and not is_dmd
                if fast_inpaint:
                    r_req['performance'] = 'Speed'
                    r_req['cfgScale'] = max(4.5, float(r_req.get('cfgScale') or 5.0))
                task = build_task(r_req)
                if fast_inpaint:
                    task.overwrite_step = 16
                    task.steps = 16
                    task.original_steps = 16
                # Kullanıcı "Yeniden üret" penceresinde adım sayısını elle seçtiyse onu kullan
                try:
                    user_steps = int(req.get('regenSteps') or 0)
                except (TypeError, ValueError):
                    user_steps = 0
                if user_steps > 0:
                    user_steps = max(4, min(60, user_steps))
                    task.overwrite_step = user_steps
                    task.steps = user_steps
                    task.original_steps = user_steps
                task.input_image_checkbox = True
                task.current_tab = 'inpaint'
                task.inpaint_input_image = {'image': rgb, 'mask': mask_rgb}
                task.inpaint_engine = 'v2.6'
                if regen_mode == 'clothes':
                    # Kıyafet / Detay: alttaki duruş, biçim ve kıvrımlar başlangıç gizilinde korunur, yalnızca yüzey değişir
                    task.inpaint_disable_initial_latent = False
                    task.inpaint_strength = 0.9
                    task.inpaint_respective_field = 0.5
                else:
                    # Karakter / Obje: ilk gizil kapatılır, bölge tamamen yeniden çizilir (koyu → açık renk geçişleri de net olur)
                    task.inpaint_disable_initial_latent = True
                    task.inpaint_strength = 1.0
                    task.inpaint_respective_field = 0.75
                arrs = execute_async_task(task)
                res_rgb = arrs[0]
                if res_rgb.shape[:2] != rgb.shape[:2]:
                    res_rgb = cv2.resize(res_rgb, (rgb.shape[1], rgb.shape[0]), interpolation=cv2.INTER_LANCZOS4)

                # Maskenin dışı piksel piksel orijinal kalsın; çıktı belgeyle aynı boyutta (yükseltme yok)
                feather = max(3, k_sz // 2)
                alpha = cv2.GaussianBlur(dilated, (0, 0), feather).astype(np.float32) / 255.0
                alpha = np.maximum(alpha, (mask_2d > 127).astype(np.float32))[..., None]
                res_rgb = np.clip(rgb.astype(np.float32) * (1.0 - alpha) + res_rgb.astype(np.float32) * alpha, 0, 255).astype(np.uint8)

                # Saydam yama katmanı: yalnızca değişen bölge, konumu birebir
                cut_rgba = None
                if bool(req.get('extractCutout', True)):
                    cut_rgba = np.dstack([res_rgb, np.clip(alpha[..., 0] * 255.0, 0, 255).astype(np.uint8)])

                images_out = [{'mime': 'image/png', 'data': arr_to_b64_png(res_rgb)}]
                if cut_rgba is not None:
                    cutouts_out = [{'mime': 'image/png', 'data': arr_to_b64_png(cut_rgba)}]

            elif op == 'decompose':
                if not req.get('image'):
                    raise RuntimeError('Görsel verisi eksik.')
                rgba = b64_to_rgba(req['image'])
                rgb = rgba[:, :, :3]
                h, w = rgb.shape[:2]
                prompt_raw = str(req.get('prompt') or '').strip()
                sam_model = str(req.get('samModel') or 'vit_b')
                obj_masks = []
                if prompt_raw:
                    parts = [p.strip() for p in prompt_raw.split(',') if p.strip()]
                    for p in parts:
                        state['status'] = f'Katman ayrılıyor: {p}…'
                        m, c = compute_mask(rgb, 'object', p, sam_model)
                        if m is not None and c > 0 and np.any(m > 20):
                            obj_masks.append(m)
                if not obj_masks:
                    state['status'] = 'Ana özne ayrılıyor…'
                    m, _ = compute_mask(rgb, 'subject')
                    if m is not None and np.any(m > 20):
                        obj_masks.append(m)
                if not obj_masks:
                    raise RuntimeError('Katmanlara ayrılacak nesne tespit edilemedi.')

                combined = np.zeros((h, w), dtype=np.uint8)
                for m in obj_masks:
                    combined = np.maximum(combined, m)
                clean_bg = inpaint_clean_background(rgb, combined, req, reset_progress=True)
                images_out.append({'mime': 'image/png', 'data': arr_to_b64_png(clean_bg)})
                for m in obj_masks:
                    cut = extract_rgba_with_mask(rgba, m)
                    images_out.append({'mime': 'image/png', 'data': arr_to_b64_png(cut)})

            elif op == 'generate':
                bg_mode = str(req.get('backgroundMode') or 'white')
                auto_layer = bool(req.get('autoLayer', True))
                img_count = max(1, min(100, int(req.get('imageNumber') or 1)))
                req_w = int(req.get('width') or 0)
                req_h = int(req.get('height') or 0)
                # İstenen çözünürlük (örn. 1920x1080 veya özel ölçü) geçerliyse tam piksel eşleştirme uygula (kenarda 2-3px beyaz boşluk kalmasın)
                exact_match = req_w >= 256 and req_h >= 256
                raw_seed = req.get('seed')
                use_random = (raw_seed is None or str(raw_seed).strip() == '' or int(raw_seed) < 0)
                base_seed = random.randint(1, 2**31 - 1) if use_random else int(raw_seed)
                used_seeds = set()

                gen_req = dict(req)
                raw_p = str(gen_req.get('prompt') or '').strip()
                if bg_mode == 'transparent':
                    if 'background' not in raw_p.lower():
                        raw_p = f'{raw_p}, isolated single subject on clean solid white background, centered, full view, studio lighting'
                    neg_p = str(gen_req.get('negativePrompt') or '')
                    gen_req['negativePrompt'] = f'busy background, cluttered scene, landscape background, cropped, {neg_p}'
                # Her zaman en yüksek optik kalite yönlendirmesini uygula
                gen_req['prompt'] = enhance_prompt_for_quality(raw_p, '2K')

                # Her görseli benzersiz tohumla (seed) sırayla üret; biten her görseli ANINDA canlı önizleme galerisine yayınla!
                raw_arrs: list[np.ndarray] = []
                for idx in range(img_count):
                    if stop_event.is_set():
                        raise RuntimeError('İşlem durduruldu.')
                    if use_random:
                        s_i = random.randint(1, 2**31 - 1)
                        while s_i in used_seeds:
                            s_i = random.randint(1, 2**31 - 1)
                    else:
                        s_i = (base_seed + idx * 10007) % (2**31 - 1)
                    used_seeds.add(s_i)

                    item_req = dict(gen_req)
                    item_req['imageNumber'] = 1
                    item_req['seed'] = s_i
                    task = build_task(item_req)
                    got = execute_async_task(
                        task,
                        reset_progress=(idx == 0),
                        status_prefix=f'Görsel {idx + 1}/{img_count} hazırlanıyor…' if img_count > 1 else 'Model ve LoRA’lar hazırlanıyor…',
                        batch_index=idx + 1,
                        batch_total=img_count,
                    )
                    if got:
                        arr = got[0]
                        raw_arrs.append(arr)
                        jb = encode_preview_jpeg(arr)
                        state['completedImages'].append(jb)
                        state['completedCount'] = len(state['completedImages'])

                if not raw_arrs:
                    raise RuntimeError('Yerel motor görsel üretemedi.')

                # 2K / 4K / 8K seçiliyse SDXL'i GPU'dan indirip temiz bellekle yükseltme yap
                state['stage'] = 'post'
                state['lastStepAt'] = time.perf_counter()
                if bg_mode == 'transparent':
                    for idx, arr in enumerate(raw_arrs):
                        state['status'] = f'Saydam obje ayrılıyor ({idx + 1}/{len(raw_arrs)})…' if len(raw_arrs) > 1 else 'Saydam arka plan ayrılıyor…'
                        m, _ = compute_mask(arr, 'subject')
                        cut = extract_rgba_with_mask(arr, m) if (m is not None and np.any(m > 25)) else arr
                        if quality_tier in ('2K', '4K', '8K'):
                            cut = upscale_to_tier(cut, quality_tier, f'Saydam obje yükseltiliyor ({idx + 1}/{len(raw_arrs)})')
                        elif exact_match and (cut.shape[1] != req_w or cut.shape[0] != req_h):
                            cut = fit_exact_dimensions(cut, req_w, req_h)
                        images_out.append({'mime': 'image/png', 'data': arr_to_b64_png(cut)})
                else:
                    layer_sets_out.clear()
                    for idx, arr in enumerate(raw_arrs):
                        cut = None
                        lset = None
                        if auto_layer:
                            try:
                                lset = build_layer_set(arr, req, idx, len(raw_arrs))
                            except Exception as le:
                                print(f'[Photo AI] Katmanlı ayrıştırma atlandı: {le}', flush=True)
                                lset = None
                        if auto_layer and lset is None:
                            state['status'] = f'Işık ve renk ayarı için özne katmanı ayrılıyor ({idx + 1}/{len(raw_arrs)})…'
                            m, _ = compute_mask(arr, 'subject')
                            cov = float(np.mean(m > 127)) if m is not None else 0.0
                            if m is not None and 0.03 < cov < 0.88:
                                cut = extract_rgba_with_mask(arr, m)
                        final_img = arr
                        if quality_tier in ('2K', '4K', '8K'):
                            lbl = f'Görsel yükseltiliyor ({idx + 1}/{len(raw_arrs)})' if len(raw_arrs) > 1 else 'Çözünürlük yükseltiliyor'
                            final_img = upscale_to_tier(final_img, quality_tier, lbl)
                        elif exact_match and (final_img.shape[1] != req_w or final_img.shape[0] != req_h):
                            final_img = fit_exact_dimensions(final_img, req_w, req_h)
                        if cut is not None and (cut.shape[1] != final_img.shape[1] or cut.shape[0] != final_img.shape[0]):
                            cut = fit_exact_dimensions(cut, final_img.shape[1], final_img.shape[0])
                        images_out.append({'mime': 'image/png', 'data': arr_to_b64_png(final_img)})
                        cutouts_out.append({'mime': 'image/png', 'data': arr_to_b64_png(cut)} if cut is not None else None)
                        if lset is not None:
                            tw, th = final_img.shape[1], final_img.shape[0]

                            def _fit(a):
                                return a if (a.shape[1] == tw and a.shape[0] == th) else fit_exact_dimensions(a, tw, th)
                            ls = [{'role': 'background', 'mime': 'image/png', 'data': arr_to_b64_png(_fit(lset['background']))}]
                            if lset['shadow'] is not None:
                                ls.append({'role': 'shadow', 'mime': 'image/png', 'data': arr_to_b64_png(_fit(lset['shadow']))})
                            for s_rgba in lset['subjects']:
                                ls.append({'role': 'subject', 'mime': 'image/png', 'data': arr_to_b64_png(_fit(s_rgba))})
                            layer_sets_out.append(ls)
                        else:
                            layer_sets_out.append(None)

            elif op == 'expand':
                if not req.get('image') or not req.get('mask'):
                    raise RuntimeError('Genişletme için görsel ve maske gerekli.')
                rgb = b64_to_rgb(req['image'])
                mask_2d = b64_to_mask(req['mask'], rgb.shape[:2])
                mask_rgb = np.stack([mask_2d, mask_2d, mask_2d], axis=2)
                task = build_task(req)
                if not task.prompt.strip():
                    task.prompt = 'seamless natural continuation of the scene, matching lighting, perspective and texture, high detail'
                task.input_image_checkbox = True
                task.current_tab = 'inpaint'
                task.inpaint_input_image = {'image': rgb, 'mask': mask_rgb}
                task.inpaint_engine = 'v2.6'
                task.inpaint_strength = 1.0
                task.inpaint_respective_field = 1.0
                task.inpaint_disable_initial_latent = False
                task.image_number = 1
                arrs = execute_async_task(task)
                images_out = [{'mime': 'image/png', 'data': arr_to_b64_png(a)} for a in arrs]

            elif op == 'edit':
                if not req.get('image'):
                    raise RuntimeError('Düzenlenecek görsel eksik.')
                rgb = b64_to_rgb(req['image'])
                e_req = dict(req)
                e_req['prompt'] = enhance_prompt_for_quality(str(req.get('prompt') or ''), quality_tier)
                task = build_task(e_req)
                task.input_image_checkbox = True
                if req.get('mask'):
                    mask_2d = b64_to_mask(req['mask'], rgb.shape[:2])
                    if not np.any(mask_2d > 20):
                        raise RuntimeError('Maske boş. Maske Fırçası (M) ile düzenlemek istediğiniz alanı boyayın.')
                    mask_rgb = np.stack([mask_2d, mask_2d, mask_2d], axis=2)
                    task.current_tab = 'inpaint'
                    task.inpaint_input_image = {'image': rgb, 'mask': mask_rgb}
                    mode = str(req.get('inpaintMode') or 'default')
                    if mode == 'detail':
                        task.inpaint_engine = 'None'
                        task.inpaint_respective_field = 0.0
                        task.inpaint_strength = float(req.get('inpaintStrength') or 0.5)
                        task.inpaint_disable_initial_latent = False
                    elif mode == 'modify':
                        task.inpaint_engine = 'v2.6'
                        task.inpaint_respective_field = 0.0
                        task.inpaint_strength = 1.0
                        task.inpaint_disable_initial_latent = True
                    else:
                        task.inpaint_engine = 'v2.6'
                        task.inpaint_respective_field = 0.618
                        task.inpaint_strength = float(req.get('inpaintStrength') if req.get('inpaintStrength') is not None else 1.0)
                        task.inpaint_disable_initial_latent = False
                else:
                    strength = float(req.get('inpaintStrength') if req.get('inpaintStrength') is not None else 0.75)
                    task.current_tab = 'uov'
                    task.uov_input_image = rgb
                    task.uov_method = flags.subtle_variation if strength < 0.6 else flags.strong_variation
                    task.overwrite_vary_strength = max(0.15, min(0.95, strength))
                arrs = execute_async_task(task)
                images_out = [{'mime': 'image/png', 'data': arr_to_b64_png(a)} for a in arrs]

            elif op == 'upscale':
                if not req.get('image'):
                    raise RuntimeError('Görsel verisi eksik.')
                rgba = b64_to_rgba(req['image'])
                tier = str(req.get('qualityTier') or req.get('imageSize') or '4K').upper()
                if tier in ('2K', '4K', '8K'):
                    # Saydam katmanlar dâhil doğrudan yüksek kaliteli 2K / 4K / 8K nöral yükseltme
                    state['stage'] = 'post'
                    state['reportedPct'] = 15
                    state['progress'] = 15.0
                    up = upscale_to_tier(rgba if np.any(rgba[:, :, 3] < 250) else rgba[:, :, :3], tier)
                    images_out = [{'mime': 'image/png', 'data': arr_to_b64_png(up)}]
                else:
                    rgb = rgba[:, :, :3]
                    task = build_task(req)
                    task.input_image_checkbox = True
                    task.current_tab = 'uov'
                    task.uov_input_image = rgb
                    umode = str(req.get('upscaleMode') or flags.upscale_fast)
                    if umode not in [flags.upscale_fast, flags.upscale_15, flags.upscale_2]:
                        umode = flags.upscale_fast
                    task.uov_method = umode
                    task.image_number = 1
                    arrs = execute_async_task(task)
                    images_out = [{'mime': 'image/png', 'data': arr_to_b64_png(a)} for a in arrs]

            else:
                raise RuntimeError(f'Desteklenmeyen işlem: {op}')

            return {
                'images': images_out,
                'cutouts': cutouts_out,
                'layerSets': layer_sets_out if any(x is not None for x in layer_sets_out) else [],
                'mask': mask_out,
                'text': text_out,
                'chroma': False,
                'model': req.get('checkpoint') or VALID_DEFAULT_CKPT,
            }
        except Exception as e:
            if 'durduruldu' not in str(e).lower():
                traceback.print_exc()
            return JSONResponse(status_code=400, content={'error': str(e)})
        finally:
            state['busy'] = False
            state['reportedPct'] = 0
            state['progress'] = 0.0
            state['step'] = 0
            state['totalSteps'] = 0
            state['etaSec'] = 0.0
            state['status'] = 'Hazır'
            state['stage'] = 'idle'
            state['task'] = None
            state['workspaceId'] = None
            state['completedImages'] = []
            state['completedCount'] = 0


if __name__ == '__main__':
    uvicorn.run(app, host='127.0.0.1', port=cli_args.port, log_level='warning')
