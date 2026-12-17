// Yerel FLUX.1-schnell GGUF GPU motoru yöneticisi (izole flux_venv · port 8789)
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const FLUX_SCRIPT = path.join(__dirname, 'flux_engine.py');
const FLUX_PY = path.join(ROOT, 'flux_venv', 'Scripts', 'python.exe');
const MODELS_DIR = path.join(ROOT, 'models');
const FLUX_GGUF = path.join(MODELS_DIR, 'flux', 'flux1-schnell-Q4_K_S.gguf');
const FLUX_DEV_GGUF = path.join(MODELS_DIR, 'flux', 'flux1-dev-Q4_K_M.gguf');
// Yeni düzen: models/flux/loras (eski: models/flux_loras)
const FLUX_LORA_DIR = (() => {
  const nu = path.join(MODELS_DIR, 'flux', 'loras');
  const old = path.join(MODELS_DIR, 'flux_loras');
  return !fs.existsSync(nu) && fs.existsSync(old) ? old : nu;
})();
const FLUX_PORT = Number(process.env.FLUX_ENGINE_PORT || 8789);
const FLUX_URL = `http://127.0.0.1:${FLUX_PORT}`;

let child = null;
let starting = false;
let lastError = '';

export function isFluxInstalled() {
  return fs.existsSync(FLUX_PY) && fs.existsSync(FLUX_GGUF);
}

export function isFluxDevInstalled() {
  return fs.existsSync(FLUX_PY) && fs.existsSync(FLUX_DEV_GGUF);
}

export function getFluxLoraDir() {
  try { fs.mkdirSync(FLUX_LORA_DIR, { recursive: true }); } catch {}
  return FLUX_LORA_DIR;
}

export function listFluxLorasSync() {
  try {
    fs.mkdirSync(FLUX_LORA_DIR, { recursive: true });
    return fs.readdirSync(FLUX_LORA_DIR).filter((f) => f.toLowerCase().endsWith('.safetensors')).sort();
  } catch {
    return [];
  }
}

const KNOWN_FLUX_LORA_PROFILES = {
  'FLUX_Super_Realism.safetensors': {
    title: 'Süper Gerçekçi Cilt ve Portre Dokusu (Super Realism)',
    role: 'FLUX.1 çıktılarındaki yapay pürüzsüzlüğü kaldırıp doğal cilt gözenekleri, gerçekçi ışık ve 35mm fotoğraf dokusu verir.',
    optimalWeight: 0.55, safeMin: 0.0, safeMax: 0.85, warnAt: 0.95, dangerAt: 1.25,
    triggerWords: 'Super Realism',
    civitaiNote: 'Önerilen ağırlık 0.45–0.70. 1.0+ ağırlıkta kontrast sertleşip ciltte aşırı kumlanma başlayabilir.',
  },
  'FLUX_UltraRealism_v2.safetensors': {
    title: 'Sinematik Atmosfer ve Ultra Gerçekçilik v2 (Canopus)',
    role: 'Derin gece/gün ışığı atmosferi, zengin renk tonlaması ve profesyonel fotoğraf makinesi derinliği katar.',
    optimalWeight: 0.55, safeMin: 0.0, safeMax: 0.85, warnAt: 0.95, dangerAt: 1.25,
    triggerWords: 'Ultra Realism',
    civitaiNote: 'Önerilen ağırlık 0.45–0.75. Şehir gecesi, sinematik portre ve mimari sahnelerde çok etkilidir.',
  },
  'FLUX_AntiBlur_Sharpness.safetensors': {
    title: 'Bulanıklık Giderici ve Optik Keskinlik (AntiBlur)',
    role: 'FLUX.1’in arka planı aşırı bulanıklaştırma eğilimini azaltır; göz, saç, kıyafet ve çevre dokusunu cam gibi netleştirir.',
    optimalWeight: 0.45, safeMin: 0.0, safeMax: 0.80, warnAt: 0.95, dangerAt: 1.25,
    triggerWords: '',
    civitaiNote: 'Önerilen ağırlık 0.35–0.65. Diğer FLUX LoRA’larıyla (cilt/vücut/ışık) çok uyumlu çalışır.',
  },
  'FLUX_XLabs_Realism.safetensors': {
    title: 'Doğal Fotoğraf Gerçekçiliği (XLabs Realism)',
    role: 'Hafif (21 MB) doğal ışık ve gerçekçi kamera tonlaması LoRA’sı; yumuşak ve doğal fotoğraf estetiği verir.',
    optimalWeight: 0.60, safeMin: 0.0, safeMax: 0.90, warnAt: 1.05, dangerAt: 1.35,
    triggerWords: '',
    civitaiNote: 'Önerilen ağırlık 0.50–0.80. Çok hafif olduğu için sahneyi bozmadan doğal fotoğraf dokusu katar.',
  },
  'FLUX_FrostingLane_Artistic.safetensors': {
    title: 'Masalsı Atmosfer ve Sanatsal Işık (Frosting Lane)',
    role: 'Fantastik, rüyamsı, sinematik illüstrasyon ve sıcak büyülü ışık atmosferi oluşturur.',
    optimalWeight: 0.65, safeMin: 0.0, safeMax: 0.95, warnAt: 1.10, dangerAt: 1.40,
    triggerWords: 'frstngln',
    civitaiNote: 'Önerilen ağırlık 0.55–0.85. Gerçekçi sokak fotoğraflarında kapalı tutun; fantastik/konsept sahnelerde açın.',
  },
};

