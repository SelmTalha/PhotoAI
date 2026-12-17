"""Photo AI'ın bütün sürüm dosyalarını tek seferde üretir.

    python packaging\\build_release.py            hepsi
    python packaging\\build_release.py --no-setup  Inno Setup adımını atla

Adımlar (her biri ne yaptığını yazar, hata olursa açık bir mesajla durur):

1. Python paketlerini denetler (eksikse kurar)
2. simgeleri ve koyu sihirbaz görsellerini çizer
3. arayüzü derler (web\\dist)
4. dist\\PhotoAI'ı hazırlar: sunucu + üretim paketleri, arayüz, simgeler, başlatıcı betikleri
5. PhotoAI.exe başlatıcısını derler (Windows'un .NET Framework csc.exe'si)
6. Model Yöneticisi'ni PyInstaller ile derler (dist\\PhotoAI\\ModelManager)
7. release\\PhotoAI-Setup-<sürüm>.exe (koyu Inno Setup sihirbazı)
8. release\\SHA256SUMS.txt

Kurulum dosyasına hiçbir model, motor ya da Python/Node çalışma zamanı girmez; bunlar kurulumun sonunda
resmi kaynaklarından indirilir.
"""

from __future__ import annotations

import hashlib
import importlib.util
import json
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DIST = ROOT / "dist" / "PhotoAI"
RELEASE = ROOT / "release"
NEEDED = {"PySide6": "PySide6>=6.6", "PyInstaller": "pyinstaller>=6"}
TOTAL = 8


class BuildError(RuntimeError):
    pass


def step(n: int, text: str) -> None:
    print(f"\n[{n}/{TOTAL}] {text}", flush=True)


def run(args: list[str], cwd: Path = ROOT, **kw) -> None:
    print("      > " + " ".join(f'"{a}"' if " " in str(a) else str(a) for a in args), flush=True)
    r = subprocess.run([str(a) for a in args], cwd=cwd, **kw)
    if r.returncode != 0:
        raise BuildError(f"{Path(str(args[0])).name} başarısız oldu (çıkış kodu {r.returncode}).")


def version() -> str:
    sys.path.insert(0, str(ROOT))
    import manager
    return manager.__version__


def find_iscc() -> Path | None:
    cands = [shutil.which("ISCC.exe") or ""]
    for base in (os.environ.get("LOCALAPPDATA", ""), os.environ.get("ProgramFiles(x86)", ""),
                 os.environ.get("ProgramFiles", "")):
        if base:
            cands.append(str(Path(base) / ("Programs" if "Local" in base else "") / "Inno Setup 6" / "ISCC.exe"))
    return next((Path(c) for c in cands if c and Path(c).is_file()), None)


def find_csc() -> Path:
    windir = Path(os.environ.get("WINDIR", r"C:\Windows"))
    for p in (windir / "Microsoft.NET" / "Framework64" / "v4.0.30319" / "csc.exe",
              windir / "Microsoft.NET" / "Framework" / "v4.0.30319" / "csc.exe"):
        if p.is_file():
            return p
    raise BuildError("csc.exe bulunamadı (.NET Framework 4).")


def npm() -> str:
    exe = shutil.which("npm.cmd") or shutil.which("npm")
    if not exe:
        raise BuildError("npm bulunamadı. Derleme için Node.js 20+ gerekir (https://nodejs.org).")
    return exe


def sha256(p: Path) -> str:
    d = hashlib.sha256()
    with p.open("rb") as fh:
        for b in iter(lambda: fh.read(1 << 20), b""):
            d.update(b)
    return d.hexdigest()


def copy_tree(src: Path, dst: Path, patterns: tuple[str, ...] = ("*",)) -> None:
    dst.mkdir(parents=True, exist_ok=True)
    for pat in patterns:
        for f in src.glob(pat):
            if f.is_file():
                shutil.copy2(f, dst / f.name)


