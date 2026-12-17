import type { Layer, Pt } from './types';

export const rotate = (p: Pt, a: number): Pt => ({ x: p.x * Math.cos(a) - p.y * Math.sin(a), y: p.x * Math.sin(a) + p.y * Math.cos(a) });

/** Katmanın yerel piksel koordinatından belge koordinatına */
export function localToWorld(l: Layer, lx: number, ly: number): Pt {
  const v = { x: (lx - l.w / 2) * l.sx * (l.flipX ? -1 : 1), y: (ly - l.h / 2) * l.sy * (l.flipY ? -1 : 1) };
  const r = rotate(v, l.rot);
  return { x: l.x + r.x, y: l.y + r.y };
}

/** Belge koordinatından katmanın yerel piksel koordinatına */
export function worldToLocal(l: Layer, p: Pt): Pt {
  const r = rotate({ x: p.x - l.x, y: p.y - l.y }, -l.rot);
  return { x: (r.x * (l.flipX ? -1 : 1)) / l.sx + l.w / 2, y: (r.y * (l.flipY ? -1 : 1)) / l.sy + l.h / 2 };
}

export function corners(l: Layer): Pt[] {
  return [localToWorld(l, 0, 0), localToWorld(l, l.w, 0), localToWorld(l, l.w, l.h), localToWorld(l, 0, l.h)];
}

export function insideLayer(l: Layer, p: Pt): boolean {
  const q = worldToLocal(l, p);
  return q.x >= 0 && q.y >= 0 && q.x < l.w && q.y < l.h;
}

/** Handle tanımları: hx, hy ∈ {-1,0,1} (görsel çerçevede, çevirmeden bağımsız) */
export const HANDLES: [number, number][] = [
  [-1, -1], [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0],
];

/** Handle'ın belge koordinatı (çevirmeyi yok sayar; kutu simetrik) */
export function handlePos(l: Layer, hx: number, hy: number): Pt {
  const r = rotate({ x: (hx * l.w * l.sx) / 2, y: (hy * l.h * l.sy) / 2 }, l.rot);
  return { x: l.x + r.x, y: l.y + r.y };
}

export function rotHandlePos(l: Layer, zoom: number): Pt {
  const r = rotate({ x: 0, y: (-l.h * l.sy) / 2 - 28 / zoom }, l.rot);
  return { x: l.x + r.x, y: l.y + r.y };
}

export const dist = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y);
