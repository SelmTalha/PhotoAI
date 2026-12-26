"""Katalog: hangi bileşenin hangi sürümü, hangi model nereden iner.

Uygulamayla gelen catalog.json her zaman vardır. GitHub'daki güncel katalog indirilebilirse
(daha yeni 'updated' tarihli ve aynı şema) o kullanılır; böylece denenmiş yeni sürümler ve modeller
uygulamayı yeniden kurmadan gelir.
"""

from __future__ import annotations

import json
from pathlib import Path

from . import REMOTE_CATALOG
from .jobs import fetch_text
from .paths import Layout, bundled

SCHEMA = 1


def _read(p: Path) -> dict | None:
    try:
        data = json.loads(p.read_text(encoding="utf-8"))
        return data if data.get("schema") == SCHEMA else None
    except (OSError, ValueError):
        return None


def load(layout: Layout) -> dict:
    base = _read(bundled("catalog.json")) or {}
    cached = _read(layout.manager_data / "catalog.json")
    if cached and cached.get("updated", "") > base.get("updated", ""):
        return cached
    return base


def refresh(layout: Layout) -> tuple[dict, bool]:
    """GitHub'daki kataloğu dener. (katalog, yenilendi_mi) döner; ağ yoksa sessizce yerel olanı kullanır."""
    current = load(layout)
    try:
        data = json.loads(fetch_text(REMOTE_CATALOG, timeout=10))
    except Exception:
        return current, False
    if data.get("schema") != SCHEMA or data.get("updated", "") <= current.get("updated", ""):
        return current, False
    layout.manager_data.mkdir(parents=True, exist_ok=True)
    (layout.manager_data / "catalog.json").write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    return data, True


def model_dir(layout: Layout, item: dict) -> Path:
    kind, family = item.get("kind"), item.get("family", "sdxl")
    if family == "vision":
        return layout.models / "vision"
    if family == "flux":
        return layout.flux / "loras" if kind == "lora" else layout.flux
    return {
        "checkpoint": layout.sdxl / "checkpoints",
        "lora": layout.sdxl / "loras",
        "embedding": layout.sdxl / "embeddings",
        "vae": layout.sdxl / "vae",
        "inpaint": layout.sdxl / "inpaint",
        "controlnet": layout.sdxl / "controlnet",
        "upscale": layout.sdxl / "upscale_models",
    }.get(kind, layout.sdxl / "checkpoints")


def model_path(layout: Layout, item: dict) -> Path:
    return model_dir(layout, item) / item["file"]


def models_in_group(catalog: dict, group: str) -> list[dict]:
    return [m for m in catalog.get("models", []) if m.get("group") == group]


def find_model(catalog: dict, model_id: str) -> dict | None:
    return next((m for m in catalog.get("models", []) if m.get("id") == model_id), None)
