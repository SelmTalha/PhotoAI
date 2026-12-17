// Photo AI uygulama güncellemeleri: GitHub'daki son sürümü denetler, kurulum dosyasını indirip
// SHA-256 ile doğrular ve kurulumu sessizce çalıştırıp Photo AI'ı yeniden başlatır.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const REPO = 'SelmTalha/PhotoAI';
const API = `https://api.github.com/repos/${REPO}/releases/latest`;
const ASSET_RE = /^PhotoAI-Setup-.*\.exe$/i;
const CACHE_MS = 30 * 60 * 1000;

/** Kurulu sürüm: derlemede yazılan server/version.json, yoksa (geliştirme kopyası) manager/__init__.py */
export function readAppVersion(root) {
  try {
    const v = JSON.parse(fs.readFileSync(path.join(root, 'server', 'version.json'), 'utf8')).version;
    if (v) return String(v);
  } catch {}
  try {
    const m = fs.readFileSync(path.join(root, 'manager', '__init__.py'), 'utf8').match(/__version__\s*=\s*["']([^"']+)["']/);
    if (m) return m[1];
  } catch {}
  return '0.0.0';
}

/** "1.0.10" > "1.0.9" gibi sayısal karşılaştırma */
export function compareVersions(a, b) {
  const pa = String(a).replace(/^v/i, '').split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  const pb = String(b).replace(/^v/i, '').split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d > 0 ? 1 : -1;
  }
  return 0;
}

