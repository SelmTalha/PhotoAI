import type { Adjust, Layer, Pt, Doc } from './types';
import { DEFAULT_ADJUST } from './types';
import { localToWorld, worldToLocal } from './geometry';

export function makeCanvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}
export const ctx2d = (c: HTMLCanvasElement) => c.getContext('2d', { willReadFrequently: true })!;

export function cloneCanvas(src: HTMLCanvasElement): HTMLCanvasElement {
  const c = makeCanvas(src.width, src.height);
  ctx2d(c).drawImage(src, 0, 0);
  return c;
}

export function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => res(img);
    img.onerror = () => rej(new Error('Görsel yüklenemedi'));
    img.src = url;
  });
}

export async function fileToCanvas(file: Blob): Promise<HTMLCanvasElement> {
  const url = URL.createObjectURL(file);
  try {
    const img = await loadImage(url);
    const c = makeCanvas(img.naturalWidth, img.naturalHeight);
    ctx2d(c).drawImage(img, 0, 0);
    return c;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function base64ToCanvas(data: string, mime = 'image/png'): Promise<HTMLCanvasElement> {
  const img = await loadImage(`data:${mime};base64,${data}`);
  const c = makeCanvas(img.naturalWidth, img.naturalHeight);
  ctx2d(c).drawImage(img, 0, 0);
  return c;
}

export const canvasToBase64 = (c: HTMLCanvasElement) => c.toDataURL('image/png').split(',')[1];

export const isDefaultAdjust = (a: Adjust) => (Object.keys(DEFAULT_ADJUST) as (keyof Adjust)[]).every((k) => a[k] === DEFAULT_ADJUST[k]);

/** Ayarları piksellere uygular (yeni tuval döner). */
export function applyAdjust(src: HTMLCanvasElement, a: Adjust): HTMLCanvasElement {
  const out = cloneCanvas(src);
  const g = ctx2d(out);
  const img = g.getImageData(0, 0, out.width, out.height);
  const d = img.data;
  // Pozlama + parlaklık + kontrast için ortak LUT
  const exp = Math.pow(2, a.exposure);
  const C = a.contrast * 2.55;
  const f = (259 * (C + 255)) / (255 * (259 - C));
  const lut = new Float32Array(256);
  for (let i = 0; i < 256; i++) {
    let v = i * exp + a.brightness * 1.28;
    v = f * (v - 128) + 128;
    lut[i] = v;
  }
  const sat = 1 + a.saturation / 100;
  const tr = a.temperature * 0.35, tb = -a.temperature * 0.35;
  const tg = -a.tint * 0.3, tm = a.tint * 0.15;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] === 0) continue;
    let r = lut[d[i]], gg = lut[d[i + 1]], b = lut[d[i + 2]];
    if (sat !== 1) {
      const L = 0.2126 * r + 0.7152 * gg + 0.0722 * b;
      r = L + (r - L) * sat; gg = L + (gg - L) * sat; b = L + (b - L) * sat;
    }
    d[i] = r + tr + tm;
    d[i + 1] = gg + tg;
    d[i + 2] = b + tb + tm;
  }
  g.putImageData(img, 0, 0);
  return out;
}

// İşlenmiş katman önbelleği
const cache = new WeakMap<HTMLCanvasElement, { key: string; canvas: HTMLCanvasElement }>();
export function processed(l: Layer): HTMLCanvasElement {
  if (isDefaultAdjust(l.adj)) return l.src;
  const key = l.rev + JSON.stringify(l.adj);
  const hit = cache.get(l.src);
  if (hit && hit.key === key) return hit.canvas;
  const canvas = applyAdjust(l.src, l.adj);
  cache.set(l.src, { key, canvas });
  return canvas;
}

/** Katmanı verilen bağlamda (belge koordinatlarında) çizer. */
export function drawLayer(g: CanvasRenderingContext2D, l: Layer) {
  if (!l.visible || l.opacity <= 0) return;
  g.save();
  g.globalAlpha = l.opacity;
  g.globalCompositeOperation = l.blend;
  g.translate(l.x, l.y);
  g.rotate(l.rot);
  g.scale(l.sx * (l.flipX ? -1 : 1), l.sy * (l.flipY ? -1 : 1));
  g.drawImage(processed(l), -l.w / 2, -l.h / 2);
  g.restore();
}

