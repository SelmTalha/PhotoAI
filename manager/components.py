"""Bileşenler: durum, kurulum, güncelleme. Her kurulum adımı tekrar çalıştırılabilir; kurulu olan atlanır."""

from __future__ import annotations

import ctypes
import json
import os
import re
import shutil
import subprocess
import time
from dataclasses import dataclass, field
from pathlib import Path

from . import catalog as cat
from .jobs import (Ctx, JobError, download, extract_zip, fetch_json, fetch_text, free_space, human,
                   is_junction, junction_target, make_junction, rmtree, run)
from .paths import SDXL_SUBDIRS, Layout, bundled

GB = 1024 ** 3


# ---------------------------------------------------------------- yardımcılar
def _read_json(p: Path) -> dict:
    try:
        return json.loads(p.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}


def _write_json(p: Path, data: dict) -> None:
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")


def _stamp(dir_: Path) -> Path:
    return dir_ / ".photoai.json"


def need_space(ctx: Ctx, where: Path, needed: int, label: str) -> None:
    free = free_space(where)
    if free < needed:
        raise JobError(f"{label} için diskte yer yok: {human(needed)} gerekiyor, {human(free)} boş.")


def version_tuple(v: str) -> tuple:
    return tuple(int(x) for x in re.findall(r"\d+", v or "")[:4]) or (0,)


# ---------------------------------------------------------------- sürüm algılama
def node_version(lay: Layout) -> str:
    if lay.node_exe.is_file():
        return _read_json(_stamp(lay.node_dir)).get("version") or _cmd_out([str(lay.node_exe), "-v"])
    return ""


def system_node_version() -> str:
    exe = shutil.which("node")
    return _cmd_out([exe, "-v"]) if exe else ""


def _cmd_out(args: list[str]) -> str:
    try:
        r = subprocess.run(args, capture_output=True, text=True, timeout=15,
                           creationflags=subprocess.CREATE_NO_WINDOW)
        return (r.stdout or r.stderr).strip().splitlines()[0] if (r.stdout or r.stderr).strip() else ""
    except (OSError, subprocess.SubprocessError, IndexError):
        return ""


def ffmpeg_ok(lay: Layout) -> bool:
    return lay.ffmpeg_exe.is_file() or bool(shutil.which("ffmpeg"))


def ffmpeg_version(lay: Layout) -> str:
    st = _read_json(_stamp(lay.ffmpeg_dir))
    return st.get("version", "") if st else ""


def python_version(lay: Layout) -> str:
    return _read_json(_stamp(lay.python_dir)).get("version", "") if lay.python_exe.is_file() else ""


def fooocus_version(lay: Layout) -> str:
    f = lay.fooocus_code / "fooocus_version.py"
    try:
        m = re.search(r"version\s*=\s*['\"]([^'\"]+)", f.read_text(encoding="utf-8"))
        return m.group(1) if m else ""
    except OSError:
        return ""


def fooocus_installed(lay: Layout) -> bool:
    return lay.fooocus_py.is_file() and (lay.fooocus_code / "modules").is_dir()


def facefusion_version(lay: Layout) -> str:
    f = lay.facefusion / "facefusion" / "metadata.py"
    try:
        m = re.search(r"'version'\s*:\s*'([^']+)'", f.read_text(encoding="utf-8"))
        return m.group(1) if m else ""
    except OSError:
        return ""


def facefusion_installed(lay: Layout) -> bool:
    return lay.ff_py.is_file() and (lay.facefusion / "facefusion.py").is_file()


def pip_package_version(site_packages: Path, dist_name: str) -> str:
    norm = dist_name.lower().replace("-", "_")
    try:
        for d in site_packages.glob("*.dist-info"):
            name, _, ver = d.name[:-10].rpartition("-")
            if name.lower().replace("-", "_") == norm:
                return ver
    except OSError:
        pass
    return ""


def ff_site_packages(lay: Layout) -> Path:
    return lay.facefusion / "venv" / "Lib" / "site-packages"


def nvidia_gpu() -> str:
    try:
        r = subprocess.run(["powershell", "-NoProfile", "-Command",
                            "(Get-CimInstance Win32_VideoController | Where-Object Name -match 'NVIDIA' | "
                            "Select-Object -First 1).Name"], capture_output=True, text=True, timeout=20,
                           creationflags=subprocess.CREATE_NO_WINDOW)
        return r.stdout.strip()
    except (OSError, subprocess.SubprocessError):
        return ""


