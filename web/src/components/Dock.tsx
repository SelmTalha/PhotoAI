import { useCallback, useEffect, useRef, useState } from 'react';
import type React from 'react';

/**
 * IDE tarzı yerleşim: sol ve sağ panel yuvaları (dock).
 * - Her yuvada yan yana sütunlar; her sütunda üst üste gruplar; her grupta sekmeler.
 * - Sekme sürüklenip bırakılır:
 *     sekme çubuğuna → o gruba sekme olarak,
 *     bir panelin üst/alt kenarına → aynı sütunda yeni bölme,
 *     bir panelin sol/sağ kenarına → yanına yeni sütun,
 *     tuvalin sol/sağ kenarına → o tarafa yeni sütun.
 * - Gruplar katlanır, bölmeler ve sütun genişlikleri sürüklenerek ayarlanır. Yerleşim localStorage'da saklanır.
 */
export type PanelId = 'ai' | 'faceswap' | 'lora' | 'styles' | 'props' | 'layers';
export const ALL_PANELS: PanelId[] = ['ai', 'faceswap', 'lora', 'styles', 'props', 'layers'];
export type DockSideId = 'left' | 'right';
export type RailPos = 'left' | 'right' | 'bottom';

export interface DockGroup { id: string; tabs: PanelId[]; active: PanelId; size: number; collapsed: boolean }
export interface DockColumn { id: string; width: number; groups: DockGroup[] }
export interface DockSide { columns: DockColumn[] }
export interface DockLayout { v: 2; left: DockSide; right: DockSide; rail: RailPos }

const KEY = 'photo_ai_dock_layout_v2';
const MIN_W = 340; // en uzun sekme adı ("Özellikler & Renk") kesilmeden sığacak kadar
const MAX_W = 680;
let seq = 0;
const uid = (p: string) => p + Date.now().toString(36) + (seq++).toString(36);
const newGroup = (p: PanelId, size = 1): DockGroup => ({ id: uid('G'), tabs: [p], active: p, size, collapsed: false });

export function defaultLayout(rightWidth = 386): DockLayout {
  return {
    v: 2,
    rail: 'left',
    left: { columns: [] },
    right: { columns: [{ id: uid('C'), width: rightWidth, groups: [{ id: uid('G'), tabs: ['ai', 'faceswap', 'lora', 'styles', 'props', 'layers'], active: 'ai', size: 1, collapsed: false }] }] },
  };
}

function sanitize(l: DockLayout): DockLayout {
  const seen = new Set<PanelId>();
  const fixSide = (s: DockSide): DockSide => ({
    columns: (s?.columns || [])
      .map((c) => ({
        id: c.id || uid('C'),
        width: Math.max(MIN_W, Math.min(MAX_W, Number(c.width) || 360)),
        groups: (c.groups || [])
          .map((g) => {
            const tabs = (g.tabs || []).filter((t) => ALL_PANELS.includes(t) && !seen.has(t) && (seen.add(t), true));
            return { id: g.id || uid('G'), tabs, active: tabs.includes(g.active) ? g.active : tabs[0], size: g.size > 0 ? g.size : 1, collapsed: !!g.collapsed };
          })
          .filter((g) => g.tabs.length > 0),
      }))
      .filter((c) => c.groups.length > 0),
  });
  const rail: RailPos = l.rail === 'right' || l.rail === 'bottom' ? l.rail : 'left';
  return { v: 2, rail, left: fixSide(l.left), right: fixSide(l.right) };
}

function withStyles(l: DockLayout): DockLayout {
  // Yeni "Stiller" panelini kayıtlı yerleşimlere bir kez, LoRA'nın (yoksa Yapay Zekâ'nın) yanına ekle
  if (localStorage.getItem('photo_ai_dock_styles_added')) return l;
  localStorage.setItem('photo_ai_dock_styles_added', '1');
  if (findPanel(l, 'styles')) return l;
  const anchor: PanelId = findPanel(l, 'lora') ? 'lora' : 'ai';
  const pos = findPanel(l, anchor);
  if (pos) {
    const g = l[pos.side].columns[pos.ci].groups[pos.gi];
    g.tabs.splice(g.tabs.indexOf(anchor) + 1, 0, 'styles');
  }
  return l;
}