export function flatten(doc: Doc, layers: Layer[], background?: string): HTMLCanvasElement {
  const c = makeCanvas(doc.w, doc.h);
  const g = ctx2d(c);
  if (background) { g.fillStyle = background; g.fillRect(0, 0, c.width, c.height); }
  layers.forEach((l) => drawLayer(g, l));
  return c;
}

/** Saydam kenarları kırpar. */
export function trimCanvas(c: HTMLCanvasElement): { canvas: HTMLCanvasElement; ox: number; oy: number } | null {
  const { width: w, height: h } = c;
  const d = ctx2d(c).getImageData(0, 0, w, h).data;
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (d[(y * w + x) * 4 + 3] > 8) {
        if (x < x0) x0 = x; if (x > x1) x1 = x;
        if (y < y0) y0 = y; if (y > y1) y1 = y;
      }
    }
  }
  if (x1 < 0) return null;
  const out = makeCanvas(x1 - x0 + 1, y1 - y0 + 1);
  ctx2d(out).drawImage(c, -x0, -y0);
  return { canvas: out, ox: x0, oy: y0 };
}

/** Saf yeşil arka planı saydamlaştırır (şeffaflık desteklemeyen modeller için). */
export function chromaKey(c: HTMLCanvasElement): HTMLCanvasElement {
  const out = cloneCanvas(c);
  const g = ctx2d(out);
  const img = g.getImageData(0, 0, out.width, out.height);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const r = d[i], gg = d[i + 1], b = d[i + 2];
    const greenness = gg - Math.max(r, b);
    if (greenness > 90) d[i + 3] = 0;
    else if (greenness > 40) {
      d[i + 3] = Math.round(d[i + 3] * (1 - (greenness - 40) / 50));
      d[i + 1] = Math.max(r, b); // yeşil taşmasını azalt
    }
  }
  g.putImageData(img, 0, 0);
  return out;
}

/** Bir çokgen (belge koordinatı) ile katmanın piksellerini kırpar. */
export function polygonOnLayer(l: Layer, poly: Pt[], mode: 'keep' | 'erase'): HTMLCanvasElement {
  const out = mode === 'erase' ? cloneCanvas(l.src) : makeCanvas(l.w, l.h);
  const g = ctx2d(out);
  g.save();
  g.beginPath();
  poly.forEach((p, i) => {
    const q = worldToLocal(l, p);
    if (i === 0) g.moveTo(q.x, q.y); else g.lineTo(q.x, q.y);
  });
  g.closePath();
  if (mode === 'keep') {
    g.clip();
    g.drawImage(l.src, 0, 0);
  } else {
    g.globalCompositeOperation = 'destination-out';
    g.fill();
  }
  g.restore();
  return out;
}

/**
 * Bir tuvali, kaynak katmanla aynı yere oturacak şekilde katman alanlarına çevirir.
 * Sonuç tuvali kaynak katmanın tam karesini kaplıyorsa aynı dönüşümü alır; trim ile sıkı kutu yapılır.
 */
export function placeOver(base: Layer, c: HTMLCanvasElement, trim: boolean): Partial<Layer> {
  const kx = base.w / c.width, ky = base.h / c.height;
  let canvas = c, ox = 0, oy = 0;
  if (trim) {
    const t = trimCanvas(c);
    if (t) { canvas = t.canvas; ox = t.ox; oy = t.oy; }
  }
  // Kırpılmış dikdörtgenin merkezi, kaynak katmanın yerel koordinatında
  const lc = { x: (ox + canvas.width / 2) * kx, y: (oy + canvas.height / 2) * ky };
  const center = localToWorld(base, lc.x, lc.y);
  return {
    src: canvas, w: canvas.width, h: canvas.height,
    x: center.x, y: center.y, sx: base.sx * kx, sy: base.sy * ky, rot: base.rot, flipX: base.flipX, flipY: base.flipY,
  };
}

