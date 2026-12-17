"""İş altyapısı: günlük, ilerleme, iptal; devam ettirilebilir indirme; arşiv açma; alt süreç çalıştırma."""

from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import subprocess
import threading
import time
import urllib.error
import urllib.request
import zipfile
from pathlib import Path
from typing import Callable, Iterable

from . import __version__

USER_AGENT = f"PhotoAI-ModelManager/{__version__} (+https://github.com/SelmTalha/PhotoAI)"
CHUNK = 1 << 20


class Cancelled(Exception):
    pass


class JobError(RuntimeError):
    pass


# Günlüklerde (ekranda ve dosyada) kullanıcı adı görünmesin: kullanıcı klasörü %USERPROFILE% olarak yazılır.
_HOME = os.path.expanduser("~")
_HOME_RE = re.compile(re.escape(_HOME), re.IGNORECASE) if _HOME and _HOME != "~" else None


class Ctx:
    """Bir işin dış dünyayla konuştuğu tek nesne (GUI'de sinyallere, konsolda print'e bağlanır)."""

    def __init__(self, log: Callable[[str], None] | None = None,
                 progress: Callable[[float, str], None] | None = None,
                 logfile: Path | None = None):
        self._log = log or (lambda m: print(m, flush=True))
        self._progress = progress or (lambda f, t: None)
        self._cancel = threading.Event()
        self._pause = threading.Event()
        self._logfile = logfile
        self._lock = threading.Lock()

    def log(self, msg: str) -> None:
        line = _HOME_RE.sub("%USERPROFILE%", msg.rstrip()) if _HOME_RE else msg.rstrip()
        self._log(line)
        if self._logfile:
            with self._lock:
                try:
                    with open(self._logfile, "a", encoding="utf-8") as fh:
                        fh.write(time.strftime("%H:%M:%S ") + line + "\n")
                except OSError:
                    pass

    def progress(self, fraction: float, text: str = "") -> None:
        self._progress(max(0.0, min(1.0, fraction)) if fraction >= 0 else -1.0, text)

    def cancel(self) -> None:
        self._cancel.set()

    def pause(self) -> None:
        self._pause.set()

    def resume(self) -> None:
        self._pause.clear()

    @property
    def paused(self) -> bool:
        return self._pause.is_set()

    @property
    def cancelled(self) -> bool:
        return self._cancel.is_set()

    def check(self) -> None:
        """İptal edildiyse durur; duraklatıldıysa devam edilene (ya da iptale) kadar bekler."""
        while self._pause.is_set() and not self._cancel.is_set():
            time.sleep(0.2)
        if self._cancel.is_set():
            raise Cancelled()


def human(n: float) -> str:
    for unit in ("B", "KB", "MB", "GB", "TB"):
        if abs(n) < 1024 or unit == "TB":
            return f"{n:.0f} {unit}" if unit in ("B", "KB") else f"{n:.1f} {unit}"
        n /= 1024
    return f"{n:.1f} TB"


def eta(seconds: float) -> str:
    if seconds <= 0 or seconds > 360000:
        return "—"
    m, s = divmod(int(seconds), 60)
    h, m = divmod(m, 60)
    return f"{h} sa {m} dk" if h else (f"{m} dk {s} sn" if m else f"{s} sn")


def _request(url: str, headers: dict | None = None, method: str = "GET") -> urllib.request.Request:
    h = {"User-Agent": USER_AGENT}
    h.update(headers or {})
    return urllib.request.Request(url, headers=h, method=method)


def fetch_json(url: str, timeout: float = 20) -> dict | list:
    with urllib.request.urlopen(_request(url, {"Accept": "application/json"}), timeout=timeout) as r:
        return json.loads(r.read().decode("utf-8"))


def fetch_text(url: str, timeout: float = 20) -> str:
    with urllib.request.urlopen(_request(url), timeout=timeout) as r:
        return r.read().decode("utf-8", "replace")


def sha256_file(path: Path, ctx: Ctx | None = None, label: str = "") -> str:
    digest = hashlib.sha256()
    total = path.stat().st_size or 1
    done = 0
    with open(path, "rb") as fh:
        for block in iter(lambda: fh.read(CHUNK * 4), b""):
            digest.update(block)
            done += len(block)
            if ctx:
                ctx.check()
                ctx.progress(done / total, f"{label} doğrulanıyor… {done * 100 // total}%")
    return digest.hexdigest()


