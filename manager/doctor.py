"""Sağlık taraması: eksik dosya, yanlış klasör, sürüm uyumsuzluğu, yarım indirme… ve her biri için düzeltme."""

from __future__ import annotations

import os
import shutil
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable

from . import catalog as cat
from . import components as comp
from .classify import classify, target_dir
from .jobs import Ctx, human, is_junction, junction_target
from .paths import Layout


@dataclass
class Issue:
    id: str
    severity: str            # error | warn | info
    title: str
    detail: str = ""
    fix_label: str = ""
    fix: Callable[[Ctx], None] | None = field(default=None, repr=False)


# Kullanıcının model koyduğu, türü denetlenen klasörler ve bekledikleri türler
CHECKED_DIRS = {
    ("sdxl", "checkpoints"): {"sdxl_checkpoint"},
    ("sdxl", "loras"): {"sdxl_lora"},
    ("sdxl", "embeddings"): {"sdxl_embedding"},
    ("sdxl", "vae"): {"sdxl_vae"},
    ("flux", "loras"): {"flux_lora"},
}


def scan(lay: Layout, catalog: dict) -> list[Issue]:
    issues: list[Issue] = []
    add = issues.append

    # --- Photo AI uygulaması ---
    app = comp.app_ok(lay)
    if not app["server"] or not app["web"]:
        add(Issue("app_files", "error", "Photo AI uygulama dosyaları eksik",
                  "server\\index.mjs veya web\\dist bulunamadı. Kurulumu (PhotoAI-Setup) yeniden çalıştırın."))
    elif not app["server_modules"]:
        add(Issue("server_modules", "error", "Sunucu paketleri (node_modules) eksik",
                  "Photo AI açılmaz.", "Yeniden kur", lambda ctx: comp.repair_app(ctx, lay, catalog)))
    if not lay.node_exe.is_file():
        sysn = comp.system_node_version()
        if not sysn or comp.version_tuple(sysn) < (20,):
            add(Issue("node", "error", "Node.js yok" if not sysn else f"Node.js {sysn} çok eski",
                      "Photo AI'ın sunucusu Node.js 20+ ile çalışır.", "Node.js'i kur",
                      lambda ctx: comp.install_node(ctx, lay, catalog)))

    # --- Fooocus ---
    want = catalog["fooocus"]["version"]
    if not lay.fooocus_py.is_file():
        add(Issue("fooocus", "error", "Fooocus (SDXL motoru) kurulu değil",
                  "Yerel görsel üretimi çalışmaz.", "Fooocus'u kur",
                  lambda ctx: comp.install_fooocus(ctx, lay, catalog)))
    else:
        have = comp.fooocus_version(lay)
        if not (lay.fooocus_code / "modules").is_dir():
            add(Issue("fooocus_code", "error", "Fooocus kodu eksik", str(lay.fooocus_code), "Onar",
                      lambda ctx: comp.install_fooocus(ctx, lay, catalog, force_code=True)))
        elif comp.version_tuple(have) != comp.version_tuple(want):
            add(Issue("fooocus_version", "warn", f"Fooocus sürümü {have}, beklenen {want}",
                      "Photo AI'ın motor köprüsü bu sürümle denendi.", f"{want} sürümüne geçir",
                      lambda ctx: comp.install_fooocus(ctx, lay, catalog, force_code=True)))
        for f in catalog["fooocus"].get("support_files", []):
            p = lay.root / f["dir"] / f["file"]
            if not p.is_file() or (f.get("size") and p.stat().st_size != f["size"]):
                add(Issue("fooocus_support", "error", "Fooocus yardımcı dosyaları eksik ya da bozuk",
                          f"{f['dir']}\\{f['file']}", "İndir", lambda ctx: comp.install_fooocus(ctx, lay, catalog)))
                break
        legacy = lay.fooocus_code / "models"
        stray = _stray_models(legacy)
        if stray:
            add(Issue("legacy_models", "warn", f"Fooocus'un kendi klasöründe {len(stray)} model var",
                      "Photo AI modelleri models\\sdxl altında arar; bunlar görünmez. Örnek: " + stray[0].name,
                      "models\\sdxl'e taşı", lambda ctx: comp.organize_legacy_models(ctx, lay)))
    ckpts = [p for p in (lay.sdxl / "checkpoints").glob("*.safetensors")] if (lay.sdxl / "checkpoints").is_dir() else []
    if lay.fooocus_py.is_file() and not ckpts:
        item = next(iter(cat.models_in_group(catalog, "default")), None)
        add(Issue("no_checkpoint", "error", "Hiç SDXL modeli yok",
                  "Görsel üretmek için en az bir model gerekir.",
                  f"{item['name']} indir" if item else "",
                  (lambda ctx, it=item: comp.download_model(ctx, lay, catalog, it)) if item else None))

    # --- FaceFusion ---
    ffwant = catalog["facefusion"]["version"]
    if lay.facefusion.is_dir() or lay.ff_models.is_dir() and any(lay.ff_models.glob("*.onnx")):
        if not comp.facefusion_installed(lay):
            add(Issue("facefusion", "error", "FaceFusion kurulumu yarım",
                      "Yüz bulma / yüz değiştirme çalışmaz.", "FaceFusion'ı kur",
                      lambda ctx: comp.install_facefusion(ctx, lay, catalog)))
        else:
            have = comp.facefusion_version(lay)
            if comp.version_tuple(have) < comp.version_tuple(ffwant):
                add(Issue("ff_version", "warn", f"FaceFusion {have}, beklenen {ffwant}", "", "Güncelle",
                          lambda ctx: comp.install_facefusion(ctx, lay, catalog)))
            elif comp.version_tuple(have) > comp.version_tuple(ffwant):
                add(Issue("ff_version_new", "info", f"FaceFusion {have} (denenmiş sürüm {ffwant})",
                          "Daha yeni, denenmemiş bir sürüm kullanıyorsunuz. Sorun çıkarsa denenmiş sürüme dönün.",
                          f"{ffwant} sürümüne dön", lambda ctx: _ff_downgrade(ctx, lay, catalog)))
            sp = comp.ff_site_packages(lay)
            gpu = comp.pip_package_version(sp, "onnxruntime_gpu")
            cpu = comp.pip_package_version(sp, "onnxruntime")
            pin = catalog["facefusion"].get("onnxruntime_pin", "")
            if cpu:
                add(Issue("ort_cpu", "warn", "FaceFusion'da onnxruntime (CPU) kurulu",
                          "GPU sürümüyle çakışır; yüz değiştirme ekran kartını kullanmaz.", "Düzelt",
                          lambda ctx: _ff_repip(ctx, lay, catalog)))
            elif pin and gpu != pin:
                add(Issue("ort_version", "warn", f"onnxruntime-gpu {gpu or 'yok'}, beklenen {pin}",
                          "CUDA/cuDNN uyumsuzluğu yüz değiştirmeyi yavaşlatır ya da bozar.", "Denenmiş sürüme getir",
                          lambda ctx: _ff_repip(ctx, lay, catalog)))
            link = lay.ff_assets_link
            tgt = junction_target(link) if is_junction(link) else None
            if tgt is None or comp._same(tgt, lay.ff_models) is False:
                add(Issue("ff_link", "warn", "FaceFusion model klasörü bağlı değil",
                          "Modeller her seferinde yeniden inebilir.", "Bağla",
                          lambda ctx: comp.link_facefusion_models(ctx, lay)))
            missing = [f for f in catalog["facefusion"]["default_models"]["files"] if not (lay.ff_models / f).is_file()]
            if missing:
                add(Issue("ff_models", "error", f"FaceFusion varsayılan modellerinden {len(missing)} tanesi eksik",
                          ", ".join(missing[:5]) + ("…" if len(missing) > 5 else ""), "İndir",
                          lambda ctx: comp.prefetch_facefusion_models(ctx, lay, catalog)))
            if not comp.ffmpeg_ok(lay):
                add(Issue("ffmpeg", "error", "FFmpeg yok", "FaceFusion FFmpeg olmadan başlamaz.", "FFmpeg'i kur",
                          lambda ctx: comp.install_ffmpeg(ctx, lay, catalog)))
    if lay.ff_models.is_dir():
        broken = [p for p in lay.ff_models.glob("*.onnx")
                  if p.stat().st_size == 0 or not p.with_suffix(".hash").is_file()]
        if broken:
            add(Issue("ff_broken", "warn", f"{len(broken)} FaceFusion modeli yarım ya da doğrulanmamış",
                      ", ".join(p.name for p in broken[:4]), "Silip yeniden indir",
                      lambda ctx, b=broken: _ff_redownload(ctx, lay, catalog, b)))

    # --- model klasörleri: yanlış yer, uyumsuz, yarım ---
    misplaced, incompatible, empty = [], [], []
    for (fam, sub), expected in CHECKED_DIRS.items():
        d = lay.models / fam / sub
        if not d.is_dir():
            continue
        for f in d.iterdir():
            if not f.is_file() or f.suffix.lower() not in (".safetensors", ".gguf"):
                continue
            det = classify(f)
            if det.target in expected or det.target == "unknown":
                if f.stat().st_size == 0:
                    empty.append(f)
                continue
            if det.target == "incompatible":
                incompatible.append((f, det.note))
            else:
                misplaced.append((f, det))
    for f, det in misplaced:
        dest = target_dir(lay, det.target)
        add(Issue("misplaced:" + str(f), "warn", f"Yanlış klasörde: {f.name}",
                  f"{det.label} ({det.note}); şu an {f.parent.relative_to(lay.root)} içinde.",
                  f"{dest.relative_to(lay.root)} klasörüne taşı",
                  lambda ctx, f=f, dest=dest: _move(ctx, f, dest)))
    for f, note in incompatible:
        add(Issue("incompatible:" + str(f), "warn", f"Uyumsuz model: {f.name}", note,
                  "models\\_uyumsuz klasörüne ayır", lambda ctx, f=f: _move(ctx, f, lay.incompatible)))
    for f in empty:
        add(Issue("empty:" + str(f), "warn", f"Boş dosya: {f.name}", "0 bayt; büyük ihtimalle yarım kalmış.",
                  "Sil", lambda ctx, f=f: (f.unlink(missing_ok=True), ctx.log(f"  ✓ {f.name} silindi"))))
    parts = [p for p in lay.models.rglob("*.part")] if lay.models.is_dir() else []
    if parts:
        size = sum(p.stat().st_size for p in parts)
        add(Issue("parts", "info", f"{len(parts)} yarım indirme ({human(size)})",
                  "Aynı model yeniden indirilirse kaldığı yerden sürer.", "Temizle",
                  lambda ctx, ps=parts: [p.unlink(missing_ok=True) for p in ps]))
    for item in catalog.get("models", []):
        p = cat.model_path(lay, item)
        if p.is_file() and item.get("size") and p.stat().st_size != item["size"]:
            add(Issue("model_size:" + item["id"], "warn", f"{item['name']}: katalogdaki dosyadan farklı",
                      f"Boyut {p.stat().st_size:,} bayt, katalogda {item['size']:,} bayt. Yarım kalmış, bozuk ya da "
                      "başka bir sürüm olabilir.".replace(",", "."), "Resmi sürümü indir",
                      lambda ctx, it=item, p=p: (p.unlink(missing_ok=True), comp.download_model(ctx, lay, catalog, it))))

    # --- ortam ---
    if not comp.nvidia_gpu():
        add(Issue("gpu", "info", "NVIDIA ekran kartı bulunamadı",
                  "Yerel üretim çok yavaş olabilir. Gemini (API) motoru ve elle düzenleme yine çalışır."))
    free = shutil.disk_usage(lay.root).free
    if free < 10 * comp.GB:
        add(Issue("disk", "warn", f"Diskte az yer kaldı ({human(free)})", "Modeller için en az 10 GB önerilir."))
    return issues