# ---------------------------------------------------------------- durum özeti
@dataclass
class Status:
    key: str
    name: str
    installed: bool
    version: str = ""
    wanted: str = ""
    detail: str = ""
    extra: dict = field(default_factory=dict)

    @property
    def outdated(self) -> bool:
        return self.installed and bool(self.wanted) and version_tuple(self.version) < version_tuple(self.wanted)


def statuses(lay: Layout, catalog: dict) -> list[Status]:
    rt = catalog.get("runtimes", {})
    out = []
    fv = fooocus_version(lay)
    out.append(Status("fooocus", "Fooocus (SDXL motoru)", fooocus_installed(lay), fv,
                      catalog.get("fooocus", {}).get("version", ""),
                      str(lay.fooocus) if fooocus_installed(lay) else "Görsel üretimi için gerekli"))
    ffv = facefusion_version(lay)
    out.append(Status("facefusion", "FaceFusion", facefusion_installed(lay), ffv,
                      catalog.get("facefusion", {}).get("version", ""),
                      str(lay.facefusion) if facefusion_installed(lay) else "Yüz bulma ve yüz değiştirme için"))
    nv = node_version(lay)
    sysn = system_node_version() if not nv else ""
    out.append(Status("node", "Node.js", bool(nv or sysn), nv or sysn, "",
                      "Photo AI sunucusu" + (" (sistemdeki)" if sysn and not nv else "")))
    out.append(Status("ffmpeg", "FFmpeg", ffmpeg_ok(lay), ffmpeg_version(lay) or ("sistemde" if shutil.which("ffmpeg") and not lay.ffmpeg_exe.is_file() else ""),
                      "", "FaceFusion'ın gerektirdiği medya aracı"))
    out.append(Status("python", "Python (FaceFusion)", lay.python_exe.is_file(), python_version(lay),
                      rt.get("python", {}).get("version", ""), "FaceFusion'ın Python ortamı"))
    return out


# ---------------------------------------------------------------- çalışma zamanları
def ensure_7zip(ctx: Ctx, lay: Layout, catalog: dict) -> Path:
    if not lay.sevenzip.is_file():
        download(ctx, catalog["runtimes"]["sevenzip"]["url"], lay.sevenzip, label="7zr.exe")
    return lay.sevenzip


def latest_node(catalog: dict) -> str:
    spec = catalog["runtimes"]["node"]
    try:
        index = fetch_json(spec["index"])
        for item in index:
            v = item.get("version", "")
            if v.startswith(f"v{spec['major']}.") and "win-x64-zip" in item.get("files", []):
                return v
    except Exception:
        pass
    return spec["fallback"]


def install_node(ctx: Ctx, lay: Layout, catalog: dict, force: bool = False) -> None:
    ctx.log("▸ Node.js")
    spec = catalog["runtimes"]["node"]
    version = latest_node(catalog)
    if not force and lay.node_exe.is_file() and node_version(lay) == version:
        ctx.log(f"  • Node.js {version} zaten kurulu")
        return
    name = f"node-{version}-win-x64.zip"
    sha = None
    try:
        for line in fetch_text(spec["shasums"].format(version=version)).splitlines():
            if line.endswith("  " + name):
                sha = line.split()[0]
    except Exception:
        ctx.log("  ! SHASUMS256.txt okunamadı; yalnızca boyut denetlenecek")
    zpath = download(ctx, spec["url"].format(version=version), lay.cache / name, sha256=sha, label=name)
    tmp = lay.runtime / "node.new"
    rmtree(tmp)
    extract_zip(ctx, zpath, tmp, label="Node.js")
    rmtree(lay.node_dir)
    os.replace(tmp, lay.node_dir)
    _write_json(_stamp(lay.node_dir), {"version": version, "installedAt": time.strftime("%Y-%m-%dT%H:%M:%S")})
    zpath.unlink(missing_ok=True)
    ctx.log(f"  ✓ Node.js {version} kuruldu")