function inspectSafetensorsHeaderSync(filePath) {
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    const lenBuf = Buffer.alloc(8);
    fs.readSync(fd, lenBuf, 0, 8, 0);
    const hdrLen = Number(lenBuf.readBigUInt64LE(0));
    if (!hdrLen || hdrLen > 20_000_000) return { compatible: false, arch: 'Okunamadı', archNote: 'Geçersiz safetensors başlığı.', rank: '' };
    const hdrBuf = Buffer.alloc(hdrLen);
    fs.readSync(fd, hdrBuf, 0, hdrLen, 8);
    const hdr = JSON.parse(hdrBuf.toString('utf8'));
    const meta = hdr.__metadata__ || {};
    const keys = Object.keys(hdr).filter((k) => k !== '__metadata__').slice(0, 40);
    const base = String(meta.ss_base_model_version || meta['modelspec.architecture'] || '').toLowerCase();
    const rank = String(meta.ss_network_dim || meta.network_dim || '');
    const hasFlux = keys.some((k) => k.includes('double_blocks') || k.includes('single_blocks') || k.includes('single_transformer_blocks') || k.includes('transformer_blocks'));
    const hasSdxl = base.includes('sdxl') || keys.some((k) => k.includes('lora_te1_') || k.includes('lora_te2_'));
    const hasKrea = base.includes('krea') || keys.some((k) => k.startsWith('diffusion_model.blocks.'));
    if (hasSdxl && !hasFlux) {
      return {
        compatible: false,
        arch: 'SDXL 1.0 (UYUMSUZ)',
        archNote: '⚠ Bu dosya aslında SDXL 1.0 LoRA’sıdır (adında Flux geçse de). FLUX motorunda çalışmaz; SDXL için Photo AI\\models\\sdxl\\loras klasörüne taşıyabilirsiniz.',
        rank,
      };
    }
    if (hasKrea && !hasFlux) {
      return {
        compatible: false,
        arch: 'Krea2 (UYUMSUZ)',
        archNote: '⚠ Bu dosya Krea2 mimarisine aittir — FLUX.1-schnell ile uyumsuzdur ve güvenlik için otomatik devre dışı bırakılır.',
        rank,
      };
    }
    if (!hasFlux) {
      return { compatible: false, arch: 'Uyumsuz', archNote: '⚠ FLUX.1 katman anahtarları bulunamadı.', rank };
    }
    return { compatible: true, arch: 'FLUX.1', archNote: '', rank };
  } catch (e) {
    return { compatible: false, arch: 'Okunamadı', archNote: `Başlık okunamadı: ${e.message}`, rank: '' };
  } finally {
    if (fd !== undefined) { try { fs.closeSync(fd); } catch {} }
  }
}

export function getFluxLoraProfilesSync() {
  const out = {};
  for (const fn of listFluxLorasSync()) {
    const info = inspectSafetensorsHeaderSync(path.join(FLUX_LORA_DIR, fn));
    const known = KNOWN_FLUX_LORA_PROFILES[fn];
    if (known) {
      out[fn] = { ...known, ...info };
    } else {
      const clean = fn.replace(/\.safetensors$/i, '').replace(/[_-]+/g, ' ');
      out[fn] = {
        title: clean,
        role: info.compatible ? `Kullanıcı FLUX.1 LoRA dosyası${info.rank ? ` (Rank ${info.rank})` : ''}.` : info.archNote,
        optimalWeight: info.compatible ? 0.55 : 0,
        safeMin: 0, safeMax: 0.85, warnAt: 0.95, dangerAt: 1.25,
        triggerWords: '',
        civitaiNote: info.compatible ? 'Önerilen başlangıç aralığı 0.45–0.75; 1.0+ ağırlıkta bozulma artabilir.' : info.archNote,
        ...info,
      };
    }
  }
  return out;
}

