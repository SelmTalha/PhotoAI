// Gemini "Nano Banana" görsel modelleri için ortak istemci.
// Hem HTTP sunucusu (index.mjs) hem MCP sunucusu (mcp.mjs) bu modülü kullanır.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(__dirname, '..');
const ENV_PATH = path.join(ROOT, '.env');
const DATA_DIR = path.join(__dirname, 'data');
const USAGE_PATH = path.join(DATA_DIR, 'usage.json');

dotenv.config({ path: ENV_PATH, quiet: true });

function defaultFooocusDir() {
  // Yeni düzen: Photo AI\engines\fooocus (eski: Photo AI\Fooocus_win64)
  const engine = path.join(ROOT, 'engines', 'fooocus');
  if (fs.existsSync(engine)) return engine;
  const inside = path.join(ROOT, 'Fooocus_win64');
  if (fs.existsSync(inside)) return inside;
  return path.join(os.homedir(), 'Pictures', 'Fooocus_win64');
}

function defaultOutputDir() {
  return path.join(os.homedir(), 'Pictures', 'PhotoAI');
}

const API_BASE = 'https://generativelanguage.googleapis.com/v1beta';
const API_REVISION = '2026-05-20';

// Kaynak: aistudio.google.com/docs/models ve /docs/pricing (Aralık 2026).
// Fiyatlar USD / 1M token, Standart katman. Tahmini maliyet için kullanılır.
export const MODELS = {
  'gemini-nano-banana-3': { label: 'Nano Banana 3', input: 1.5, outText: 7.5, outImage: 30, segmentation: true, sizes: ['1K', '2K', '4K', '8K'] },
  'gemini-nano-banana-2.1': { label: 'Nano Banana 2.1', input: 1.5, outText: 7.5, outImage: 30, sizes: ['1K', '2K', '4K'] },
  'gemini-3.1-flash-image': { label: 'Nano Banana 2', input: 0.5, outText: 3, outImage: 60, sizes: ['1K', '2K', '4K'] },
  'gemini-3.1-flash-lite-image': { label: 'Nano Banana 2 Lite', input: 0.25, outText: 1.5, outImage: 30, sizes: ['1K'] },
  'gemini-3-pro-image': { label: 'Nano Banana Pro', input: 2, outText: 12, outImage: 120, sizes: ['1K', '2K', '4K'] },
  'gemini-2.5-flash-image': { label: 'Nano Banana (eski)', input: 0.3, outText: 2.5, outImage: 30, sizes: ['1K'] },
};
// Çıktı görseli başına token (dokümandaki katmanlar)
const IMAGE_TOKENS = { '0.5K': 560, '1K': 1120, '2K': 1680, '4K': 3780, '8K': 11340 };

const settings = {
  engine: process.env.PHOTO_AI_ENGINE || 'local', // 'local' | 'gemini'
  fooocusPath: process.env.FOOOCUS_PATH && fs.existsSync(process.env.FOOOCUS_PATH) ? process.env.FOOOCUS_PATH : defaultFooocusDir(),
  outputDir: process.env.PHOTO_AI_OUTPUT_DIR || defaultOutputDir(),
  apiKey: process.env.GEMINI_API_KEY || '',
  model: process.env.GEMINI_IMAGE_MODEL || 'gemini-nano-banana-3',
  apiMode: process.env.GEMINI_API_MODE || 'interactions', // 'interactions' | 'generateContent'
  imageSize: process.env.GEMINI_IMAGE_SIZE || '1K',
  budget: Number(process.env.GEMINI_BUDGET_USD || 5),
};

export function getPublicConfig() {
  return {
    engine: settings.engine,
    fooocusPath: settings.fooocusPath,
    outputDir: settings.outputDir,
    hasKey: !!settings.apiKey,
    keyHint: settings.apiKey ? '••••' + settings.apiKey.slice(-4) : '',
    model: settings.model,
    apiMode: settings.apiMode,
    imageSize: settings.imageSize,
    budget: settings.budget,
    models: Object.entries(MODELS).map(([id, m]) => ({ id, ...m })),
  };
}

