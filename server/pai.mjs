// Photo AI proje dosyası (.pai)
// Biçim: standart ZIP arşivi
//   project.json          → sürüm, çalışma alanı adı, tuval, katmanların sırası ve tüm özellikleri, son istem
//   layers/<katmanId>.png → her katmanın kendi pikselleri (saydamlık korunur)
//   preview.png           → (isteğe bağlı) birleşik küçük önizleme
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFile } from 'node:child_process';

export const PAI_VERSION = 1;

// ---------- Küçük ZIP yazıcı / okuyucu (deflate) ----------
function dosTime(d) {
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2);
  const date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  return { time, date };
}

export function writeZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  const { time, date } = dosTime(new Date());
  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf8');
    const raw = Buffer.isBuffer(e.data) ? e.data : Buffer.from(e.data);
    // PNG zaten sıkıştırılmış: saklama (store) daha hızlı; JSON için deflate
    const store = e.name.endsWith('.png');
    const body = store ? raw : zlib.deflateRawSync(raw, { level: 6 });
    const method = store ? 0 : 8;
    const crc = zlib.crc32(raw);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x0800, 6);
    lh.writeUInt16LE(method, 8); lh.writeUInt16LE(time, 10); lh.writeUInt16LE(date, 12);
    lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(body.length, 18); lh.writeUInt32LE(raw.length, 22);
    lh.writeUInt16LE(name.length, 26); lh.writeUInt16LE(0, 28);
    locals.push(lh, name, body);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0x0800, 8);
    ch.writeUInt16LE(method, 10); ch.writeUInt16LE(time, 12); ch.writeUInt16LE(date, 14);
    ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(body.length, 20); ch.writeUInt32LE(raw.length, 24);
    ch.writeUInt16LE(name.length, 28); ch.writeUInt32LE(offset, 42);
    centrals.push(ch, name);
    offset += 30 + name.length + body.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

export function readZip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('Geçerli bir .pai dosyası değil (arşiv sonu bulunamadı).');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out = new Map();
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('.pai dosyası bozuk (dizin kaydı).');
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const nlen = buf.readUInt16LE(p + 28);
    const xlen = buf.readUInt16LE(p + 30);
    const clen = buf.readUInt16LE(p + 32);
    const lho = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nlen).toString('utf8');
    const lnlen = buf.readUInt16LE(lho + 26);
    const lxlen = buf.readUInt16LE(lho + 28);
    const start = lho + 30 + lnlen + lxlen;
    const data = buf.subarray(start, start + csize);
    out.set(name, method === 8 ? zlib.inflateRawSync(data) : Buffer.from(data));
    p += 46 + nlen + xlen + clen;
  }
  return out;
}

// ---------- Proje kaydet / aç ----------
export function defaultProjectDir() {
  const dir = path.join(os.homedir(), 'Documents', 'Photo AI Projeleri');
  try { fs.mkdirSync(dir, { recursive: true }); } catch {}
  return dir;
}

export function saveProject(filePath, project, layerData, previewB64) {
  const entries = [{ name: 'project.json', data: Buffer.from(JSON.stringify({ ...project, format: 'photo-ai-project', version: PAI_VERSION }, null, 2), 'utf8') }];
  for (const l of project.layers || []) {
    const b64 = layerData[l.id];
    if (!b64) throw new Error(`"${l.name}" katmanının piksel verisi eksik.`);
    entries.push({ name: `layers/${l.id}.png`, data: Buffer.from(b64, 'base64') });
  }
  if (previewB64) entries.push({ name: 'preview.png', data: Buffer.from(previewB64, 'base64') });
  const zip = writeZip(entries);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  // Yarım yazılmış dosya kalmasın: önce geçici dosyaya yaz, sonra yerine taşı
  const tmp = `${filePath}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, zip);
  fs.renameSync(tmp, filePath);
  return { path: filePath, size: zip.length };
}

export function openProject(filePath) {
  const files = readZip(fs.readFileSync(filePath));
  const pj = files.get('project.json');
  if (!pj) throw new Error('Bu dosyada project.json yok; Photo AI projesi değil.');
  const project = JSON.parse(pj.toString('utf8'));
  const layers = {};
  for (const l of project.layers || []) {
    const f = files.get(`layers/${l.id}.png`);
    if (f) layers[l.id] = f.toString('base64');
  }
  return { project, layers };
}

// ---------- Son açılan projeler ----------
export function makeRecentStore(file) {
  const read = () => {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')).filter((r) => r && r.path); } catch { return []; }
  };
  return {
    list: () => read().filter((r) => fs.existsSync(r.path)).slice(0, 12),
    add: (p, name) => {
      const next = [{ path: p, name: name || path.basename(p, '.pai'), time: Date.now() }, ...read().filter((r) => r.path.toLowerCase() !== p.toLowerCase())].slice(0, 20);
      try { fs.writeFileSync(file, JSON.stringify(next, null, 2)); } catch {}
    },
  };
}

// ---------- Windows dosya pencereleri (Kaydet / Aç) ----------
const DIALOG_FILTERS = {
  pai: { filter: 'Photo AI Projesi (*.pai)|*.pai', ext: 'pai', title: 'Photo AI projesini kaydet' },
  // Farklı kaydet: proje veya düz görsel
  any: { filter: 'Photo AI Projesi (*.pai)|*.pai|PNG görseli (*.png)|*.png|JPEG görseli (*.jpg)|*.jpg;*.jpeg|WEBP görseli (*.webp)|*.webp', ext: 'pai', title: 'Farklı kaydet' },
  // Dışa aktar: yalnızca görsel
  image: { filter: 'PNG görseli (*.png)|*.png|JPEG görseli (*.jpg)|*.jpg;*.jpeg|WEBP görseli (*.webp)|*.webp', ext: 'png', title: 'Görseli dışa aktar' },
};

export function showFileDialog(mode, { defaultName = 'Proje', initialDir, kind: fkind = 'pai' } = {}) {
  const F = DIALOG_FILTERS[fkind] || DIALOG_FILTERS.pai;
  const dir = initialDir || defaultProjectDir();
  const safeName = String(defaultName).replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'Proje';
  const esc = (s) => String(s).replace(/'/g, "''");
  const kind = mode === 'save' ? 'SaveFileDialog' : 'OpenFileDialog';
  const script = [
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
    'Add-Type -AssemblyName System.Windows.Forms',
    `$d = New-Object System.Windows.Forms.${kind}`,
    `$d.Filter = '${esc(F.filter)}'`,
    `$d.DefaultExt = '${F.ext}'; $d.AddExtension = $true`,
    `$d.InitialDirectory = '${esc(dir)}'`,
    mode === 'save' ? `$d.FileName = '${esc(safeName)}'; $d.OverwritePrompt = $true; $d.Title = '${esc(F.title)}'` : "$d.Title = 'Photo AI projesi aç'",
    '$owner = New-Object System.Windows.Forms.Form -Property @{ TopMost = $true; ShowInTaskbar = $false; WindowState = "Minimized" }',
    '$owner.Show(); $owner.Hide()',
    "if ($d.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Out.Write($d.FileName) }",
    '$owner.Dispose()',
  ].join('; ');
  return new Promise((resolve, reject) => {
    execFile('powershell.exe', ['-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { windowsHide: true, timeout: 10 * 60 * 1000, maxBuffer: 1024 * 1024 },
      (err, stdout) => {
        if (err) return reject(new Error('Dosya penceresi açılamadı: ' + err.message));
        const p = String(stdout || '').trim();
        resolve(p || null);
      });
  });
}
