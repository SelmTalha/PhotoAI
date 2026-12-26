// Photo AI — HTTP arka ucu. Yerel Fooocus GPU motoru + Gemini API + Resimler\PhotoAI otomatik kayıt.
import { registerAppUpdate } from './app_update.mjs';
import { describeModelsStatus, startDescribeModels } from './describe_models.mjs';
import { cancelVision, installVision, visionArgs, visionStatus } from './vision.mjs';
import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { defaultProjectDir, makeRecentStore, openProject, saveProject, showFileDialog } from './pai.mjs';
import { appendUsage, getPublicConfig, updateSettings, getUsage, resetUsage, runImageOp, ROOT } from './gemini.mjs';
import {
  getLocalStatus, startLocalEngine, stopLocalEngine,
  interruptLocalEngine, skipLocalEngine, fetchLocalPreview, fetchLocalCompleted, runLocalMask, runLocalOp,
} from './local.mjs';
import {
  isFluxInstalled, isFluxDevInstalled, getFluxLoraDir, listFluxLorasSync, getFluxLoraProfilesSync, getFluxStatus,
  startFluxEngine, stopFluxEngine, interruptFluxEngine, skipFluxEngine,
  fetchFluxPreview, fetchFluxCompleted, runFluxOp,
} from './flux.mjs';

const FLUX_MODEL_ID = '__FLUX1_SCHNELL__';
const FLUX_DEV_MODEL_ID = '__FLUX1_DEV__';
const isFluxId = (id) => id === FLUX_MODEL_ID || id === FLUX_DEV_MODEL_ID;
let activeLocalBackend = 'sdxl'; // 'sdxl' | 'flux'
let lastSdxlMeta = null;

const app = express();
app.use(express.json({ limit: '250mb' }));

// Otomatik kayıt: Resimler\PhotoAI\<ModelAdı>\..., Saydam_Objeler\..., Katmanlar\...
const OP_FILE_TAG = {
  generate: 'olustur',
  edit: 'duzenle',
  segment: 'nesne',
  removeBg: 'arkaplansiz',
  removeObject: 'obje-kaldirildi',
  regenObject: 'obje-yenilendi',
  decompose: 'katman',
  expand: 'genislet',
  upscale: 'kalite',
  layer: 'katman',
  export: 'disa-aktar',
};

function modelFolderSlug(modelName = '') {
  const s = String(modelName || '').toLowerCase();
  if (s.includes('saydam') || s.includes('is-net') || s.includes('arka_plan')) return 'Saydam_Objeler';
  if (s.includes('flux.1-dev') || s.includes('flux1_dev') || s.includes('flux-dev')) return 'FLUX.1-dev';
  if (s.includes('flux')) return 'FLUX.1-schnell';
  if (s.includes('ragnarok')) return 'Juggernaut_Ragnarok';
  if (s.includes('juggernaut')) return 'Juggernaut_XL';
  if (s.includes('dmd')) return 'SDXL_DMD';
  if (s.includes('dream art fusion') || s.includes('dream_art')) return 'Dream_Art_Fusion';
  if (s.includes('realisticstockphoto') || s.includes('realistic_stock')) return 'Realistic_Stock_Photo';
  if (s.includes('gemini')) return 'Gemini_API';
  const clean = String(modelName || '').replace(/\.safetensors$/i, '').replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/^_+|_+$/g, '');
  return clean || 'Juggernaut_XL';
}

// Üretimler galeriye düşmez: tam kalite yedek olarak gizli <çıktı>/.output klasöründe tutulur.
// Galeriye yalnızca Dışa aktar / PNG olarak dışa aktar ile çıkarılanlar eklenir.
function generationCacheDir(outputDir) {
  if (!outputDir) return outputDir;
  const dir = path.join(outputDir, '.output');
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
    if (process.platform === 'win32') execFile('attrib', ['+h', dir], { windowsHide: true }, () => {});
  }
  return dir;
}

function saveImagesToGallery(outputDir, op, images, suffix = '', modelName = '') {
  if (!outputDir || !Array.isArray(images) || !images.length) return [];
  const now = new Date();
  const pad2 = (n) => String(n).padStart(2, '0');
  const dateFolder = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
  const timeStamp = `${pad2(now.getHours())}${pad2(now.getMinutes())}${pad2(now.getSeconds())}`;
  // output/ ara klasörü olmadan doğrudan hedef kategori klasörüne kaydet:
  // - Katman kaydı -> Resimler\PhotoAI\Katmanlar\
  // - Saydam obje / arka plan kaldırma -> Resimler\PhotoAI\Saydam_Objeler\
  // - Model üretimi -> Resimler\PhotoAI\<ModelAdı>\
  const isLayerSave = op === 'layer' || op === 'export';
  const isTransparentSave = !isLayerSave && (suffix === 'saydam' || op === 'removeBg');
  const folderName = isLayerSave
    ? 'Katmanlar'
    : isTransparentSave
      ? 'Saydam_Objeler'
      : modelFolderSlug(modelName);
  const dir = path.join(outputDir, folderName);
  fs.mkdirSync(dir, { recursive: true });
  const tag = OP_FILE_TAG[op] || op || 'gorsel';
  const saved = [];
  images.forEach((im, idx) => {
    if (!im || !im.data) return;
    const ext = (im.mime || '').includes('jpeg') ? 'jpg' : 'png';
    const part = images.length > 1 ? `-${idx + 1}` : '';
    const extra = suffix ? `-${suffix}` : '';
    const file = path.join(dir, `${tag}-${dateFolder}_${timeStamp}${extra}${part}.${ext}`);
    fs.writeFileSync(file, Buffer.from(im.data, 'base64'));
    saved.push(file);
  });
  return saved;
}

app.get('/api/config', (_req, res) => res.json(getPublicConfig()));

app.post('/api/settings', (req, res) => {
  const { persist, ...patch } = req.body || {};
  res.json(updateSettings(patch, !!persist));
});

app.get('/api/usage', (_req, res) => res.json(getUsage()));
app.delete('/api/usage', (_req, res) => { resetUsage(); res.json(getUsage()); });

// Kayıt klasörünü Windows Gezgini'nde aç veya dışa aktarılan görseli kaydet
app.post('/api/open-output', (_req, res) => {
  const cfg = getPublicConfig();
  fs.mkdirSync(cfg.outputDir, { recursive: true });
  execFile('explorer.exe', [cfg.outputDir], () => {});
  res.json({ ok: true, dir: cfg.outputDir });
});

const SHUTDOWN_FLAG = path.join(ROOT, 'server', 'data', '.shutdown');
const CLOSE_PROMPT_FLAG = path.join(ROOT, 'server', 'data', '.close_prompt');
try { fs.rmSync(SHUTDOWN_FLAG, { force: true }); } catch {}
try { fs.rmSync(CLOSE_PROMPT_FLAG, { force: true }); } catch {}

app.post('/api/open-flux-loras', (_req, res) => {
  const dir = getFluxLoraDir();
  execFile('explorer.exe', [dir], () => {});
  res.json({ ok: true, dir });
});

// Uygulamadan tam çıkış: yerel GPU motoru, gizli simge tepsisi ve sunucuyu anında ve temiz kapat
function shutdownAll() {
  try {
    fs.mkdirSync(path.dirname(SHUTDOWN_FLAG), { recursive: true });
    fs.writeFileSync(SHUTDOWN_FLAG, String(Date.now()));
    fs.rmSync(CLOSE_PROMPT_FLAG, { force: true });
  } catch {}
  setTimeout(() => {
    try { stopFluxEngine(); } catch {}
    try { stopLocalEngine(); } catch {}
    setTimeout(() => process.exit(0), 220);
  }, 80);
}
app.post('/api/shutdown', (_req, res) => {
  res.json({ ok: true });
  shutdownAll();
});

// Photo AI güncellemeleri (GitHub sürümleri)
registerAppUpdate(app, { root: ROOT, shutdown: shutdownAll });

// ---------- Photo AI projeleri (.pai): kaydet, aç, son açılanlar, çift tıklama ----------
const pendingProjectOpens = [];
const recentProjects = makeRecentStore(process.env.PHOTO_AI_RECENT_FILE || path.join(ROOT, 'server', 'data', 'recent_projects.json'));
const isPaiPath = (p) => typeof p === 'string' && /\.pai$/i.test(p) && path.isAbsolute(p);

