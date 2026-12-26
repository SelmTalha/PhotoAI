# -*- coding: utf-8 -*-
"""
Photo AI — Görselden İstem & Tahmini Üretim Metadata Analizörü
- Gömülü gerçek PNG/JPEG/WebP metadata okuyucu (A1111, Civitai, Fooocus, ComfyUI)
- Fooocus BLIP (doğal dil sahne betimlemesi) + WD14 MOAT v2 (ince detay etiketleri)
- OpenCV/NumPy görsel adli analizi (ışık, kontrast, renk sıcaklığı, bokeh, keskinlik, kumlanma, tür)
- Görselin tarzına göre pozitif istem, akıllı negatif istem, önerilen model, CFG, adım, örnekleyici,
  keskinlik, çözünürlük, LoRA kombinasyonu ve tam A1111/Civitai metadata bloğu üretir.
- Tamamen CPU üzerinde çalışır -> RTX 3060 Ti'daki aktif FLUX veya SDXL oturumunu bozmaz!
"""
import argparse
import hashlib
import io
import json
import os
import re
import subprocess
import sys
import tempfile

parser = argparse.ArgumentParser()
parser.add_argument('--fooocus-dir', required=True)
parser.add_argument('--image', required=True)
parser.add_argument('--mode', default='realistic', choices=['realistic', 'blip', 'wd14'])
parser.add_argument('--threshold', type=float, default=0.35)
parser.add_argument('--use-expansion', action='store_true')
parser.add_argument('--vlm-exe', default='')
parser.add_argument('--vlm-model', default='')
parser.add_argument('--vlm-mmproj', default='')
parser.add_argument('--vlm-gpu', action='store_true')
args = parser.parse_args()

FOOOCUS_DIR = os.path.abspath(args.fooocus_dir)
sys.path.insert(0, FOOOCUS_DIR)

import csv
import numpy as np
from PIL import Image, ExifTags
import cv2
import torch
from torchvision import transforms
from torchvision.transforms.functional import InterpolationMode
import onnxruntime as ort


# Gömülü Python (python310._pth) script klasörünü arama yoluna eklemez; model_paths için elle eklenir.
sys.path.insert(1, os.path.dirname(os.path.abspath(__file__)))
import model_paths
CLIP_VISION_DIR = model_paths.sdxl_dir('clip_vision', FOOOCUS_DIR)
BLIP_WEIGHTS = os.path.join(CLIP_VISION_DIR, 'model_base_caption_capfilt_large.pth')
BLIP_MED_CFG = os.path.join(FOOOCUS_DIR, 'extras', 'BLIP', 'configs', 'med_config.json')
WD14_ONNX = os.path.join(CLIP_VISION_DIR, 'wd-v1-4-moat-tagger-v2.onnx')
WD14_CSV = os.path.join(CLIP_VISION_DIR, 'wd-v1-4-moat-tagger-v2.csv')
EXPANSION_DIR = os.path.join(model_paths.sdxl_dir('prompt_expansion', FOOOCUS_DIR), 'fooocus_expansion')


def parse_a1111_text(raw: str) -> dict:
    raw = (raw or '').strip()
    if not raw:
        return {}
    out = {'raw': raw}
    neg_idx = raw.find('Negative prompt:')
    steps_match = re.search(r'\bSteps:\s*(\d+)', raw)
    if neg_idx >= 0:
        out['prompt'] = raw[:neg_idx].strip()
        rest = raw[neg_idx + len('Negative prompt:'):]
        sm = re.search(r'\n\s*Steps:\s*\d+', rest)
        if sm:
            out['negativePrompt'] = rest[:sm.start()].strip()
            meta_line = rest[sm.start():].strip()
        else:
            out['negativePrompt'] = rest.strip()
            meta_line = ''
    elif steps_match:
        out['prompt'] = raw[:steps_match.start()].strip()
        meta_line = raw[steps_match.start():].strip()
    else:
        return {}

    def grab(pattern):
        m = re.search(pattern, meta_line)
        return m.group(1).strip() if m else None

    st = grab(r'Steps:\s*(\d+)')
    cfg = grab(r'CFG scale:\s*([0-9.]+)')
    smp = grab(r'Sampler:\s*([^,\n]+)')
    sch = grab(r'Schedule type:\s*([^,\n]+)')
    seed = grab(r'Seed:\s*(-?\d+)')
    size = grab(r'Size:\s*(\d+x\d+)')
    mdl = grab(r'Model:\s*([^,\n]+)')
    if st:
        out['steps'] = int(st)
    if cfg:
        out['cfgScale'] = float(cfg)
    if smp:
        out['sampler'] = smp
    if sch:
        out['scheduler'] = sch
    if seed:
        out['seed'] = int(seed)
    if size:
        out['size'] = size
    if mdl:
        out['model'] = mdl
    return out