export async function getFluxStatus() {
  const installed = isFluxInstalled();
  const devInstalled = isFluxDevInstalled();
  const fluxLoras = listFluxLorasSync();
  const fluxLoraProfiles = getFluxLoraProfilesSync();
  try {
    const r = await fetch(`${FLUX_URL}/health`, { signal: AbortSignal.timeout(1500) });
    if (r.ok) {
      const data = await r.json();
      starting = false;
      lastError = '';
      return {
        installed, devInstalled, running: true, starting: false, ...data,
        fluxLoras: data.fluxLoras || fluxLoras,
        fluxLoraProfiles: data.fluxLoraProfiles || fluxLoraProfiles,
        lastError,
      };
    }
  } catch {}
  return {
    installed,
    devInstalled,
    running: false,
    starting: starting && !!child,
    ready: false,
    busy: false,
    progress: 0,
    step: 0,
    totalSteps: 0,
    imageIndex: 1,
    imageTotal: 1,
    etaSec: 0,
    status: starting && child ? 'FLUX.1-schnell GPU motoru yükleniyor…' : (lastError || 'Kapalı'),
    gpu: '',
    fluxLoras,
    fluxLoraProfiles,
    lastError,
  };
}

export async function startFluxEngine() {
  const cur = await getFluxStatus();
  if (cur.running) return cur;
  if (child && starting) return cur;
  if (!isFluxInstalled()) throw new Error('FLUX.1-schnell kurulumu bulunamadı.');

  lastError = '';
  starting = true;
  const logFile = path.join(ROOT, 'server', 'data', 'flux_engine.log');
  try { fs.mkdirSync(path.dirname(logFile), { recursive: true }); fs.writeFileSync(logFile, ''); } catch {}

  child = spawn(FLUX_PY, [FLUX_SCRIPT, '--models-dir', MODELS_DIR, '--port', String(FLUX_PORT)], {
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });

  const pushLog = (chunk) => {
    const lines = String(chunk).split(/\r?\n/).filter(Boolean);
    for (const ln of lines) {
      try { fs.appendFileSync(logFile, ln + '\n'); } catch {}
    }
  };
  child.stdout?.on('data', pushLog);
  child.stderr?.on('data', pushLog);
  child.on('exit', (code) => {
    starting = false;
    child = null;
    if (code && code !== 0) lastError = `FLUX motoru kapandı (kod ${code})`;
  });

  return getFluxStatus();
}

export async function ensureFluxReady(timeoutMs = 240_000) {
  await startFluxEngine();
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const st = await getFluxStatus();
    if (st.running && st.ready) return st;
    if (!st.starting && !st.running && lastError) throw new Error(lastError);
    await new Promise((r) => setTimeout(r, 800));
  }
  throw new Error('FLUX.1-schnell motoru zaman aşımına uğradı.');
}

export function stopFluxEngine() {
  if (child) {
    const pid = child.pid;
    try {
      if (process.platform === 'win32' && pid) {
        execFileSync('taskkill', ['/PID', String(pid), '/F', '/T'], { stdio: 'ignore', windowsHide: true });
      } else {
        child.kill('SIGKILL');
      }
    } catch {
      try { child.kill(); } catch {}
    }
    child = null;
  }
  starting = false;
  return { ok: true };
}

export async function interruptFluxEngine() {
  try {
    const r = await fetch(`${FLUX_URL}/stop`, { method: 'POST', signal: AbortSignal.timeout(2000) });
    return await r.json();
  } catch {
    return { ok: false };
  }
}

export async function skipFluxEngine() {
  try {
    const r = await fetch(`${FLUX_URL}/skip`, { method: 'POST', signal: AbortSignal.timeout(2000) });
    return await r.json();
  } catch {
    return { ok: false };
  }
}

export async function fetchFluxPreview() {
  try {
    const r = await fetch(`${FLUX_URL}/preview`, { signal: AbortSignal.timeout(1500) });
    if (r.status !== 200) return null;
    return Buffer.from(await r.arrayBuffer());
  } catch {
    return null;
  }
}

export async function fetchFluxCompleted(index) {
  try {
    const r = await fetch(`${FLUX_URL}/completed/${Number(index)}`, { signal: AbortSignal.timeout(2000) });
    if (r.status !== 200) return null;
    return Buffer.from(await r.arrayBuffer());
  } catch {
    return null;
  }
}

export async function runFluxOp(payload) {
  await ensureFluxReady();
  return new Promise((resolve, reject) => {
    const body = Buffer.from(JSON.stringify(payload), 'utf8');
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: FLUX_PORT,
        path: '/run',
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': body.length,
        },
        timeout: 0,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          let data;
          try { data = JSON.parse(raw); } catch { data = { error: raw.slice(0, 300) || 'FLUX geçersiz yanıt döndürdü.' }; }
          if ((res.statusCode || 500) >= 400) reject(new Error(data.error || data.detail || 'FLUX işlemi başarısız.'));
          else resolve(data);
        });
      },
    );
    req.on('error', (err) => reject(new Error(err.message || 'FLUX motoruna ulaşılamadı.')));
    req.write(body);
    req.end();
  });
}

for (const sig of ['SIGINT', 'SIGTERM', 'exit']) {
  process.on(sig, () => {
    stopFluxEngine();
  });
}