export interface ExpandPad { top: number; right: number; bottom: number; left: number }
export interface ExpandPrep { canvas: HTMLCanvasElement; apiW: number; apiH: number; outW: number; outH: number; extraL: number; extraT: number }

const GEMINI_ASPECTS = ['1:1', '2:3', '3:2', '3:4', '4:3', '4:5', '5:4', '9:16', '16:9', '21:9'];
export function closestAspectRatio(w: number, h: number): number {
  const r = w / Math.max(1, h);
  let best = 1, d = Infinity;
  for (const a of GEMINI_ASPECTS) {
    const [x, y] = a.split(':').map(Number);
    const ratio = x / y;
    const dd = Math.abs(Math.log(r / ratio));
    if (dd < d) { d = dd; best = ratio; }
  }
  return best;
}

/** Katman genişletme (outpaint veya şeffaf kenar) için tuval hazırlar. */
export function prepareExpandCanvas(src: HTMLCanvasElement, pad: ExpandPad, mode: 'ai' | 'transparent'): ExpandPrep {
  const outW = Math.max(1, Math.round(src.width + pad.left + pad.right));
  const outH = Math.max(1, Math.round(src.height + pad.top + pad.bottom));
  if (mode === 'transparent') {
    const canvas = makeCanvas(outW, outH);
    ctx2d(canvas).drawImage(src, Math.round(pad.left), Math.round(pad.top));
    return { canvas, apiW: outW, apiH: outH, outW, outH, extraL: 0, extraT: 0 };
  }
  const targetRatio = closestAspectRatio(outW, outH);
  let apiW = outW, apiH = outH;
  if (outW / outH < targetRatio) apiW = Math.max(outW, Math.round(outH * targetRatio));
  else apiH = Math.max(outH, Math.round(outW / targetRatio));
  const extraL = Math.round((apiW - outW) / 2);
  const extraT = Math.round((apiH - outH) / 2);

  // API yükünü makul tutmak için gönderilen önizlemeyi en fazla 2048px'e ölçekle
  const scale = Math.min(1, 2048 / Math.max(apiW, apiH));
  const sendW = Math.max(1, Math.round(apiW * scale));
  const sendH = Math.max(1, Math.round(apiH * scale));
  const canvas = makeCanvas(sendW, sendH);
  const g = ctx2d(canvas);
  g.fillStyle = '#FF00FF';
  g.fillRect(0, 0, sendW, sendH);
  g.imageSmoothingQuality = 'high';
  g.drawImage(
    src,
    (extraL + pad.left) * scale,
    (extraT + pad.top) * scale,
    src.width * scale,
    src.height * scale,
  );
  return { canvas, apiW, apiH, outW, outH, extraL, extraT };
}

