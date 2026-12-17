import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Editor } from '../useEditor';
import { makeLayer, selectedLayer, updateLayer } from '../useEditor';
import type { Layer, MaskState, Pt, Tool } from '../types';
import { HANDLES, corners, dist, handlePos, insideLayer, rotHandlePos, rotate, worldToLocal } from '../geometry';
import { cloneCanvas, ctx2d, drawLayer, makeCanvas } from '../imaging';

export interface View { zoom: number; panX: number; panY: number }

export interface LivePreview {
  img: HTMLImageElement | null;
  pct: number;
  step: number;
  totalSteps: number;
  status: string;
  label?: string;
}

export interface BatchPreviewItem {
  index: number;
  url: string;
  img: HTMLImageElement;
}

export interface BatchStrip {
  total: number;
  currentIndex: number; // 1-based currently rendering
  completed: BatchPreviewItem[];
  selectedSlot: 'live' | number; // 'live' or 0-based completed index
  onSelectSlot: (slot: 'live' | number) => void;
}

export interface VariantsBar {
  variants: { id: string; thumb: string }[];
  active: number;
  onSelect: (idx: number) => void;
}

interface Props {
  editor: Editor;
  tool: Tool;
  view: View;
  setView: (v: View | ((v: View) => View)) => void;
  brush: { size: number; color: string; hardness: number };
  mask: MaskState | null;
  setMask: (m: MaskState | null | ((m: MaskState | null) => MaskState | null)) => void;
  maskMode: 'add' | 'erase';
  lasso: Pt[] | null;
  setLasso: (p: Pt[] | null) => void;
  livePreview: LivePreview | null;
  batchStrip?: BatchStrip | null;
  variantsBar?: VariantsBar | null;
  onContext: (x: number, y: number) => void;
  onFiles: (files: File[], at?: Pt) => void;
  fitSignal: number;
}

type Drag =
  | { kind: 'move'; start: Pt; x0: number; y0: number; id: string }
  | { kind: 'scale'; id: string; hx: number; hy: number; anchor: Pt; l0: Layer }
  | { kind: 'rotate'; id: string; start: number; rot0: number }
  | { kind: 'pan'; sx: number; sy: number; px: number; py: number }
  | { kind: 'lasso'; pts: Pt[] }
  | { kind: 'paint'; id: string; last: Pt }
  | { kind: 'mask'; layer: Layer | null; canvas: HTMLCanvasElement; last: Pt };