export function registerAppUpdate(app, { root, shutdown }) {
  const current = readAppVersion(root);
  // Inno Setup kaldırıcısı yalnızca kurulmuş kopyada bulunur; geliştirme klasörü kendini güncellemez.
  const installed = fs.existsSync(path.join(root, 'unins000.exe'));
  let cache = null;
  let cacheAt = 0;
  const job = { state: 'idle', pct: 0, received: 0, total: 0, error: '', version: '' };

  async function check(force) {
    if (!force && cache && Date.now() - cacheAt < CACHE_MS) return cache;
    try {
      cache = await checkApi();
    } catch (e) {
      // API kotası (saatte 60 istek) dolduysa ya da API erişilemezse kotasız yola düş
      try { cache = await checkWithoutApi(); } catch { throw e; }
    }
    cacheAt = Date.now();
    return cache;
  }

  /** API'siz: /releases/latest yönlendirmesinden sürümü, SHA256SUMS.txt'den dosya adını ve özetini alır */
  async function checkWithoutApi() {
    const H = { 'User-Agent': 'PhotoAI-updater' };
    const r = await fetch(`https://github.com/${REPO}/releases/latest`, { method: 'HEAD', redirect: 'follow', headers: H, signal: AbortSignal.timeout(10000) });
    const m = r.url.match(/\/releases\/tag\/v?([^/?#]+)$/);
    if (!m) throw new Error('Henüz yayınlanmış bir sürüm yok.');
    const latest = decodeURIComponent(m[1]);
    const base = `https://github.com/${REPO}/releases/download/${encodeURIComponent(r.url.split('/tag/')[1])}`;
    let asset = null;
    try {
      const sums = await (await fetch(`${base}/SHA256SUMS.txt`, { headers: H, signal: AbortSignal.timeout(10000) })).text();
      const line = sums.split(/\r?\n/).map((l) => l.trim().split(/\s+\*?/)).find(([, n]) => n && ASSET_RE.test(n));
      if (line) {
        const head = await fetch(`${base}/${line[1]}`, { method: 'HEAD', redirect: 'follow', headers: H, signal: AbortSignal.timeout(10000) });
        asset = { name: line[1], size: Number(head.headers.get('content-length')) || 0, url: `${base}/${line[1]}`, sha256: line[0] };
      }
    } catch {}
    return {
      current, latest, newer: compareVersions(latest, current) > 0, installed,
      name: `Photo AI ${latest}`, notes: '', publishedAt: null, url: r.url, asset,
    };
  }

  async function checkApi() {
    const r = await fetch(API, {
      headers: { 'User-Agent': 'PhotoAI-updater', Accept: 'application/vnd.github+json' },
      signal: AbortSignal.timeout(10000),
    });
    if (r.status === 404) throw new Error('Henüz yayınlanmış bir sürüm yok.');
    if (r.status === 403 || r.status === 429) throw new Error('GitHub şu an çok fazla istek aldı; biraz sonra yeniden deneyin.');
    if (!r.ok) throw new Error(`GitHub yanıt vermedi (HTTP ${r.status}).`);
    const rel = await r.json();
    const asset = (rel.assets || []).find((a) => ASSET_RE.test(a.name));
    const latest = String(rel.tag_name || '').replace(/^v/i, '');
    return {
      current,
      latest,
      newer: !!latest && compareVersions(latest, current) > 0,
      installed,
      name: rel.name || `Photo AI ${latest}`,
      notes: String(rel.body || '').trim(),
      publishedAt: rel.published_at || null,
      url: rel.html_url || `https://github.com/${REPO}/releases/latest`,
      asset: asset ? { name: asset.name, size: asset.size, url: asset.browser_download_url, sha256: String(asset.digest || '').replace(/^sha256:/i, '') } : null,
    };
  }

  app.get('/api/app-update', async (req, res) => {
    try {
      res.json({ ok: true, ...(await check(req.query.force === '1')), job });
    } catch (e) {
      res.json({ ok: false, current, installed, error: e.message, job });
    }
  });

  app.get('/api/app-update/status', (_req, res) => res.json(job));

  app.post('/api/app-update/install', async (_req, res) => {
    if (!installed) { res.status(400).json({ error: 'Bu bir geliştirme kopyası; güncelleme yalnızca kurulmuş Photo AI\'da yapılır.' }); return; }
    if (job.state === 'downloading' || job.state === 'installing') { res.json({ ok: true, job }); return; }
    let info;
    try { info = await check(true); } catch (e) { res.status(502).json({ error: e.message }); return; }
    if (!info.newer || !info.asset) { res.status(400).json({ error: 'Kurulacak yeni bir sürüm yok.' }); return; }
    Object.assign(job, { state: 'downloading', pct: 0, received: 0, total: info.asset.size, error: '', version: info.latest });
    res.json({ ok: true, job });
    try {
      const dir = path.join(os.tmpdir(), 'PhotoAI-guncelleme');
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, info.asset.name);
      await download(info.asset.url, file, job);
      if (info.asset.sha256) {
        const got = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
        if (got.toLowerCase() !== info.asset.sha256.toLowerCase()) {
          fs.rmSync(file, { force: true });
          throw new Error('İndirilen dosyanın SHA-256 değeri GitHub\'daki ile eşleşmedi; güncelleme iptal edildi.');
        }
      }
      job.state = 'installing';
      launchInstaller(file, root, dir);
      // Kurulum dosyaları değiştirebilsin diye Photo AI'ı (tepsi, motorlar, sunucu) kapat
      setTimeout(() => shutdown(), 1200);
    } catch (e) {
      job.state = 'error';
      job.error = e.message;
    }
  });
}

async function download(url, file, job) {
  const r = await fetch(url, { headers: { 'User-Agent': 'PhotoAI-updater' }, redirect: 'follow', signal: AbortSignal.timeout(15 * 60 * 1000) });
  if (!r.ok || !r.body) throw new Error(`Kurulum dosyası indirilemedi (HTTP ${r.status}).`);
  job.total = Number(r.headers.get('content-length')) || job.total;
  const tmp = file + '.part';
  const out = fs.createWriteStream(tmp);
  try {
    for await (const chunk of r.body) {
      if (!out.write(chunk)) await new Promise((ok) => out.once('drain', ok));
      job.received += chunk.length;
      job.pct = job.total ? Math.min(100, Math.round((job.received / job.total) * 100)) : 0;
    }
  } finally {
    await new Promise((ok) => out.end(ok));
  }
  fs.renameSync(tmp, file);
}

/** Kurulumu ayrı bir süreçte çalıştırır: Photo AI kapanınca kurar, bitince yeniden açar. */
function launchInstaller(setup, root, dir) {
  const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
  const ps = [
    '$ErrorActionPreference = "SilentlyContinue"',
    'Start-Sleep -Seconds 4',
    `$p = Start-Process -FilePath ${q(setup)} -ArgumentList '/SILENT','/SUPPRESSMSGBOXES','/NORESTART','/CLOSEAPPLICATIONS','/DIR="${root.replace(/'/g, "''")}"' -PassThru -Wait`,
    `$exe = Join-Path ${q(root)} 'PhotoAI.exe'`,
    'if (Test-Path $exe) { Start-Process -FilePath $exe }',
    `Remove-Item -LiteralPath ${q(setup)} -Force`,
  ].join('\r\n');
  const script = path.join(dir, 'guncelle.ps1');
  fs.writeFileSync(script, '﻿' + ps, 'utf8');
  // "start" ile açılan süreç, hemen kapanan cmd'nin çocuğu olur; Photo AI kapatılırken
  // (taskkill /T ile sunucunun süreç ağacı sonlandırılırken) kurulum betiği etkilenmez.
  const child = spawn('cmd.exe', ['/d', '/c', 'start', '""', '/min', 'powershell.exe', '-NoProfile', '-ExecutionPolicy', 'Bypass',
    '-WindowStyle', 'Hidden', '-File', script], { detached: true, stdio: 'ignore', windowsHide: true });
  child.unref();
}