/** AI'dan dönen genişletilmiş görseli hedef çerçeveye kırpar ve istenirse orijinal pikselleri yumuşak geçişle korur. */
export function finalizeExpandedCanvas(
  aiCanvas: HTMLCanvasElement,
  origSrc: HTMLCanvasElement,
  pad: ExpandPad,
  prep: ExpandPrep,
  keepOriginal: boolean,
): HTMLCanvasElement {
  const sx = Math.round((prep.extraL / prep.apiW) * aiCanvas.width);
  const sy = Math.round((prep.extraT / prep.apiH) * aiCanvas.height);
  const sw = Math.max(1, Math.round((prep.outW / prep.apiW) * aiCanvas.width));
  const sh = Math.max(1, Math.round((prep.outH / prep.apiH) * aiCanvas.height));
  const out = makeCanvas(sw, sh);
  const g = ctx2d(out);
  g.imageSmoothingQuality = 'high';
  g.drawImage(aiCanvas, sx, sy, sw, sh, 0, 0, sw, sh);

  if (keepOriginal) {
    const ox = Math.round((pad.left / prep.outW) * sw);
    const oy = Math.round((pad.top / prep.outH) * sh);
    const ow = Math.max(1, Math.round((origSrc.width / prep.outW) * sw));
    const oh = Math.max(1, Math.round((origSrc.height / prep.outH) * sh));
    const patch = makeCanvas(ow, oh);
    const pg = ctx2d(patch);
    pg.imageSmoothingQuality = 'high';
    pg.drawImage(origSrc, 0, 0, ow, oh);

    // Yalnızca genişletilen kenarlarda yumuşak geçiş (feather) uygula
    const f = Math.max(4, Math.min(20, Math.round(Math.min(ow, oh) * 0.025)));
    const img = pg.getImageData(0, 0, ow, oh);
    const d = img.data;
    for (let y = 0; y < oh; y++) {
      const fyT = pad.top > 0 ? Math.min(1, y / f) : 1;
      const fyB = pad.bottom > 0 ? Math.min(1, (oh - 1 - y) / f) : 1;
      const fy = Math.min(fyT, fyB);
      for (let x = 0; x < ow; x++) {
        const fxL = pad.left > 0 ? Math.min(1, x / f) : 1;
        const fxR = pad.right > 0 ? Math.min(1, (ow - 1 - x) / f) : 1;
        const k = Math.min(fy, fxL, fxR);
        if (k < 1) {
          const i = (y * ow + x) * 4 + 3;
          d[i] = Math.round(d[i] * k);
        }
      }
    }
    pg.putImageData(img, 0, 0);
    g.drawImage(patch, ox, oy);
  }
  return out;
}

/** Genişletilmiş katmanı orijinal bölge piksel kayması olmadan tam aynı yere oturtur. */
export function placeExpanded(base: Layer, c: HTMLCanvasElement, pad: ExpandPad): Partial<Layer> {
  const outW = base.w + pad.left + pad.right;
  const outH = base.h + pad.top + pad.bottom;
  const lc = { x: base.w / 2 + (pad.right - pad.left) / 2, y: base.h / 2 + (pad.bottom - pad.top) / 2 };
  const center = localToWorld(base, lc.x, lc.y);
  return {
    src: c, w: c.width, h: c.height,
    x: center.x, y: center.y,
    sx: base.sx * (outW / c.width),
    sy: base.sy * (outH / c.height),
    rot: base.rot, flipX: base.flipX, flipY: base.flipY,
  };
}

/** Yüksek kaliteli piksel yeniden boyutlandırma. */
export function resizeCanvas(src: HTMLCanvasElement, w: number, h: number): HTMLCanvasElement {
  const out = makeCanvas(w, h);
  const g = ctx2d(out);
  g.imageSmoothingEnabled = true;
  g.imageSmoothingQuality = 'high';
  g.drawImage(src, 0, 0, out.width, out.height);
  return out;
}

/** Yerel Fooocus outpaint için kenar uzatmalı görsel + beyaz/siyah maske hazırlar. */
export function prepareLocalExpand(src: HTMLCanvasElement, pad: ExpandPad): { image: HTMLCanvasElement; mask: HTMLCanvasElement; outW: number; outH: number } {
  const outW = Math.max(1, Math.round(src.width + pad.left + pad.right));
  const outH = Math.max(1, Math.round(src.height + pad.top + pad.bottom));
  const image = makeCanvas(outW, outH);
  const ig = ctx2d(image);
  // Kenar piksellerini uzat (Fooocus outpaint edge-pad davranışı)
  ig.drawImage(src, 0, 0, src.width, src.height, 0, 0, outW, outH);
  if (pad.top > 0) ig.drawImage(src, 0, 0, src.width, 1, pad.left, 0, src.width, pad.top);
  if (pad.bottom > 0) ig.drawImage(src, 0, src.height - 1, src.width, 1, pad.left, pad.top + src.height, src.width, pad.bottom);
  if (pad.left > 0) ig.drawImage(src, 0, 0, 1, src.height, 0, pad.top, pad.left, src.height);
  if (pad.right > 0) ig.drawImage(src, src.width - 1, 0, 1, src.height, pad.left + src.width, pad.top, pad.right, src.height);
  ig.drawImage(src, pad.left, pad.top);

  const mask = makeCanvas(outW, outH);
  const mg = ctx2d(mask);
  mg.fillStyle = '#ffffff';
  mg.fillRect(0, 0, outW, outH);
  mg.fillStyle = '#000000';
  mg.fillRect(pad.left, pad.top, src.width, src.height);
  return { image, mask, outW, outH };
}

