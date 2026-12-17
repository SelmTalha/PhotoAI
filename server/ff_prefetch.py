# -*- coding: utf-8 -*-
"""FaceFusion modellerini güvenli biçimde indirir.

FaceFusion modelleri kendi curl tabanlı indiricisiyle çeker; ama curl bir sebeple dosya
yazamazsa `conditional_download` döngüsünden hiç çıkmaz ve süreç sonsuza dek "0%"da bekler.
Bu modül o üç fonksiyonu (ping, boyut, indirme) zaman aşımlı, kaldığı yerden devam eden bir
Python indiricisiyle değiştirir. Kaynaklar ve hash denetimi yine FaceFusion'ın kendisine aittir;
Photo AI hiçbir modeli kendisi barındırmaz.

FaceFusion'ın sanal ortamında çalışır:
    python ff_prefetch.py --facefusion <klasör> --processors face_swapper face_enhancer -- [FaceFusion argümanları]
Köprü (facefusion_bridge.py) aynı işi `prefetch()` ile süreç içinde yapar.
"""
import argparse
import os
import socket
import sys
import time
import urllib.error
import urllib.request
from functools import lru_cache

TIMEOUT = 30      # saniye; bağlantı ya da okuma bu kadar susarsa deneme kesilir
RETRIES = 5
CHUNK = 1 << 20
_patched = False


def _ua() -> str:
    try:
        from facefusion import metadata
        return metadata.get('name') + '/' + metadata.get('version')
    except Exception:
        return 'facefusion'


def _request(url: str, method: str = 'GET', start: int = 0):
    headers = {'User-Agent': _ua()}
    if start:
        headers['Range'] = f'bytes={start}-'
    return urllib.request.urlopen(urllib.request.Request(url, headers=headers, method=method), timeout=TIMEOUT)


@lru_cache(maxsize=64)
def ping_static_url(url: str) -> bool:
    try:
        with _request(url, 'HEAD') as r:
            return r.status < 400
    except urllib.error.HTTPError as e:
        return e.code < 500 and e.code not in (401, 403, 404)
    except Exception:
        return False


@lru_cache(maxsize=64)
def get_static_download_size(url: str) -> int:
    try:
        with _request(url, 'HEAD') as r:
            return int(r.headers.get('Content-Length') or 0)
    except Exception:
        return 0


def download_file(url: str, path: str) -> bool:
    """Dosyayı `path`e indirir. Var olan (bozuk ya da yarım) dosyadan devam etmeyi dener."""
    name = _display(os.path.basename(path))
    os.makedirs(os.path.dirname(path) or '.', exist_ok=True)
    part = path + '.part'
    if os.path.isfile(path):
        if os.path.isfile(part):
            os.remove(part)
        os.replace(path, part)
    last_error = ''
    for attempt in range(RETRIES):
        have = os.path.getsize(part) if os.path.isfile(part) else 0
        try:
            with _request(url, start=have) as r:
                if have and r.status != 206:
                    have = 0  # sunucu devam etmeyi desteklemiyor
                length = int(r.headers.get('Content-Length') or 0)
                total = have + length if length else 0
                done, shown = have, -1
                with open(part, 'ab' if have else 'wb') as f:
                    while True:
                        block = r.read(CHUNK)
                        if not block:
                            break
                        f.write(block)
                        done += len(block)
                        if total:
                            pct = int(done * 100 / total)
                            if pct != shown:
                                shown = pct
                                print(f'{pct:3d}%| {name}  {done / 1048576:.1f}/{total / 1048576:.1f} MB', flush=True)
                if total and done < total:
                    raise IOError(f'bağlantı erken kapandı ({done}/{total} bayt)')
            os.replace(part, path)
            return True
        except urllib.error.HTTPError as e:
            if e.code == 416 and have:  # zaten tamamı inmiş
                os.replace(part, path)
                return True
            last_error = f'HTTP {e.code}'
            if e.code in (401, 403, 404):
                break
        except (urllib.error.URLError, socket.timeout, TimeoutError, ConnectionError, OSError) as e:
            last_error = str(getattr(e, 'reason', e))
        print(f'  uyarı: {name} indirilemedi ({last_error}), yeniden deneniyor ({attempt + 1}/{RETRIES})', flush=True)
        time.sleep(min(10, 2 * attempt + 1))
    print(f'  hata: {name} indirilemedi: {last_error}', file=sys.stderr, flush=True)
    return False