function withFaceSwap(l: DockLayout): DockLayout {
  // Face Swap panelini kayıtlı yerleşimlere bir kez, Yapay Zekâ'nın hemen sonrasına ekle
  if (localStorage.getItem('photo_ai_dock_faceswap_added')) return l;
  localStorage.setItem('photo_ai_dock_faceswap_added', '1');
  if (findPanel(l, 'faceswap')) return l;
  const pos = findPanel(l, 'ai');
  if (pos) {
    const g = l[pos.side].columns[pos.ci].groups[pos.gi];
    g.tabs.splice(g.tabs.indexOf('ai') + 1, 0, 'faceswap');
  }
  return l;
}

function withLora(l: DockLayout): DockLayout {
  // Yeni eklenen LoRA panelini eski kayıtlı yerleşimlere bir kez, Yapay Zekâ'nın yanına ekle
  if (localStorage.getItem('photo_ai_dock_lora_added')) return l;
  localStorage.setItem('photo_ai_dock_lora_added', '1');
  if (findPanel(l, 'lora')) return l;
  const pos = findPanel(l, 'ai');
  if (pos) {
    const g = l[pos.side].columns[pos.ci].groups[pos.gi];
    g.tabs.splice(g.tabs.indexOf('ai') + 1, 0, 'lora');
  }
  return l;
}

export function loadLayout(): DockLayout {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return withFaceSwap(withStyles(withLora(sanitize(JSON.parse(raw)))));
    // Önceki sürümün (tek sütun) yerleşimini taşı
    const v1 = localStorage.getItem('photo_ai_dock_layout_v1');
    if (v1) {
      const o = JSON.parse(v1);
      const conv = (s: { groups?: DockGroup[]; width?: number }): DockSide => ({ columns: s?.groups?.length ? [{ id: uid('C'), width: s.width || 360, groups: s.groups }] : [] });
      return withFaceSwap(withStyles(withLora(sanitize({ v: 2, rail: 'left', left: conv(o.left), right: conv(o.right) }))));
    }
  } catch {}
  localStorage.setItem('photo_ai_dock_lora_added', '1');
  localStorage.setItem('photo_ai_dock_styles_added', '1');
  localStorage.setItem('photo_ai_dock_faceswap_added', '1');
  const oldW = Number(localStorage.getItem('photo_ai_sidebar_w') || 386);
  return defaultLayout(Number.isFinite(oldW) ? oldW : 386);
}

type Pos = { side: DockSideId; ci: number; gi: number };
function findPanel(l: DockLayout, p: PanelId): Pos | null {
  for (const side of ['left', 'right'] as DockSideId[]) {
    const cols = l[side].columns;
    for (let ci = 0; ci < cols.length; ci++) {
      const gi = cols[ci].groups.findIndex((g) => g.tabs.includes(p));
      if (gi >= 0) return { side, ci, gi };
    }
  }
  return null;
}

function mapGroups(l: DockLayout, fn: (g: DockGroup) => DockGroup): DockLayout {
  const m = (s: DockSide): DockSide => ({ columns: s.columns.map((c) => ({ ...c, groups: c.groups.map(fn) })) });
  return { ...l, left: m(l.left), right: m(l.right) };
}

function removePanel(l: DockLayout, p: PanelId): DockLayout {
  const strip = (s: DockSide): DockSide => ({
    columns: s.columns
      .map((c) => ({
        ...c,
        groups: c.groups
          .map((g) => {
            if (!g.tabs.includes(p)) return g;
            const tabs = g.tabs.filter((t) => t !== p);
            return { ...g, tabs, active: g.active === p ? tabs[Math.max(0, g.tabs.indexOf(p) - 1)] : g.active };
          })
          .filter((g) => g.tabs.length > 0),
      }))
      .filter((c) => c.groups.length > 0),
  });
  return { ...l, left: strip(l.left), right: strip(l.right) };
}