def install_ffmpeg(ctx: Ctx, lay: Layout, catalog: dict, force: bool = False) -> None:
    ctx.log("▸ FFmpeg")
    if lay.ffmpeg_exe.is_file() and not force:
        ctx.log("  • FFmpeg zaten kurulu")
        return
    spec = catalog["runtimes"]["ffmpeg"]
    zpath = download(ctx, spec["url"], lay.cache / "ffmpeg.zip", label="FFmpeg")
    tmp = lay.runtime / "ffmpeg.new"
    rmtree(tmp)
    extract_zip(ctx, zpath, tmp, label="FFmpeg")
    if not (tmp / "bin" / "ffmpeg.exe").is_file():
        raise JobError("FFmpeg arşivinde bin\\ffmpeg.exe bulunamadı.")
    rmtree(lay.ffmpeg_dir)
    os.replace(tmp, lay.ffmpeg_dir)
    _write_json(_stamp(lay.ffmpeg_dir), {"version": time.strftime("%Y-%m-%d"), "url": spec["url"]})
    zpath.unlink(missing_ok=True)
    ctx.log("  ✓ FFmpeg kuruldu")


def install_python(ctx: Ctx, lay: Layout, catalog: dict, force: bool = False) -> None:
    ctx.log("▸ Python (FaceFusion için)")
    spec = catalog["runtimes"]["python"]
    version = spec["version"]
    if not force and lay.python_exe.is_file() and python_version(lay) == version:
        ctx.log(f"  • Python {version} zaten kurulu")
        return
    zpath = download(ctx, spec["url"].format(version=version), lay.cache / f"python.{version}.nupkg",
                     label=f"Python {version}")
    tmp = lay.runtime / "python.new"
    rmtree(tmp)
    extract_zip(ctx, zpath, tmp, member_prefix="tools/", label="Python")
    if not (tmp / "python.exe").is_file():
        raise JobError("Python paketinde python.exe bulunamadı.")
    rmtree(lay.python_dir)
    os.replace(tmp, lay.python_dir)
    _write_json(_stamp(lay.python_dir), {"version": version})
    zpath.unlink(missing_ok=True)
    ctx.log(f"  ✓ Python {version} kuruldu ({lay.python_dir})")


# ---------------------------------------------------------------- model klasör düzeni
def organize_legacy_models(ctx: Ctx, lay: Layout) -> int:
    """Fooocus'un kendi models klasörüne konmuş dosyaları models\\sdxl düzenine taşır (üzerine yazmaz)."""
    src_root = lay.fooocus_code / "models"
    moved = 0
    for sub in SDXL_SUBDIRS:
        moved += _merge_move(src_root / sub, lay.sdxl / sub)
    legacy_flux = lay.models / "flux_loras"
    moved += _merge_move(legacy_flux, lay.flux / "loras")
    if legacy_flux.is_dir() and not any(legacy_flux.iterdir()):
        legacy_flux.rmdir()
    if src_root.is_dir():
        (src_root / "BURAYA_MODEL_KOYMAYIN.txt").write_text(
            f"Photo AI modelleri şu klasörde: {lay.sdxl}\r\nSDXL modelleri: models\\sdxl\\checkpoints\r\n"
            "SDXL LoRA'ları: models\\sdxl\\loras\r\nFLUX LoRA'ları: models\\flux\\loras\r\n", encoding="utf-8")
    if moved:
        ctx.log(f"  ✓ {moved} öğe models\\sdxl düzenine taşındı")
    return moved


def _merge_move(src: Path, dst: Path) -> int:
    if not src.is_dir():
        dst.mkdir(parents=True, exist_ok=True)
        return 0
    dst.mkdir(parents=True, exist_ok=True)
    n = 0
    for item in list(src.iterdir()):
        target = dst / item.name
        if item.is_dir() and target.is_dir():
            n += _merge_move(item, target)
            try:
                item.rmdir()
            except OSError:
                pass
        elif not target.exists():
            shutil.move(str(item), str(target))
            n += 1
    return n


