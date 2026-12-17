"""Model dosyası türünü içeriğinden anlar (safetensors başlığı, GGUF, ONNX) ve doğru klasörü önerir.

Yalnızca dosyanın başlığı okunur (birkaç KB-MB), model belleğe yüklenmez.
"""

from __future__ import annotations

import json
import struct
from dataclasses import dataclass
from pathlib import Path

from .paths import Layout

MODEL_EXTS = {".safetensors", ".ckpt", ".pt", ".pth", ".bin", ".gguf", ".onnx", ".sft"}

# Hedef türleri: (etiket, klasör çözümleyici)
TARGETS = {
    "sdxl_checkpoint": ("SDXL modeli (checkpoint)", lambda l: l.sdxl / "checkpoints"),
    "sdxl_lora": ("SDXL LoRA", lambda l: l.sdxl / "loras"),
    "sdxl_embedding": ("SDXL embedding", lambda l: l.sdxl / "embeddings"),
    "sdxl_vae": ("SDXL VAE", lambda l: l.sdxl / "vae"),
    "sdxl_controlnet": ("ControlNet / IP-Adapter", lambda l: l.sdxl / "controlnet"),
    "sdxl_upscale": ("Büyütme (upscale) modeli", lambda l: l.sdxl / "upscale_models"),
    "sdxl_inpaint": ("Inpaint modeli", lambda l: l.sdxl / "inpaint"),
    "flux_model": ("FLUX modeli", lambda l: l.flux),
    "flux_lora": ("FLUX LoRA", lambda l: l.flux / "loras"),
    "facefusion": ("FaceFusion modeli", lambda l: l.ff_models),
    "incompatible": ("Uyumsuz (kullanılmaz)", lambda l: l.incompatible),
    "unknown": ("Bilinmiyor — seçin", lambda l: None),
}


@dataclass
class Detected:
    target: str
    note: str = ""
    family: str = ""

    @property
    def label(self) -> str:
        return TARGETS[self.target][0]


def target_dir(layout: Layout, target: str) -> Path | None:
    return TARGETS[target][1](layout)


def read_safetensors_keys(path: Path, limit: int = 64 * 1024 * 1024) -> tuple[list[str], dict]:
    with open(path, "rb") as fh:
        head = fh.read(8)
        if len(head) < 8:
            raise ValueError("dosya çok kısa")
        (n,) = struct.unpack("<Q", head)
        if n <= 0 or n > limit:
            raise ValueError("geçersiz safetensors başlığı")
        meta = json.loads(fh.read(n).decode("utf-8", "replace"))
    info = meta.pop("__metadata__", {}) or {}
    return list(meta.keys()), info


def classify(path: Path) -> Detected:
    ext = path.suffix.lower()
    name = path.name.lower()
    try:
        size = path.stat().st_size
    except OSError:
        return Detected("unknown", "dosya okunamadı")
    if size == 0:
        return Detected("unknown", "boş dosya (0 bayt)")
    if ext == ".gguf":
        return Detected("flux_model", "GGUF nicemlenmiş model", "flux")
    if ext == ".onnx":
        if any(k in name for k in ("isnet", "u2net", "silueta", "birefnet")):
            return Detected("sdxl_inpaint", "arka plan kaldırma modeli (rembg)", "sdxl")
        return Detected("facefusion", "ONNX modeli (FaceFusion)", "facefusion")
    if ext in (".safetensors", ".sft"):
        try:
            keys, meta = read_safetensors_keys(path)
        except (OSError, ValueError) as exc:
            return Detected("unknown", f"safetensors okunamadı: {exc}")
        return _classify_keys(keys, meta, size, name)
    # .ckpt / .pt / .pth / .bin: içerik pickle, güvenle okunamaz -> ada ve boyuta bak
    if "lora" in name:
        return Detected("sdxl_lora", "ada göre tahmin (pickle biçimi)", "sdxl")
    if any(k in name for k in ("esrgan", "upscal", "4x", "2x")):
        return Detected("sdxl_upscale", "ada göre tahmin", "sdxl")
    if any(k in name for k in ("ip-adapter", "control", "t2i")):
        return Detected("sdxl_controlnet", "ada göre tahmin", "sdxl")
    if "inpaint" in name:
        return Detected("sdxl_inpaint", "ada göre tahmin", "sdxl")
    if "vae" in name and size < 1_000_000_000:
        return Detected("sdxl_vae", "ada göre tahmin", "sdxl")
    if size > 5_000_000_000:
        return Detected("sdxl_checkpoint", "boyuta göre tahmin (güvenli biçim değil, .safetensors önerilir)", "sdxl")
    return Detected("unknown", "pickle biçimi: tür içerikten anlaşılamıyor")