export function useDockLayout() {
  const [layout, setLayoutRaw] = useState<DockLayout>(loadLayout);
  const setLayout = useCallback((fn: (l: DockLayout) => DockLayout) => {
    setLayoutRaw((prev) => {
      const next = sanitize(fn(prev));
      try { localStorage.setItem(KEY, JSON.stringify(next)); } catch {}
      return next;
    });
  }, []);

  /** Paneli göster ve öne getir (kapalıysa sağ yuvaya ekler) */
  const showPanel = useCallback((p: PanelId) => {
    setLayout((l) => {
      if (findPanel(l, p)) return mapGroups(l, (g) => (g.tabs.includes(p) ? { ...g, active: p, collapsed: false } : g));
      const cols = l.right.columns;
      if (cols.length) {
        const last = cols[cols.length - 1];
        const groups = last.groups.map((g, i) => (i === 0 ? { ...g, tabs: [...g.tabs, p], active: p, collapsed: false } : g));
        return { ...l, right: { columns: [...cols.slice(0, -1), { ...last, groups }] } };
      }
      return { ...l, right: { columns: [{ id: uid('C'), width: 380, groups: [newGroup(p)] }] } };
    });
  }, [setLayout]);

  const hidePanel = useCallback((p: PanelId) => setLayout((l) => removePanel(l, p)), [setLayout]);
  const setRail = useCallback((rail: RailPos) => setLayout((l) => ({ ...l, rail })), [setLayout]);
  const isVisible = (p: PanelId) => !!findPanel(layout, p);
  const reset = useCallback(() => setLayout(() => defaultLayout()), [setLayout]);

  return { layout, setLayout, showPanel, hidePanel, isVisible, reset, setRail };
}

type DropTarget =
  | { kind: 'tabs'; gid: string; index: number }
  | { kind: 'split'; gid: string; where: 'before' | 'after' }
  | { kind: 'col'; colId: string; where: 'before' | 'after' }
  | { kind: 'edge'; side: DockSideId };

function applyDrop(l: DockLayout, p: PanelId, t: DropTarget): DockLayout {
  // Kendi tek sekmeli grubunu yine kendine bölme/sütun olarak bırakmak anlamsız
  const src = findPanel(l, p);
  if (src) {
    const srcCol = l[src.side].columns[src.ci];
    const srcGroup = srcCol.groups[src.gi];
    if (t.kind === 'split' && t.gid === srcGroup.id && srcGroup.tabs.length === 1) return l;
    if (t.kind === 'col' && t.colId === srcCol.id && srcCol.groups.length === 1 && srcGroup.tabs.length === 1) return l;
  }
  let index = t.kind === 'tabs' ? t.index : 0;
  if (t.kind === 'tabs' && src) {
    const g = l[src.side].columns[src.ci].groups[src.gi];
    if (g.id === t.gid) {
      const cur = g.tabs.indexOf(p);
      if (cur < index) index -= 1;
    }
  }
  const base = removePanel(l, p);
  const sides: DockSideId[] = ['left', 'right'];

  if (t.kind === 'edge') {
    const cols = base[t.side].columns;
    const col: DockColumn = { id: uid('C'), width: 360, groups: [newGroup(p)] };
    // Tuvalin hemen yanına eklenir: solda sona, sağda başa
    return { ...base, [t.side]: { columns: t.side === 'left' ? [...cols, col] : [col, ...cols] } };
  }
  for (const side of sides) {
    const cols = base[side].columns;
    if (t.kind === 'col') {
      const ci = cols.findIndex((c) => c.id === t.colId);
      if (ci < 0) continue;
      const col: DockColumn = { id: uid('C'), width: Math.max(MIN_W, Math.min(380, cols[ci].width)), groups: [newGroup(p)] };
      const next = [...cols];
      next.splice(t.where === 'after' ? ci + 1 : ci, 0, col);
      return { ...base, [side]: { columns: next } };
    }
    for (let ci = 0; ci < cols.length; ci++) {
      const gi = cols[ci].groups.findIndex((g) => g.id === t.gid);
      if (gi < 0) continue;
      const groups = [...cols[ci].groups];
      if (t.kind === 'tabs') {
        const tabs = [...groups[gi].tabs];
        tabs.splice(Math.min(index, tabs.length), 0, p);
        groups[gi] = { ...groups[gi], tabs, active: p, collapsed: false };
      } else {
        const half = groups[gi].size / 2;
        groups[gi] = { ...groups[gi], size: half };
        groups.splice(t.where === 'after' ? gi + 1 : gi, 0, newGroup(p, half));
      }
      const next = cols.map((c, k) => (k === ci ? { ...c, groups } : c));
      return { ...base, [side]: { columns: next } };
    }
  }
  // Hedef artık yoksa (ör. sürüklenen tek sekmeli grubun kendisi): sağa ekle
  return { ...base, right: { columns: [...base.right.columns, { id: uid('C'), width: 360, groups: [newGroup(p)] }] } };
}