# ---------------------------------------------------------------- Fooocus
def install_fooocus(ctx: Ctx, lay: Layout, catalog: dict, force_code: bool = False) -> None:
    spec = catalog["fooocus"]
    want = spec["version"]
    ctx.log(f"▸ Fooocus {want} (SDXL motoru)")
    lay.ensure_dirs()
    if not lay.fooocus_py.is_file():
        need_space(ctx, lay.root, int(spec["base"]["size"] * 2.6), "Fooocus")
        sz = ensure_7zip(ctx, lay, catalog)
        archive = download(ctx, spec["base"]["url"], lay.cache / Path(spec["base"]["url"]).name,
                           size=spec["base"].get("size"), label="Fooocus Windows paketi")
        tmp = lay.engines / "fooocus.new"
        rmtree(tmp)
        tmp.mkdir(parents=True)
        ctx.log("  Fooocus paketi açılıyor (birkaç dakika sürebilir)…")
        ctx.progress(-1, "Fooocus paketi açılıyor…")
        run(ctx, [str(sz), "x", str(archive), f"-o{tmp}", "-y", "-bsp1", "-bso0"], label="7-Zip")
        inner = next((p for p in [tmp] + [d for d in tmp.iterdir() if d.is_dir()]
                      if (p / "python_embeded" / "python.exe").is_file()), None)
        if inner is None:
            raise JobError("Fooocus paketinde python_embeded bulunamadı.")
        if lay.fooocus.exists():
            # yarım kalmış eski kurulum: kodu koru, gömülü Python'u yenile
            rmtree(lay.fooocus)
        os.replace(inner, lay.fooocus)
        rmtree(tmp)
        archive.unlink(missing_ok=True)
        ctx.log("  ✓ Gömülü Python ve PyTorch hazır")
    have = fooocus_version(lay)
    if force_code or version_tuple(have) < version_tuple(want):
        update_fooocus_code(ctx, lay, catalog, want)
    else:
        ctx.log(f"  • Fooocus kodu {have} (güncel)")
    organize_legacy_models(ctx, lay)
    _fooocus_pip(ctx, lay, catalog)
    ctx.log("  Fooocus'un yardımcı dosyaları")
    for f in spec.get("support_files", []):
        download(ctx, f["url"], lay.root / f["dir"] / f["file"], size=f.get("size"), sha256=f.get("sha256"),
                 label=f["file"])
    _write_json(_stamp(lay.fooocus), {"version": fooocus_version(lay), "installedAt": time.strftime("%Y-%m-%dT%H:%M:%S")})
    ctx.log(f"  ✓ Fooocus {fooocus_version(lay)} hazır")


def update_fooocus_code(ctx: Ctx, lay: Layout, catalog: dict, version: str) -> None:
    spec = catalog["fooocus"]
    ctx.log(f"  Fooocus kodu {version} sürümüne getiriliyor")
    zpath = download(ctx, spec["code_url"].format(version=version), lay.cache / f"Fooocus-{version}.zip",
                     label=f"Fooocus {version} kaynak kodu")
    new = lay.fooocus / "Fooocus.new"
    rmtree(new)
    extract_zip(ctx, zpath, new, label="Fooocus kodu")
    old = lay.fooocus_code
    if old.is_dir():
        organize_legacy_models(ctx, lay)  # eski kodun models klasöründeki dosyalar kaybolmasın
        for keep in ("config.txt",):
            if (old / keep).is_file():
                shutil.copy2(old / keep, new / keep)
        rmtree(old)
    os.replace(new, old)
    zpath.unlink(missing_ok=True)


def _fooocus_pip(ctx: Ctx, lay: Layout, catalog: dict) -> None:
    stamp = _read_json(_stamp(lay.fooocus))
    req = lay.fooocus_code / "requirements_versions.txt"
    key = f"{fooocus_version(lay)}|{'|'.join(catalog['fooocus'].get('extra_pip', []))}"
    if stamp.get("pip") == key:
        ctx.log("  • Python paketleri güncel")
        return
    ctx.log("  Fooocus Python paketleri denetleniyor")
    args = [str(lay.fooocus_py), "-s", "-m", "pip", "install", "--no-warn-script-location",
            "--disable-pip-version-check", "-r", str(req), *catalog["fooocus"].get("extra_pip", [])]
    run(ctx, args, cwd=lay.fooocus_code, env=lay.env_with_runtimes(), label="pip",
        quiet_patterns=[r"^Requirement already satisfied"])
    stamp["pip"] = key
    _write_json(_stamp(lay.fooocus), stamp)