def extract_embedded_metadata(pil_img: Image.Image) -> dict:
    info = pil_img.info or {}
    # 1. Fooocus JSON metadata
    for k in ('Comment', 'comment', 'fooocus_scheme', 'parameters'):
        val = info.get(k)
        if not val:
            continue
        if isinstance(val, bytes):
            val = val.decode('utf-8', errors='ignore')
        val_s = str(val).strip()
        if val_s.startswith('{'):
            try:
                j = json.loads(val_s)
                if isinstance(j, dict) and (j.get('prompt') or j.get('Prompt')):
                    return {
                        'found': True,
                        'source': 'Fooocus / JSON Metadata',
                        'prompt': str(j.get('prompt') or j.get('Prompt') or ''),
                        'negativePrompt': str(j.get('negative_prompt') or j.get('Negative Prompt') or ''),
                        'model': str(j.get('base_model') or j.get('Base Model') or ''),
                        'steps': int(j['steps']) if str(j.get('steps', '')).isdigit() else None,
                        'cfgScale': float(j.get('guidance_scale') or j.get('Guidance Scale') or 0) or None,
                        'sharpness': float(j.get('sharpness') or j.get('Sharpness') or 0) or None,
                        'sampler': str(j.get('sampler') or j.get('Sampler') or ''),
                        'scheduler': str(j.get('scheduler') or j.get('Scheduler') or ''),
                        'seed': int(j['seed']) if str(j.get('seed', '')).lstrip('-').isdigit() else None,
                        'size': str(j.get('resolution') or j.get('Resolution') or ''),
                        'raw': val_s[:2000],
                    }
            except Exception:
                pass
        parsed = parse_a1111_text(val_s)
        if parsed.get('prompt'):
            return {'found': True, 'source': 'PNG / A1111 Metadata', **parsed}

    # 2. EXIF UserComment (JPEG / WebP)
    try:
        exif = pil_img.getexif()
        if exif:
            for tag_id, val in exif.items():
                tname = ExifTags.TAGS.get(tag_id, str(tag_id))
                if tname in ('UserComment', 'ImageDescription', 'XPComment') and val:
                    if isinstance(val, bytes):
                        txt = val.replace(b'UNICODE\x00', b'').replace(b'ASCII\x00\x00\x00', b'').decode('utf-8', errors='ignore')
                        txt = txt.replace('\x00', '').strip()
                    else:
                        txt = str(val).strip()
                    parsed = parse_a1111_text(txt)
                    if parsed.get('prompt'):
                        return {'found': True, 'source': f'EXIF ({tname})', **parsed}
    except Exception:
        pass

    return {'found': False}


def run_blip(img_rgb: np.ndarray) -> str:
    if not os.path.isfile(BLIP_WEIGHTS):
        return ''
    from extras.BLIP.models.blip import blip_decoder
    model = blip_decoder(
        pretrained=BLIP_WEIGHTS,
        image_size=384,
        vit='base',
        med_config=BLIP_MED_CFG,
    )
    model.eval()
    tensor = transforms.Compose([
        transforms.ToTensor(),
        transforms.Resize((384, 384), interpolation=InterpolationMode.BICUBIC),
        transforms.Normalize((0.48145466, 0.4578275, 0.40821073), (0.26862954, 0.26130258, 0.27577711)),
    ])(img_rgb).unsqueeze(0)
    with torch.no_grad():
        cap = model.generate(
            tensor,
            sample=True,
            num_beams=1,
            max_length=75,
            min_length=20,
            top_p=0.92,
            repetition_penalty=1.15,
        )[0]
    return cap.strip()