/** Kırmızı şeffaf maske tuvalini siyah/beyaz PNG base64'e çevirir (beyaz = boyalı alan). */
export function maskCanvasToBwBase64(maskCanvas: HTMLCanvasElement): string {
  const w = maskCanvas.width, h = maskCanvas.height;
  const out = makeCanvas(w, h);
  const g = ctx2d(out);
  const srcData = ctx2d(maskCanvas).getImageData(0, 0, w, h).data;
  const dst = g.createImageData(w, h);
  const d = dst.data;
  for (let i = 0; i < srcData.length; i += 4) {
    const v = srcData[i + 3] > 24 ? 255 : 0;
    d[i] = v; d[i + 1] = v; d[i + 2] = v; d[i + 3] = 255;
  }
  g.putImageData(dst, 0, 0);
  return canvasToBase64(out);
}

/** Sunucudan dönen gri tonlu maske PNG'sini düzenlenebilir kırmızı maske tuvaline çevirir. */
export async function bwMaskBase64ToRedCanvas(b64: string, targetW: number, targetH: number): Promise<HTMLCanvasElement> {
  const raw = await base64ToCanvas(b64, 'image/png');
  const resized = (raw.width === targetW && raw.height === targetH) ? raw : resizeCanvas(raw, targetW, targetH);
  const out = makeCanvas(targetW, targetH);
  const g = ctx2d(out);
  const src = ctx2d(resized).getImageData(0, 0, targetW, targetH).data;
  const dst = g.createImageData(targetW, targetH);
  const d = dst.data;
  for (let i = 0; i < src.length; i += 4) {
    const v = src[i];
    if (v > 24) {
      d[i] = 255; d[i + 1] = 68; d[i + 2] = 108; d[i + 3] = v;
    }
  }
  g.putImageData(dst, 0, 0);
  return out;
}

/** Maske tuvalini tersine çevirir (boyalı ↔ boş). */
export function invertMaskCanvas(maskCanvas: HTMLCanvasElement): HTMLCanvasElement {
  const w = maskCanvas.width, h = maskCanvas.height;
  const out = makeCanvas(w, h);
  const g = ctx2d(out);
  const src = ctx2d(maskCanvas).getImageData(0, 0, w, h).data;
  const dst = g.createImageData(w, h);
  const d = dst.data;
  for (let i = 0; i < src.length; i += 4) {
    const a = 255 - src[i + 3];
    if (a > 24) {
      d[i] = 255; d[i + 1] = 68; d[i + 2] = 108; d[i + 3] = a;
    }
  }
  g.putImageData(dst, 0, 0);
  return out;
}

/** Maskede boyalı piksel var mı kontrol eder. */
export function maskHasPixels(maskCanvas: HTMLCanvasElement): boolean {
  const d = ctx2d(maskCanvas).getImageData(0, 0, maskCanvas.width, maskCanvas.height).data;
  for (let i = 3; i < d.length; i += 16) {
    if (d[i] > 24) return true;
  }
  return false;
}

/** Maske tuvaline göre kaynaktaki pikselleri tutar veya siler. */
export function applyMaskCanvas(src: HTMLCanvasElement, maskCanvas: HTMLCanvasElement, mode: 'keep' | 'erase'): HTMLCanvasElement {
  const w = src.width, h = src.height;
  const out = cloneCanvas(src);
  const g = ctx2d(out);
  g.save();
  g.globalCompositeOperation = mode === 'keep' ? 'destination-in' : 'destination-out';
  g.drawImage(maskCanvas, 0, 0, w, h);
  g.restore();
  return out;
}