# ---------------------------------------------------------------- FaceFusion
def install_facefusion(ctx: Ctx, lay: Layout, catalog: dict, version: str | None = None,
                       with_models: bool = True) -> None:
    spec = catalog["facefusion"]
    want = version or spec["version"]
    ctx.log(f"▸ FaceFusion {want}")
    lay.ensure_dirs()
    install_python(ctx, lay, catalog)
    install_ffmpeg(ctx, lay, catalog)
    have = facefusion_version(lay)
    if have != want or not (lay.facefusion / "facefusion.py").is_file():
        need_space(ctx, lay.root, 6 * GB, "FaceFusion")
        zpath = download(ctx, spec["url"].format(version=want), lay.cache / f"facefusion-{want}.zip",
                         label=f"FaceFusion {want}")
        new = lay.engines / "facefusion.new"
        rmtree(new)
        extract_zip(ctx, zpath, new, label="FaceFusion")
        if lay.facefusion.is_dir():
            venv = lay.facefusion / "venv"
            if venv.is_dir():
                os.replace(venv, new / "venv")  # paketler yeniden indirilmesin; pip farkı kurar
            if is_junction(lay.ff_assets_link):
                os.rmdir(lay.ff_assets_link)
            rmtree(lay.facefusion)
        os.replace(new, lay.facefusion)
        zpath.unlink(missing_ok=True)
        ctx.log(f"  ✓ FaceFusion {want} kodu yerinde")
    else:
        ctx.log(f"  • FaceFusion {have} kodu zaten var")
    if not lay.ff_py.is_file():
        ctx.log("  Python sanal ortamı oluşturuluyor")
        run(ctx, [str(lay.python_exe), "-m", "venv", str(lay.facefusion / "venv")], env=lay.env_with_runtimes(),
            label="venv")
    _facefusion_pip(ctx, lay, catalog, want)
    link_facefusion_models(ctx, lay)
    if with_models:
        prefetch_facefusion_models(ctx, lay, catalog)
    (lay.facefusion / "venv" / ".photoai-ok").write_text(time.strftime("%Y-%m-%dT%H:%M:%S"), encoding="utf-8")
    ctx.log(f"  ✓ FaceFusion {facefusion_version(lay)} hazır")


def _facefusion_pip(ctx: Ctx, lay: Layout, catalog: dict, version: str) -> None:
    spec = catalog["facefusion"]
    stamp_file = lay.facefusion / "venv" / ".photoai-pip"
    key = f"{version}|{'|'.join(spec.get('extra_pip', []))}"
    if stamp_file.is_file() and stamp_file.read_text(encoding="utf-8").strip() == key:
        ctx.log("  • FaceFusion Python paketleri güncel")
        return
    skip = re.compile(spec.get("skip_requirements", "^$"))
    req = [ln.strip() for ln in (lay.facefusion / "requirements.txt").read_text(encoding="utf-8").splitlines()
           if ln.strip() and not ln.startswith("#") and not skip.search(ln.strip())]
    req_file = lay.cache / "facefusion-requirements.txt"
    req_file.parent.mkdir(parents=True, exist_ok=True)
    req_file.write_text("\n".join(req) + "\n", encoding="utf-8")
    env = lay.env_with_runtimes()
    run(ctx, [str(lay.ff_py), "-m", "pip", "install", "--disable-pip-version-check", "-q", "--upgrade", "pip"],
        env=env, label="pip")
    ctx.log("  FaceFusion paketleri kuruluyor (CUDA çalışma zamanı dahil, ~3 GB; sürebilir)")
    # Hep CPU sürümü gelmesin: onnxruntime (CPU) kaldırılıp yalnızca GPU sürümü kalır
    run(ctx, [str(lay.ff_py), "-m", "pip", "uninstall", "-y", "onnxruntime"], env=env, label="pip", ok_codes=(0, 1))
    run(ctx, [str(lay.ff_py), "-m", "pip", "install", "--disable-pip-version-check", "--progress-bar", "on",
              "-r", str(req_file), *spec.get("extra_pip", [])], env=env, label="pip",
        quiet_patterns=[r"^Requirement already satisfied", r"^\s*Using cached"])
    stamp_file.write_text(key, encoding="utf-8")


