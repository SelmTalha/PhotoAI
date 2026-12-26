// "Görselden İstem" analizinin iki model dosyası (BLIP + WD14). Kurulumda inmemişse ilk kullanımda arka planda iner.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './gemini.mjs';

const HF = 'https://huggingface.co/lllyasviel/misc/resolve/main/';
const FILES = [
  { file: 'model_base_caption_capfilt_large.pth', size: 896081425, sha256: '96ac8749bd0a568c274ebe302b3a3748ab9be614c737f3d8c529697139174086' },
  { file: 'wd-v1-4-moat-tagger-v2.onnx', size: 326197340, sha256: 'b8cef913be4c9e8d93f9f903e74271416502ce0b4b04df0ff1e2f00df488aa03' },
];
const TOTAL = FILES.reduce((s, f) => s + f.size, 0);

let job = null; // { done, promise }
let lastError = '';

// model_paths.py ile aynı kural: models/sdxl/clip_vision varsa o, yoksa Fooocus/models/clip_vision
function modelDir(fooocusDir) {
  const own = path.join(ROOT, 'models', 'sdxl', 'clip_vision');
  return fs.existsSync(own) ? own : path.join(fooocusDir, 'models', 'clip_vision');
}

const sizeOf = (p) => { try { return fs.statSync(p).size; } catch { return -1; } };
const missing = (dir) => FILES.filter((f) => sizeOf(path.join(dir, f.file)) !== f.size);

async function fetchFile(dir, f, onBytes) {
  const dst = path.join(dir, f.file);
  const part = `${dst}.${process.pid}.part`;
  const ctl = new AbortController();
  let timer;
  const alive = () => { clearTimeout(timer); timer = setTimeout(() => ctl.abort(), 60_000); }; // 60 sn veri gelmezse bırak
  try {
    alive();
    const r = await fetch(HF + f.file, { signal: ctl.signal });
    if (!r.ok || !r.body) throw new Error(`sunucu yanıtı ${r.status}`);
    const hash = crypto.createHash('sha256');
    const fh = await fs.promises.open(part, 'w');
    try {
      for await (const chunk of r.body) {
        alive();
        hash.update(chunk);
        await fh.writeFile(chunk);
        onBytes(chunk.length);
      }
    } finally {
      await fh.close();
    }
    if (hash.digest('hex') !== f.sha256) throw new Error('inen dosya bozuk (SHA256 uyuşmadı)');
    fs.renameSync(part, dst);
  } catch (e) {
    throw ctl.signal.aborted ? new Error('bağlantı kesildi') : e;
  } finally {
    clearTimeout(timer);
    try { fs.unlinkSync(part); } catch {}
  }
}

export function describeModelsStatus(fooocusDir) {
  const ready = missing(modelDir(fooocusDir)).length === 0;
  return { ready, downloading: !!job, percent: job ? Math.min(99, Math.floor((job.done / TOTAL) * 100)) : ready ? 100 : 0, error: ready ? '' : lastError };
}

export function startDescribeModels(fooocusDir) {
  if (job) return;
  const dir = modelDir(fooocusDir);
  const todo = missing(dir);
  if (!todo.length) return;
  lastError = '';
  const my = { done: TOTAL - todo.reduce((s, f) => s + f.size, 0) };
  job = my;
  (async () => {
    try {
      fs.mkdirSync(dir, { recursive: true });
      for (const f of todo) await fetchFile(dir, f, (n) => { my.done += n; });
    } catch (e) {
      lastError = `Görsel analiz modelleri indirilemedi: ${e.message}. İnternet bağlantınızı ve disk alanını kontrol edip yeniden deneyin.`;
    } finally {
      job = null;
    }
  })();
}
