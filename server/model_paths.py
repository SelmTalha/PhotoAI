# -*- coding: utf-8 -*-
"""Photo AI model klasörleri — tek yerden çözülür.

Yeni düzen (Photo AI kök klasörü altında):
    models/
      sdxl/   Fooocus (SDXL) parçaları: checkpoints, loras, embeddings, vae, vae_approx, inpaint,
              controlnet, clip_vision, prompt_expansion, upscale_models, safety_checker, sam
      flux/   FLUX modelleri (base, gguf, t5_nf4) ve flux/loras

Yeni klasör yoksa eski yer (engines/fooocus/Fooocus/models/...) kullanılır; böylece taşıma
öncesi ve sonrası aynı kod çalışır.
"""
import os

PHOTO_AI_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
MODELS_ROOT = os.path.join(PHOTO_AI_ROOT, 'models')
SDXL_ROOT = os.path.join(MODELS_ROOT, 'sdxl')

# Fooocus yapılandırma anahtarı -> models/sdxl altındaki alt klasör
FOOOCUS_KEYS = {
    'path_checkpoints': 'checkpoints',
    'path_loras': 'loras',
    'path_embeddings': 'embeddings',
    'path_vae': 'vae',
    'path_vae_approx': 'vae_approx',
    'path_upscale_models': 'upscale_models',
    'path_inpaint': 'inpaint',
    'path_controlnet': 'controlnet',
    'path_clip_vision': 'clip_vision',
    'path_fooocus_expansion': os.path.join('prompt_expansion', 'fooocus_expansion'),
    'path_safety_checker': 'safety_checker',
    'path_sam': 'sam',
}


def sdxl_dir(sub: str, fooocus_dir: str = '') -> str:
    """models/sdxl/<sub> varsa onu, yoksa Fooocus/models/<sub> klasörünü döndürür."""
    new = os.path.join(SDXL_ROOT, sub)
    if os.path.isdir(new):
        return new
    return os.path.join(fooocus_dir, 'models', sub) if fooocus_dir else new


def apply_fooocus_env():
    """Fooocus'un modules.config'i ortam değişkenlerini config.txt'den önce okur: yeni klasörleri oraya ver."""
    for key, sub in FOOOCUS_KEYS.items():
        d = os.path.join(SDXL_ROOT, sub)
        if os.path.isdir(d):
            os.environ[key] = d