def link_facefusion_models(ctx: Ctx, lay: Layout) -> None:
    link = lay.ff_assets_link
    target = lay.ff_models
    if is_junction(link) and junction_target(link) and _same(junction_target(link), target):
        return
    make_junction(link, target)
    ctx.log(f"  ✓ FaceFusion modelleri → {target}")


def _same(a: Path, b: Path) -> bool:
    norm = lambda p: str(p).replace("\\\\?\\", "").rstrip("\\/").lower()
    return norm(a) == norm(b.resolve())


def prefetch_facefusion_models(ctx: Ctx, lay: Layout, catalog: dict) -> None:
    spec = catalog["facefusion"]["default_models"]
    missing = [f for f in spec.get("files", []) if not (lay.ff_models / f).is_file()]
    if not missing:
        ctx.log("  • FaceFusion varsayılan modelleri zaten var")
        return
    ctx.log(f"  FaceFusion varsayılan modelleri indiriliyor ({len(missing)} dosya, resmi FaceFusion deposundan)")
    script = lay.server / "ff_prefetch.py"
    if not script.is_file():
        script = bundled("ff_prefetch.py")
    args = [str(lay.ff_py), str(script), "--facefusion", str(lay.facefusion),
            "--processors", *spec["processors"], "--", *spec.get("args", [])]
    run(ctx, args, cwd=lay.facefusion, env=lay.env_with_runtimes(), label="FaceFusion modelleri")
    still = [f for f in spec.get("files", []) if not (lay.ff_models / f).is_file()]
    if still:
        raise JobError("Şu FaceFusion modelleri indirilemedi: " + ", ".join(still))
    ctx.log("  ✓ FaceFusion varsayılan modelleri hazır")


# ---------------------------------------------------------------- Photo AI uygulama dosyaları
def app_ok(lay: Layout) -> dict:
    return {
        "server": (lay.server / "index.mjs").is_file(),
        "server_modules": (lay.server / "node_modules" / "express").is_dir(),
        "web": (lay.web_dist / "index.html").is_file(),
    }


def repair_app(ctx: Ctx, lay: Layout, catalog: dict) -> None:
    ctx.log("▸ Photo AI sunucu paketleri")
    if not lay.node_exe.is_file():
        install_node(ctx, lay, catalog)
    if not (lay.server / "package.json").is_file():
        raise JobError("server\\package.json yok: Photo AI dosyaları eksik. Kurulumu yeniden çalıştırın.")
    run(ctx, [str(lay.node_exe), str(lay.npm_cli), "ci", "--omit=dev", "--no-audit", "--no-fund"],
        cwd=lay.server, env=lay.env_with_runtimes(), label="npm")
    ctx.log("  ✓ Sunucu paketleri kuruldu")


def prepare_user_folders(ctx: Ctx) -> None:
    docs = _known_folder("{FDD39AD0-238F-46AF-ADB4-6C85480369C7}") or Path.home() / "Documents"
    pics = _known_folder("{33E28130-4E1E-4676-835A-98395C3BC3BB}") or Path.home() / "Pictures"
    for p in (docs / "Photo AI Projeleri", pics / "PhotoAI"):
        p.mkdir(parents=True, exist_ok=True)
    ctx.log(f"  ✓ Projeler: {docs / 'Photo AI Projeleri'}  ·  Görseller: {pics / 'PhotoAI'}")


def _known_folder(guid: str) -> Path | None:
    try:
        from ctypes import wintypes

        class GUID(ctypes.Structure):
            _fields_ = [("Data1", wintypes.DWORD), ("Data2", wintypes.WORD), ("Data3", wintypes.WORD),
                        ("Data4", ctypes.c_ubyte * 8)]
        g = GUID()
        ctypes.oledll.ole32.CLSIDFromString(guid, ctypes.byref(g))
        out = ctypes.c_wchar_p()
        ctypes.windll.shell32.SHGetKnownFolderPath(ctypes.byref(g), 0, None, ctypes.byref(out))
        p = Path(out.value)
        ctypes.windll.ole32.CoTaskMemFree(out)
        return p
    except Exception:
        return None