/** Kement çokgenini seçili katmanın yerel koordinatında düzenlenebilir kırmızı maske tuvaline çevirir. */
export function polygonToMaskCanvas(l: Layer, poly: Pt[]): HTMLCanvasElement {
  const out = makeCanvas(l.w, l.h);
  const g = ctx2d(out);
  g.save();
  g.beginPath();
  poly.forEach((p, i) => {
    const q = worldToLocal(l, p);
    if (i === 0) g.moveTo(q.x, q.y); else g.lineTo(q.x, q.y);
  });
  g.closePath();
  g.fillStyle = '#ff446c';
  g.fill();
  g.restore();
  return out;
}

/** Seçili katmanın opak piksellerini belge (tuval) koordinatında siyah/beyaz maske PNG base64'e çevirir. */
export function layerAlphaMaskOnDoc(doc: Doc, l: Layer): string {
  const tmp = makeCanvas(doc.w, doc.h);
  const g = ctx2d(tmp);
  g.save();
  g.translate(l.x, l.y);
  g.rotate(l.rot);
  g.scale(l.sx * (l.flipX ? -1 : 1), l.sy * (l.flipY ? -1 : 1));
  g.drawImage(l.src, -l.w / 2, -l.h / 2);
  g.restore();
  return maskCanvasToBwBase64(tmp);
}

/** Katman yerel koordinatındaki maske tuvalini belge (tuval) koordinatına taşıyıp siyah/beyaz PNG base64 döner. */
export function maskStateToDocBwBase64(doc: Doc, maskCanvas: HTMLCanvasElement, l: Layer | null): string {
  if (!l) return maskCanvasToBwBase64(maskCanvas);
  const tmp = makeCanvas(doc.w, doc.h);
  const g = ctx2d(tmp);
  g.save();
  g.translate(l.x, l.y);
  g.rotate(l.rot);
  g.scale(l.sx * (l.flipX ? -1 : 1), l.sy * (l.flipY ? -1 : 1));
  g.drawImage(maskCanvas, -l.w / 2, -l.h / 2, l.w, l.h);
  g.restore();
  return maskCanvasToBwBase64(tmp);
}

/** Seçili obje katmanının DIŞINDA kalan tüm tuval alanını kırmızı AI maske tuvali olarak üretir (Ters seçim). */
export function layerInvertedRedMaskOnDoc(doc: Doc, l: Layer): HTMLCanvasElement {
  const out = makeCanvas(doc.w, doc.h);
  const g = ctx2d(out);
  g.fillStyle = '#ff446c';
  g.fillRect(0, 0, doc.w, doc.h);
  g.save();
  g.globalCompositeOperation = 'destination-out';
  g.translate(l.x, l.y);
  g.rotate(l.rot);
  g.scale(l.sx * (l.flipX ? -1 : 1), l.sy * (l.flipY ? -1 : 1));
  g.drawImage(l.src, -l.w / 2, -l.h / 2);
  g.restore();
  return out;
}

/** Seçili obje katmanının DIŞINDA kalan tüm görünür pikselleri ayrı katman olarak çıkarır (obje bölgesi şeffaf kalır). */
export function extractOutsideLayerCanvas(doc: Doc, layers: Layer[], target: Layer, bgColor?: string): HTMLCanvasElement {
  const otherLayers = layers.filter((x) => x.id !== target.id && x.visible);
  const flat = flatten(doc, otherLayers.length ? otherLayers : layers, bgColor);
  const g = ctx2d(flat);
  g.save();
  g.globalCompositeOperation = 'destination-out';
  g.translate(target.x, target.y);
  g.rotate(target.rot);
  g.scale(target.sx * (target.flipX ? -1 : 1), target.sy * (target.flipY ? -1 : 1));
  g.drawImage(target.src, -target.w / 2, -target.h / 2);
  g.restore();
  return flat;
}

// ---------- Maskeli alanı ayrı katmana alma (ters seçim + renk/ışık/opaklık ayarı için) ----------