VLM_FIELDS = {
    'medium': 'photograph, or the art style if it is not a photo',
    'lowest': 'lowest body part of the people inside the frame (e.g. shoulders, waist, thighs, feet), or none',
    'shot': 'shot size; must agree with "lowest"',
    'view': 'camera side relative to the main subject',
    'caption': 'one natural sentence, at most 35 words: who (count, adult couple / friends / etc., hair) and exactly what they do '
               'together: positions, body contact, lean, head tilt. Start directly with the subject, e.g. "an adult couple ..."',
    'hands': 'where each visible arm and hand is and what it touches; empty if not visible',
    'faces': 'gaze and expression of each visible face, eyes open or closed; empty if faces are not visible',
    'clothing': 'clothing and accessories of each person with colors',
    'setting': 'location, background and foreground elements',
    'layout': 'who is left and right, where they sit in the frame, how much they fill, background blur',
    'light': 'light source, direction, time of day, color mood',
}
VLM_ENUMS = {
    'shot': ['extreme close-up', 'close-up', 'head and shoulders shot', 'waist-up medium shot', 'knee-up shot', 'full body shot', 'wide shot'],
    'view': ['front view', 'three-quarter view', 'side profile view', 'view from behind', 'high angle view', 'low angle view', 'overhead view'],
}
VLM_PROMPT = (
    'Describe this image so that an image generator can create a new image with the same pose and composition. '
    'Only state what is clearly visible; never contradict yourself. Use left and right as seen in the image. '
    'Except for caption, use compact comma-separated English phrases, at most 20 words per field. '
    'No phrases like "the image shows". Never name real people. Return JSON with these fields:\n'
    + '\n'.join(f'- {k}: {v}' + (f" (one of: {', '.join(VLM_ENUMS[k])})" if k in VLM_ENUMS else '') for k, v in VLM_FIELDS.items())
)