# ---------------------------------------------------------------- modeller
def vision_advice() -> tuple[str, str]:
    """İsteğe bağlı betimleme modeli önerisi: (katalog kimliği ya da '', açıklama). Eşikler server/vision.mjs ile aynı."""
    name, mb = "", 0
    try:
        out = subprocess.run(["nvidia-smi", "--query-gpu=name,memory.total", "--format=csv,noheader,nounits"],
                             capture_output=True, text=True, timeout=6, creationflags=0x08000000).stdout
        name, total = [x.strip() for x in out.splitlines()[0].split(",")]
        mb = int(total)
    except (OSError, ValueError, IndexError, subprocess.SubprocessError):
        pass
    if mb >= 5632:
        return "vision_large", f"{name} ({round(mb / 1024)} GB): büyük model önerilir."
    if mb >= 3584:
        return "vision_small", f"{name} ({round(mb / 1024)} GB): küçük model önerilir."
    return "vision_small", "En az 4 GB bellekli NVIDIA kart bulunamadı: küçük model önerilir."


def download_model(ctx: Ctx, lay: Layout, catalog: dict, item: dict) -> Path:
    lay.ensure_dirs()
    dest = cat.model_path(lay, item)
    if dest.is_file() and dest.stat().st_size == item.get("size", dest.stat().st_size):
        ctx.log(f"  • {item['name']} zaten kurulu")
    else:
        need_space(ctx, dest.parent, int(item.get("size", 0) * 1.05), item["name"])
        download(ctx, item["url"], dest, size=item.get("size"), sha256=item.get("sha256"), label=item["name"])
    for other in item.get("with", []):
        extra = cat.find_model(catalog, other)
        if extra:
            download_model(ctx, lay, catalog, extra)
    return dest


def model_installed(lay: Layout, item: dict) -> bool:
    p = cat.model_path(lay, item)
    return p.is_file() and (not item.get("size") or p.stat().st_size == item["size"])


# ---------------------------------------------------------------- güncellemeler
@dataclass
class Update:
    key: str
    name: str
    current: str
    available: str
    note: str = ""
    experimental: bool = False
    auto: bool = True   # otomatik güncellemede kendiliğinden uygulanır mı


def check_updates(lay: Layout, catalog: dict, upstream: bool = True) -> list[Update]:
    ups: list[Update] = []
    fv = fooocus_version(lay)
    want = catalog["fooocus"]["version"]
    if fooocus_installed(lay) and version_tuple(fv) < version_tuple(want):
        ups.append(Update("fooocus", "Fooocus", fv, want, "Photo AI ile denenmiş sürüm"))
    ffv = facefusion_version(lay)
    ffwant = catalog["facefusion"]["version"]
    if facefusion_installed(lay) and version_tuple(ffv) < version_tuple(ffwant):
        ups.append(Update("facefusion", "FaceFusion", ffv, ffwant, "Photo AI ile denenmiş sürüm"))
    if facefusion_installed(lay):
        ort = pip_package_version(ff_site_packages(lay), "onnxruntime_gpu")
        pin = catalog["facefusion"].get("onnxruntime_pin", "")
        if pin and ort and ort != pin:
            ups.append(Update("facefusion_pkgs", "FaceFusion paketleri (onnxruntime-gpu)", ort, pin,
                              "Denenmiş paket sürümlerine döner"))
    if lay.node_exe.is_file():
        nv = node_version(lay)
        latest = latest_node(catalog)
        if version_tuple(nv) < version_tuple(latest):
            ups.append(Update("node", "Node.js", nv, latest, f"{catalog['runtimes']['node']['major']}.x LTS güvenlik güncellemesi"))
    pv = python_version(lay)
    pwant = catalog["runtimes"]["python"]["version"]
    if lay.python_exe.is_file() and pv and version_tuple(pv) < version_tuple(pwant):
        ups.append(Update("python", "Python (FaceFusion)", pv, pwant))
    for item in catalog.get("models", []):
        p = cat.model_path(lay, item)
        if p.is_file() and item.get("size") and p.stat().st_size != item["size"]:
            ups.append(Update("model:" + item["id"], item["name"], f"{p.stat().st_size:,} B".replace(",", "."),
                              f"{item['size']:,} B".replace(",", "."),
                              "Yerel dosya katalogdakinden farklı; resmi sürüm indirilir", auto=False))
    if upstream and facefusion_installed(lay):
        try:
            tag = fetch_json(catalog["facefusion"]["latest_api"], timeout=10).get("tag_name", "")
            if tag and version_tuple(tag) > version_tuple(ffwant) and version_tuple(tag) > version_tuple(ffv):
                ups.append(Update("facefusion_latest", "FaceFusion (en yeni)", ffv, tag,
                                  "Henüz Photo AI ile denenmedi; köprü uyumsuz olabilir", experimental=True, auto=False))
        except Exception:
            pass
    return ups