/** Maskeyi belge koordinatlarına taşır (katman maskesi ise katmanın konum/ölçek/dönüşüyle). */
export function maskToDocCanvas(doc: Doc, maskCanvas: HTMLCanvasElement, layer: Layer | null): HTMLCanvasElement {
  if (!layer) return maskCanvas;
  const out = makeCanvas(doc.w, doc.h);
  const g = ctx2d(out);
  g.translate(layer.x, layer.y);
  g.rotate(layer.rot);
  g.scale(layer.sx * (layer.flipX ? -1 : 1), layer.sy * (layer.flipY ? -1 : 1));
  g.drawImage(maskCanvas, -layer.w / 2, -layer.h / 2, layer.w, layer.h);
  return out;
}

/** Belge koordinatındaki maskeyi katmanın kendi piksellerinden siler (dönüşüm hesaba katılır). */
export function eraseDocMaskFromLayer(l: Layer, docMask: HTMLCanvasElement): HTMLCanvasElement {
  const out = cloneCanvas(l.src);
  const g = ctx2d(out);
  g.save();
  g.globalCompositeOperation = 'destination-out';
  g.translate(l.w / 2, l.h / 2);
  g.scale(1 / (l.sx * (l.flipX ? -1 : 1)), 1 / (l.sy * (l.flipY ? -1 : 1)));
  g.rotate(-l.rot);
  g.translate(-l.x, -l.y);
  g.drawImage(docMask, 0, 0);
  g.restore();
  return out;
}

/** Belge koordinatındaki bir görüntüyü (saydam alanlar hariç) katmanın kendi pikseline işler. */
export function paintDocIntoLayer(l: Layer, docImg: HTMLCanvasElement): HTMLCanvasElement {
  const out = cloneCanvas(l.src);
  const g = ctx2d(out);
  g.save();
  g.translate(l.w / 2, l.h / 2);
  g.scale(1 / (l.sx * (l.flipX ? -1 : 1)), 1 / (l.sy * (l.flipY ? -1 : 1)));
  g.rotate(-l.rot);
  g.translate(-l.x, -l.y);
  g.drawImage(docImg, 0, 0);
  g.restore();
  return out;
}

/** Siyah-beyaz maskeyi (beyaz = alan) yumuşak kenarlı alfaya çevirip görüntüyü o alanla sınırlar. */
export function clipToBwMask(img: HTMLCanvasElement, bw: HTMLCanvasElement, feather = 3): HTMLCanvasElement {
  const a = makeCanvas(img.width, img.height);
  const ga = ctx2d(a);
  ga.drawImage(bw, 0, 0, a.width, a.height);
  const d = ga.getImageData(0, 0, a.width, a.height);
  for (let i = 0; i < d.data.length; i += 4) { d.data[i + 3] = d.data[i]; d.data[i] = d.data[i + 1] = d.data[i + 2] = 0; }
  ga.putImageData(d, 0, 0);
  const out = makeCanvas(img.width, img.height);
  const g = ctx2d(out);
  g.filter = feather > 0 ? `blur(${feather}px)` : 'none';
  g.drawImage(a, 0, 0);
  g.filter = 'none';
  g.globalCompositeOperation = 'source-in';
  g.drawImage(img, 0, 0);
  return out;
}

/** Katmanın belge üzerinde maskeyle kesişen piksel var mı? */
export function layerTouchesDocMask(doc: Doc, l: Layer, docMask: HTMLCanvasElement): boolean {
  if (!l.visible || l.opacity <= 0) return false;
  const c = makeCanvas(doc.w, doc.h);
  const g = ctx2d(c);
  drawLayer(g, { ...l, opacity: 1, blend: 'source-over' });
  g.globalCompositeOperation = 'destination-in';
  g.drawImage(docMask, 0, 0);
  const d = g.getImageData(0, 0, c.width, c.height).data;
  for (let i = 3; i < d.length; i += 16) if (d[i] > 8) return true;
  return false;
}

/** Görünen katmanların birleşik görüntüsünden yalnızca maskeli alanı alır. */
export function compositeInsideDocMask(doc: Doc, layers: Layer[], docMask: HTMLCanvasElement): HTMLCanvasElement {
  const c = flatten(doc, layers);
  const g = ctx2d(c);
  g.globalCompositeOperation = 'destination-in';
  g.drawImage(docMask, 0, 0);
  return c;
}