app.post('/api/project/dialog', async (req, res) => {
  try {
    const mode = req.body?.mode === 'open' ? 'open' : 'save';
    const kind = ['any', 'image'].includes(req.body?.kind) ? req.body.kind : 'pai';
    const initialDir = kind === 'image' ? path.join(os.homedir(), 'Desktop') : undefined;
    const p = await showFileDialog(mode, { defaultName: req.body?.name || 'Proje', kind, initialDir: initialDir && fs.existsSync(initialDir) ? initialDir : undefined });
    res.json({ path: p });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

app.post('/api/project/save', (req, res) => {
  try {
    const p = String(req.body?.path || '');
    if (!isPaiPath(p)) throw new Error('Kayıt yolu .pai uzantılı tam bir dosya yolu olmalı.');
    const out = saveProject(p, req.body.project || {}, req.body.layers || {}, req.body.preview || null);
    recentProjects.add(p, req.body.project?.name);
    res.json({ ok: true, ...out });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

app.post('/api/project/open', (req, res) => {
  try {
    const p = String(req.body?.path || '');
    if (!isPaiPath(p)) throw new Error('Yalnızca .pai uzantılı Photo AI projeleri açılabilir.');
    if (!fs.existsSync(p)) throw new Error('Proje dosyası bulunamadı: ' + p);
    const out = openProject(p);
    recentProjects.add(p, out.project?.name);
    res.json({ path: p, ...out });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

app.get('/api/project/recent', (_req, res) => {
  res.json({ recent: recentProjects.list(), dir: defaultProjectDir() });
});

// Windows'ta .pai dosyasına çift tıklanınca open_pai.ps1 buraya bildirir
app.post('/api/project/pending', (req, res) => {
  const p = String(req.body?.path || '');
  if (!isPaiPath(p)) return res.status(400).json({ error: 'Geçersiz proje yolu.' });
  pendingProjectOpens.push(p);
  const now = Date.now();
  const hasWindow = [...activeClientPings.values()].some((ts) => now - ts < 4000);
  res.json({ ok: true, hasWindow });
});

app.post('/api/project/reveal', (req, res) => {
  const p = String(req.body?.path || '');
  if (isPaiPath(p) && fs.existsSync(p)) execFile('explorer.exe', ['/select,', p], () => {});
  else execFile('explorer.exe', [defaultProjectDir()], () => {});
  res.json({ ok: true });
});

// ---------- Pencere Çarpı (X) Kapatma Algılama (tray.ps1 için donmasız dosya bayrağı) ----------
let activeClientPings = new Map(); // clientId -> timestamp
let pendingClosePrompt = false;
let closeTimer = null;

app.post('/api/client/ping', (req, res) => {
  const cid = String(req.body?.id || 'default');
  activeClientPings.set(cid, Date.now());
  pendingClosePrompt = false;
  try { fs.rmSync(CLOSE_PROMPT_FLAG, { force: true }); } catch {}
  if (closeTimer) { clearTimeout(closeTimer); closeTimer = null; }
  // Çift tıklamayla açılması istenen .pai dosyalarını bu pencereye ver
  const openFiles = pendingProjectOpens.splice(0, pendingProjectOpens.length);
  res.json({ ok: true, openFiles });
});

app.post('/api/client/closed', (req, res) => {
  const cid = String(req.body?.id || 'default');
  activeClientPings.delete(cid);
  // Yenileme (F5) ile gerçek pencere kapatmayı ayırt etmek için 900ms bekle
  if (closeTimer) clearTimeout(closeTimer);
  closeTimer = setTimeout(() => {
    const now = Date.now();
    for (const [k, ts] of activeClientPings.entries()) {
      if (now - ts > 4000) activeClientPings.delete(k);
    }
    if (activeClientPings.size === 0) {
      pendingClosePrompt = true;
      try {
        fs.mkdirSync(path.dirname(CLOSE_PROMPT_FLAG), { recursive: true });
        fs.writeFileSync(CLOSE_PROMPT_FLAG, String(Date.now()));
      } catch {}
    }
  }, 900);
  res.json({ ok: true });
});

app.get('/api/client/close-prompt', (_req, res) => {
  const trigger = pendingClosePrompt;
  pendingClosePrompt = false;
  res.json({ trigger });
});

// ---------- Kalıcı Oturum Hafızası (Çalışma alanları + Katmanlar) ----------
const SESSION_DIR = process.env.PHOTO_AI_SESSION_DIR || path.join(ROOT, 'server', 'data', 'session_layers');
const SESSION_FILE = process.env.PHOTO_AI_SESSION_FILE || path.join(ROOT, 'server', 'data', 'session.json');

app.get('/api/session', (_req, res) => {
  try {
    if (!fs.existsSync(SESSION_FILE)) { res.json({ session: null }); return; }
    const raw = JSON.parse(fs.readFileSync(SESSION_FILE, 'utf8'));
    if (raw && Array.isArray(raw.workspaces)) {
      for (const ws of raw.workspaces) {
        if (Array.isArray(ws.layers)) {
          for (const l of ws.layers) {
            if (l.file) {
              const fp = path.join(SESSION_DIR, l.file);
              if (fs.existsSync(fp)) l.data = fs.readFileSync(fp).toString('base64');
            }
          }
        }
      }
    }
    res.json({ session: raw });
  } catch (e) {
    res.json({ session: null, error: e.message });
  }
});

app.post('/api/session', (req, res) => {
  try {
    const body = req.body;
    if (!body || !Array.isArray(body.workspaces)) { res.status(400).json({ error: 'Geçersiz oturum' }); return; }
    fs.mkdirSync(SESSION_DIR, { recursive: true });
    const keepFiles = new Set();
    const cleaned = {
      activeId: body.activeId,
      workspaces: body.workspaces.map((ws) => ({
        id: ws.id,
        name: ws.name,
        doc: ws.doc,
        bg: ws.bg || 'white',
        selectedId: ws.selectedId || null,
        lastPrompt: ws.lastPrompt || '',
        lastGenLayerIds: ws.lastGenLayerIds || [],
        filePath: typeof ws.filePath === 'string' ? ws.filePath : null,
        dirty: !!ws.dirty,
        layers: (ws.layers || []).map((l) => {
          const fname = `${l.id}.png`;
          keepFiles.add(fname);
          if (typeof l.data === 'string' && l.data.length > 10) {
            fs.writeFileSync(path.join(SESSION_DIR, fname), Buffer.from(l.data, 'base64'));
          }
          const { data: _omit, ...meta } = l;
          return { ...meta, file: fname };
        }),
      })),
    };
    fs.writeFileSync(SESSION_FILE, JSON.stringify(cleaned, null, 1));
    // Kullanılmayan eski katman PNG'lerini temizle
    try {
      for (const f of fs.readdirSync(SESSION_DIR)) {
        if (!keepFiles.has(f)) fs.unlinkSync(path.join(SESSION_DIR, f));
      }
    } catch {}
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// Görseli kullanıcının seçtiği konuma yazar (Dışa aktar / Farklı kaydet → PNG, JPEG, WEBP); kopyası galeriye de eklenir
app.post('/api/image/write', (req, res) => {
  try {
    const p = String(req.body?.path || '');
    if (!path.isAbsolute(p) || !/\.(png|jpe?g|webp)$/i.test(p)) throw new Error('Geçerli bir .png / .jpg / .webp dosya yolu gerekli.');
    const data = String(req.body?.data || '').replace(/^data:image\/[^;]+;base64,/, '');
    if (!data) throw new Error('Görsel verisi yok.');
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, Buffer.from(data, 'base64'));
    let files = [];
    if (req.body?.toGallery !== false) {
      const mime = /\.png$/i.test(p) ? 'image/png' : /\.webp$/i.test(p) ? 'image/webp' : 'image/jpeg';
      files = saveImagesToGallery(getPublicConfig().outputDir, 'export', [{ mime, data }], path.basename(p).replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24));
    }
    res.json({ ok: true, path: p, files });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

app.post('/api/save-export', (req, res) => {
  try {
    const cfg = getPublicConfig();
    const { image, name, kind } = req.body || {};
    if (!image) throw new Error('Görsel verisi yok.');
    const saveOp = kind === 'layer' ? 'layer' : 'layer';
    const files = saveImagesToGallery(cfg.outputDir, saveOp, [{ mime: 'image/png', data: image }], (name || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24));
    res.json({ ok: true, files });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// ---------- Fooocus stil önizleme görselleri (sdxl_styles/samples/<stil_adı>.jpg, 128×128) ----------
function styleSamplesDir() {
  const base = getPublicConfig().fooocusPath || path.join(ROOT, 'engines', 'fooocus');
  const candidates = [path.join(base, 'Fooocus', 'sdxl_styles', 'samples'), path.join(base, 'sdxl_styles', 'samples')];
  return candidates.find((d) => fs.existsSync(d)) || candidates[0];
}
app.get('/api/style-preview', (req, res) => {
  const name = String(req.query.name || '');
  // Fooocus'un kendi kuralı: küçük harf + boşluklar alt çizgi
  const file = name.toLowerCase().replace(/ /g, '_').replace(/[\\/:*?"<>|]/g, '') + '.jpg';
  const fp = path.join(styleSamplesDir(), file);
  if (!file || file === '.jpg' || !fs.existsSync(fp)) { res.status(404).end(); return; }
  res.set('Cache-Control', 'public, max-age=604800');
  res.sendFile(fp);
});

// ---------- Yerel GPU Motorları (Fooocus SDXL + FLUX.1-schnell Otomatik VRAM Geçişli) ----------
app.get('/api/local/status', async (_req, res) => {
  const cfg = getPublicConfig();
  const [sdxl, flux] = await Promise.all([getLocalStatus(cfg.fooocusPath), getFluxStatus()]);
  if (sdxl.checkpoints && sdxl.checkpoints.length) {
    lastSdxlMeta = {
      checkpoints: sdxl.checkpoints,
      loras: sdxl.loras,
      loraProfiles: sdxl.loraProfiles,
      embeddings: sdxl.embeddings,
      styles: sdxl.styles,
      samModels: sdxl.samModels,
      performances: sdxl.performances,
      aspectRatios: sdxl.aspectRatios,
      defaults: sdxl.defaults,
    };
  }
  const fluxActive = activeLocalBackend === 'flux' || flux.busy || flux.starting || (flux.running && !sdxl.running);
  const baseMeta = lastSdxlMeta || {};
  const merged = fluxActive
    ? {
        ...sdxl,
        ...baseMeta,
        running: flux.running,
        starting: flux.starting,
        ready: flux.ready,
        busy: flux.busy,
        progress: flux.progress,
        step: flux.step,
        totalSteps: flux.totalSteps,
        imageIndex: flux.imageIndex,
        imageTotal: flux.imageTotal,
        etaSec: flux.etaSec,
        status: flux.status,
        gpu: flux.gpu || sdxl.gpu,
        vramFreeGb: flux.vramFreeGb ?? sdxl.vramFreeGb,
        vramTotalGb: flux.vramTotalGb ?? sdxl.vramTotalGb,
        previewRev: flux.previewRev ?? 0,
        completedCount: flux.completedCount ?? 0,
        workspaceId: flux.workspaceId ?? null,
        activeBackend: 'flux',
      }
    : {
        ...sdxl,
        activeBackend: 'sdxl',
      };
  res.json({
    ...merged,
    fluxInstalled: isFluxInstalled(),
    fluxDevInstalled: isFluxDevInstalled(),
    fluxRunning: flux.running,
    fluxReady: flux.ready,
    fluxLoras: flux.fluxLoras || listFluxLorasSync(),
    fluxLoraProfiles: flux.fluxLoraProfiles || getFluxLoraProfilesSync(),
  });
});

app.post('/api/local/start', async (req, res) => {
  try {
    const cfg = getPublicConfig();
    if (req.body?.backend === 'flux') {
      stopLocalEngine();
      activeLocalBackend = 'flux';
      res.json(await startFluxEngine());
      return;
    }
    stopFluxEngine();
    activeLocalBackend = 'sdxl';
    res.json(await startLocalEngine(cfg.fooocusPath));
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

app.post('/api/local/stop', (_req, res) => {
  stopFluxEngine();
  res.json(stopLocalEngine());
});

app.post('/api/local/interrupt', async (_req, res) => {
  if (activeLocalBackend === 'flux') {
    res.json(await interruptFluxEngine());
    return;
  }
  res.json(await interruptLocalEngine());
});

app.post('/api/local/skip', async (_req, res) => {
  if (activeLocalBackend === 'flux') {
    res.json(await skipFluxEngine());
    return;
  }
  res.json(await skipLocalEngine());
});

app.get('/api/local/preview', async (_req, res) => {
  const buf = activeLocalBackend === 'flux' ? await fetchFluxPreview() : await fetchLocalPreview();
  if (!buf) { res.status(204).end(); return; }
  res.setHeader('Content-Type', 'image/jpeg');
  res.setHeader('Cache-Control', 'no-store');
  res.send(buf);
});

app.get('/api/local/completed/:index', async (req, res) => {
  const buf = activeLocalBackend === 'flux' ? await fetchFluxCompleted(req.params.index) : await fetchLocalCompleted(req.params.index);
  if (!buf) { res.status(204).end(); return; }
  res.setHeader('Content-Type', 'image/jpeg');
  res.setHeader('Cache-Control', 'no-store');
  res.send(buf);
});

app.post('/api/local/mask', async (req, res) => {
  try {
    const cfg = getPublicConfig();
    stopFluxEngine();
    activeLocalBackend = 'sdxl';
    const out = await runLocalMask(cfg.fooocusPath, req.body || {});
    res.json(out);
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// CPU üzerinde IS-Net (isnet-general-use.onnx) ile temiz saydam arka plan ayırma (GPU VRAM'e dokunmaz!)
async function runRemoveBgCpu(fooocusPath, imageBase64) {
  const fBase = fooocusPath || path.join(ROOT, 'engines', 'fooocus');
  const pyExe = path.join(fBase, 'python_embeded', 'python.exe');
  const fooocusDir = path.join(fBase, 'Fooocus');
  const scriptPath = path.join(ROOT, 'server', 'remove_bg.py');
  if (!fs.existsSync(pyExe) || !fs.existsSync(fooocusDir)) {
    throw new Error('IS-Net arka plan kaldırıcı için Fooocus ortamı bulunamadı.');
  }
  const cleanB64 = String(imageBase64 || '').replace(/^data:image\/[^;]+;base64,/, '');
  const tag = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const inFile = path.join(os.tmpdir(), `photoai_bg_in_${tag}.png`);
  const outFile = path.join(os.tmpdir(), `photoai_bg_out_${tag}.png`);
  try {
    fs.writeFileSync(inFile, Buffer.from(cleanB64, 'base64'));
    await new Promise((resolve, reject) => {
      execFile(
        pyExe,
        [scriptPath, '--fooocus-dir', fooocusDir, '--input', inFile, '--output', outFile],
        { cwd: fooocusDir, maxBuffer: 8 * 1024 * 1024, timeout: 60_000, windowsHide: true },
        (err, _out, serr) => {
          if (err) reject(new Error((serr || err.message || 'Arka plan kaldırma başarısız').slice(-300)));
          else resolve();
        },
      );
    });
    return fs.readFileSync(outFile).toString('base64');
  } finally {
    try { fs.unlinkSync(inFile); } catch {}
    try { fs.unlinkSync(outFile); } catch {}
  }
}

// ---------- FaceFusion: yüz bulma ve yüz değiştirme (engines/facefusion, kendi Python ortamı) ----------
const FF_DIR = path.join(ROOT, 'engines', 'facefusion');
const FF_PY = path.join(FF_DIR, 'venv', 'Scripts', 'python.exe');
const FF_BRIDGE = path.join(ROOT, 'server', 'facefusion_bridge.py');
const ffInstalled = () => fs.existsSync(FF_PY) && fs.existsSync(path.join(FF_DIR, 'facefusion.py'));
let ffBusy = false;

function runFaceFusion(args, timeoutMs) {
  return new Promise((resolve, reject) => {
    execFile(FF_PY, [FF_BRIDGE, ...args], { cwd: FF_DIR, maxBuffer: 16 * 1024 * 1024, timeout: timeoutMs, windowsHide: true },
      (err, _out, serr) => {
        if (!err) return resolve();
        const m = String(serr || '').match(/PAI_ERROR: (.*)/);
        reject(new Error(m ? m[1].trim() : (String(serr || err.message).split('\n').filter((l) => l.trim() && !/downloading/i.test(l)).slice(-2).join(' ') || 'FaceFusion başarısız').slice(0, 400)));
      });
  });
}

app.get('/api/faces/status', (_req, res) => res.json({ installed: ffInstalled(), busy: ffBusy }));

app.post('/api/faces/detect', async (req, res) => {
  if (!ffInstalled()) return res.status(400).json({ error: 'FaceFusion kurulu değil (engines\\facefusion). Kurulum dosyasını çalıştırın.' });
  const tag = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const inFile = path.join(os.tmpdir(), `photoai_ff_in_${tag}.png`);
  const outFile = path.join(os.tmpdir(), `photoai_ff_faces_${tag}.json`);
  try {
    fs.writeFileSync(inFile, Buffer.from(String(req.body?.image || '').replace(/^data:image\/[^;]+;base64,/, ''), 'base64'));
    await runFaceFusion(['detect', '--input', inFile, '--out', outFile, '--score', String(Number(req.body?.score) || 0.5)], 5 * 60_000);
    res.json({ faces: JSON.parse(fs.readFileSync(outFile, 'utf-8')) });
  } catch (e) {
    res.status(400).json({ error: e.message });
  } finally {
    for (const f of [inFile, outFile]) try { fs.unlinkSync(f); } catch {}
  }
});

app.post('/api/faces/swap', async (req, res) => {
  if (!ffInstalled()) return res.status(400).json({ error: 'FaceFusion kurulu değil (engines\\facefusion).' });
  if (ffBusy) return res.status(409).json({ error: 'Başka bir yüz değiştirme sürüyor, lütfen bekleyin.' });
  const { image, source, box, others = [], enhance = true, model = 'hyperswap_1a_256', pixelBoost = '1024x1024',
    weight = 0.5, maskTypes = ['box', 'occlusion'], maskBlur = 0.3, enhancer = 'gfpgan_1.4', enhanceBlend = 80,
    maskPadding = 0, occluder = 'xseg_1', regions = [] } = req.body || {};
  const REGIONS = ['skin', 'left-eyebrow', 'right-eyebrow', 'left-eye', 'right-eye', 'glasses', 'nose', 'mouth', 'upper-lip', 'lower-lip'];
  if (!image || !source || !Array.isArray(box) || box.length !== 4) return res.status(400).json({ error: 'Görsel, kaynak yüz ve yüz kutusu gerekli.' });
  const tag = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const tmp = (n) => path.join(os.tmpdir(), `photoai_ff_${n}_${tag}.png`);
  const [inFile, srcFile, outFile] = [tmp('in'), tmp('src'), tmp('out')];
  const strip = (b) => Buffer.from(String(b).replace(/^data:image\/[^;]+;base64,/, ''), 'base64');
  ffBusy = true;
  const t0 = Date.now();
  try {
    fs.writeFileSync(inFile, strip(image));
    fs.writeFileSync(srcFile, strip(source));
    const safeModel = /^[a-z0-9_.]+$/i.test(String(model)) ? String(model) : 'hyperswap_1a_256';
    await runFaceFusion(['swap', '--input', inFile, '--source', srcFile, '--box', box.map((v) => Math.round(Number(v) || 0)).join(','),
      '--out', outFile, '--model', safeModel, '--enhance', enhance ? '1' : '0',
      '--pixel-boost', /^\d{3,4}x\d{3,4}$/.test(String(pixelBoost)) ? String(pixelBoost) : '1024x1024',
      '--weight', String(Math.max(0, Math.min(1, Number(weight) || 0))),
      '--mask-types', (Array.isArray(maskTypes) ? maskTypes : []).filter((t) => ['box', 'occlusion', 'region'].includes(t)).join(',') || 'box',
      '--mask-blur', String(Math.max(0, Math.min(1, Number(maskBlur) || 0))),
      '--enhancer', /^[a-z0-9_.+]+$/i.test(String(enhancer)) ? String(enhancer) : 'gfpgan_1.4',
      '--mask-padding', String(Math.max(0, Math.min(100, Math.round(Number(maskPadding) || 0)))),
      '--occluder', ['xseg_1', 'xseg_2', 'xseg_3', 'many'].includes(occluder) ? occluder : 'xseg_1',
      '--regions', (Array.isArray(regions) ? regions : []).filter((r) => REGIONS.includes(r)).join(','),
      '--enhance-blend', String(Math.max(0, Math.min(100, Math.round(Number(enhanceBlend) || 0)))),
      '--others', (Array.isArray(others) ? others : []).filter((b) => Array.isArray(b) && b.length === 4)
        .map((b) => b.map((v) => Math.round(Number(v) || 0)).join(',')).join(';')], 10 * 60_000);
    res.json({ patch: fs.readFileSync(outFile).toString('base64'), ms: Date.now() - t0 });
  } catch (e) {
    res.status(400).json({ error: e.message });
  } finally {
    ffBusy = false;
    for (const f of [inFile, srcFile, outFile, outFile + '.json']) try { fs.unlinkSync(f); } catch {}
  }
});

// ---------- Katmanlı üretim (FLUX): CPU'da özne maskesi → GPU'da temiz arka plan → CPU'da katmanlar ----------
function runLayeringCpu(fooocusPath, args) {
  const fBase = fooocusPath || path.join(ROOT, 'engines', 'fooocus');
  const pyExe = path.join(fBase, 'python_embeded', 'python.exe');
  const fooocusDir = path.join(fBase, 'Fooocus');
  const scriptPath = path.join(ROOT, 'server', 'layering.py');
  if (!fs.existsSync(pyExe)) throw new Error('Katmanlara ayırma için Fooocus Python ortamı bulunamadı.');
  return new Promise((resolve, reject) => {
    execFile(pyExe, [scriptPath, ...args, '--fooocus-dir', fooocusDir],
      { cwd: fooocusDir, maxBuffer: 8 * 1024 * 1024, timeout: 180_000, windowsHide: true },
      (err, stdout, serr) => {
        if (err) return reject(new Error((serr || err.message || 'Katmanlara ayırma başarısız').slice(-300)));
        const line = String(stdout).trim().split(/\r?\n/).pop() || '{}';
        try { resolve(JSON.parse(line)); } catch { resolve({}); }
      });
  });
}

async function buildFluxLayerSet(fooocusPath, imageB64, body) {
  const wd = path.join(os.tmpdir(), `photoai_layers_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`);
  fs.mkdirSync(wd, { recursive: true });
  try {
    const inFile = path.join(wd, 'in.png');
    fs.writeFileSync(inFile, Buffer.from(String(imageB64).replace(/^data:image\/[^;]+;base64,/, ''), 'base64'));
    const prep = await runLayeringCpu(fooocusPath, ['prep', '--input', inFile, '--workdir', wd]);
    if (!prep.subjects) return null;
    const plate = await runFluxOp({
      ...body,
      op: 'cleanPlate',
      image: fs.readFileSync(path.join(wd, 'prefill.png')).toString('base64'),
      mask: fs.readFileSync(path.join(wd, 'pmask.png')).toString('base64'),
      imageNumber: 1,
    });
    const plateFile = path.join(wd, 'plate.png');
    fs.writeFileSync(plateFile, Buffer.from(plate.images[0].data, 'base64'));
    const comp = await runLayeringCpu(fooocusPath, ['compose', '--workdir', wd, '--plate', plateFile]);
    const read = (f) => fs.readFileSync(path.join(wd, f)).toString('base64');
    const set = [{ role: 'background', mime: 'image/png', data: read(comp.background) }];
    if (comp.shadow) set.push({ role: 'shadow', mime: 'image/png', data: read(comp.shadow) });
    for (const f of comp.subjects || []) set.push({ role: 'subject', mime: 'image/png', data: read(f) });
    return set;
  } finally {
    try { fs.rmSync(wd, { recursive: true, force: true }); } catch {}
  }
}

// ---------- Ortak Yapay Zekâ Uç Noktası ----------
app.post('/api/ai', async (req, res) => {
  const body = req.body || {};
  const cfg = getPublicConfig();
  const engine = body.engine || cfg.engine || 'local';

  if (engine === 'local') {
    const op = body.op || 'generate';
    const useFlux = isFluxId(body.checkpoint) && ['generate', 'edit', 'regenObject'].includes(op);
    const useCpuRemoveBg = op === 'removeBg' && (isFluxId(body.checkpoint) || activeLocalBackend === 'flux');
    const isFluxDev = body.checkpoint === FLUX_DEV_MODEL_ID;
    const t0 = Date.now();
    const rec = {
      id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      time: new Date().toISOString(),
      op,
      model: useCpuRemoveBg
        ? 'IS-Net (CPU · Arka Plan)'
        : (useFlux ? (isFluxDev ? 'FLUX.1-dev (GGUF Q4_K_M)' : 'FLUX.1-schnell (GGUF Q4)') : (body.checkpoint || 'Fooocus GPU')),
      source: 'local',
      prompt: String(body.prompt || '').slice(0, 200),
      ok: false,
      inputTokens: 0,
      outputTokens: 0,
      thoughtTokens: 0,
      totalTokens: 0,
      images: 0,
      cost: 0,
    };
    try {
      let out;
      if (useCpuRemoveBg) {
        if (!body.image) throw new Error('Arka planı kaldırılacak görsel yok.');
        const cutB64 = await runRemoveBgCpu(cfg.fooocusPath, body.image);
        out = {
          images: [{ mime: 'image/png', data: cutB64 }],
          cutouts: [],
          mask: null,
          text: 'Arka plan IS-Net ile kaldırıldı',
          model: 'IS-Net (CPU · Arka Plan)',
        };
      } else if (useFlux) {
        // 8 GB VRAM'de çakışmayı önlemek için SDXL motorunu anında boşaltıp FLUX motoruna geç
        const wasSdxl = activeLocalBackend !== 'flux';
        stopLocalEngine();
        activeLocalBackend = 'flux';
        if (wasSdxl) await new Promise((r) => setTimeout(r, 700));
        out = await runFluxOp(body);

        // FLUX için Saydam Obje (arka plansız RGBA PNG) ve Özne Katmanı Ayırma (autoLayer) desteği!
        if (op === 'generate' && Array.isArray(out.images) && out.images.length) {
          if (body.backgroundMode === 'transparent') {
            const cutImgs = [];
            for (const im of out.images) {
              try {
                const rgbaB64 = await runRemoveBgCpu(cfg.fooocusPath, im.data);
                cutImgs.push({ mime: 'image/png', data: rgbaB64 });
              } catch {
                cutImgs.push(im);
              }
            }
            out.images = cutImgs;
            out.cutouts = [];
          } else if (body.autoLayer) {
            // Katmanlı üretim: temiz arka plan (FLUX inpaint) + gölge + özne katmanları
            const cuts = [];
            const sets = [];
            for (const im of out.images) {
              let set = null;
              try {
                set = await buildFluxLayerSet(cfg.fooocusPath, im.data, body);
              } catch (e) {
                console.log('[Photo AI] FLUX katmanlı ayrıştırma atlandı:', e.message);
              }
              sets.push(set);
              if (set) { cuts.push(null); continue; }
              try {
                const rgbaB64 = await runRemoveBgCpu(cfg.fooocusPath, im.data);
                cuts.push({ mime: 'image/png', data: rgbaB64 });
              } catch {
                cuts.push(null);
              }
            }
            out.cutouts = cuts;
            out.layerSets = sets.some(Boolean) ? sets : [];
          }
        }
      } else {
        const wasFlux = activeLocalBackend === 'flux';
        stopFluxEngine();
        activeLocalBackend = 'sdxl';
        if (wasFlux) await new Promise((r) => setTimeout(r, 700));
        out = await runLocalOp(cfg.fooocusPath, body);
      }
      rec.ok = true;
      rec.model = out.model || rec.model;
      rec.images = (out.images || []).length;
      rec.ms = Date.now() - t0;
      appendUsage(rec);
      const suffix = body.backgroundMode === 'transparent' ? 'saydam' : '';
      const savedFiles = saveImagesToGallery(generationCacheDir(cfg.outputDir), op, out.images || [], suffix, rec.model);
      res.json({
        images: out.images || [],
        cutouts: out.cutouts || [],
        layerSets: out.layerSets || [],
        mask: out.mask || null,
        text: out.text || '',
        savedFiles,
        chroma: false,
        usage: { input: 0, output: 0, thought: 0, total: 0 },
        cost: 0,
        record: rec,
      });
    } catch (e) {
      rec.error = e.message;
      rec.ms = Date.now() - t0;
      appendUsage(rec);
      res.status(400).json({ error: e.message, record: rec });
    }
    return;
  }

  try {
    const out = await runImageOp({ ...body, source: 'web' });
    const suffix = body.backgroundMode === 'transparent' ? 'saydam' : '';
    const savedFiles = saveImagesToGallery(generationCacheDir(cfg.outputDir), body.op || 'generate', out.images || [], suffix, 'Gemini API');
    res.json({ ...out, savedFiles });
  } catch (e) {
    res.status(400).json({ error: e.message, record: e.record });
  }
});

// ---------- Kullanıcı Kayıtlı Hazır İstemler + LoRA Kombinasyonları ----------
const PRESETS_FILE = path.join(ROOT, 'server', 'data', 'presets.json');
function readPresets() {
  try {
    if (!fs.existsSync(PRESETS_FILE)) return [];
    const arr = JSON.parse(fs.readFileSync(PRESETS_FILE, 'utf8'));
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}
function writePresets(list) {
  fs.mkdirSync(path.dirname(PRESETS_FILE), { recursive: true });
  fs.writeFileSync(PRESETS_FILE, JSON.stringify(list, null, 2));
}

app.get('/api/presets', (_req, res) => {
  res.json({ presets: readPresets() });
});

app.post('/api/presets', (req, res) => {
  try {
    const b = req.body || {};
    const name = String(b.name || '').trim();
    if (!name) throw new Error('Hazır istem için bir ad girin.');
    const list = readPresets();
    const id = String(b.id || ('usr_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5)));
    const entry = {
      id,
      name,
      tag: String(b.tag || '').trim(),
      desc: String(b.desc || '').trim(),
      target: b.target === 'flux' ? 'flux' : 'sdxl',
      checkpoint: String(b.checkpoint || ''),
      performance: String(b.performance || ''),
      genAspect: String(b.genAspect || '1920*1080'),
      useCustomSize: !!b.useCustomSize,
      customWidth: Number(b.customWidth || 1920),
      customHeight: Number(b.customHeight || 1080),
      bgMode: b.bgMode === 'transparent' ? 'transparent' : 'white',
      autoLayer: b.autoLayer !== false,
      prompt: String(b.prompt || ''),
      negativePrompt: String(b.negativePrompt || ''),
      promptLang: b.promptLang === 'en' ? 'en' : 'tr',
      cfgScale: Number(b.cfgScale ?? 4.5),
      sharpness: Number(b.sharpness ?? 2.0),
      styles: Array.isArray(b.styles) ? b.styles : [],
      loras: Array.isArray(b.loras) ? b.loras : [],
      fluxLoras: Array.isArray(b.fluxLoras) ? b.fluxLoras : [],
      createdAt: b.createdAt || new Date().toISOString(),
    };
    const idx = list.findIndex((x) => x.id === id);
    if (idx >= 0) list[idx] = entry;
    else list.unshift(entry);
    writePresets(list);
    res.json({ ok: true, preset: entry, presets: list });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

app.delete('/api/presets/:id', (req, res) => {
  const id = String(req.params.id || '');
  const next = readPresets().filter((x) => x.id !== id);
  writePresets(next);
  res.json({ ok: true, presets: next });
});

// ---------- Yalnızca LoRA Profili Kayıtları (LoRA Stüdyosu için) ----------
const LORA_PRESETS_FILE = path.join(ROOT, 'server', 'data', 'lora_presets.json');
function readLoraPresets() {
  try {
    if (!fs.existsSync(LORA_PRESETS_FILE)) return [];
    const arr = JSON.parse(fs.readFileSync(LORA_PRESETS_FILE, 'utf8'));
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}
function writeLoraPresets(list) {
  fs.mkdirSync(path.dirname(LORA_PRESETS_FILE), { recursive: true });
  fs.writeFileSync(LORA_PRESETS_FILE, JSON.stringify(list, null, 2));
}

app.get('/api/lora-presets', (_req, res) => {
  res.json({ presets: readLoraPresets() });
});

app.post('/api/lora-presets', (req, res) => {
  try {
    const b = req.body || {};
    const name = String(b.name || '').trim();
    if (!name) throw new Error('LoRA profili için bir ad girin.');
    const list = readLoraPresets();
    const id = String(b.id || ('lp_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5)));
    const entry = {
      id,
      name,
      target: b.target === 'flux' ? 'flux' : 'sdxl',
      modelHint: String(b.modelHint || ''),
      loras: Array.isArray(b.loras) ? b.loras : [],
      createdAt: b.createdAt || new Date().toISOString(),
    };
    const idx = list.findIndex((x) => x.id === id);
    if (idx >= 0) list[idx] = entry;
    else list.unshift(entry);
    writeLoraPresets(list);
    res.json({ ok: true, preset: entry, presets: list });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

app.delete('/api/lora-presets/:id', (req, res) => {
  const id = String(req.params.id || '');
  const next = readLoraPresets().filter((x) => x.id !== id);
  writeLoraPresets(next);
  res.json({ ok: true, presets: next });
});

// ---------- Hızlı Türkçe ↔ İngilizce İstem Çevirisi ----------
async function translateText(text, from = 'tr', to = 'en') {
  const clean = String(text || '').trim();
  if (!clean || from === to) return { translated: clean, from, to };
  try {
    const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=${encodeURIComponent(from)}&tl=${encodeURIComponent(to)}&dt=t&q=${encodeURIComponent(clean)}`;
    const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const data = await r.json();
    const translated = Array.isArray(data?.[0])
      ? data[0].map((seg) => (Array.isArray(seg) ? seg[0] : '')).join('')
      : clean;
    return { translated: translated.trim() || clean, from, to };
  } catch (e) {
    return { translated: clean, from, to, fallback: true, error: e.message };
  }
}

app.post('/api/translate', async (req, res) => {
  const text = String(req.body?.text || '').trim();
  const from = String(req.body?.from || 'tr').slice(0, 5);
  const to = String(req.body?.to || 'en').slice(0, 5);
  res.json(await translateText(text, from, to));
});

// ---------- Görselden İstem + Tahmini Üretim Metadata Analizi (CPU — GPU oturumunu bozmaz) ----------
const describeFooocusDir = () => path.join(getPublicConfig().fooocusPath || path.join(ROOT, 'engines', 'fooocus'), 'Fooocus');
app.get('/api/describe-image/models', (_req, res) => res.json(describeModelsStatus(describeFooocusDir())));
app.post('/api/describe-image/models', (_req, res) => {
  const dir = describeFooocusDir();
  if (!fs.existsSync(dir)) { res.status(400).json({ error: 'Fooocus Python ortamı bulunamadı.' }); return; }
  startDescribeModels(dir);
  res.json(describeModelsStatus(dir));
});

// İsteğe bağlı gelişmiş betimleme modeli (küçük / büyük) — kullanıcı seçer, kurulumla gelmez
app.get('/api/vision', async (_req, res) => res.json(await visionStatus()));
app.post('/api/vision/install', async (req, res) => {
  try {
    installVision(String(req.body?.variant || ''));
    res.json(await visionStatus());
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});
app.post('/api/vision/cancel', async (_req, res) => { cancelVision(); res.json(await visionStatus()); });

app.post('/api/describe-image', async (req, res) => {
  const { image, mode = 'realistic', threshold = 0.35, vision } = req.body || {};
  if (!image || typeof image !== 'string') {
    res.status(400).json({ error: 'Analiz edilecek görsel verisi eksik.' });
    return;
  }
  const cfg = getPublicConfig();
  const fBase = cfg.fooocusPath || path.join(ROOT, 'engines', 'fooocus');
  const pyExe = path.join(fBase, 'python_embeded', 'python.exe');
  const fooocusDir = path.join(fBase, 'Fooocus');
  const scriptPath = path.join(ROOT, 'server', 'describe_image.py');
  if (!fs.existsSync(pyExe) || !fs.existsSync(fooocusDir)) {
    res.status(400).json({ error: 'Fooocus Python ortamı bulunamadı.' });
    return;
  }
  // Modeller yokken analiz görselle ilgisiz, genel bir istem üretir: sessizce devam etme
  if (!describeModelsStatus(fooocusDir).ready) {
    res.status(409).json({ error: 'Görsel analiz modelleri henüz inmedi.' });
    return;
  }

  let ext = '.png';
  let b64 = image;
  const m = image.match(/^data:image\/([a-zA-Z0-9+.-]+);base64,(.*)$/s);
  if (m) {
    const sub = m[1].toLowerCase();
    ext = sub.includes('jpeg') || sub.includes('jpg') ? '.jpg' : sub.includes('webp') ? '.webp' : '.png';
    b64 = m[2];
  }
  const tmpFile = path.join(os.tmpdir(), `photoai_desc_${Date.now()}_${Math.random().toString(36).slice(2, 6)}${ext}`);
  try {
    fs.writeFileSync(tmpFile, Buffer.from(b64, 'base64'));
    const vlm = mode === 'realistic' && vision !== 'off' ? await visionArgs(vision) : null;
    const stdout = await new Promise((resolve, reject) => {
      execFile(
        pyExe,
        [scriptPath, '--fooocus-dir', fooocusDir, '--image', tmpFile, '--mode', String(mode), '--threshold', String(threshold), ...(vlm || [])],
        { cwd: fooocusDir, maxBuffer: 16 * 1024 * 1024, timeout: vlm ? 900_000 : 120_000, windowsHide: true },
        (err, out, serr) => {
          if (err) reject(new Error((serr || err.message || 'Görsel analizi başarısız').slice(-400)));
          else resolve(out);
        },
      );
    });
    const marker = '__PHOTO_AI_DESCRIBE_JSON__';
    const idx = stdout.indexOf(marker);
    if (idx < 0) throw new Error('Analiz çıktısı okunamadı.');
    const parsed = JSON.parse(stdout.slice(idx + marker.length).trim());
    // Pozitif istem için otomatik Türkçe özet çevirisi de ekle
    const trRes = await translateText(parsed.positivePrompt || '', 'en', 'tr');
    parsed.positivePromptTr = trRes.translated || '';
    res.json(parsed);
  } catch (e) {
    res.status(400).json({ error: e.message });
  } finally {
    try { fs.unlinkSync(tmpFile); } catch {}
  }
});

// ---------- Gelişmiş Galeri Stüdyosu (Favoriler + Model Kategorileri + İçe Aktarılanlar) ----------
const IMG_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp']);
const FAVORITES_FILE = path.join(ROOT, 'server', 'data', 'gallery_favorites.json');

function readFavorites() {
  try {
    if (!fs.existsSync(FAVORITES_FILE)) return new Set();
    const arr = JSON.parse(fs.readFileSync(FAVORITES_FILE, 'utf8'));
    return new Set(Array.isArray(arr) ? arr.map(String) : []);
  } catch {
    return new Set();
  }
}
function writeFavorites(set) {
  fs.mkdirSync(path.dirname(FAVORITES_FILE), { recursive: true });
  fs.writeFileSync(FAVORITES_FILE, JSON.stringify([...set], null, 2));
}

function safeGalleryPath(rootDir, rel = '') {
  const root = path.resolve(rootDir);
  const norm = String(rel || '').replace(/\\/g, '/').replace(/^\/+/, '');
  const full = path.resolve(root, norm);
  if (full !== root && !full.startsWith(root + path.sep)) {
    throw new Error('Geçersiz klasör veya dosya yolu.');
  }
  return full;
}

function classifyGalleryModel(relPath, mtimeMs, usageRecords) {
  const low = relPath.toLowerCase().replace(/\\/g, '/');
  if (low.startsWith('imported/')) return 'İçe Aktarılan';
  if (low.startsWith('katmanlar/')) return 'Katman Görüntüleri';
  if (low.startsWith('saydam_objeler/') || low.includes('saydam') || low.includes('arkaplansiz') || low.includes('arka_plan') || low.includes('transparent')) return 'Saydam Objeler';
  if (low.includes('flux.1-dev') || low.includes('flux_dev') || low.includes('flux-dev')) return 'FLUX.1-dev';
  if (low.includes('flux.1-schnell') || low.includes('flux_20_test') || low.includes('flux_')) return 'FLUX.1-schnell';
  if (low.includes('ragnarok')) return 'Juggernaut Ragnarok';
  if (low.includes('juggernaut')) return 'Juggernaut XL';
  if (low.includes('dmd')) return 'SDXL DMD';
  if (low.includes('dream_art') || low.includes('dream art')) return 'Dream Art Fusion';
  if (low.includes('realistic_stock') || low.includes('realisticstock')) return 'Realistic Stock Photo';
  if (low.includes('gemini')) return 'Gemini API';
  let best = null;
  let bestDiff = 25_000;
  for (const r of usageRecords) {
    if (!r.ok || !r.model) continue;
    const rt = Date.parse(r.time);
    if (!Number.isFinite(rt)) continue;
    const diff = Math.abs(rt - mtimeMs);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = r.model;
    }
  }
  if (best) {
    const b = best.toLowerCase();
    if (b.includes('is-net')) return 'Saydam Objeler';
    if (b.includes('flux.1-dev') || b.includes('flux-dev')) return 'FLUX.1-dev';
    if (b.includes('flux')) return 'FLUX.1-schnell';
    if (b.includes('ragnarok')) return 'Juggernaut Ragnarok';
    if (b.includes('juggernaut')) return 'Juggernaut XL';
    if (b.includes('dmd')) return 'SDXL DMD';
    if (b.includes('dream art')) return 'Dream Art Fusion';
    if (b.includes('realisticstock')) return 'Realistic Stock Photo';
    if (b.includes('gemini')) return 'Gemini API';
    return best.replace(/\.safetensors$/i, '');
  }
  return '';
}

function scanGallery(rootDir) {
  fs.mkdirSync(rootDir, { recursive: true });
  const usageRecords = (getUsage()?.records || []).slice(0, 600);
  const favs = readFavorites();
  const items = [];
  const folderCounts = new Map();
  const folderList = [];

  function walk(absDir, relDir) {
    let entries;
    try { entries = fs.readdirSync(absDir, { withFileTypes: true }); } catch { return; }
    for (const ent of entries) {
      if (ent.name.startsWith('.')) continue;
      const abs = path.join(absDir, ent.name);
      const rel = relDir ? `${relDir}/${ent.name}` : ent.name;
      if (ent.isDirectory()) {
        folderList.push({ path: rel, name: ent.name, parent: relDir });
        if (!folderCounts.has(rel)) folderCounts.set(rel, 0);
        walk(abs, rel);
      } else if (ent.isFile()) {
        const ext = path.extname(ent.name).toLowerCase();
        if (!IMG_EXTS.has(ext)) continue;
        try {
          const st = fs.statSync(abs);
          const lowRel = rel.toLowerCase();
          const isImported = lowRel.startsWith('imported/');
          const isLayer = lowRel.startsWith('katmanlar/');
          const modelCategory = classifyGalleryModel(rel, st.mtimeMs, usageRecords);
          items.push({
            relPath: rel,
            name: ent.name,
            folder: relDir || '',
            modelCategory: modelCategory || (isLayer ? 'Katman Görüntüleri' : 'Görsel'),
            isImported,
            isLayer,
            favorite: favs.has(rel),
            sizeBytes: st.size,
            mtime: st.mtimeMs,
            url: `/api/gallery/file?path=${encodeURIComponent(rel)}&t=${Math.floor(st.mtimeMs)}`,
          });
          if (relDir) {
            const parts = relDir.split('/');
            let acc = '';
            for (const p of parts) {
              acc = acc ? `${acc}/${p}` : p;
              folderCounts.set(acc, (folderCounts.get(acc) || 0) + 1);
            }
          }
        } catch {}
      }
    }
  }
  walk(rootDir, '');
  items.sort((a, b) => b.mtime - a.mtime);

  const modelMap = new Map();
  let favoritesCount = 0;
  let layersCount = 0;
  let importedCount = 0;
  for (const it of items) {
    if (it.favorite) favoritesCount++;
    if (it.isImported) {
      importedCount++;
      continue;
    }
    if (it.isLayer) {
      layersCount++;
      continue;
    }
    if (it.modelCategory && it.modelCategory !== 'Görsel') {
      modelMap.set(it.modelCategory, (modelMap.get(it.modelCategory) || 0) + 1);
    }
  }
  const modelCategories = [...modelMap.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count);

  const folders = folderList
    .map((f) => ({ ...f, count: folderCounts.get(f.path) || 0 }))
    .sort((a, b) => a.path.localeCompare(b.path, 'tr'));

  return { rootDir, totalImages: items.length, favoritesCount, layersCount, importedCount, folders, modelCategories, items };
}

// ---------- İstatistik: Çıktı klasöründeki rapor PDF'leri ----------
const REPORT_CACHE = path.join(ROOT, 'server', 'data', 'report_cache');
const REPORT_SUMMARIES = path.join(ROOT, 'server', 'data', 'report_summaries.json');
const REPORT_SCRIPT = path.join(ROOT, 'server', 'report_pages.py');
const reportRenders = new Map();

function listReportPdfs(outputDir) {
  try {
    return fs.readdirSync(outputDir)
      .filter((f) => f.toLowerCase().endsWith('.pdf'))
      .map((f) => {
        const st = fs.statSync(path.join(outputDir, f));
        return { file: f, size: st.size, mtime: st.mtimeMs };
      })
      .sort((a, b) => b.mtime - a.mtime);
  } catch {
    return [];
  }
}

function reportCacheDir(r) {
  const slug = r.file.replace(/\.pdf$/i, '').replace(/[^\w.-]+/g, '_');
  return path.join(REPORT_CACHE, `${slug}-${Math.round(r.mtime)}`);
}

function runPy(exe, args) {
  return new Promise((resolve, reject) => {
    execFile(exe, args, { windowsHide: true, timeout: 180000 }, (err, stdout, stderr) => {
      if (err) reject(new Error(String(stderr || err.message).slice(-400)));
      else resolve(stdout);
    });
  });
}

// PDF sayfalarını PyMuPDF ile JPEG'e çevir (bir kez; PDF değişince yeniden)
async function ensureReportPages(outputDir, r) {
  const dir = reportCacheDir(r);
  const metaFile = path.join(dir, 'meta.json');
  if (fs.existsSync(metaFile)) return JSON.parse(fs.readFileSync(metaFile, 'utf8'));
  if (!reportRenders.has(dir)) {
    const job = (async () => {
      const candidates = [path.join(ROOT, 'flux_venv', 'Scripts', 'python.exe'), 'python', 'py'];
      let lastErr = null;
      for (const exe of candidates) {
        if (exe.includes(path.sep) && !fs.existsSync(exe)) continue;
        try {
          await runPy(exe, [REPORT_SCRIPT, path.join(outputDir, r.file), dir]);
          if (fs.existsSync(metaFile)) return JSON.parse(fs.readFileSync(metaFile, 'utf8'));
        } catch (e) {
          lastErr = e;
        }
      }
      throw new Error(`PDF sayfaları hazırlanamadı (PyMuPDF gerekli): ${lastErr?.message || ''}`);
    })();
    reportRenders.set(dir, job);
    job.finally(() => reportRenders.delete(dir)).catch(() => {});
  }
  return reportRenders.get(dir);
}

function findReport(outputDir, file) {
  return listReportPdfs(outputDir).find((r) => r.file === file) || null;
}

app.get('/api/reports', async (_req, res) => {
  try {
    const cfg = getPublicConfig();
    let summaries = {};
    try { summaries = JSON.parse(fs.readFileSync(REPORT_SUMMARIES, 'utf8')); } catch {}
    const out = [];
    for (const r of listReportPdfs(cfg.outputDir)) {
      let meta = null;
      let error = '';
      try { meta = await ensureReportPages(cfg.outputDir, r); } catch (e) { error = e.message; }
      out.push({ ...r, summary: summaries[r.file] || null, pages: meta?.pages || [], pageCount: meta?.pageCount || 0, error });
    }
    res.json({ dir: cfg.outputDir, reports: out });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

app.get('/api/reports/page', (req, res) => {
  const cfg = getPublicConfig();
  const r = findReport(cfg.outputDir, String(req.query.file || ''));
  const name = String(req.query.img || '');
  if (!r || !/^[pt]\d+\.jpg$/.test(name)) return res.status(404).end();
  const full = path.join(reportCacheDir(r), name);
  if (!fs.existsSync(full)) return res.status(404).end();
  res.set('Cache-Control', 'public, max-age=86400');
  res.sendFile(full);
});

app.get('/api/reports/pdf', (req, res) => {
  const cfg = getPublicConfig();
  const r = findReport(cfg.outputDir, String(req.query.file || ''));
  if (!r) return res.status(404).end();
  res.type('application/pdf');
  res.set('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(r.file)}`);
  res.sendFile(path.join(cfg.outputDir, r.file));
});

app.post('/api/reports/open', (req, res) => {
  const cfg = getPublicConfig();
  const r = findReport(cfg.outputDir, String(req.body?.file || ''));
  if (!r) return res.status(404).json({ error: 'Rapor bulunamadı.' });
  execFile('explorer.exe', [path.join(cfg.outputDir, r.file)], () => {});
  res.json({ ok: true });
});

app.get('/api/gallery', (_req, res) => {
  try {
    const cfg = getPublicConfig();
    res.json(scanGallery(cfg.outputDir));
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

app.get('/api/gallery/file', (req, res) => {
  try {
    const cfg = getPublicConfig();
    const full = safeGalleryPath(cfg.outputDir, String(req.query.path || ''));
    if (!fs.existsSync(full) || !fs.statSync(full).isFile()) {
      res.status(404).end();
      return;
    }
    res.setHeader('Cache-Control', 'private, max-age=60');
    res.sendFile(full);
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

app.post('/api/gallery/folder', (req, res) => {
  try {
    const cfg = getPublicConfig();
    const parent = String(req.body?.parent || '').trim();
    const rawName = String(req.body?.name || '').trim().replace(/[<>:"/\\|?*]+/g, '_');
    if (!rawName) throw new Error('Klasör adı girin.');
    const rel = parent ? `${parent}/${rawName}` : rawName;
    const full = safeGalleryPath(cfg.outputDir, rel);
    fs.mkdirSync(full, { recursive: true });
    res.json({ ok: true, gallery: scanGallery(cfg.outputDir) });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

app.post('/api/gallery/folder/rename', (req, res) => {
  try {
    const cfg = getPublicConfig();
    const folderPath = String(req.body?.folderPath || '').trim();
    const newName = String(req.body?.newName || '').trim().replace(/[<>:"/\\|?*]+/g, '_');
    if (!folderPath || !newName) throw new Error('Geçersiz klasör adı.');
    const src = safeGalleryPath(cfg.outputDir, folderPath);
    if (!fs.existsSync(src) || !fs.statSync(src).isDirectory()) throw new Error('Klasör bulunamadı.');
    const dst = path.join(path.dirname(src), newName);
    safeGalleryPath(cfg.outputDir, path.relative(cfg.outputDir, dst));
    if (src !== dst) fs.renameSync(src, dst);
    res.json({ ok: true, gallery: scanGallery(cfg.outputDir) });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

app.delete('/api/gallery/folder', (req, res) => {
  try {
    const cfg = getPublicConfig();
    const folderPath = String(req.body?.folderPath || req.query.path || '').trim();
    if (!folderPath) throw new Error('Silinecek klasör seçilmedi.');
    const target = safeGalleryPath(cfg.outputDir, folderPath);
    if (target === path.resolve(cfg.outputDir)) throw new Error('Ana PhotoAI klasörü silinemez.');
    if (fs.existsSync(target)) fs.rmSync(target, { recursive: true, force: true });
    res.json({ ok: true, gallery: scanGallery(cfg.outputDir) });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

app.post('/api/gallery/rename', (req, res) => {
  try {
    const cfg = getPublicConfig();
    const relPath = String(req.body?.relPath || '').trim();
    let newName = String(req.body?.newName || '').trim().replace(/[<>:"/\\|?*]+/g, '_');
    if (!relPath || !newName) throw new Error('Yeni dosya adı girin.');
    const src = safeGalleryPath(cfg.outputDir, relPath);
    if (!fs.existsSync(src) || !fs.statSync(src).isFile()) throw new Error('Görsel bulunamadı.');
    const oldExt = path.extname(src);
    if (!path.extname(newName)) newName += oldExt;
    const dst = path.join(path.dirname(src), newName);
    safeGalleryPath(cfg.outputDir, path.relative(cfg.outputDir, dst));
    if (src !== dst) {
      if (fs.existsSync(dst)) throw new Error('Aynı isimde başka bir görsel zaten var.');
      fs.renameSync(src, dst);
    }
    const newRel = path.relative(cfg.outputDir, dst).replace(/\\/g, '/');
    res.json({ ok: true, newRelPath: newRel, gallery: scanGallery(cfg.outputDir) });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

app.post('/api/gallery/move', (req, res) => {
  try {
    const cfg = getPublicConfig();
    const relPaths = Array.isArray(req.body?.relPaths) ? req.body.relPaths : [];
    const targetFolder = String(req.body?.targetFolder || '').trim();
    const dstDir = safeGalleryPath(cfg.outputDir, targetFolder);
    fs.mkdirSync(dstDir, { recursive: true });
    let moved = 0;
    for (const rp of relPaths) {
      const src = safeGalleryPath(cfg.outputDir, rp);
      if (!fs.existsSync(src) || !fs.statSync(src).isFile()) continue;
      let dst = path.join(dstDir, path.basename(src));
      if (src === dst) continue;
      if (fs.existsSync(dst)) {
        const ext = path.extname(dst);
        const base = path.basename(dst, ext);
        dst = path.join(dstDir, `${base}_${Date.now().toString(36).slice(-3)}${ext}`);
      }
      fs.renameSync(src, dst);
      moved++;
    }
    res.json({ ok: true, moved, gallery: scanGallery(cfg.outputDir) });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

app.post('/api/gallery/delete', (req, res) => {
  try {
    const cfg = getPublicConfig();
    const relPaths = Array.isArray(req.body?.relPaths) ? req.body.relPaths : [];
    const favs = readFavorites();
    let deleted = 0;
    for (const rp of relPaths) {
      const full = safeGalleryPath(cfg.outputDir, rp);
      if (fs.existsSync(full) && fs.statSync(full).isFile()) {
        fs.unlinkSync(full);
        favs.delete(rp);
        deleted++;
      }
    }
    writeFavorites(favs);
    res.json({ ok: true, deleted, gallery: scanGallery(cfg.outputDir) });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

app.post('/api/gallery/favorite', (req, res) => {
  try {
    const cfg = getPublicConfig();
    const relPath = String(req.body?.relPath || '').trim();
    if (!relPath) throw new Error('Görsel yolu eksik.');
    const favs = readFavorites();
    let isFav = false;
    if (favs.has(relPath)) favs.delete(relPath);
    else { favs.add(relPath); isFav = true; }
    writeFavorites(favs);
    res.json({ ok: true, favorite: isFav, gallery: scanGallery(cfg.outputDir) });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

app.post('/api/gallery/import', (req, res) => {
  try {
    const cfg = getPublicConfig();
    const rawName = String(req.body?.name || 'gorsel.png').trim().replace(/[<>:"/\\|?*]+/g, '_');
    const data = String(req.body?.data || '');
    if (!data) throw new Error('Görsel verisi yok.');
    let ext = path.extname(rawName).toLowerCase();
    let b64 = data;
    const m = data.match(/^data:image\/([a-zA-Z0-9+.-]+);base64,(.*)$/s);
    if (m) {
      b64 = m[2];
      if (!IMG_EXTS.has(ext)) {
        const sub = m[1].toLowerCase();
        ext = sub.includes('jpeg') || sub.includes('jpg') ? '.jpg' : sub.includes('webp') ? '.webp' : '.png';
      }
    }
    if (!IMG_EXTS.has(ext)) ext = '.png';
    const base = path.basename(rawName, path.extname(rawName)).slice(0, 48) || 'ice_aktarilan';
    const dir = safeGalleryPath(cfg.outputDir, 'imported');
    fs.mkdirSync(dir, { recursive: true });
    let dst = path.join(dir, `${base}${ext}`);
    if (fs.existsSync(dst)) dst = path.join(dir, `${base}_${Date.now().toString(36).slice(-4)}${ext}`);
    fs.writeFileSync(dst, Buffer.from(b64, 'base64'));
    res.json({ ok: true, gallery: scanGallery(cfg.outputDir) });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

app.post('/api/gallery/organize-by-model', (_req, res) => {
  try {
    const cfg = getPublicConfig();
    const gal = scanGallery(cfg.outputDir);
    let moved = 0;
    for (const it of gal.items) {
      if (it.folder !== 'output' && it.folder !== '') continue;
      if (it.isImported || it.isLayer) continue;
      const slug = modelFolderSlug(it.modelCategory);
      const dstDir = safeGalleryPath(cfg.outputDir, slug);
      fs.mkdirSync(dstDir, { recursive: true });
      const src = safeGalleryPath(cfg.outputDir, it.relPath);
      let dst = path.join(dstDir, it.name);
      if (fs.existsSync(dst)) {
        const ext = path.extname(it.name);
        dst = path.join(dstDir, `${path.basename(it.name, ext)}_${Date.now().toString(36).slice(-3)}${ext}`);
      }
      fs.renameSync(src, dst);
      moved++;
    }
    res.json({ ok: true, moved, gallery: scanGallery(cfg.outputDir) });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// Derlenmiş arayüzü sun
const dist = path.join(ROOT, 'web', 'dist');
if (fs.existsSync(dist)) {
  app.use(express.static(dist));
  app.get(/^(?!\/api).*/, (_req, res) => res.sendFile(path.join(dist, 'index.html')));
}

const PORT = Number(process.env.PORT || 8787);
const server = app.listen(PORT, '127.0.0.1', () => {
  console.log(`Photo AI sunucusu: http://127.0.0.1:${PORT}`);
  const cfg = getPublicConfig();
  fs.mkdirSync(cfg.outputDir, { recursive: true });
  if (cfg.engine === 'local') {
    startLocalEngine(cfg.fooocusPath).catch((e) => console.log('[Fooocus] Otomatik başlatma atlandı:', e.message));
  }
});
// 2K / 4K / 8K ve çoklu üretimlerde uzun süren yerel GPU isteklerinin 5. dakikada kesilmesini engelle
server.requestTimeout = 0;
server.headersTimeout = 0;
server.keepAliveTimeout = 120_000;