def _display(file_name: str) -> str:
    """Günlükte gösterilecek ad. nsfw_* dosyaları FaceFusion'ın zorunlu içerik güvenlik filtresidir
    (uygunsuz görselleri tespit edip işlemi engeller); adı yanlış anlaşılmasın diye açıkça yazılır."""
    if file_name.startswith('nsfw_'):
        return 'içerik güvenlik filtresi ' + file_name[5:]
    return file_name


LABELS = {'content_analyser': 'içerik güvenlik filtresi', 'face_detector': 'yüz bulucu', 'face_landmarker': 'yüz noktaları',
          'face_recognizer': 'yüz tanıma', 'face_classifier': 'yüz sınıflandırma', 'face_masker': 'yüz maskesi',
          'voice_extractor': 'ses ayırıcı', 'face_swapper': 'yüz değiştirici', 'face_enhancer': 'yüz iyileştirici'}


def conditional_download(download_directory_path: str, urls) -> None:
    from urllib.parse import urlparse
    for url in urls:
        file_name = os.path.basename(urlparse(url).path)
        download_file(url, os.path.join(download_directory_path, file_name))


def patch_downloads() -> None:
    """FaceFusion'ın curl indiricisini bu modülün indiricisiyle değiştirir (bir kez)."""
    global _patched
    if _patched:
        return
    from facefusion import download
    download.ping_static_url = ping_static_url
    download.get_static_download_size = get_static_download_size
    download.conditional_download = conditional_download
    _patched = True


def prefetch(ff_dir: str, processors, extra_args=()) -> list:
    """Verilen işlemcilerin ve ortak modüllerin modellerini indirip doğrular.
    İndirilemeyen modül adlarını döndürür (boş liste = hepsi hazır)."""
    ff_dir = os.path.abspath(ff_dir)
    if ff_dir not in sys.path:
        sys.path.insert(0, ff_dir)
    os.chdir(ff_dir)
    from facefusion import state_manager
    from facefusion.args import apply_args
    from facefusion.processors.core import get_processors_modules
    from facefusion.program import create_program
    patch_downloads()

    dummy = os.path.join(ff_dir, 'facefusion.ico')
    args = vars(create_program().parse_args(['headless-run', '-s', dummy, '-t', dummy, '-o', os.path.join(ff_dir, '_x.png'),
                                             '--processors', *processors, *extra_args]))
    apply_args(args, state_manager.init_item)

    modules = []
    for proc in get_processors_modules(list(processors)):
        for common in proc.get_common_modules():
            if common not in modules:
                modules.append(common)
        modules.append(proc)
    failed = []
    for mod in modules:
        name = mod.__name__.split('.')[-2] if mod.__name__.endswith('.core') else mod.__name__.split('.')[-1]
        if not hasattr(mod, 'pre_check'):
            continue
        print(f'FaceFusion: {LABELS.get(name, name)} modelleri denetleniyor', flush=True)
        if not mod.pre_check():
            failed.append(name)
    return failed


def main() -> int:
    argv = sys.argv[1:]
    extra = []
    if '--' in argv:
        i = argv.index('--')
        argv, extra = argv[:i], argv[i + 1:]
    p = argparse.ArgumentParser()
    p.add_argument('--facefusion', required=True)
    p.add_argument('--processors', nargs='+', default=['face_swapper'])
    a = p.parse_args(argv)
    failed = prefetch(a.facefusion, a.processors, extra)
    if failed:
        print('İndirilemeyen modüller: ' + ', '.join(failed), file=sys.stderr, flush=True)
        return 2
    print('FaceFusion modelleri hazır', flush=True)
    return 0


if __name__ == '__main__':
    sys.exit(main())