def _classify_keys(keys: list[str], meta: dict, size: int, name: str) -> Detected:
    ks = keys
    has = lambda *subs: any(any(s in k for s in subs) for k in ks)
    starts = lambda *pre: any(k.startswith(pre) for k in ks)
    arch = str(meta.get("modelspec.architecture", "") or meta.get("ss_base_model_version", "")).lower()
    lora = has("lora_up", "lora_down", "lora_A", "lora_B", "lora.up", "lora.down", "_lora1.", "_lora2.", "lora_mid")
    if lora:
        if "flux" in arch:
            return Detected("flux_lora", "FLUX LoRA (üst veriden)", "flux")
        if "xl" in arch:
            return Detected("sdxl_lora", "SDXL LoRA (üst veriden)", "sdxl")
        if "sd_v1" in arch or "v1-5" in arch or "sd_v2" in arch:
            return Detected("incompatible", "SD 1.x/2.x LoRA — Photo AI'ın SDXL motoruyla çalışmaz", "sd15")
        if has("double_blocks", "single_blocks", "single_transformer_blocks", "transformer_blocks.18"):
            return Detected("flux_lora", "FLUX LoRA", "flux")
        if has("lora_te2_", "text_encoder_2", "input_blocks_4_1_transformer_blocks_1", "input_blocks.4.1.transformer_blocks.1",
               "down_blocks_1_attentions_0_transformer_blocks_1", "down_blocks.1.attentions.0.transformer_blocks.1"):
            return Detected("sdxl_lora", "SDXL LoRA", "sdxl")
        if has("lora_te_text_model", "lora_unet_down_blocks_0_attentions", "input_blocks_1_1"):
            return Detected("incompatible", "SD 1.5 LoRA — Photo AI'ın SDXL motoruyla çalışmaz", "sd15")
        return Detected("sdxl_lora", "LoRA (mimari kesin değil, SDXL varsayıldı)", "sdxl")
    if has("double_blocks.", "single_blocks.") or starts("transformer.single_transformer_blocks"):
        return Detected("flux_model", "FLUX modeli", "flux")
    if starts("conditioner.embedders.1") or has("conditioner.embedders.1.model"):
        if not starts("model.diffusion_model"):
            return Detected("incompatible", "yalnızca metin kodlayıcı içeriyor; tam model değil", "sdxl")
        return Detected("sdxl_checkpoint", "SDXL modeli", "sdxl")
    if starts("model.diffusion_model"):
        if has("cond_stage_model.transformer", "cond_stage_model.model"):
            return Detected("incompatible", "SD 1.x/2.x modeli — Fooocus yalnızca SDXL modellerle görsel üretir", "sd15")
        if has("label_emb.0.0.weight"):
            return Detected("sdxl_checkpoint", "SDXL modeli (metin kodlayıcısız)", "sdxl")
        return Detected("incompatible", "tanınmayan difüzyon modeli", "")
    if set(ks) <= {"clip_g", "clip_l"} or (ks and all(k in ("clip_g", "clip_l", "emb_params", "string_to_param") for k in ks)):
        if "clip_g" in ks:
            return Detected("sdxl_embedding", "SDXL embedding", "sdxl")
        return Detected("incompatible", "SD 1.5 embedding — SDXL ile çalışmaz", "sd15")
    if starts("encoder.", "decoder.") and has("quant_conv", "post_quant_conv", "decoder.conv_out"):
        return Detected("sdxl_vae", "VAE", "sdxl")
    if has("control_model", "controlnet", "input_hint_block", "lora_controlnet") or starts("ip_adapter", "image_proj"):
        return Detected("sdxl_controlnet", "ControlNet / IP-Adapter", "sdxl")
    if has("model.0.weight", "conv_first.weight", "body.0.rdb1") and size < 200_000_000:
        return Detected("sdxl_upscale", "büyütme modeli", "sdxl")
    if starts("transformer_blocks.", "x_embedder", "context_embedder") or has("img_in.weight"):
        return Detected("flux_model", "FLUX/DiT parçası", "flux")
    return Detected("unknown", "safetensors ama türü tanınmadı")


def scan_sources(paths: list[Path]) -> list[Path]:
    """Sürüklenen dosya ve klasörlerden model dosyalarını toplar."""
    out: list[Path] = []
    seen = set()
    for p in paths:
        items = p.rglob("*") if p.is_dir() else [p]
        for f in items:
            if f.is_file() and f.suffix.lower() in MODEL_EXTS and not f.name.endswith(".part"):
                key = str(f.resolve()).lower()
                if key not in seen:
                    seen.add(key)
                    out.append(f)
    return out