export default function Stage({ editor, tool, view, setView, brush, mask, setMask, maskMode, lasso, setLasso, livePreview, batchStrip, variantsBar, onContext, onFiles, fitSignal }: Props) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const userMovedView = useRef(false);
  const drag = useRef<Drag | null>(null);
  const [spaceDown, setSpaceDown] = useState(false);
  const [hover, setHover] = useState<string>('default');
  const [cursorPt, setCursorPt] = useState<Pt | null>(null);
  const [draftLasso, setDraftLasso] = useState<Pt[] | null>(null);
  const { state } = editor;
  const sel = selectedLayer(state);

  // Boyut takibi
  useLayoutEffect(() => {
    const el = wrapRef.current!;
    const measure = () => setSize({ w: el.clientWidth, h: el.clientHeight });
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    measure();
    return () => ro.disconnect();
  }, []);

  // Varsayılan tam sığdırılmış görünüm + Ctrl+0 / Ekrana sığdır düğmesi ile sıfırlama
  const getFitView = (w: number, h: number) => {
    const z = Math.min((w - 36) / state.doc.w, (h - 36) / state.doc.h, 1.5);
    return { zoom: z, panX: (w - state.doc.w * z) / 2, panY: (h - state.doc.h * z) / 2 };
  };

  // Kullanıcının istediği yakınlık (sığdır ya da elle yakınlaştırma); panel daralınca geçici küçültülür, genişleyince geri döner
  const prefZoom = useRef(1);
  const prevSize = useRef({ w: 0, h: 0 });

  useEffect(() => {
    if (size.w < 20 || size.h < 20) return;
    userMovedView.current = false;
    const fv = getFitView(size.w, size.h);
    prefZoom.current = fv.zoom;
    prevSize.current = { w: size.w, h: size.h };
    setView(fv);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitSignal, state.doc.w, state.doc.h, setView]);

  // Paneller büyüyüp küçülünce görsel iki panelin tam ortasında kalır; yalnızca sığmıyorsa küçülür
  useEffect(() => {
    if (size.w < 20 || size.h < 20) return;
    const prev = prevSize.current;
    prevSize.current = { w: size.w, h: size.h };
    if (prev.w < 20 || prev.h < 20) { setView(getFitView(size.w, size.h)); return; }
    setView((v) => {
      const fitZ = getFitView(size.w, size.h).zoom;
      const z = userMovedView.current ? v.zoom : Math.min(prefZoom.current, fitZ);
      // Eski görünümün merkezindeki belge noktası yeni görünümün merkezine gelsin
      const cx = (prev.w / 2 - v.panX) / v.zoom;
      const cy = (prev.h / 2 - v.panY) / v.zoom;
      return { zoom: z, panX: size.w / 2 - cx * z, panY: size.h / 2 - cy * z };
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [size.w, size.h]);

  // Boşluk tuşu = el aracı
  useEffect(() => {
    const kd = (e: KeyboardEvent) => { if (e.code === 'Space' && !(e.target as HTMLElement).closest('input,textarea,select')) { setSpaceDown(true); e.preventDefault(); } };
    const ku = (e: KeyboardEvent) => { if (e.code === 'Space') setSpaceDown(false); };
    window.addEventListener('keydown', kd);
    window.addEventListener('keyup', ku);
    return () => { window.removeEventListener('keydown', kd); window.removeEventListener('keyup', ku); };
  }, []);

  // Çizim
  useEffect(() => {
    const c = canvasRef.current!;
    const dpr = window.devicePixelRatio || 1;
    if (c.width !== size.w * dpr || c.height !== size.h * dpr) { c.width = size.w * dpr; c.height = size.h * dpr; }
    const g = c.getContext('2d')!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, size.w, size.h);
    const { zoom, panX, panY } = view;
    // Tuval/çerçeve yok: görsel, noktalı sonsuz çalışma alanının üzerinde kırpılmadan çizilir
    g.save();
    g.translate(panX, panY);
    g.scale(zoom, zoom);
    g.imageSmoothingQuality = 'high';
    state.layers.forEach((l) => drawLayer(g, l));

    // Canlı aşamalı önizleme veya çoklu üretimde seçilen tamamlanmış görselin tam önizlemesi
    const shownPreviewImg =
      batchStrip && typeof batchStrip.selectedSlot === 'number'
        ? (batchStrip.completed.find((x) => x.index === batchStrip.selectedSlot)?.img || livePreview?.img || null)
        : (livePreview?.img || null);

    if (shownPreviewImg && shownPreviewImg.naturalWidth > 0) {
      const pw = shownPreviewImg.naturalWidth;
      const ph = shownPreviewImg.naturalHeight;
      const fitImg = Math.min(state.doc.w / pw, state.doc.h / ph);
      const rw = pw * fitImg;
      const rh = ph * fitImg;
      g.save();
      g.imageSmoothingEnabled = true;
      g.imageSmoothingQuality = 'high';
      g.drawImage(shownPreviewImg, (state.doc.w - rw) / 2, (state.doc.h - rh) / 2, rw, rh);
      g.restore();
    }

    // Aktif maske katmanı (sabit tuval çerçevesi içinde kırpılı)
    if (mask) {
      const ml = mask.layerId ? state.layers.find((x) => x.id === mask.layerId) || null : null;
      g.save();
      g.globalAlpha = 0.5;
      if (ml) {
        g.translate(ml.x, ml.y);
        g.rotate(ml.rot);
        g.scale(ml.sx * (ml.flipX ? -1 : 1), ml.sy * (ml.flipY ? -1 : 1));
        g.drawImage(mask.canvas, -ml.w / 2, -ml.h / 2, ml.w, ml.h);
      } else {
        g.drawImage(mask.canvas, 0, 0, state.doc.w, state.doc.h);
      }
      g.restore();
    }
    g.restore();

    const S = (p: Pt) => ({ x: p.x * zoom + panX, y: p.y * zoom + panY });

    // Seçim kutusu + tutamaçlar
    if (sel && sel.visible !== undefined && (tool === 'move' || tool === 'brush' || tool === 'eraser' || tool === 'mask')) {
      const cs4 = corners(sel).map(S);
      g.save();
      g.strokeStyle = '#8b7cff';
      g.lineWidth = 1.25;
      g.beginPath(); cs4.forEach((p, i) => (i ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y))); g.closePath(); g.stroke();
      if (tool === 'move') {
        const top = S(handlePos(sel, 0, -1));
        const rh = S(rotHandlePos(sel, zoom));
        g.beginPath(); g.moveTo(top.x, top.y); g.lineTo(rh.x, rh.y); g.stroke();
        g.fillStyle = '#8b7cff';
        g.beginPath(); g.arc(rh.x, rh.y, 5, 0, Math.PI * 2); g.fill();
        HANDLES.forEach(([hx, hy]) => {
          const p = S(handlePos(sel, hx, hy));
          g.fillStyle = '#fff';
          g.strokeStyle = '#8b7cff';
          g.beginPath(); g.rect(p.x - 4, p.y - 4, 8, 8); g.fill(); g.stroke();
        });
      }
      g.restore();
    }

    // Kement
    const poly = draftLasso || lasso;
    if (poly && poly.length > 1) {
      g.save();
      g.beginPath();
      poly.map(S).forEach((p, i) => (i ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y)));
      if (!draftLasso) g.closePath();
      g.fillStyle = 'rgba(139,124,255,.10)';
      if (!draftLasso) g.fill();
      g.lineWidth = 1;
      g.strokeStyle = '#000'; g.stroke();
      g.setLineDash([5, 4]); g.strokeStyle = '#fff'; g.stroke();
      g.restore();
    }

    // Fırça / Maske önizleme imleci
    if ((tool === 'brush' || tool === 'eraser' || tool === 'mask') && cursorPt) {
      const p = S(cursorPt);
      g.save();
      g.strokeStyle = tool === 'mask' ? (maskMode === 'add' ? 'rgba(255,80,115,.95)' : 'rgba(255,255,255,.9)') : 'rgba(255,255,255,.8)';
      if (tool === 'mask' && maskMode === 'erase') g.setLineDash([4, 3]);
      g.beginPath(); g.arc(p.x, p.y, (brush.size / 2) * zoom, 0, Math.PI * 2); g.stroke();
      g.setLineDash([]);
      g.strokeStyle = 'rgba(0,0,0,.6)';
      g.beginPath(); g.arc(p.x, p.y, (brush.size / 2) * zoom + 1, 0, Math.PI * 2); g.stroke();
      g.restore();
    }
  });

  const toDoc = (e: { clientX: number; clientY: number }): Pt => {
    const r = canvasRef.current!.getBoundingClientRect();
    return { x: (e.clientX - r.left - view.panX) / view.zoom, y: (e.clientY - r.top - view.panY) / view.zoom };
  };

  const pixelHit = (l: Layer, p: Pt) => {
    if (!l.visible || !insideLayer(l, p)) return false;
    const q = worldToLocal(l, p);
    const a = ctx2d(l.src).getImageData(Math.floor(q.x), Math.floor(q.y), 1, 1).data[3];
    return a > 10;
  };
  const topLayerAt = (p: Pt) => [...state.layers].reverse().find((l) => pixelHit(l, p)) || null;

  const handleAt = (p: Pt): { hx: number; hy: number } | 'rot' | null => {
    if (!sel || tool !== 'move') return null;
    const tol = 8 / view.zoom;
    if (dist(p, rotHandlePos(sel, view.zoom)) < tol) return 'rot';
    for (const [hx, hy] of HANDLES) if (dist(p, handlePos(sel, hx, hy)) < tol) return { hx, hy };
    return null;
  };

  const paintTo = (l: Layer, from: Pt, to: Pt) => {
    const g = ctx2d(l.src);
    const a = worldToLocal(l, from), b = worldToLocal(l, to);
    const scale = (Math.abs(l.sx) + Math.abs(l.sy)) / 2;
    g.save();
    g.globalCompositeOperation = tool === 'eraser' ? 'destination-out' : 'source-over';
    g.strokeStyle = brush.color;
    g.lineWidth = brush.size / scale;
    g.lineCap = 'round';
    g.lineJoin = 'round';
    if (brush.hardness < 1) { g.shadowColor = tool === 'eraser' ? '#000' : brush.color; g.shadowBlur = (brush.size / scale) * (1 - brush.hardness) * 0.6; }
    g.beginPath(); g.moveTo(a.x, a.y); g.lineTo(b.x + 0.01, b.y); g.stroke();
    g.restore();
  };

  const paintMaskTo = (canvas: HTMLCanvasElement, l: Layer | null, from: Pt, to: Pt) => {
    const g = ctx2d(canvas);
    const a = l ? worldToLocal(l, from) : from;
    const b = l ? worldToLocal(l, to) : to;
    const scale = l ? (Math.abs(l.sx) + Math.abs(l.sy)) / 2 : 1;
    g.save();
    g.globalCompositeOperation = maskMode === 'erase' ? 'destination-out' : 'source-over';
    g.strokeStyle = '#ff446c';
    g.lineWidth = brush.size / Math.max(0.05, scale);
    g.lineCap = 'round';
    g.lineJoin = 'round';
    if (brush.hardness < 1) {
      g.shadowColor = '#ff446c';
      g.shadowBlur = (brush.size / Math.max(0.05, scale)) * (1 - brush.hardness) * 0.5;
    }
    g.beginPath(); g.moveTo(a.x, a.y); g.lineTo(b.x + 0.01, b.y); g.stroke();
    g.restore();
  };

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button === 2) return;
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    const p = toDoc(e);
    if (e.button === 1 || tool === 'hand' || spaceDown) {
      drag.current = { kind: 'pan', sx: e.clientX, sy: e.clientY, px: view.panX, py: view.panY };
      return;
    }
    if (tool === 'lasso') {
      drag.current = { kind: 'lasso', pts: [p] };
      setDraftLasso([p]);
      return;
    }
    if (tool === 'mask') {
      const targetLayer = sel || null;
      const targetId = targetLayer ? targetLayer.id : null;
      const tw = targetLayer ? targetLayer.w : state.doc.w;
      const th = targetLayer ? targetLayer.h : state.doc.h;
      let canvas: HTMLCanvasElement;
      if (mask && mask.layerId === targetId && mask.canvas.width === tw && mask.canvas.height === th) {
        canvas = mask.canvas;
      } else {
        canvas = makeCanvas(tw, th);
      }
      paintMaskTo(canvas, targetLayer, p, p);
      setMask({ layerId: targetId, canvas, rev: (mask?.rev || 0) + 1 });
      drag.current = { kind: 'mask', layer: targetLayer, canvas, last: p };
      return;
    }
    if (tool === 'brush' || tool === 'eraser') {
      let target = sel;
      if (!target) {
        if (tool === 'eraser') return;
        target = makeLayer(makeCanvas(state.doc.w, state.doc.h), 'Boya katmanı');
        const nl = target;
        editor.apply((s) => ({ ...s, layers: [...s.layers, nl], selectedId: nl.id }));
      }
      editor.begin();
      const fresh = cloneCanvas(target.src);
      const t2 = { ...target, src: fresh, rev: target.rev + 1 };
      editor.live(updateLayer(target.id, { src: fresh, rev: t2.rev }));
      paintTo(t2, p, p);
      drag.current = { kind: 'paint', id: target.id, last: p };
      return;
    }
    // Taşıma aracı
    const h = handleAt(p);
    if (h && sel) {
      editor.begin();
      if (h === 'rot') {
        drag.current = { kind: 'rotate', id: sel.id, start: Math.atan2(p.y - sel.y, p.x - sel.x), rot0: sel.rot };
      } else {
        drag.current = { kind: 'scale', id: sel.id, hx: h.hx, hy: h.hy, anchor: handlePos(sel, -h.hx, -h.hy), l0: sel };
      }
      return;
    }
    const hit = topLayerAt(p) || (sel && sel.visible && insideLayer(sel, p) ? sel : null);
    if (hit) {
      if (hit.id !== state.selectedId) editor.apply((s) => ({ ...s, selectedId: hit.id }));
      editor.begin();
      drag.current = { kind: 'move', start: p, x0: hit.x, y0: hit.y, id: hit.id };
    } else if (state.selectedId) {
      editor.apply((s) => ({ ...s, selectedId: null }));
    }
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const p = toDoc(e);
    if (tool === 'brush' || tool === 'eraser' || tool === 'mask') setCursorPt(p);
    const d = drag.current;
    if (!d) {
      if (spaceDown || tool === 'hand') setHover('grab');
      else if (tool === 'move') {
        const h = handleAt(p);
        if (h === 'rot') setHover('alias');
        else if (h) {
          const ang = (Math.atan2(h.hy, h.hx) + (sel?.rot || 0)) * (180 / Math.PI);
          const a = ((ang % 180) + 180) % 180;
          setHover(a < 22.5 || a >= 157.5 ? 'ew-resize' : a < 67.5 ? 'nwse-resize' : a < 112.5 ? 'ns-resize' : 'nesw-resize');
        } else setHover(topLayerAt(p) || (sel && insideLayer(sel, p)) ? 'move' : 'default');
      } else if (tool === 'lasso') setHover('crosshair');
      else setHover('none');
      return;
    }
    if (d.kind === 'pan') {
      userMovedView.current = true;
      setView((v) => ({ ...v, panX: d.px + e.clientX - d.sx, panY: d.py + e.clientY - d.sy }));
    } else if (d.kind === 'move') {
      let dx = p.x - d.start.x, dy = p.y - d.start.y;
      if (e.shiftKey) { if (Math.abs(dx) > Math.abs(dy)) dy = 0; else dx = 0; }
      editor.live(updateLayer(d.id, { x: d.x0 + dx, y: d.y0 + dy }));
    } else if (d.kind === 'rotate') {
      let r = d.rot0 + Math.atan2(p.y - editor.stateRef.current.layers.find((l) => l.id === d.id)!.y, p.x - editor.stateRef.current.layers.find((l) => l.id === d.id)!.x) - d.start;
      if (e.shiftKey) r = Math.round(r / (Math.PI / 12)) * (Math.PI / 12);
      editor.live(updateLayer(d.id, { rot: r }));
    } else if (d.kind === 'scale') {
      const { l0, hx, hy, anchor } = d;
      const v = rotate({ x: p.x - anchor.x, y: p.y - anchor.y }, -l0.rot);
      let sx = l0.sx, sy = l0.sy;
      const minS = 2 / Math.max(l0.w, l0.h);
      if (hx && hy && !e.shiftKey) {
        const dx = hx * l0.w * l0.sx, dy = hy * l0.h * l0.sy;
        const r = Math.max(minS / Math.min(l0.sx, l0.sy), (v.x * dx + v.y * dy) / (dx * dx + dy * dy));
        sx = l0.sx * r; sy = l0.sy * r;
      } else {
        if (hx) sx = Math.max(minS, (v.x * hx) / l0.w);
        if (hy) sy = Math.max(minS, (v.y * hy) / l0.h);
      }
      const off = rotate({ x: (hx * l0.w * sx) / 2, y: (hy * l0.h * sy) / 2 }, l0.rot);
      editor.live(updateLayer(d.id, { sx, sy, x: anchor.x + off.x, y: anchor.y + off.y }));
    } else if (d.kind === 'lasso') {
      const last = d.pts[d.pts.length - 1];
      if (dist(last, p) * view.zoom > 3) { d.pts.push(p); setDraftLasso([...d.pts]); }
    } else if (d.kind === 'paint') {
      const l = editor.stateRef.current.layers.find((x) => x.id === d.id);
      if (!l) return;
      paintTo(l, d.last, p);
      d.last = p;
      editor.live(updateLayer(d.id, (x) => ({ rev: x.rev + 1 })));
    } else if (d.kind === 'mask') {
      paintMaskTo(d.canvas, d.layer, d.last, p);
      d.last = p;
      setMask((prev) => (prev ? { ...prev, rev: prev.rev + 1 } : { layerId: d.layer?.id ?? null, canvas: d.canvas, rev: 1 }));
    }
  };

  const onPointerUp = () => {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    if (d.kind === 'lasso') {
      setDraftLasso(null);
      setLasso(d.pts.length > 2 ? d.pts : null);
    } else if (d.kind !== 'pan' && d.kind !== 'mask') {
      editor.end();
    }
  };

  const onWheel = (e: React.WheelEvent) => {
    e.preventDefault();
    if (size.w < 20 || size.h < 20) return;
    if (state.layers.length === 0 && !livePreview) return;
    const r = canvasRef.current!.getBoundingClientRect();
    const mx = e.clientX - r.left;
    const my = e.clientY - r.top;
    const fit = getFitView(size.w, size.h);
    const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
    setView((v) => {
      // Fare imlecinin altındaki noktaya doğru yakınlaş / uzaklaş (sınır yok; Ctrl+0 ortalanmış görünüme döner)
      const nz = Math.max(fit.zoom * 0.1, Math.min(Math.max(fit.zoom * 16, 8), v.zoom * factor));
      userMovedView.current = true;
      const ratio = nz / v.zoom;
      return { zoom: nz, panX: mx - (mx - v.panX) * ratio, panY: my - (my - v.panY) * ratio };
    });
  };

  const onContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    const p = toDoc(e);
    if (tool === 'move' || !lasso) {
      const hit = topLayerAt(p) || (sel && insideLayer(sel, p) ? sel : null);
      if (hit && hit.id !== state.selectedId) editor.apply((s) => ({ ...s, selectedId: hit.id }));
    }
    onContext(e.clientX, e.clientY);
  };

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    const files = [...e.dataTransfer.files].filter((f) => f.type.startsWith('image/'));
    if (files.length) onFiles(files, toDoc(e));
  };

  const cursor = drag.current?.kind === 'pan' ? 'grabbing' : hover;
  return (
    <div className="stage" ref={wrapRef} onDragOver={(e) => e.preventDefault()} onDrop={onDrop}>
      <canvas
        ref={canvasRef}
        style={{ width: size.w, height: size.h, cursor }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onPointerLeave={() => setCursorPt(null)}
        onWheel={onWheel}
        onContextMenu={onContextMenu}
      />
      {state.layers.length === 0 && !livePreview && (
        <div className="empty-hint">
          <div className="empty-title">Bir görsel sürükleyip bırakın</div>
          <div className="empty-sub">ya da <b>Ctrl+V</b> ile yapıştırın · sağ panelden <b>Oluştur</b> ile üretin</div>
        </div>
      )}
      {livePreview && (
        <div className="live-hud">
          <span className="spinner" />
          <b>%{livePreview.pct}</b>
          <span>{livePreview.label || livePreview.status}</span>
          {livePreview.totalSteps > 0 && <span className="muted">Adım {livePreview.step}/{livePreview.totalSteps}</span>}
        </div>
      )}
      {batchStrip && batchStrip.total > 1 && (
        <div className="batch-strip" onPointerDown={(e) => e.stopPropagation()}>
          {Array.from({ length: batchStrip.total }).map((_, idx) => {
            const doneItem = batchStrip.completed.find((x) => x.index === idx);
            const isActiveGen = !doneItem && batchStrip.currentIndex === idx + 1;
            const isSelected = doneItem
              ? batchStrip.selectedSlot === idx
              : (isActiveGen && batchStrip.selectedSlot === 'live');
            return (
              <button
                key={idx}
                className={'batch-card' + (isSelected ? ' on' : '') + (doneItem ? ' done' : isActiveGen ? ' running' : ' wait')}
                disabled={!doneItem && !isActiveGen}
                onClick={() => batchStrip.onSelectSlot(doneItem ? idx : 'live')}
                title={doneItem ? `Görsel #${idx + 1} tamamlandı — görüntülemek için tıklayın` : isActiveGen ? 'Canlı üretimi izle' : 'Sırada bekliyor'}
              >
                {doneItem ? (
                  <img src={doneItem.url} alt={`#${idx + 1}`} />
                ) : (
                  <div className="batch-ph">{isActiveGen ? <span className="spinner" /> : <span>#{idx + 1}</span>}</div>
                )}
                <div className="batch-meta">
                  <b>#{idx + 1}</b>
                  <span>{doneItem ? 'Tamamlandı ✓' : isActiveGen ? 'Üretiliyor…' : 'Bekliyor'}</span>
                </div>
              </button>
            );
          })}
        </div>
      )}
      {!batchStrip && variantsBar && variantsBar.variants.length > 1 && (
        <div className="batch-strip" onPointerDown={(e) => e.stopPropagation()}>
          {variantsBar.variants.map((v, idx) => (
            <button
              key={v.id}
              className={'batch-card done' + (variantsBar.active === idx ? ' on' : '')}
              onClick={() => variantsBar.onSelect(idx)}
              title={`Görsel #${idx + 1} — tuvalde görüntülemek için tıklayın`}
            >
              <img src={v.thumb} alt={`#${idx + 1}`} />
              <div className="batch-meta">
                <b>#{idx + 1}</b>
                <span>{variantsBar.active === idx ? 'Seçili ✓' : 'Hazır'}</span>
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
