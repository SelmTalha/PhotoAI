// "Görselden İstem" için isteğe bağlı görsel-dil modeli (Qwen3-VL, llama.cpp ile yerel çalışır).
// Kurulumla gelmez: kullanıcı küçük ya da büyük modeli kendisi seçip indirir; donanıma göre öneri verilir.
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ROOT } from './gemini.mjs';

const DIR = path.join(ROOT, 'models', 'vision');
const RUNNER_TAG = 'b13722';
const RUNNER_DIR = path.join(ROOT, 'engines', 'llama', RUNNER_TAG);
const RUNNER_EXE = path.join(RUNNER_DIR, 'llama-mtmd-cli.exe');
const RUNNER = {
  file: 'llama.zip', size: 31191856, sha256: '03eadf1a6bc1f74342bed0d1d02b91332917dd6b9ce863d899d167d8ce8aa264',
  url: `https://github.com/ggml-org/llama.cpp/releases/download/${RUNNER_TAG}/llama-${RUNNER_TAG}-bin-win-vulkan-x64.zip`,
};
const HF = (n) => `https://huggingface.co/Qwen/Qwen3-VL-${n}-Instruct-GGUF/resolve/main/`;
const VARIANTS = {
  small: {
    label: 'Küçük (Qwen3-VL 2B)', gpuMb: 2600,
    files: [
      { role: 'model', file: 'Qwen3VL-2B-Instruct-Q4_K_M.gguf', size: 1107409952, sha256: '089d75c52f4b7ffc56ba998ffc50aae89fcafc755f9e7208aacca281dca6c2ae', url: HF('2B') },
      { role: 'mmproj', file: 'mmproj-Qwen3VL-2B-Instruct-Q8_0.gguf', size: 445053216, sha256: 'f9a68fabba69c3b81e153367b2c7521030b0fa8bb0de400c9599c8e6725f9c82', url: HF('2B') },
    ],
  },
  large: {
    label: 'Büyük (Qwen3-VL 4B)', gpuMb: 4400,
    files: [
      { role: 'model', file: 'Qwen3VL-4B-Instruct-Q4_K_M.gguf', size: 2497281664, sha256: '66358cb18bb6b3b1b6675aa412c7a88ef01d228f481184d13668e5201c730a0a', url: HF('4B') },
      { role: 'mmproj', file: 'mmproj-Qwen3VL-4B-Instruct-Q8_0.gguf', size: 453974304, sha256: '30ba2c7dd3127a4561b6cba9d13d0f711c91bdb38742e2f56d73c8cb596bd06d', url: HF('4B') },
    ],
  },
};

let job = null; // { variant, done, total, ctl }
let lastError = '';

const sizeOf = (p) => { try { return fs.statSync(p).size; } catch { return -1; } };
const has = (f) => sizeOf(path.join(DIR, f.file)) === f.size;
const sh = (exe, args) => new Promise((r) => execFile(exe, args, { windowsHide: true, timeout: 8000 }, (e, out) => r(e ? '' : String(out))));

/** NVIDIA: nvidia-smi (boş bellek dahil). Diğer kartlar: sürücünün kayıt defterine yazdığı bellek miktarı. */
async function gpuInfo() {
  const out = await sh('nvidia-smi', ['--query-gpu=name,memory.total,memory.free', '--format=csv,noheader,nounits']);
  const m = out.split(/\r?\n/)[0]?.split(',').map((x) => x.trim());
  if (m?.length === 3 && Number(m[1])) return { name: m[0], totalMb: Number(m[1]), freeMb: Number(m[2]) };
  const ps = await sh('powershell.exe', ['-NoProfile', '-Command',
    "Get-ItemProperty 'HKLM:\\SYSTEM\\ControlSet001\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}\\0*' -ErrorAction SilentlyContinue | Where-Object { $_.'HardwareInformation.qwMemorySize' } | Sort-Object { $_.'HardwareInformation.qwMemorySize' } -Descending | Select-Object -First 1 | ForEach-Object { $_.DriverDesc + '|' + $_.'HardwareInformation.qwMemorySize' }"]);
  const [name, bytes] = ps.trim().split('|');
  return Number(bytes) ? { name, totalMb: Math.round(Number(bytes) / 1048576), freeMb: null } : null;
}

let hwCache = null;
async function hardware() {
  if (!hwCache) {
    const gpu = await gpuInfo();
    hwCache = { gpu: gpu && { name: gpu.name, totalMb: gpu.totalMb }, cpu: (os.cpus()[0]?.model || '').trim(), threads: os.cpus().length, ramGb: Math.round(os.totalmem() / 1073741824) };
  }
  return hwCache;
}

export function recommend({ gpu, threads, ramGb }) {
  const gb = gpu ? gpu.totalMb / 1024 : 0;
  if (gb >= 5.5) return { variant: 'large', reason: `${gpu.name} (${Math.round(gb)} GB) büyük modeli rahat çalıştırır.` };
  if (gb >= 3.5) return { variant: 'small', reason: `${gpu.name} (${Math.round(gb)} GB) için küçük model daha uygun.` };
  if (ramGb >= 7 && threads >= 4) return { variant: 'small', reason: 'Yeterli ekran kartı belleği bulunamadı; işlemcide küçük model daha hızlı çalışır.' };
  return { variant: null, reason: 'Bu bilgisayarda yavaş çalışabilir; temel analizle devam etmeniz önerilir.' };
}

