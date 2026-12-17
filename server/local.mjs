// Yerel Fooocus GPU motoru yöneticisi (child process + HTTP istemcisi)
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const ENGINE_SCRIPT = path.join(__dirname, 'fooocus_engine.py');
const LOCAL_PORT = Number(process.env.FOOOCUS_ENGINE_PORT || 8788);
const LOCAL_URL = `http://127.0.0.1:${LOCAL_PORT}`;

let child = null;
let starting = false;
let lastError = '';
let recentLogs = [];

export function findDefaultFooocusPath() {
  const candidates = [
    path.join(ROOT, 'engines', 'fooocus'),
    path.join(ROOT, 'Fooocus_win64'),
    path.join(ROOT, 'Fooocus'),
  ];
  for (const c of candidates) {
    if (fs.existsSync(path.join(c, 'python_embeded', 'python.exe'))) return c;
  }
  return candidates[0];
}

function resolvePaths(rootDir) {
  const candidates = [];
  if (rootDir) candidates.push(path.resolve(rootDir));
  candidates.push(path.join(ROOT, 'engines', 'fooocus'));
  candidates.push(path.join(ROOT, 'Fooocus_win64'));

  for (const base of candidates) {
    let pythonExe = path.join(base, 'python_embeded', 'python.exe');
    let fooocusDir = path.join(base, 'Fooocus');
    if (fs.existsSync(pythonExe) && fs.existsSync(fooocusDir)) {
      return { base, pythonExe, fooocusDir };
    }
    const parent = path.dirname(base);
    pythonExe = path.join(parent, 'python_embeded', 'python.exe');
    if (fs.existsSync(pythonExe) && fs.existsSync(path.join(base, 'modules'))) {
      return { base: parent, pythonExe, fooocusDir: base };
    }
  }
  const fallback = path.resolve(rootDir || path.join(ROOT, 'engines', 'fooocus'));
  return {
    base: fallback,
    pythonExe: path.join(fallback, 'python_embeded', 'python.exe'),
    fooocusDir: path.join(fallback, 'Fooocus'),
  };
}

export async function getLocalStatus(rootDir) {
  const { pythonExe, fooocusDir, base } = resolvePaths(rootDir);
  const pathsOk = fs.existsSync(pythonExe) && fs.existsSync(fooocusDir);
  try {
    const r = await fetch(`${LOCAL_URL}/health`, { signal: AbortSignal.timeout(1800) });
    if (r.ok) {
      const data = await r.json();
      starting = false;
      lastError = '';
      return { installed: pathsOk, resolvedPath: base, running: true, starting: false, ...data, lastError };
    }
  } catch {
    // Henüz hazır değil veya kapalı
  }
  return {
    installed: pathsOk,
    resolvedPath: base,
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
    status: starting && child ? 'Yerel GPU motoru hazırlanıyor…' : (lastError || 'Kapalı'),
    gpu: '',
    checkpoints: [],
    loras: [],
    styles: [],
    samModels: ['vit_b'],
    performances: ['Speed', 'Quality', 'Extreme Speed', 'Lightning', 'Hyper-SD'],
    defaults: null,
    lastError,
    logs: recentLogs.slice(-15),
  };
}