export function updateSettings(patch, persist = false) {
  for (const k of ['engine', 'fooocusPath', 'outputDir', 'apiKey', 'model', 'apiMode', 'imageSize']) {
    if (typeof patch[k] === 'string' && patch[k].trim() !== '') settings[k] = patch[k].trim();
  }
  if (patch.clearKey) settings.apiKey = '';
  if (patch.budget !== undefined && !Number.isNaN(Number(patch.budget))) settings.budget = Number(patch.budget);
  if (persist) writeEnv();
  return getPublicConfig();
}

function writeEnv() {
  const lines = [
    '# Photo AI ayarları — bu dosya git\'e eklenmez.',
    `PHOTO_AI_ENGINE=${settings.engine}`,
    `FOOOCUS_PATH=${settings.fooocusPath}`,
    `PHOTO_AI_OUTPUT_DIR=${settings.outputDir}`,
    `GEMINI_API_KEY=${settings.apiKey}`,
    `GEMINI_IMAGE_MODEL=${settings.model}`,
    `GEMINI_API_MODE=${settings.apiMode}`,
    `GEMINI_IMAGE_SIZE=${settings.imageSize}`,
    `GEMINI_BUDGET_USD=${settings.budget}`,
  ];
  fs.writeFileSync(ENV_PATH, lines.join('\n') + '\n');
}

// ---------- Kullanım kaydı ----------
function readUsage() {
  try { return JSON.parse(fs.readFileSync(USAGE_PATH, 'utf8')); } catch { return []; }
}
export function appendUsage(rec) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const all = readUsage();
  all.push(rec);
  fs.writeFileSync(USAGE_PATH, JSON.stringify(all, null, 1));
}
export function getUsage() {
  const records = readUsage();
  const ok = records.filter((r) => r.ok);
  const sum = (k) => records.reduce((a, r) => a + (r[k] || 0), 0);
  const totals = {
    requests: records.length,
    success: ok.length,
    failed: records.length - ok.length,
    inputTokens: sum('inputTokens'),
    outputTokens: sum('outputTokens'),
    thoughtTokens: sum('thoughtTokens'),
    totalTokens: sum('totalTokens'),
    images: sum('images'),
    cost: sum('cost'),
    avgMs: ok.length ? Math.round(ok.reduce((a, r) => a + r.ms, 0) / ok.length) : 0,
  };
  return { records: records.slice().reverse(), totals, budget: settings.budget };
}
export function resetUsage() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(USAGE_PATH, '[]');
}

// ---------- Yardımcılar ----------
const ASPECTS = ['1:1', '2:3', '3:2', '3:4', '4:3', '4:5', '5:4', '9:16', '16:9', '21:9'];
export function closestAspect(w, h) {
  if (!w || !h) return '1:1';
  const r = w / h;
  let best = '1:1', d = Infinity;
  for (const a of ASPECTS) {
    const [x, y] = a.split(':').map(Number);
    const dd = Math.abs(Math.log(r / (x / y)));
    if (dd < d) { d = dd; best = a; }
  }
  return best;
}

// Yanıtta görselleri bul: yalnızca modelin çıktısını (girdi yankılarını değil) topla.
function collectImages(json) {
  const out = [];
  const texts = [];
  const walk = (node) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach(walk); return; }
    if (node.thought === true) return;
    const mime = node.mime_type || node.mimeType;
    if (typeof node.data === 'string' && typeof mime === 'string' && mime.startsWith('image/') && node.data.length > 100) {
      out.push({ mime, data: node.data });
      return;
    }
    if (typeof node.text === 'string' && (node.type === 'text' || !node.type)) texts.push(node.text);
    for (const [k, v] of Object.entries(node)) {
      if (k === 'input' || k === 'usage' || k === 'usageMetadata') continue;
      walk(v);
    }
  };
  if (Array.isArray(json.steps)) {
    json.steps.filter((s) => !s.type || /output/.test(s.type)).forEach(walk);
  } else if (Array.isArray(json.outputs)) {
    walk(json.outputs);
  } else if (Array.isArray(json.candidates)) {
    walk(json.candidates);
  } else {
    walk(json);
  }
  return { images: out, text: texts.join('\n').trim() };
}