def download(ctx: Ctx, url: str, dest: Path, *, size: int | None = None, sha256: str | None = None,
             label: str | None = None, retries: int = 6) -> Path:
    """Dosyayı indirir. Yarıda kalırsa kaldığı yerden sürer (.part). Boyut ve SHA256 verilirse doğrular."""
    label = label or dest.name
    dest.parent.mkdir(parents=True, exist_ok=True)
    if dest.is_file() and (size is None or dest.stat().st_size == size):
        if not sha256:
            ctx.log(f"  • {label} zaten var")
            return dest
        if sha256_file(dest, ctx, label) == sha256.lower():
            ctx.log(f"  • {label} zaten var (doğrulandı)")
            return dest
        ctx.log(f"  ! {label} bozuk; yeniden indiriliyor")
        dest.unlink()
    part = dest.with_name(dest.name + ".part")
    attempt = 0
    ctx.log(f"  ↓ {label}  ({human(size) if size else 'boyut bilinmiyor'})  {url}")
    while True:
        ctx.check()
        have = part.stat().st_size if part.exists() else 0
        if size and have > size:
            part.unlink()
            have = 0
        headers = {"Range": f"bytes={have}-"} if have else {}
        try:
            with urllib.request.urlopen(_request(url, headers), timeout=60) as resp:
                if have and resp.status != 206:  # sunucu kaldığı yerden sürmeyi desteklemiyor
                    have = 0
                    part.unlink(missing_ok=True)
                length = resp.headers.get("Content-Length")
                total = size or ((int(length) + have) if length else 0)
                mode = "ab" if have else "wb"
                started, start_bytes, last_ui = time.monotonic(), have, 0.0
                with open(part, mode) as fh:
                    while True:
                        ctx.check()
                        block = resp.read(CHUNK)
                        if not block:
                            break
                        fh.write(block)
                        have += len(block)
                        now = time.monotonic()
                        if now - last_ui > 0.25:
                            last_ui = now
                            speed = (have - start_bytes) / max(0.001, now - started)
                            if total:
                                ctx.progress(have / total, f"{label}: {human(have)} / {human(total)} · "
                                                           f"{human(speed)}/sn · kalan {eta((total - have) / max(speed, 1))}")
                            else:
                                ctx.progress(-1, f"{label}: {human(have)} · {human(speed)}/sn")
            if size and have < size:
                raise JobError(f"bağlantı erken kapandı ({human(have)} / {human(size)})")
            break
        except Cancelled:
            raise
        except (urllib.error.URLError, OSError, JobError, TimeoutError) as exc:
            if isinstance(exc, urllib.error.HTTPError) and exc.code in (403, 404, 410):
                raise JobError(f"{label} indirilemedi: HTTP {exc.code} ({url})") from exc
            if isinstance(exc, urllib.error.HTTPError) and exc.code == 416:
                part.unlink(missing_ok=True)  # aralık geçersiz: baştan başla
            attempt += 1
            if attempt > retries:
                raise JobError(f"{label} indirilemedi: {exc}") from exc
            wait = min(30, 2 ** attempt)
            ctx.log(f"  ! {label}: {exc} — {wait} sn sonra yeniden denenecek ({attempt}/{retries})")
            for _ in range(wait * 4):
                ctx.check()
                time.sleep(0.25)
    if size and part.stat().st_size != size:
        part.unlink(missing_ok=True)
        raise JobError(f"{label}: boyut tutmuyor; dosya silindi, yeniden deneyin.")
    if sha256:
        got = sha256_file(part, ctx, label)
        if got != sha256.lower():
            part.unlink(missing_ok=True)
            raise JobError(f"{label}: SHA256 doğrulaması başarısız (beklenen {sha256[:12]}…, gelen {got[:12]}…).")
    os.replace(part, dest)
    ctx.log(f"  ✓ {label} indirildi")
    return dest