// ---------- Sürükleme durumu (tüm yuvalar arasında paylaşılır) ----------
const DRAG_MIME = 'application/x-photoai-panel';
let draggingPanel: PanelId | null = null;

export interface DockViewProps {
  side: DockSideId;
  dock: ReturnType<typeof useDockLayout>;
  render: (p: PanelId) => React.ReactNode;
  label: (p: PanelId) => string;
  icon?: (p: PanelId) => React.ReactNode;
  dragging: boolean;
  setDragging: (d: boolean) => void;
}

/** Tuvalin kenarında, sürükleme sırasında görünen "buraya yeni sütun" bölgesi */
export function DockEdgeZone({ side, dock, dragging, setDragging }: Pick<DockViewProps, 'side' | 'dock' | 'dragging' | 'setDragging'>) {
  const [hot, setHot] = useState(false);
  if (!dragging) return null;
  return (
    <div
      className={`dock-edge ${side}` + (hot ? ' hot' : '')}
      onDragOver={(e) => { if (!draggingPanel) return; e.preventDefault(); e.dataTransfer.dropEffect = 'move'; setHot(true); }}
      onDragLeave={() => setHot(false)}
      onDrop={(e) => {
        e.preventDefault();
        const p = draggingPanel || (e.dataTransfer.getData(DRAG_MIME) as PanelId);
        if (p) dock.setLayout((l) => applyDrop(l, p, { kind: 'edge', side }));
        draggingPanel = null; setHot(false); setDragging(false);
      }}
    >
      <span>{side === 'left' ? '⇤ Sola yeni sütun' : 'Sağa yeni sütun ⇥'}</span>
    </div>
  );
}