function parseUsage(json) {
  const u = json.usage || json.usageMetadata || {};
  const n = (...v) => { for (const x of v) if (typeof x === 'number') return x; return 0; };
  const input = n(u.total_input_tokens, u.promptTokenCount, u.input_tokens);
  const output = n(u.total_output_tokens, u.candidatesTokenCount, u.output_tokens);
  const thought = n(u.total_thought_tokens, u.thoughtsTokenCount);
  const total = n(u.total_tokens, u.totalTokenCount) || input + output + thought;
  // Çıktıdaki görsel tokenları (varsa modaliteye göre döküm)
  let imageOut = null;
  const byMod = u.output_tokens_by_modality || u.candidatesTokensDetails;
  if (Array.isArray(byMod)) {
    imageOut = byMod
      .filter((m) => String(m.modality).toUpperCase() === 'IMAGE')
      .reduce((a, m) => a + n(m.tokens, m.tokenCount), 0);
  }
  return { input, output, thought, total, imageOut, raw: u };
}

function estimateCost(model, usage, imageCount, size) {
  const p = MODELS[model] || MODELS['gemini-nano-banana-3'];
  const perImg = IMAGE_TOKENS[size] || 1120;
  let imgTok = usage.imageOut ?? Math.min(usage.output, imageCount * perImg);
  if (!usage.output && imageCount) imgTok = imageCount * perImg; // token bilgisi yoksa
  const textTok = Math.max(0, usage.output - imgTok) + usage.thought;
  return (usage.input * p.input + imgTok * p.outImage + textTok * p.outText) / 1e6;
}

