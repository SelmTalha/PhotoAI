"""Photo AI klasör düzeni. Tek yerden çözülür; uygulama, kurulum ve onarım aynı yolları kullanır.

    <kök>\\
      PhotoAI.exe                 başlatıcı
      ModelManager\\              bu uygulama (PyInstaller)
      server\\  web\\dist\\        Photo AI'ın kendisi
      runtime\\node  ffmpeg  python  7zr.exe   indirilen çalışma zamanları
      engines\\fooocus  facefusion             indirilen motorlar
      models\\sdxl  flux  facefusion           modeller
"""

from __future__ import annotations

import os
import sys
from pathlib import Path

SDXL_SUBDIRS = (
    "checkpoints", "loras", "embeddings", "vae", "vae_approx", "inpaint", "controlnet",
    "clip_vision", "prompt_expansion", "upscale_models", "safety_checker", "sam",
)


def default_root() -> Path:
    env = os.environ.get("PHOTOAI_ROOT")
    if env:
        return Path(env).resolve()
    if getattr(sys, "frozen", False):
        # <kök>\ModelManager\ModelManager.exe
        return Path(sys.executable).resolve().parent.parent
    return Path(__file__).resolve().parents[1]


def bundled(name: str) -> Path:
    """Uygulamayla gelen dosya (catalog.json, ff_prefetch.py, simgeler)."""
    base = Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parent))
    p = base / "manager" / name if (base / "manager" / name).exists() else base / name
    return p


class Layout:
    def __init__(self, root: Path | str | None = None):
        self.root = Path(root).resolve() if root else default_root()

    # --- çalışma zamanları ---
    @property
    def runtime(self) -> Path: return self.root / "runtime"
    @property
    def sevenzip(self) -> Path: return self.runtime / "7zr.exe"
    @property
    def node_dir(self) -> Path: return self.runtime / "node"
    @property
    def node_exe(self) -> Path: return self.node_dir / "node.exe"
    @property
    def npm_cli(self) -> Path: return self.node_dir / "node_modules" / "npm" / "bin" / "npm-cli.js"
    @property
    def ffmpeg_dir(self) -> Path: return self.runtime / "ffmpeg"
    @property
    def ffmpeg_exe(self) -> Path: return self.ffmpeg_dir / "bin" / "ffmpeg.exe"
    @property
    def python_dir(self) -> Path: return self.runtime / "python"
    @property
    def python_exe(self) -> Path: return self.python_dir / "python.exe"

    # --- motorlar ---
    @property
    def engines(self) -> Path: return self.root / "engines"
    @property
    def fooocus(self) -> Path: return self.engines / "fooocus"
    @property
    def fooocus_py(self) -> Path: return self.fooocus / "python_embeded" / "python.exe"
    @property
    def fooocus_code(self) -> Path: return self.fooocus / "Fooocus"
    @property
    def facefusion(self) -> Path: return self.engines / "facefusion"
    @property
    def ff_py(self) -> Path: return self.facefusion / "venv" / "Scripts" / "python.exe"
    @property
    def ff_assets_link(self) -> Path: return self.facefusion / ".assets" / "models"

    # --- modeller ---
    @property
    def models(self) -> Path: return self.root / "models"
    @property
    def sdxl(self) -> Path: return self.models / "sdxl"
    @property
    def flux(self) -> Path: return self.models / "flux"
    @property
    def ff_models(self) -> Path: return self.models / "facefusion"
    @property
    def incompatible(self) -> Path: return self.models / "_uyumsuz"

    # --- uygulama ---
    @property
    def server(self) -> Path: return self.root / "server"
    @property
    def web_dist(self) -> Path: return self.root / "web" / "dist"
    @property
    def data(self) -> Path: return self.server / "data"
    @property
    def manager_data(self) -> Path: return self.data / "manager"

    @property
    def pending_setup(self) -> Path: return self.manager_data / "kurulum-suruyor.json"
    @property
    def logs(self) -> Path: return self.root / "logs"
    @property
    def cache(self) -> Path: return self.root / ".indirilenler"

    def sdxl_dir(self, sub: str) -> Path:
        return self.sdxl / sub

    def ensure_dirs(self) -> None:
        for sub in SDXL_SUBDIRS:
            (self.sdxl / sub).mkdir(parents=True, exist_ok=True)
        (self.flux / "loras").mkdir(parents=True, exist_ok=True)
        self.ff_models.mkdir(parents=True, exist_ok=True)
        self.manager_data.mkdir(parents=True, exist_ok=True)
        self.logs.mkdir(parents=True, exist_ok=True)

    def env_with_runtimes(self) -> dict:
        """Alt süreçler için PATH: kurulumun çalışma zamanları önce gelir."""
        env = dict(os.environ)
        extra = [str(p) for p in (self.ffmpeg_dir / "bin", self.node_dir) if p.is_dir()]
        if extra:
            env["PATH"] = os.pathsep.join(extra + [env.get("PATH", "")])
        env["PYTHONIOENCODING"] = "utf-8"
        env["PYTHONUTF8"] = "1"
        env.pop("PYTHONHOME", None)
        env.pop("PYTHONPATH", None)
        return env