/** Bir yuvanın (sol/sağ) içeriği: yan yana sütunlar, gruplar, sekmeler, ayraçlar ve bırakma bölgeleri */
export function DockSideView({ side, dock, render, label, icon, dragging, setDragging }: DockViewProps) {
  const { layout, setLayout } = dock;
  const cols = layout[side].columns;
  const [drop, setDrop] = useState<DropTarget | null>(null);
  const [resizing, setResizing] = useState<string | null>(null);
  const [tip, setTip] = useState<{ text: string; x: number; y: number } | null>(null);
  const [tabMenu, setTabMenu] = useState<{ x: number; y: number; p: PanelId; gid: string } | null>(null);
  useEffect(() => {
    if (!tabMenu) return;
    const close = () => setTabMenu(null);
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    window.addEventListener('pointerdown', close);
    window.addEventListener('keydown', onKey);
    window.addEventListener('blur', close);
    return () => { window.removeEventListener('pointerdown', close); window.removeEventListener('keydown', onKey); window.removeEventListener('blur', close); };
  }, [tabMenu]);
  const colRefs = useRef<Map<string, HTMLDivElement>>(new Map());

  useEffect(() => { if (!dragging) setDrop(null); }, [dragging]);

  const startWidth = (e: React.PointerEvent, col: DockColumn) => {
    e.preventDefault();
    const sx = e.clientX;
    const sw = col.width;
    setResizing(col.id);
    const move = (ev: PointerEvent) => {
      const dx = side === 'right' ? sx - ev.clientX : ev.clientX - sx;
      const w = Math.max(MIN_W, Math.min(MAX_W, Math.round(sw + dx)));
      setLayout((l) => ({ ...l, [side]: { columns: l[side].columns.map((c) => (c.id === col.id ? { ...c, width: w } : c)) } }));
    };
    const up = () => {
      setResizing(null);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const startSplit = (e: React.PointerEvent, col: DockColumn, i: number) => {
    e.preventDefault();
    const el = colRefs.current.get(col.id);
    if (!el) return;
    const a = col.groups[i];
    const b = col.groups[i + 1];
    const els = el.querySelectorAll<HTMLElement>(':scope > .dock-group');
    const ha = els[i]?.getBoundingClientRect().height || 100;
    const hb = els[i + 1]?.getBoundingClientRect().height || 100;
    const total = a.size + b.size;
    const sy = e.clientY;
    const move = (ev: PointerEvent) => {
      const dy = ev.clientY - sy;
      const na = Math.max(90, ha + dy);
      const nb = Math.max(90, hb - dy);
      const k = total / (na + nb);
      setLayout((l) => mapGroups(l, (g) => (g.id === a.id ? { ...g, size: na * k } : g.id === b.id ? { ...g, size: nb * k } : g)));
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const onDragStartTab = (e: React.DragEvent, p: PanelId) => {
    draggingPanel = p;
    e.dataTransfer.setData(DRAG_MIME, p);
    e.dataTransfer.setData('text/plain', label(p));
    e.dataTransfer.effectAllowed = 'move';
    // Bırakma bölgelerini göstermek sürüklemeyi iptal etmesin diye bir sonraki karede aç
    window.setTimeout(() => setDragging(true), 0);
  };
  const onDragEnd = () => { draggingPanel = null; setDragging(false); setDrop(null); };
  const accept = (e: React.DragEvent) => {
    if (!draggingPanel) return false;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    return true;
  };
  const doDrop = (e: React.DragEvent, t: DropTarget | null) => {
    e.preventDefault();
    const p = draggingPanel || (e.dataTransfer.getData(DRAG_MIME) as PanelId);
    if (p && t) setLayout((l) => applyDrop(l, p, t));
    onDragEnd();
  };

  const updGroup = (gid: string, fn: (g: DockGroup) => DockGroup) => setLayout((l) => mapGroups(l, (g) => (g.id === gid ? fn(g) : g)));
  const moveColOther = (col: DockColumn) => {
    const other: DockSideId = side === 'left' ? 'right' : 'left';
    setLayout((l) => ({
      ...l,
      [side]: { columns: l[side].columns.filter((c) => c.id !== col.id) },
      [other]: { columns: other === 'left' ? [...l.left.columns, col] : [col, ...l.right.columns] },
    }));
  };

  // Gövde üzerinde farenin konumuna göre bırakma bölgesi: üst/alt kenar → bölme, sol/sağ kenar → yeni sütun
  const zoneFor = (e: React.DragEvent, col: DockColumn, g: DockGroup): DropTarget => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const fx = (e.clientX - r.left) / r.width;
    const fy = (e.clientY - r.top) / r.height;
    if (fx < 0.24) return { kind: 'col', colId: col.id, where: 'before' };
    if (fx > 0.76) return { kind: 'col', colId: col.id, where: 'after' };
    return { kind: 'split', gid: g.id, where: fy < 0.5 ? 'before' : 'after' };
  };

  if (!cols.length) return null;

  return (
    <aside className={`dock dock-${side}` + (dragging ? ' dragging' : '')}>
      {cols.map((col) => {
        const allCollapsed = col.groups.every((g) => g.collapsed);
        const colHot = drop?.kind === 'col' && drop.colId === col.id ? drop.where : null;
        return (
          <div
            key={col.id}
            className={'dock-colwrap' + (resizing === col.id ? ' resizing' : '') + (colHot ? ` col-hot-${colHot}` : '')}
            style={{ width: col.width }}
          >
            <div className={`dock-resizer ${side}`} onPointerDown={(e) => startWidth(e, col)} title="Sütunu genişletmek/daraltmak için sürükleyin" />
            <div className="dock-col" ref={(el) => { if (el) colRefs.current.set(col.id, el); else colRefs.current.delete(col.id); }}>
              {col.groups.map((g, i) => {
                const flex = g.collapsed ? '0 0 auto' : `${g.size} 1 0`;
                const splitHot = drop?.kind === 'split' && drop.gid === g.id ? drop.where : null;
                return [
                  <section key={g.id} className={'dock-group' + (g.collapsed ? ' collapsed' : '')} style={{ flex }}>
                    <header
                      className={'dock-tabs' + (drop?.kind === 'tabs' && drop.gid === g.id ? ' hot' : '')}
                      onDragOver={(e) => {
                        if (!accept(e)) return;
                        const btns = [...e.currentTarget.querySelectorAll<HTMLElement>('.dock-tab')];
                        let idx = btns.length;
                        for (let k = 0; k < btns.length; k++) {
                          const r = btns[k].getBoundingClientRect();
                          if (e.clientX < r.left + r.width / 2) { idx = k; break; }
                        }
                        setDrop({ kind: 'tabs', gid: g.id, index: idx });
                      }}
                      onDrop={(e) => doDrop(e, drop)}
                      onDoubleClick={(e) => { if ((e.target as HTMLElement).closest('.dock-tab, button')) return; updGroup(g.id, (x) => ({ ...x, collapsed: !x.collapsed })); }}
                    >
                      <button className="dock-chev" title={g.collapsed ? 'Genişlet' : 'Katla'} onClick={() => updGroup(g.id, (x) => ({ ...x, collapsed: !x.collapsed }))}>
                        <svg width="10" height="10" viewBox="0 0 10 10" style={{ transform: g.collapsed ? 'rotate(-90deg)' : undefined }}><path d="M2 3.5 5 6.5 8 3.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
                      </button>
                      <div className="dock-tablist">
                        {g.tabs.map((p, k) => (
                          <div
                            key={p}
                            className={'dock-tab' + (g.active === p ? ' on' : '') + (drop?.kind === 'tabs' && drop.gid === g.id && drop.index === k ? ' ins' : '')}
                            draggable
                            onDragStart={(e) => onDragStartTab(e, p)}
                            onDragEnd={onDragEnd}
                            onClick={() => updGroup(g.id, (x) => ({ ...x, active: p, collapsed: false }))}
                            onAuxClick={(e) => { if (e.button === 1) dock.hidePanel(p); }}
                            onMouseEnter={(e) => {
                              if (g.active === p) return;
                              const r = e.currentTarget.getBoundingClientRect();
                              setTip({ text: label(p), x: r.left + r.width / 2, y: r.bottom + 4 });
                            }}
                            onMouseLeave={() => setTip(null)}
                            onMouseDown={() => setTip(null)}
                            onContextMenu={(e) => {
                              e.preventDefault();
                              setTip(null);
                              setTabMenu({ x: Math.min(e.clientX, window.innerWidth - 210), y: e.clientY, p, gid: g.id });
                            }}
                          >
                            {icon && <span className="dock-tab-ic">{icon(p)}</span>}
                            <span className="dock-tab-label">{label(p)}</span>
                          </div>
                        ))}
                        {drop?.kind === 'tabs' && drop.gid === g.id && drop.index >= g.tabs.length && <span className="dock-tab-ins-end" />}
                      </div>
                      {i === 0 && (
                        <button className="dock-mini" title={side === 'left' ? 'Bu sütunu sağa taşı' : 'Bu sütunu sola taşı'} onClick={() => moveColOther(col)}>
                          {side === 'left' ? '⇥' : '⇤'}
                        </button>
                      )}
                    </header>
                    {!g.collapsed && (
                      <div className="dock-body-wrap">
                        <div className="side-body dock-body">{render(g.active)}</div>
                        {dragging && (
                          <div
                            className={'dock-drop-overlay' + (splitHot ? ` split-${splitHot}` : '')}
                            onDragOver={(e) => { if (accept(e)) setDrop(zoneFor(e, col, g)); }}
                            onDragLeave={() => setDrop(null)}
                            onDrop={(e) => doDrop(e, zoneFor(e, col, g))}
                          >
                            {splitHot && <span className="dock-drop-label">{splitHot === 'before' ? '↑ Üstte ayrı bölme' : '↓ Altta ayrı bölme'}</span>}
                            {colHot && <span className="dock-drop-label">{colHot === 'before' ? '← Yanına yeni sütun' : 'Yanına yeni sütun →'}</span>}
                          </div>
                        )}
                      </div>
                    )}
                  </section>,
                  i < col.groups.length - 1 ? (
                    !g.collapsed && !col.groups[i + 1].collapsed
                      ? <div key={g.id + '-sp'} className="dock-splitter" onPointerDown={(e) => startSplit(e, col, i)} title="Bölmeleri yeniden boyutlandırmak için sürükleyin" />
                      : <div key={g.id + '-sp'} className="dock-splitter static" />
                  ) : null,
                ];
              })}
              {allCollapsed && <div className="dock-fill" />}
            </div>
          </div>
        );
      })}
      {tip && <div className="dock-tip" style={{ left: tip.x, top: tip.y }}>{tip.text}</div>}
      {tabMenu && (() => {
        const grp = (() => { for (const c of cols) for (const gg of c.groups) if (gg.id === tabMenu.gid) return gg; return null; })();
        const others = grp ? grp.tabs.filter((t) => t !== tabMenu.p) : [];
        const item = (text: string, fn: () => void, disabled = false) => (
          <button className="dock-ctx-item" disabled={disabled} onPointerDown={(e) => e.stopPropagation()} onClick={() => { fn(); setTabMenu(null); }}>{text}</button>
        );
        return (
          <div className="dock-ctx" style={{ left: tabMenu.x, top: tabMenu.y }} onPointerDown={(e) => e.stopPropagation()}>
            <div className="dock-ctx-head">{label(tabMenu.p)}</div>
            {item('Bu paneli kapat', () => dock.hidePanel(tabMenu.p))}
            {item('Diğer panelleri kapat', () => others.forEach((t) => dock.hidePanel(t)), !others.length)}
            {grp && item(grp.collapsed ? 'Bölmeyi genişlet' : 'Bölmeyi katla', () => updGroup(grp.id, (x) => ({ ...x, collapsed: !x.collapsed })))}
            <div className="dock-ctx-note">Kapatılan paneller Görünüm → Paneller'den geri açılır.</div>
          </div>
        );
      })()}
    </aside>
  );
}

/** Araç çubuğunu tutup sola, sağa ya da alta taşımak için tutamak + bırakma bölgeleri */
export function useRailDrag(dock: ReturnType<typeof useDockLayout>) {
  const [railDrag, setRailDrag] = useState<{ x: number; y: number; target: RailPos | null } | null>(null);
  const start = (e: React.PointerEvent) => {
    e.preventDefault();
    const pick = (x: number, y: number): RailPos | null => {
      const w = window.innerWidth;
      const h = window.innerHeight;
      if (y > h - 140) return 'bottom';
      if (x < w * 0.25) return 'left';
      if (x > w * 0.75) return 'right';
      return null;
    };
    setRailDrag({ x: e.clientX, y: e.clientY, target: null });
    const move = (ev: PointerEvent) => setRailDrag({ x: ev.clientX, y: ev.clientY, target: pick(ev.clientX, ev.clientY) });
    const up = (ev: PointerEvent) => {
      const t = pick(ev.clientX, ev.clientY);
      if (t) dock.setRail(t);
      setRailDrag(null);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  const overlay = railDrag ? (
    <div className="rail-drop-overlay">
      {(['left', 'right', 'bottom'] as RailPos[]).map((p) => (
        <div key={p} className={`rail-drop ${p}` + (railDrag.target === p ? ' hot' : '')}>
          <span>{p === 'left' ? 'Sola' : p === 'right' ? 'Sağa' : 'Alta'}</span>
        </div>
      ))}
    </div>
  ) : null;
  return { start, overlay };
}