def apply_update(ctx: Ctx, lay: Layout, catalog: dict, up: Update) -> None:
    if up.key == "fooocus":
        install_fooocus(ctx, lay, catalog, force_code=True)
    elif up.key in ("facefusion", "facefusion_pkgs"):
        if up.key == "facefusion_pkgs":
            (lay.facefusion / "venv" / ".photoai-pip").unlink(missing_ok=True)
        install_facefusion(ctx, lay, catalog)
    elif up.key == "facefusion_latest":
        (lay.facefusion / "venv" / ".photoai-pip").unlink(missing_ok=True)
        install_facefusion(ctx, lay, catalog, version=up.available)
    elif up.key == "node":
        install_node(ctx, lay, catalog, force=True)
    elif up.key == "python":
        install_python(ctx, lay, catalog, force=True)
        rmtree(lay.facefusion / "venv")
        install_facefusion(ctx, lay, catalog)
    elif up.key.startswith("model:"):
        item = cat.find_model(catalog, up.key[6:])
        if item:
            cat.model_path(lay, item).unlink(missing_ok=True)
            download_model(ctx, lay, catalog, item)


# ---------------------------------------------------------------- tam kurulum (Setup sihirbazından)
SETUP_COMPONENTS = ("fooocus", "default_model", "standard_loras", "facefusion")


def setup_plan(lay: Layout, catalog: dict, components: list[str]) -> list[tuple[str, callable]]:
    steps: list[tuple[str, callable]] = [
        ("Klasörler", lambda ctx: (lay.ensure_dirs(), prepare_user_folders(ctx))),
        ("Node.js", lambda ctx: install_node(ctx, lay, catalog)),
    ]
    if not app_ok(lay)["server_modules"]:
        steps.append(("Sunucu paketleri", lambda ctx: repair_app(ctx, lay, catalog)))
    if "fooocus" in components:
        steps.append(("Fooocus (SDXL motoru)", lambda ctx: install_fooocus(ctx, lay, catalog)))
    if "default_model" in components:
        for item in cat.models_in_group(catalog, "default"):
            steps.append((item["name"], lambda ctx, it=item: (ctx.log(f"▸ {it['name']}"),
                                                              download_model(ctx, lay, catalog, it))))
    if "standard_loras" in components:
        loras = cat.models_in_group(catalog, "standard_loras")
        def _loras(ctx, items=loras):
            ctx.log("▸ Standart LoRA'lar")
            for it in items:
                download_model(ctx, lay, catalog, it)
        steps.append(("Standart LoRA'lar", _loras))
    if "facefusion" in components:
        steps.append(("FaceFusion ve varsayılan modeli", lambda ctx: install_facefusion(ctx, lay, catalog)))
    steps.append(("Son denetim", lambda ctx: _final_check(ctx, lay, catalog, components)))
    return steps


def _final_check(ctx: Ctx, lay: Layout, catalog: dict, components: list[str]) -> None:
    from . import doctor
    ctx.log("▸ Son denetim")
    issues = doctor.scan(lay, catalog)
    errors = [i for i in issues if i.severity == "error"]
    for i in issues:
        ctx.log(f"  {'✗' if i.severity == 'error' else '!' if i.severity == 'warn' else '·'} {i.title}")
    lay.cache.mkdir(parents=True, exist_ok=True)
    _write_json(lay.data / "install.json", {
        "version": 2, "root": str(lay.root), "installedAt": time.strftime("%Y-%m-%dT%H:%M:%S"),
        "components": components, "warnings": [i.title for i in issues if i.severity != "info"]})
    try:
        if not any(lay.cache.iterdir()):
            lay.cache.rmdir()
    except OSError:
        pass
    if errors:
        raise JobError(f"{len(errors)} sorun kaldı. Model Yöneticisi > Sağlık sekmesinden düzeltebilirsiniz.")
    ctx.log("  ✓ Her şey hazır")