def main(argv: list[str]) -> int:
    make_setup = "--no-setup" not in argv
    t0 = time.monotonic()
    ver = version()
    print(f"Photo AI {ver} derleniyor: {ROOT}")
    env = dict(os.environ, QT_QPA_PLATFORM="offscreen", PYTHONUTF8="1")

    step(1, "Python paketleri")
    missing = [spec for mod, spec in NEEDED.items() if importlib.util.find_spec(mod) is None]
    if missing:
        run([sys.executable, "-m", "pip", "install", *missing])
    else:
        print("      hepsi var")
    iscc = find_iscc() if make_setup else None
    if make_setup and iscc is None:
        raise BuildError("Inno Setup 6 bulunamadı (winget install JRSoftware.InnoSetup) ya da --no-setup kullanın.")

    step(2, "Simgeler ve sihirbaz görselleri")
    run([sys.executable, str(ROOT / "packaging" / "make_art.py")], env=env)

    step(3, "Arayüz derleniyor (web\\dist)")
    web = ROOT / "web"
    run([npm(), "ci", "--no-audit", "--no-fund"], cwd=web)
    run([npm(), "run", "build"], cwd=web)
    if not (web / "dist" / "index.html").is_file():
        raise BuildError("web\\dist\\index.html oluşmadı.")

    step(4, "dist\\PhotoAI hazırlanıyor")
    if DIST.exists():
        shutil.rmtree(DIST)
    DIST.mkdir(parents=True)
    server = DIST / "server"
    copy_tree(ROOT / "server", server, ("*.mjs", "*.py", "package.json", "package-lock.json"))
    # Uygulama içi güncelleme denetimi kurulu sürümü buradan okur
    (server / "version.json").write_text(json.dumps({"version": version()}), encoding="utf-8")
    run([npm(), "ci", "--omit=dev", "--no-audit", "--no-fund"], cwd=server)
    shutil.copytree(web / "dist", DIST / "web" / "dist")
    shutil.copytree(ROOT / "assets", DIST / "assets")
    shutil.copytree(ROOT / "tools", DIST / "tools")
    for f in ("tray.ps1", ".env.example", "README.md"):
        shutil.copy2(ROOT / f, DIST / f)
    (DIST / "server" / "data").mkdir()

    step(5, "PhotoAI.exe başlatıcısı")
    run([find_csc(), "/nologo", "/codepage:65001", "/target:winexe", "/optimize+", "/platform:anycpu",
         f"/win32icon:{ROOT / 'assets' / 'photo-ai.ico'}", f"/out:{DIST / 'PhotoAI.exe'}",
         "/r:System.Windows.Forms.dll", str(ROOT / "launcher" / "PhotoAI.cs")])

    step(6, "Model Yöneticisi (PyInstaller, birkaç dakika sürer)")
    work = Path(os.environ.get("TEMP", ROOT / "build")) / "photoai-build"
    run([sys.executable, "-m", "PyInstaller", str(ROOT / "packaging" / "modelmanager.spec"), "--noconfirm", "--clean",
         "--log-level", "WARN", "--distpath", str(DIST), "--workpath", str(work)], env=env)
    if not (DIST / "ModelManager" / "ModelManager.exe").is_file():
        raise BuildError("ModelManager.exe oluşmadı.")
    # Arayüzün kullanmadığı Qt parçaları (QML/Quick, PDF, sanal klavye, yazılımsal OpenGL, çeviriler): ~45 MB
    qt = DIST / "ModelManager" / "_internal" / "PySide6"
    trimmed = 0
    for pat in ("opengl32sw.dll", "Qt6Quick*.dll", "Qt6Qml*.dll", "Qt6Pdf.dll", "Qt6VirtualKeyboard*.dll",
                "plugins/imageformats/qpdf.dll", "plugins/platforminputcontexts/*", "translations/*"):
        for f in qt.glob(pat):
            trimmed += f.stat().st_size
            f.unlink()
    print(f"      kullanılmayan Qt parçaları çıkarıldı: {trimmed / 1e6:.0f} MB")

    RELEASE.mkdir(exist_ok=True)
    for old in RELEASE.glob("*"):
        if old.is_file() and (old.name.startswith("PhotoAI-") or old.name == "SHA256SUMS.txt"):
            old.unlink()

    step(7, "Inno Setup kurulum dosyası")
    if iscc:
        run([iscc, "/Q", f"/DAppVersion={ver}", str(ROOT / "packaging" / "installer.iss")])
        print(f"      release\\PhotoAI-Setup-{ver}.exe")
    else:
        print("      atlandı (--no-setup)")

    step(8, "release\\SHA256SUMS.txt")
    files = sorted(p for p in RELEASE.iterdir() if p.is_file() and p.name != "SHA256SUMS.txt")
    (RELEASE / "SHA256SUMS.txt").write_text("".join(f"{sha256(p)}  {p.name}\n" for p in files), encoding="ascii")

    print(f"\nBitti ({time.monotonic() - t0:.0f} sn). dist\\PhotoAI: "
          f"{sum(f.stat().st_size for f in DIST.rglob('*') if f.is_file()) / 1e6:.1f} MB")
    for p in sorted(RELEASE.iterdir()):
        print(f"  {p.name:<30} {p.stat().st_size / 1e6:8.1f} MB")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv[1:]))
    except BuildError as exc:
        print(f"\nDERLEME BAŞARISIZ: {exc}", file=sys.stderr)
        sys.exit(1)
    except KeyboardInterrupt:
        print("\nİptal edildi.", file=sys.stderr)
        sys.exit(1)