export async function startLocalEngine(rootDir) {
  const cur = await getLocalStatus(rootDir);
  if (cur.running) return cur;
  if (child && starting) return cur;

  const { pythonExe, fooocusDir } = resolvePaths(rootDir);
  if (!fs.existsSync(pythonExe)) throw new Error(`Gömülü Python bulunamadı: ${pythonExe}`);
  if (!fs.existsSync(fooocusDir)) throw new Error(`Fooocus klasörü bulunamadı: ${fooocusDir}`);

  lastError = '';
  recentLogs = [];
  starting = true;

  child = spawn(pythonExe, ['-s', ENGINE_SCRIPT, '--fooocus-dir', fooocusDir, '--port', String(LOCAL_PORT)], {
    cwd: fooocusDir,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });

  const logFile = path.join(ROOT, 'server', 'data', 'engine.log');
  try { fs.mkdirSync(path.dirname(logFile), { recursive: true }); fs.writeFileSync(logFile, ''); } catch {}
  const pushLog = (chunk) => {
    const lines = String(chunk).split(/\r?\n/).filter(Boolean);
    for (const ln of lines) {
      recentLogs.push(ln);
      if (recentLogs.length > 80) recentLogs.shift();
      console.log('[Fooocus]', ln);
      try { fs.appendFileSync(logFile, ln + '\n'); } catch {}
    }
  };
  child.stdout?.on('data', pushLog);
  child.stderr?.on('data', pushLog);
  child.on('exit', (code) => {
    if (starting && code !== 0) {
      lastError = `Yerel motor beklenmedik şekilde kapandı (kod ${code}).`;
    }
    starting = false;
    child = null;
  });
  child.on('error', (err) => {
    lastError = err.message;
    starting = false;
    child = null;
  });

  return getLocalStatus(rootDir);
}

export async function ensureLocalReady(rootDir, timeoutMs = 120_000) {
  let st = await getLocalStatus(rootDir);
  if (st.running && st.ready) return st;
  if (!st.starting) await startLocalEngine(rootDir);
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 500));
    st = await getLocalStatus(rootDir);
    if (st.running && st.ready) return st;
    if (!st.starting && !child) throw new Error(st.lastError || 'Yerel motor başlatılamadı.');
  }
  throw new Error('Yerel GPU motoru zaman aşımına uğradı.');
}

export function stopLocalEngine() {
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

export async function interruptLocalEngine() {
  try {
    const r = await fetch(`${LOCAL_URL}/stop`, { method: 'POST', signal: AbortSignal.timeout(2500) });
    return await r.json();
  } catch {
    return { ok: false };
  }
}

export async function skipLocalEngine() {
  try {
    const r = await fetch(`${LOCAL_URL}/skip`, { method: 'POST', signal: AbortSignal.timeout(2500) });
    return await r.json();
  } catch {
    return { ok: false };
  }
}

export async function fetchLocalPreview() {
  try {
    const r = await fetch(`${LOCAL_URL}/preview`, { signal: AbortSignal.timeout(2000) });
    if (r.status !== 200) return null;
    return Buffer.from(await r.arrayBuffer());
  } catch {
    return null;
  }
}

export async function fetchLocalCompleted(index) {
  try {
    const r = await fetch(`${LOCAL_URL}/completed/${Number(index)}`, { signal: AbortSignal.timeout(2500) });
    if (r.status !== 200) return null;
    return Buffer.from(await r.arrayBuffer());
  } catch {
    return null;
  }
}

function postJsonLong(urlPath, payload, timeoutMs = 1_800_000) {
  return new Promise((resolve, reject) => {
    const body = Buffer.from(JSON.stringify(payload), 'utf8');
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: LOCAL_PORT,
        path: urlPath,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': body.length,
        },
        timeout: timeoutMs,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          let data;
          try {
            data = JSON.parse(raw);
          } catch {
            data = { error: raw.slice(0, 300) || 'Yerel motor geçersiz yanıt döndürdü.' };
          }
          if ((res.statusCode || 500) >= 400) {
            reject(new Error(data.error || data.detail || 'Yerel GPU işlemi başarısız.'));
          } else {
            resolve(data);
          }
        });
      },
    );
    req.on('timeout', () => {
      req.destroy(new Error('Yerel GPU işlemi zaman aşımına uğradı.'));
    });
    req.on('error', (err) => reject(new Error(err.message || 'Yerel GPU motoruna ulaşılamadı.')));
    req.write(body);
    req.end();
  });
}

export async function runLocalMask(rootDir, payload) {
  await ensureLocalReady(rootDir);
  return postJsonLong('/mask', payload, 300_000);
}

export async function runLocalOp(rootDir, payload) {
  await ensureLocalReady(rootDir);
  return postJsonLong('/run', payload, 0);
}

for (const sig of ['SIGINT', 'SIGTERM', 'exit']) {
  process.on(sig, () => {
    if (child) {
      try { child.kill(); } catch {}
      child = null;
    }
  });
}