def extract_zip(ctx: Ctx, archive: Path, dest: Path, *, strip_top: bool = True, member_prefix: str = "",
                label: str = "") -> None:
    """Zip'i açar. strip_top: tek üst klasörü atlar. member_prefix: yalnızca bu önekle başlayanları açar."""
    label = label or archive.name
    dest.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(archive) as zf:
        names = [n for n in zf.namelist() if n.startswith(member_prefix)]
        top = ""
        if strip_top and not member_prefix:
            firsts = {n.split("/", 1)[0] for n in names}
            if len(firsts) == 1:
                top = firsts.pop() + "/"
        cut = len(member_prefix) if member_prefix else len(top)
        for i, name in enumerate(names):
            ctx.check()
            rel = name[cut:]
            if not rel:
                continue
            target = (dest / rel).resolve()
            if not str(target).startswith(str(dest.resolve())):
                raise JobError(f"Arşivde güvensiz yol: {name}")
            if name.endswith("/"):
                target.mkdir(parents=True, exist_ok=True)
                continue
            target.parent.mkdir(parents=True, exist_ok=True)
            with zf.open(name) as src, open(target, "wb") as out:
                shutil.copyfileobj(src, out, CHUNK)
            if i % 50 == 0:
                ctx.progress((i + 1) / max(1, len(names)), f"{label} açılıyor… {i + 1}/{len(names)}")
    ctx.progress(1, f"{label} açıldı")


def run(ctx: Ctx, args: list[str], *, cwd: Path | None = None, env: dict | None = None,
        label: str = "", ok_codes: Iterable[int] = (0,), quiet_patterns: Iterable[str] = ()) -> int:
    """Alt süreci gizli pencerede çalıştırır, çıktısını satır satır günlüğe yazar."""
    shown = " ".join(f'"{a}"' if " " in str(a) else str(a) for a in args)
    ctx.log(f"  > {shown}")
    flags = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0
    proc = subprocess.Popen([str(a) for a in args], cwd=str(cwd) if cwd else None, env=env,
                            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL,
                            creationflags=flags)
    quiet = [re.compile(p) for p in quiet_patterns]
    stop_watch = threading.Event()

    def watch_pause() -> None:  # duraklatılınca alt süreç ağacını askıya al, devamda sürdür
        suspended = False
        while not stop_watch.wait(0.3):
            if ctx.cancelled:  # askıdaki süreç çıktı vermez; iptali buradan uygula
                _kill_tree(proc)
                return
            want = ctx.paused and not ctx.cancelled
            if want != suspended:
                _suspend_tree(proc.pid, want)
                suspended = want
        if suspended:
            _suspend_tree(proc.pid, False)

    threading.Thread(target=watch_pause, daemon=True).start()
    buf = b""
    last_progress = ""
    assert proc.stdout is not None
    try:
        while True:
            if ctx.cancelled:
                _kill_tree(proc)
                raise Cancelled()
            chunk = proc.stdout.read1(4096) if hasattr(proc.stdout, "read1") else proc.stdout.read(4096)
            if not chunk:
                break
            buf += chunk
            parts = re.split(rb"[\r\n]", buf)
            buf = parts.pop()
            for raw in parts:
                line = raw.decode("utf-8", "replace").rstrip()
                if not line.strip():
                    continue
                pct = (re.search(r"(\d{1,3})%\|", line) or re.match(r"\s*(\d{1,3})%", line)
                       or re.search(r"\s(\d{1,3}(?:\.\d)?)%", line))
                bar = re.match(r"\s*[-━╸]{8,}\s+([\d.]+)/([\d.]+)", line)
                if bar:  # pip'in indirme çubuğu
                    done_, total_ = float(bar.group(1)), float(bar.group(2)) or 1.0
                    ctx.progress(min(1.0, done_ / total_), (label + ": " if label else "") + line.strip()[-90:])
                    continue
                if pct and ("|" in line or "━" in line or "#" in line or re.match(r"\s*\d{1,3}%", line)):
                    if line != last_progress:
                        last_progress = line
                        ctx.progress(float(pct.group(1)) / 100, (label + ": " if label else "") + line.strip()[-90:])
                    continue
                if any(q.search(line) for q in quiet):
                    continue
                ctx.log("    " + line)
        code = proc.wait()
        if ctx.cancelled:
            raise Cancelled()
    finally:
        stop_watch.set()
        if proc.poll() is None:
            _kill_tree(proc)
    if code not in tuple(ok_codes):
        raise JobError(f"{label or Path(str(args[0])).name} başarısız oldu (çıkış kodu {code}).")
    return code