def run_vlm(img: Image.Image) -> dict:
    """Yerel görsel-dil modeli (Qwen3-VL / llama.cpp). Ekran kartında olmazsa işlemcide yeniden dener."""
    small = img.convert('RGB')
    small.thumbnail((1024, 1024), Image.Resampling.LANCZOS)
    schema = {'type': 'object', 'properties': {k: {'enum': VLM_ENUMS[k]} if k in VLM_ENUMS else {'type': 'string', 'maxLength': 280} for k in VLM_FIELDS},
              'required': list(VLM_FIELDS), 'additionalProperties': False}
    err = ''
    with tempfile.TemporaryDirectory(prefix='photoai_vlm_') as td:
        pic = os.path.join(td, 'in.jpg')
        small.save(pic, quality=94)
        for ngl in (['99', '0'] if args.vlm_gpu else ['0']):
            cmd = [args.vlm_exe, '-m', args.vlm_model, '--mmproj', args.vlm_mmproj, '--image', pic, '-p', VLM_PROMPT,
                   '--json-schema', json.dumps(schema), '--temp', '0.1', '-n', '700', '-c', '4096', '-ngl', ngl]
            if ngl == '0':
                cmd += ['--no-mmproj-offload', '--device', 'none']
            try:
                p = subprocess.run(cmd, stdin=subprocess.DEVNULL, capture_output=True, timeout=400, creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
                out = p.stdout.decode('utf-8', 'replace')
                m = re.search(r'\{.*\}', out, re.S)
                if p.returncode == 0 and m:
                    data = json.loads(m.group(0))
                    res = {k: re.sub(r'\s+', ' ', str(data.get(k) or '')).strip(' .,;') for k in VLM_FIELDS}
                    res['device'] = 'gpu' if ngl != '0' else 'cpu'
                    return res
                err = p.stderr.decode('utf-8', 'replace')[-600:] or 'boş yanıt'
            except (subprocess.TimeoutExpired, ValueError, OSError) as e:
                err = str(e)[-300:]
    raise RuntimeError(err)


def run_wd14(img_rgb: np.ndarray, threshold: float = 0.35) -> list[tuple[str, float]]:
    if not os.path.isfile(WD14_ONNX) or not os.path.isfile(WD14_CSV):
        return []
    sess = ort.InferenceSession(WD14_ONNX, providers=['CPUExecutionProvider'])
    inp = sess.get_inputs()[0]
    h = int(inp.shape[1])

    pil = Image.fromarray(img_rgb)
    ratio = float(h) / max(pil.size)
    new_sz = (max(1, int(pil.size[0] * ratio)), max(1, int(pil.size[1] * ratio)))
    pil = pil.resize(new_sz, Image.Resampling.LANCZOS)
    sq = Image.new('RGB', (h, h), (255, 255, 255))
    sq.paste(pil, ((h - new_sz[0]) // 2, (h - new_sz[1]) // 2))

    arr = np.array(sq).astype(np.float32)
    arr = arr[:, :, ::-1]  # RGB -> BGR
    arr = np.expand_dims(arr, 0)

    csv_lines = []
    with open(WD14_CSV, encoding='utf-8', errors='ignore') as f:
        reader = csv.reader(f)
        next(reader, None)
        for row in reader:
            csv_lines.append(row)

    tags = []
    general_idx = None
    char_idx = None
    for i, row in enumerate(csv_lines):
        if len(row) < 3:
            continue
        if general_idx is None and row[2] == '0':
            general_idx = i
        elif char_idx is None and row[2] == '4':
            char_idx = i
        tags.append(row[1])

    out_name = sess.get_outputs()[0].name
    probs = sess.run([out_name], {inp.name: arr})[0][0]
    res = list(zip(tags, [float(p) for p in probs]))

    general = [x for x in res[general_idx:char_idx] if x[1] >= threshold]
    general.sort(key=lambda x: x[1], reverse=True)
    return [(t.replace('_', ' '), round(sc, 3)) for t, sc in general[:45]]


def analyze_forensics(img_rgb: np.ndarray) -> dict:
    h, w = img_rgb.shape[:2]
    gray = cv2.cvtColor(img_rgb, cv2.COLOR_RGB2GRAY)
    hsv = cv2.cvtColor(img_rgb, cv2.COLOR_RGB2HSV)

    mean_luma = float(np.mean(gray))
    std_luma = float(np.std(gray))
    mean_sat = float(np.mean(hsv[:, :, 1]))

    r_mean = float(np.mean(img_rgb[:, :, 0]))
    b_mean = float(np.mean(img_rgb[:, :, 2]))
    warmth = r_mean - b_mean  # > 14 warm, < -12 cool

    # Sharpness & Bokeh (center vs border Laplacian energy)
    small = cv2.resize(gray, (512, max(64, int(512 * h / max(1, w)))), interpolation=cv2.INTER_AREA)
    lap = cv2.Laplacian(small, cv2.CV_64F)
    lap_var = float(lap.var())

    sh, sw = small.shape
    cy1, cy2 = int(sh * 0.25), int(sh * 0.75)
    cx1, cx2 = int(sw * 0.25), int(sw * 0.75)
    center_lap = float(cv2.Laplacian(small[cy1:cy2, cx1:cx2], cv2.CV_64F).var())
    border_mask = np.ones_like(small, dtype=bool)
    border_mask[cy1:cy2, cx1:cx2] = False
    border_lap = float(np.var(lap[border_mask]))
    bokeh_ratio = center_lap / max(1.0, border_lap)

    # High-frequency film grain estimate
    blur = cv2.GaussianBlur(small, (3, 3), 0)
    noise_std = float(np.std(small.astype(np.float32) - blur.astype(np.float32)))

    # Perceptual deterministic visual seed
    tiny = cv2.resize(gray, (16, 16), interpolation=cv2.INTER_AREA)
    digest = hashlib.sha256(tiny.tobytes()).digest()
    visual_seed = int.from_bytes(digest[:4], 'big') % 2147483647

    # Match nearest standard Photo AI resolution
    ar = w / max(1, h)
    candidates = [
        ('1920*1080', 1920 / 1080, '16:9 Geniş Ekran'),
        ('1344*768', 1344 / 768, '16:9 Sinematik'),
        ('1216*832', 1216 / 832, '3:2 Yatay'),
        ('1152*896', 1152 / 896, '9:7 Klasik Yatay'),
        ('1024*1024', 1.0, '1:1 Kare'),
        ('896*1152', 896 / 1152, '4:5 Instagram Post'),
        ('832*1216', 832 / 1216, '2:3 Dikey Portre'),
        ('768*1344', 768 / 1344, '9:16 Dikey Story'),
    ]
    best_cand = min(candidates, key=lambda c: abs(c[1] - ar))

    if mean_luma < 72:
        lighting = 'dark_moody'
        lighting_en = 'moody low-key dramatic lighting, deep atmospheric shadows'
        lighting_tr = 'Karanlık / dramatik düşük anahtarlı ışık'
    elif mean_luma > 168:
        lighting = 'bright_daylight'
        lighting_en = 'bright soft natural daylight, airy luminous highlights'
        lighting_tr = 'Aydınlık / yumuşak gün ışığı'
    elif std_luma > 66:
        lighting = 'high_contrast'
        lighting_en = 'dramatic high-contrast directional rim lighting, rich shadows'
        lighting_tr = 'Yüksek kontrastlı sinematik ışık'
    else:
        lighting = 'balanced_natural'
        lighting_en = 'soft balanced natural studio lighting, gentle shadow transitions'
        lighting_tr = 'Dengeli doğal ışık'

    if warmth > 16:
        tone_en = 'warm golden color grading'
        tone_tr = 'Sıcak altın / kehribar ton'
    elif warmth < -14:
        tone_en = 'cool cinematic blue-teal tones'
        tone_tr = 'Soğuk sinematik mavi ton'
    else:
        tone_en = 'true-to-life neutral color palette'
        tone_tr = 'Doğal nötr renk dengesi'

    lens_en = '85mm portrait lens, creamy shallow depth of field bokeh' if bokeh_ratio > 1.85 else '35mm editorial lens, crisp foreground-to-background clarity'
    sharp_rec = 2.5 if lap_var > 420 else (2.0 if lap_var > 160 else 1.5)

    return {
        'width': w,
        'height': h,
        'aspectRatio': round(ar, 3),
        'recommendedAspect': best_cand[0],
        'recommendedSize': best_cand[0].replace('*', 'x'),
        'orientationLabel': best_cand[2],
        'meanLuma': round(mean_luma, 1),
        'stdLuma': round(std_luma, 1),
        'meanSat': round(mean_sat, 1),
        'warmth': round(warmth, 1),
        'sharpnessScore': round(lap_var, 1),
        'bokehRatio': round(bokeh_ratio, 2),
        'grainScore': round(noise_std, 2),
        'lighting': lighting,
        'lightingEn': lighting_en,
        'lightingTr': lighting_tr,
        'toneEn': tone_en,
        'toneTr': tone_tr,
        'lensEn': lens_en,
        'recommendedSharpness': sharp_rec,
        'visualSeed': visual_seed,
    }


def classify_and_build_recipe(blip: str, wd14: list[tuple[str, float]], fx: dict, mode: str, vlm: dict | None = None) -> dict:
    tag_map = {t: sc for t, sc in wd14}
    tag_names = [t for t, _ in wd14]
    tag_set = set(tag_names)

    # Tarz sınıflandırması (fotoğraf vs illüstrasyon/anime vs fantastik)
    photo_score = tag_map.get('photorealistic', 0) + tag_map.get('realistic', 0) * 1.1 + (0.35 if fx['grainScore'] > 3.5 else 0)
    art_signals = sum(tag_map.get(k, 0) for k in ('anime', 'monochrome', 'sketch', 'watercolor', 'oil painting', 'traditional media', 'comic', 'pixel art', 'chibi', 'lineart', 'cel shading'))
    fantasy_signals = sum(tag_map.get(k, 0) for k in ('armor', 'sword', 'wings', 'magic', 'elf', 'pointy ears', 'dragon', 'halo', 'horns', 'weapon', 'fantasy'))
    has_person = any(k in tag_set for k in ('1girl', '1boy', '2girls', 'solo', 'woman', 'man', 'portrait', 'looking at viewer', 'realistic')) or any(w in blip.lower() for w in ('woman', 'girl', 'man', 'person', 'lady', 'model', 'portrait'))

    is_art = art_signals >= 0.75 and photo_score < 0.75
    if vlm:
        medium = vlm['medium'].lower()
        is_art = not re.search(r'photo', medium) and bool(re.search(r'illustrat|paint|anime|draw|sketch|cartoon|render|comic|art', medium))
        has_person = has_person or bool(re.search(r'\b(man|men|woman|women|person|people|couple|boy|girl|child|lady|adults?)\b', vlm['caption'].lower()))
    is_fantasy = fantasy_signals >= 0.65
    is_night = ('night' in tag_set or 'moon' in tag_set or 'neon' in tag_set or fx['lighting'] == 'dark_moody')
    is_raw_candid = (not is_art and not is_fantasy and (fx['grainScore'] > 5.5 or 'outdoors' in tag_set or 'street' in tag_set))

    # Gürültülü booru meta etiketlerini gerçekçi istemden temizle
    skip_photo_tags = {
        '1girl', '1boy', '2girls', 'solo', 'realistic', 'photorealistic', 'photo', 'depth of field',
        'blurry', 'blurry background', 'looking at viewer', 'upper body', 'cowboy shot', 'full body',
        'portrait', 'close-up', 'lips', 'nose', 'eyelashes', 'solo focus', 'simple background',
    }
    framing_tags = []
    if 'full body' in tag_set:
        framing_tags.append('full-body photograph')
    elif 'cowboy shot' in tag_set:
        framing_tags.append('three-quarter shot photograph')
    elif 'upper body' in tag_set:
        framing_tags.append('medium upper-body portrait')
    elif 'portrait' in tag_set or 'close-up' in tag_set:
        framing_tags.append('intimate close-up portrait')
    else:
        framing_tags.append('cinematic editorial photograph' if not is_art else 'detailed artistic illustration')

    detail_tags = [t for t, sc in wd14 if t not in skip_photo_tags and sc >= 0.36][:22]
    gaze = 'looking directly at the camera' if 'looking at viewer' in tag_set else ''

    # Pozitif istem sentezi
    if mode == 'wd14':
        positive = ', '.join(tag_names)
    elif vlm:
        # CLIP ilk sözcüklere daha çok önem verir: kim, poz ve kadraj önce; ışık ve ton en sonda
        lead = vlm['medium'] if is_art else 'photograph'
        order = [f"{vlm['shot']} {lead} of {vlm['caption'][:1].lower() + vlm['caption'][1:]}", vlm['view'], vlm['hands'],
                 vlm['faces'], vlm['layout'], vlm['clothing'], vlm['setting'], vlm['light']]
        if has_person and not is_art:
            order.append('natural skin texture')
        if vlm['view'] == 'view from behind':
            order.remove(vlm['faces'])  # arkadan görünümde yüz tarifi modeli yanıltır
        positive = ', '.join(p for p in order if p and not re.match(r'(none|n/a|empty|not visible|no visible)\b', p.lower()))
    elif mode == 'blip':
        positive = ', '.join([p for p in [blip, fx['lightingEn'], fx['toneEn'], fx['lensEn']] if p])
    else:
        # En Realistik Tam Betimleme (BLIP + WD14 detayları + kamera/ışık/doku)
        parts = []
        if is_art:
            parts.append(f'Masterpiece {framing_tags[0]}, {blip}')
            if detail_tags:
                parts.append(', '.join(detail_tags))
            parts.append(f"{fx['lightingEn']}, {fx['toneEn']}, intricate brushwork, rich fine texture, gallery-grade artwork")
        else:
            lead = f'Ultra-realistic {framing_tags[0]}'
            if blip:
                lead += f': {blip}'
            parts.append(lead)
            if gaze:
                parts.append(gaze)
            if detail_tags:
                parts.append(', '.join(detail_tags))
            if has_person:
                parts.append('natural unretouched skin texture with subtle pores, crisp expressive eyes, realistic hair strands and fabric folds')
            parts.append(f"{fx['lightingEn']}, {fx['toneEn']}, {fx['lensEn']}, authentic dynamic range, raw 35mm photography")
        positive = ', '.join([p.strip().rstrip(',') for p in parts if p and p.strip()])

    # Görselin içeriğine, kadrajına, ışığına ve renk sıcaklığına göre özelleştirilmiş dinamik Negatif İstem
    if is_art:
        neg_parts = [
            'photograph, photorealistic, raw photo, 3d render, cgi',
            'messy lineart, blurry, lowres, jpeg artifacts, muddy colors',
        ]
        if has_person:
            neg_parts.append('bad anatomy, deformed face, asymmetrical eyes, extra fingers, mutated hands')
        neg_parts.append('watermark, text, signature, cropped')
        neg_parts.append('embedding:negativeXL_D, embedding:NEGATIVE_HANDS')
        negative = ', '.join(neg_parts)
    else:
        neg_parts = []
        if has_person:
            if 'full body' in tag_set:
                neg_parts.append('bad body proportions, extra limbs, fused legs, distorted feet, mutated hands, extra fingers')
            else:
                neg_parts.append('asymmetrical eyes, distorted face, uncanny expression, plastic airbrushed skin, waxy texture, extra fingers')
        else:
            neg_parts.append('distorted perspective, warped geometry, cluttered artifacts, unnatural textures')

        neg_parts.append('cartoon, anime, illustration, painting, 3d render, cgi')

        if fx['lighting'] == 'dark_moody':
            neg_parts.append('overexposed, harsh flash photography, washed out shadows, flat daylight')
        elif fx['lighting'] == 'bright_daylight':
            neg_parts.append('underexposed, muddy dark shadows, harsh neon glare')
        elif fx['lighting'] == 'high_contrast':
            neg_parts.append('flat dull lighting, low contrast haze, washed out highlights')
        else:
            neg_parts.append('harsh flash, blown-out highlights, unnatural color cast')

        if fx['warmth'] > 16:
            neg_parts.append('cold clinical blue tint, pale desaturated skin')
        elif fx['warmth'] < -14:
            neg_parts.append('muddy orange cast, overly warm yellow tint')

        if fx['bokehRatio'] > 1.85:
            neg_parts.append('flat busy background, distracting sharp clutter')
        elif fx['sharpnessScore'] > 300:
            neg_parts.append('motion blur, out of focus, soft haze')

        neg_parts.append('lowres, blurry, jpeg artifacts, watermark, text, signature')
        neg_parts.append('embedding:negativeXL_D, embedding:NEGATIVE_HANDS, embedding:DeepNegative_xl_v1')
        negative = ', '.join(neg_parts)

    # Görsele en uygun model, adım, CFG, örnekleyici ve LoRA kombinasyonu tahmini
    if is_fantasy or is_art:
        rec_model = 'Dream Art Fusion v1_1.safetensors'
        rec_model_label = 'Dream Art Fusion v1_1'
        rec_perf = 'Quality'
        steps = 60
        cfg = 5.5
        sampler = 'DPM++ 2M SDE'
        scheduler = 'Karras'
        rec_loras = [
            {'enabled': True, 'name': 'SDXLFaeTastic2400.safetensors', 'weight': 0.45},
            {'enabled': True, 'name': 'add-detail-xl.safetensors', 'weight': 0.45},
            {'enabled': True, 'name': 'great_lighting.safetensors', 'weight': 0.30},
        ]
        genre_tr = 'Fantastik / Sanatsal Konsept' if is_fantasy else 'Sanatsal İllüstrasyon'
        why_tr = 'Görselde sanatsal/fantastik doku ve yüksek stil yoğunluğu algılandı; 60 adımlı Dream Art Fusion + FaeTastic paketi en yakın renk ve atmosferi verir.'
    elif is_night and has_person:
        rec_model = 'juggernautXL_ragnarok.safetensors'
        rec_model_label = 'Juggernaut XL Ragnarok'
        rec_perf = 'Speed'
        steps = 30
        cfg = 4.5
        sampler = 'DPM++ 2M SDE'
        scheduler = 'Karras'
        rec_loras = [
            {'enabled': True, 'name': 'JuggerCineXL2.safetensors', 'weight': 0.50},
            {'enabled': True, 'name': 'dark_chiaroscuro_xl.safetensors', 'weight': 0.35},
            {'enabled': True, 'name': 'polyhedron_skin_hands_eyes_xl.safetensors', 'weight': 0.35},
            {'enabled': True, 'name': 'DetailedEyes_V3.safetensors', 'weight': 0.40},
            {'enabled': True, 'name': 'great_lighting.safetensors', 'weight': 0.30},
        ]
        genre_tr = 'Sinematik Gece / Dramatik Portre'
        why_tr = 'Düşük ışık ve sinematik gölge geçişleri tespit edildi; Juggernaut Ragnarok (30 adım · CFG 4.5) + JuggerCine/Chiaroscuro ikilisi gölge-cilt dengesini korur.'
    elif is_raw_candid and has_person and fx['grainScore'] > 6.5:
        rec_model = 'juggernautXL_v8Rundiffusion.safetensors'
        rec_model_label = 'Juggernaut XL v8'
        rec_perf = 'Speed'
        steps = 30
        cfg = 4.0
        sampler = 'dpmpp_2m_sde_gpu'
        scheduler = 'karras'
        rec_loras = []
        genre_tr = 'Ham Doğal Sokak Fotoğrafı'
        why_tr = 'Yüksek film dokusu ve ham doğal ışık algılandı; Juggernaut XL v8 (30 adım · CFG 4) LoRA olmadan en doğal rötuşsuz fotoğraf görünümünü verir.'
    elif fx['lighting'] == 'bright_daylight' and not has_person:
        rec_model = 'realisticStockPhoto_v20.safetensors'
        rec_model_label = 'Realistic Stock Photo v2.0'
        rec_perf = 'Quality'
        steps = 60
        cfg = 4.5
        sampler = 'DPM++ 2M SDE'
        scheduler = 'Karras'
        rec_loras = [
            {'enabled': True, 'name': 'add-detail-xl.safetensors', 'weight': 0.45},
            {'enabled': True, 'name': 'great_lighting.safetensors', 'weight': 0.35},
        ]
        genre_tr = 'Doğal Gün Işığı Sahne / Mekân'
        why_tr = 'Parlak doğal gün ışığı ve temiz mimari/çevre fotoğrafı tespit edildi; Realistic Stock Photo (60 adım · CFG 4.5) ticari kamera netliği verir.'
    else:
        rec_model = 'juggernautXL_ragnarok.safetensors'
        rec_model_label = 'Juggernaut XL Ragnarok'
        rec_perf = 'Speed'
        steps = 30
        cfg = 4.5
        sampler = 'DPM++ 2M SDE'
        scheduler = 'Karras'
        rec_loras = [
            {'enabled': True, 'name': 'add-detail-xl.safetensors', 'weight': 0.50},
            {'enabled': True, 'name': 'JuggerCineXL2.safetensors', 'weight': 0.40},
            {'enabled': True, 'name': 'polyhedron_skin_hands_eyes_xl.safetensors', 'weight': 0.35},
            {'enabled': True, 'name': 'DetailedEyes_V3.safetensors', 'weight': 0.40},
            {'enabled': True, 'name': 'detailed_hands_xl.safetensors', 'weight': 0.30},
            {'enabled': True, 'name': 'great_lighting.safetensors', 'weight': 0.30},
        ]
        genre_tr = 'Fotogerçekçi Editoryal Portre' if has_person else 'Fotogerçekçi Sahne'
        why_tr = 'Dengeli fotoğraf ışığı, doğal renkler ve yüksek mikro-detay tespit edildi; Juggernaut Ragnarok (30 adım · CFG 4.5) + cilt/göz/ışık paketi en gerçekçi yeniden üretimi sağlar.'

    # FLUX alternatifi de sun
    flux_loras = [
        {'enabled': True, 'name': 'FLUX_UltraRealism_v2.safetensors' if is_night else 'FLUX_Super_Realism.safetensors', 'weight': 0.55},
        {'enabled': True, 'name': 'FLUX_AntiBlur_Sharpness.safetensors', 'weight': 0.40},
    ]

    formatted_meta = (
        f"{positive}\n"
        f"Negative prompt: {negative}\n"
        f"Steps: {steps}, Sampler: {sampler}, Schedule type: {scheduler}, CFG scale: {cfg}, "
        f"Sharpness: {fx['recommendedSharpness']}, Seed: {fx['visualSeed']}, "
        f"Size: {fx['recommendedSize']}, Model: {rec_model_label}"
    )

    return {
        'positivePrompt': positive,
        'negativePrompt': negative,
        'genreTr': genre_tr,
        'whyTr': why_tr,
        'metadata': {
            'recommendedModel': rec_model,
            'recommendedModelLabel': rec_model_label,
            'recommendedPerf': rec_perf,
            'steps': steps,
            'cfgScale': cfg,
            'sampler': sampler,
            'scheduler': scheduler,
            'sharpness': fx['recommendedSharpness'],
            'size': fx['recommendedSize'],
            'aspect': fx['recommendedAspect'],
            'seed': fx['visualSeed'],
            'recommendedLoras': rec_loras,
            'recommendedFluxLoras': flux_loras,
            'formattedMetadata': formatted_meta,
        },
    }


def main():
    pil_img = Image.open(args.image)
    embedded = extract_embedded_metadata(pil_img)
    rgb_img = pil_img.convert('RGB')
    img_np = np.array(rgb_img)

    fx = analyze_forensics(img_np)
    blip = ''
    wd14 = []
    vlm = None
    vlm_error = ''
    if args.mode == 'realistic' and args.vlm_exe:
        try:
            vlm = run_vlm(rgb_img)
        except RuntimeError as e:
            vlm_error = str(e)  # temel analizle devam et, arayüz uyarı gösterir
    if args.mode in ('realistic', 'blip') and not vlm:
        blip = run_blip(img_np)
    if args.mode in ('realistic', 'wd14'):
        wd14 = run_wd14(img_np, threshold=args.threshold)

    recipe = classify_and_build_recipe(blip, wd14, fx, args.mode, vlm)

    result = {
        'ok': True,
        'mode': args.mode,
        'blipCaption': blip,
        'vision': vlm,
        'visionError': vlm_error,
        'wd14Tags': [t for t, _ in wd14],
        'forensics': fx,
        'embeddedMetadata': embedded,
        **recipe,
    }
    print('__PHOTO_AI_DESCRIBE_JSON__' + json.dumps(result, ensure_ascii=False))


if __name__ == '__main__':
    main()