def _stray_models(legacy: Path) -> list[Path]:
    if not legacy.is_dir():
        return []
    out = []
    for f in legacy.rglob("*"):
        if f.is_file() and f.suffix.lower() in (".safetensors", ".ckpt", ".pth", ".bin", ".pt", ".patch", ".onnx") \
                and f.stat().st_size > 0 and "fooocus_expansion" not in f.parts:
            out.append(f)
    return out


def _move(ctx: Ctx, f: Path, dest: Path) -> None:
    dest.mkdir(parents=True, exist_ok=True)
    target = dest / f.name
    if target.exists():
        stem, suf, i = f.stem, f.suffix, 2
        while target.exists():
            target = dest / f"{stem} ({i}){suf}"
            i += 1
    shutil.move(str(f), str(target))
    ctx.log(f"  ✓ {f.name} → {dest}")


def _ff_repip(ctx: Ctx, lay: Layout, catalog: dict) -> None:
    (lay.facefusion / "venv" / ".photoai-pip").unlink(missing_ok=True)
    comp._facefusion_pip(ctx, lay, catalog, comp.facefusion_version(lay))


def _ff_downgrade(ctx: Ctx, lay: Layout, catalog: dict) -> None:
    (lay.facefusion / "venv" / ".photoai-pip").unlink(missing_ok=True)
    comp.install_facefusion(ctx, lay, catalog, version=catalog["facefusion"]["version"])


def _ff_redownload(ctx: Ctx, lay: Layout, catalog: dict, files: list[Path]) -> None:
    for p in files:
        p.unlink(missing_ok=True)
        p.with_suffix(".hash").unlink(missing_ok=True)
    if comp.facefusion_installed(lay):
        comp.prefetch_facefusion_models(ctx, lay, catalog)


def fix_all(ctx: Ctx, issues: list[Issue]) -> int:
    done = 0
    seen = set()
    for i in issues:
        if i.fix is None:
            continue
        key = i.id.split(":")[0] if i.id in ("fooocus_support",) else i.id
        if key in seen:
            continue
        seen.add(key)
        ctx.check()
        ctx.log(f"▸ Düzeltiliyor: {i.title}")
        i.fix(ctx)
        done += 1
    return done