export async function visionStatus() {
  const hw = await hardware();
  const variants = Object.entries(VARIANTS).map(([id, v]) => ({
    id, label: v.label, bytes: v.files.reduce((s, f) => s + f.size, 0), installed: v.files.every(has),
  }));
  return {
    supported: process.platform === 'win32' && process.arch === 'x64',
    hardware: hw, recommended: recommend(hw), variants, runner: fs.existsSync(RUNNER_EXE),
    job: job && { variant: job.variant, percent: Math.min(99, Math.floor((job.done / job.total) * 100)) }, error: lastError,
  };
}

const hashFile = (p) => new Promise((ok, bad) => {
  const h = crypto.createHash('sha256');
  fs.createReadStream(p).on('data', (b) => h.update(b)).on('end', () => ok(h.digest('hex'))).on('error', bad);
});

/** Kaldığı yerden sürer; bağlantı koparsa birkaç kez yeniden dener. */
async function download(url, dst, f, my) {
  const part = `${dst}.part`;
  if (sizeOf(part) > f.size) fs.unlinkSync(part);
  const base = my.done;
  for (let tries = 0; ;) {
    const have = Math.max(0, sizeOf(part));
    my.done = base + have;
    if (have === f.size) break;
    const ctl = new AbortController();
    const stop = () => ctl.abort();
    my.ctl.signal.addEventListener('abort', stop);
    let timer; const alive = () => { clearTimeout(timer); timer = setTimeout(stop, 60_000); };
    try {
      alive();
      const r = await fetch(url, { signal: ctl.signal, headers: have ? { Range: `bytes=${have}-` } : {} });
      if (!r.ok || !r.body) throw new Error(`sunucu yanıtı ${r.status}`);
      const resumed = r.status === 206;
      if (!resumed) my.done = base;
      const fh = await fs.promises.open(part, resumed ? 'a' : 'w');
      try {
        for await (const b of r.body) { alive(); await fh.writeFile(b); my.done += b.length; }
      } finally { await fh.close(); }
    } catch (e) {
      if (my.ctl.signal.aborted) throw e;
      if (sizeOf(part) > have) tries = 0;
      if (++tries > 5) throw new Error(e.message === 'terminated' || e.name === 'AbortError' ? 'bağlantı kesildi' : e.message);
      await new Promise((r) => setTimeout(r, 2000 * tries));
    } finally {
      clearTimeout(timer);
      my.ctl.signal.removeEventListener('abort', stop);
    }
  }
  if (await hashFile(part) !== f.sha256) { fs.unlinkSync(part); throw new Error(`${f.file} bozuk indi (SHA256 uyuşmadı)`); }
  fs.renameSync(part, dst);
}

async function installRunner(my) {
  fs.mkdirSync(path.dirname(RUNNER_DIR), { recursive: true });
  const zip = path.join(path.dirname(RUNNER_DIR), RUNNER.file);
  await download(RUNNER.url, zip, RUNNER, my);
  const tmp = `${RUNNER_DIR}.new`;
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.mkdirSync(tmp);
  await new Promise((ok, bad) => execFile(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe'), ['-xf', zip, '-C', tmp], { windowsHide: true },
    (e) => (e ? bad(new Error('çalıştırıcı paketi açılamadı')) : ok())));
  if (!fs.existsSync(path.join(tmp, 'llama-mtmd-cli.exe'))) throw new Error('çalıştırıcı paketinde llama-mtmd-cli.exe yok');
  fs.rmSync(RUNNER_DIR, { recursive: true, force: true });
  fs.renameSync(tmp, RUNNER_DIR);
  fs.unlinkSync(zip);
}

export function installVision(variant) {
  const v = VARIANTS[variant];
  if (!v) throw new Error('Bilinmeyen model.');
  if (job) return;
  const todo = v.files.filter((f) => !has(f));
  const needRunner = !fs.existsSync(RUNNER_EXE);
  if (!todo.length && !needRunner) return;
  const total = todo.reduce((s, f) => s + f.size, 0) + (needRunner ? RUNNER.size : 0);
  fs.mkdirSync(DIR, { recursive: true });
  const st = fs.statfsSync(DIR);
  if (st.bavail * st.bsize < total + 1e9) throw new Error(`Diskte yeterli yer yok; yaklaşık ${((total + 1e9) / 1e9).toFixed(1)} GB boş alan gerekir.`);
  lastError = '';
  const my = { variant, done: 0, total, ctl: new AbortController() };
  job = my;
  (async () => {
    try {
      if (needRunner) await installRunner(my);
      for (const f of todo) await download(f.url + f.file, path.join(DIR, f.file), f, my);
    } catch (e) {
      if (!my.ctl.signal.aborted) lastError = `Model indirilemedi: ${e.message}. Yeniden denerseniz kaldığı yerden sürer.`;
    } finally { job = null; }
  })();
}

export const cancelVision = () => job?.ctl.abort();

/** Analiz betiğine verilecek argümanlar; kurulu model yoksa null. prefer: 'small' | 'large' | undefined */
export async function visionArgs(prefer) {
  if (!fs.existsSync(RUNNER_EXE)) return null;
  const id = [prefer, 'large', 'small'].find((k) => VARIANTS[k]?.files.every(has));
  if (!id) return null;
  const v = VARIANTS[id];
  const gpu = await gpuInfo();
  // Üretim motoru belleği tutuyorsa işlemcide çalış; üretimi bozma
  const free = gpu ? (gpu.freeMb ?? gpu.totalMb * 0.6) : 0;
  const file = (role) => path.join(DIR, v.files.find((f) => f.role === role).file);
  return ['--vlm-exe', RUNNER_EXE, '--vlm-model', file('model'), '--vlm-mmproj', file('mmproj'), ...(free >= v.gpuMb ? ['--vlm-gpu'] : [])];
}