def _descendants(pid: int) -> list[int]:
    """pid ve tüm alt süreçleri (Toolhelp anlık görüntüsüyle)."""
    if os.name != "nt":
        return [pid]
    import ctypes
    from ctypes import wintypes

    class PE(ctypes.Structure):
        _fields_ = [("dwSize", wintypes.DWORD), ("cntUsage", wintypes.DWORD), ("th32ProcessID", wintypes.DWORD),
                    ("th32DefaultHeapID", ctypes.c_size_t), ("th32ModuleID", wintypes.DWORD),
                    ("cntThreads", wintypes.DWORD), ("th32ParentProcessID", wintypes.DWORD),
                    ("pcPriClassBase", ctypes.c_long), ("dwFlags", wintypes.DWORD), ("szExeFile", ctypes.c_wchar * 260)]
    k32 = ctypes.windll.kernel32
    k32.CreateToolhelp32Snapshot.restype = wintypes.HANDLE
    snap = k32.CreateToolhelp32Snapshot(0x2, 0)
    children: dict[int, list[int]] = {}
    try:
        e = PE()
        e.dwSize = ctypes.sizeof(PE)
        ok = k32.Process32FirstW(snap, ctypes.byref(e))
        while ok:
            children.setdefault(e.th32ParentProcessID, []).append(e.th32ProcessID)
            ok = k32.Process32NextW(snap, ctypes.byref(e))
    finally:
        k32.CloseHandle(snap)
    out, todo = [], [pid]
    while todo:
        p = todo.pop()
        if p in out:
            continue
        out.append(p)
        todo.extend(children.get(p, []))
    return out


def _suspend_tree(pid: int, suspend: bool) -> None:
    """Süreç ağacını askıya alır ya da sürdürür (Windows NtSuspendProcess / NtResumeProcess)."""
    if os.name != "nt":
        return
    import ctypes
    k32, nt = ctypes.windll.kernel32, ctypes.windll.ntdll
    k32.OpenProcess.restype = ctypes.c_void_p
    fn = nt.NtSuspendProcess if suspend else nt.NtResumeProcess
    for p in _descendants(pid):
        h = k32.OpenProcess(0x0800, False, p)  # PROCESS_SUSPEND_RESUME
        if h:
            try:
                fn(ctypes.c_void_p(h))
            finally:
                k32.CloseHandle(ctypes.c_void_p(h))


def _kill_tree(proc: subprocess.Popen) -> None:
    try:
        subprocess.run(["taskkill", "/PID", str(proc.pid), "/T", "/F"], capture_output=True,
                       creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0)
    except OSError:
        proc.kill()


def rmtree(path: Path) -> None:
    """Klasörü siler; içindeki bağlantı noktalarına (junction) girmez, yalnızca bağlantıyı kaldırır."""
    if not path.exists() and not os.path.islink(path):
        return
    for root, dirs, files in os.walk(path, topdown=True):
        for d in list(dirs):
            full = os.path.join(root, d)
            if os.path.islink(full) or _is_junction(full):
                os.rmdir(full) if _is_junction(full) else os.unlink(full)
                dirs.remove(d)

    def onerror(func, p, _exc):
        try:
            os.chmod(p, 0o666)
            func(p)
        except OSError:
            pass
    shutil.rmtree(path, onerror=onerror)


def _is_junction(p: str) -> bool:
    if hasattr(os.path, "isjunction"):
        return os.path.isjunction(p)
    try:
        st = os.lstat(p)
        return bool(getattr(st, "st_file_attributes", 0) & 0x400) and not os.path.islink(p)
    except OSError:
        return False


def is_junction(p: Path) -> bool:
    return _is_junction(str(p))


def make_junction(link: Path, target: Path) -> None:
    link.parent.mkdir(parents=True, exist_ok=True)
    target.mkdir(parents=True, exist_ok=True)
    if is_junction(link) or link.is_symlink():
        os.rmdir(link)
    elif link.exists():
        # gerçek bir klasör: içindekileri hedefe taşı, sonra bağlantıya çevir
        for item in link.iterdir():
            dst = target / item.name
            if not dst.exists():
                shutil.move(str(item), str(dst))
        rmtree(link)
    subprocess.run(["cmd", "/c", "mklink", "/J", str(link), str(target)], check=True, capture_output=True,
                   creationflags=subprocess.CREATE_NO_WINDOW)


def junction_target(link: Path) -> Path | None:
    try:
        return Path(os.readlink(link)).resolve()
    except OSError:
        return None


def free_space(path: Path) -> int:
    p = path
    while not p.exists() and p.parent != p:
        p = p.parent
    return shutil.disk_usage(p).free