// ---------- Ana çağrı ----------
// op: 'generate' | 'edit' | 'segment' | 'removeBg' | 'decompose' | 'expand' | 'upscale'
export async function runImageOp({ op, prompt = '', image, mime = 'image/png', width, height, imageSize, source = 'web' }) {
  if (!settings.apiKey) throw new Error('API anahtarı yok. Ayarlar bölümünden Gemini API anahtarını girin.');
  const model = settings.model;
  const supportedSizes = MODELS[model]?.sizes || ['1K', '2K', '4K'];
  let size = imageSize && supportedSizes.includes(imageSize) ? imageSize : settings.imageSize;
  if (op === 'upscale' && !imageSize) {
    const idx = supportedSizes.indexOf(size);
    size = idx >= 0 && idx < supportedSizes.length - 1 ? supportedSizes[idx + 1] : supportedSizes[supportedSizes.length - 1];
  }
  const t0 = Date.now();
  const rec = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), time: new Date().toISOString(), op, model, source, prompt: prompt.slice(0, 200), ok: false };
  try {
    const supportsSeg = !!MODELS[model]?.segmentation;
    let instruction = prompt;
    let transparent = false;
    let chroma = false;
    if (op === 'segment') {
      if (supportsSeg) { transparent = true; instruction = `Segment and extract only this object, keep its exact pixels and position, everything else transparent: ${prompt}`; }
      else { chroma = true; instruction = `Keep only this object exactly as it appears, same position and size; replace everything else with a solid pure green (#00FF00) background: ${prompt}`; }
    } else if (op === 'removeBg') {
      if (supportsSeg) { transparent = true; instruction = 'Remove the background. Keep the main subject(s) exactly as they are, with a transparent background.'; }
      else { chroma = true; instruction = 'Keep the main subject exactly as it is, same position and size; replace the background with a solid pure green (#00FF00).'; }
    } else if (op === 'decompose') {
      if (!supportsSeg) throw new Error('Katmanlara ayırma yalnızca gemini-nano-banana-3 ile çalışır.');
      instruction = prompt || 'Decompose this image into separate layers: an inpainted background layer and one transparent layer per main object.';
    } else if (op === 'expand') {
      const extra = prompt.trim() ? ` Guidance for the expanded region: ${prompt.trim()}` : '';
      instruction = `Outpaint and seamlessly expand this image to completely fill the solid magenta (#FF00FF) border area surrounding the original image. Keep the original inner image content, subject, proportions, lighting, perspective, and details completely unchanged. Seamlessly continue the scene, background, textures, and lighting into the magenta region with no visible seams, borders, or magenta color remaining.${extra}`;
    } else if (op === 'upscale') {
      const extra = prompt.trim() ? ` Additional guidance: ${prompt.trim()}` : '';
      instruction = `Upscale and enhance this image to crisp high resolution (${size}). Sharpen fine details, textures, and edges naturally while reducing compression artifacts and noise. Strictly preserve the exact composition, framing, colors, faces, text, and geometry of the original image without adding or altering elements.${extra}`;
    } else if (op === 'edit') {
      instruction = prompt || 'Improve this image.';
    }
    if (!instruction) throw new Error('İstem (prompt) boş.');
    const aspect = image ? closestAspect(width, height) : (width && height ? closestAspect(width, height) : '1:1');

    let url, body, headers = { 'Content-Type': 'application/json', 'x-goog-api-key': settings.apiKey };
    if (settings.apiMode === 'generateContent') {
      url = `${API_BASE}/models/${model}:generateContent`;
      const parts = [{ text: instruction }];
      if (image) parts.push({ inline_data: { mime_type: mime, data: image } });
      const imageConfig = { aspectRatio: aspect, imageSize: size };
      if (transparent) imageConfig.background = 'TRANSPARENT';
      body = { contents: [{ role: 'user', parts }], generationConfig: { responseModalities: ['TEXT', 'IMAGE'], imageConfig } };
    } else {
      url = `${API_BASE}/interactions`;
      headers['Api-Revision'] = API_REVISION;
      const input = [{ type: 'text', text: instruction }];
      if (image) input.push({ type: 'image', mime_type: mime, data: image });
      const response_format = { type: 'image', mime_type: 'image/png', image_size: size, aspect_ratio: aspect };
      if (transparent) response_format.background = 'transparent';
      body = { model, input, response_format };
      if (op === 'decompose') body.generation_config = { thinking_level: 'high' };
    }

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 300_000);
    let res;
    try {
      res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal: ctrl.signal });
    } finally { clearTimeout(timer); }
    const txt = await res.text();
    let json; try { json = JSON.parse(txt); } catch { json = { raw: txt }; }
    if (!res.ok) {
      const msg = json?.error?.message || txt.slice(0, 300);
      throw new Error(`Gemini hatası (${res.status}): ${msg}`);
    }
    const usage = parseUsage(json);
    const { images, text } = collectImages(json);
    Object.assign(rec, {
      inputTokens: usage.input, outputTokens: usage.output, thoughtTokens: usage.thought, totalTokens: usage.total,
      images: images.length, cost: estimateCost(model, usage, images.length, size),
    });
    if (!images.length) throw new Error('Model görsel döndürmedi.' + (text ? ' Yanıt: ' + text.slice(0, 200) : ''));
    rec.ok = true;
    return { images, text, chroma, usage: { input: usage.input, output: usage.output, thought: usage.thought, total: usage.total }, cost: rec.cost, record: rec };
  } catch (e) {
    rec.error = e.name === 'AbortError' ? 'Zaman aşımı (300 sn)' : e.message;
    throw Object.assign(new Error(rec.error), { record: rec });
  } finally {
    rec.ms = Date.now() - t0;
    appendUsage(rec);
  }
}
