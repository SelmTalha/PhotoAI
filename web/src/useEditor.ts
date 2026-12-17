import { useCallback, useRef, useState } from 'react';
import type { BgMode, EditorState, GeneratedVariant, Layer, MaskState, Pt } from './types';
import { DEFAULT_ADJUST } from './types';

let idSeq = 0;
export const newId = () => 'L' + Date.now().toString(36) + (idSeq++).toString(36);
let wsSeq = 1;

export function makeLayer(src: HTMLCanvasElement, name: string, extra: Partial<Layer> = {}): Layer {
  return {
    id: newId(), name, src, rev: 0, w: src.width, h: src.height, visible: true, opacity: 1, blend: 'source-over',
    x: src.width / 2, y: src.height / 2, sx: 1, sy: 1, rot: 0, flipX: false, flipY: false, adj: { ...DEFAULT_ADJUST },
    ...extra,
  };
}

export interface Workspace {
  id: string;
  name: string;
  state: EditorState;
  past: EditorState[];
  future: EditorState[];
  mask: MaskState | null;
  lasso: Pt[] | null;
  variants: GeneratedVariant[];
  activeVariant: number;
  lastGenLayerIds: string[];
  lastPrompt: string;
  /** Kaydedildiği .pai dosyası (hiç kaydedilmediyse null) */
  filePath?: string | null;
  /** Son kaydedilen durum: state bundan farklıysa kaydedilmemiş değişiklik var */
  savedState?: EditorState | null;
}

/** Çalışma alanında kaydedilmemiş değişiklik var mı? (boş ve hiç kaydedilmemiş alan sayılmaz) */
export function isWorkspaceDirty(w: Workspace): boolean {
  if (w.savedState === w.state) return false;
  if (!w.filePath && w.state.layers.length === 0) return false;
  return true;
}

/** Açık sekmelerde kullanılmayan en küçük numara: "Çalışma Alanı 1" yoksa önce o açılır. */
function freeWsName(open: { name: string }[]): string {
  const used = new Set(open.map((w) => w.name.trim()));
  let n = 1;
  while (used.has(`Çalışma Alanı ${n}`)) n++;
  return `Çalışma Alanı ${n}`;
}

function makeWorkspace(name?: string, bg: BgMode = 'transparent', w = 1920, h = 1080): Workspace {
  const ws = makeWorkspaceRaw(name, bg, w, h);
  ws.savedState = ws.state;
  return ws;
}

function makeWorkspaceRaw(name: string | undefined, bg: BgMode, w: number, h: number): Workspace {
  const n = wsSeq++;
  return {
    id: 'W' + Date.now().toString(36) + n.toString(36),
    name: name || `Çalışma Alanı ${n}`,
    state: { doc: { w, h }, bg, layers: [], selectedId: null },
    past: [],
    future: [],
    mask: null,
    lasso: null,
    variants: [],
    activeVariant: 0,
    lastGenLayerIds: [],
    lastPrompt: '',
    filePath: null,
    savedState: null,
  };
}

const LIMIT = 80;

/**
 * Çoklu çalışma alanı (sekmeli) + bağımsız geri al/yinele geçmişi.
 * Bir çalışma alanı arka planda AI işlemi çalıştırırken diğerine geçip çalışılabilir.
 */
export function useEditor() {
  const [workspaces, setWorkspaces] = useState<Workspace[]>(() => [makeWorkspace('Çalışma Alanı 1')]);
  const [activeId, setActiveId] = useState<string>(() => workspaces[0].id);
  const wsRef = useRef(workspaces);
  wsRef.current = workspaces;
  const activeIdRef = useRef(activeId);
  activeIdRef.current = activeId;
  const pendingRef = useRef<{ wsId: string; prev: EditorState } | null>(null);

  const activeWs = workspaces.find((w) => w.id === activeId) || workspaces[0];
  const stateRef = useRef<EditorState>(activeWs.state);
  stateRef.current = activeWs.state;

  const updateWs = useCallback((wsId: string, updater: (w: Workspace) => Workspace) => {
    setWorkspaces((prev) => {
      const next = prev.map((w) => (w.id === wsId ? updater(w) : w));
      wsRef.current = next;
      const act = next.find((w) => w.id === activeIdRef.current) || next[0];
      if (act) stateRef.current = act.state;
      return next;
    });
  }, []);

  const applyTo = useCallback((wsId: string, fn: (s: EditorState) => EditorState) => {
    updateWs(wsId, (w) => {
      const next = fn(w.state);
      if (next === w.state) return w;
      if (pendingRef.current && pendingRef.current.wsId === wsId) {
        return { ...w, state: next };
      }
      const past = [...w.past, w.state];
      if (past.length > LIMIT) past.shift();
      return { ...w, state: next, past, future: [] };
    });
  }, [updateWs]);

  const apply = useCallback((fn: (s: EditorState) => EditorState) => {
    applyTo(activeIdRef.current, fn);
  }, [applyTo]);

  const begin = useCallback(() => {
    const id = activeIdRef.current;
    const w = wsRef.current.find((x) => x.id === id);
    if (w && !pendingRef.current) pendingRef.current = { wsId: id, prev: w.state };
  }, []);

  const live = useCallback((fn: (s: EditorState) => EditorState) => {
    const id = activeIdRef.current;
    updateWs(id, (w) => ({ ...w, state: fn(w.state) }));
  }, [updateWs]);

  const end = useCallback(() => {
    const p = pendingRef.current;
    pendingRef.current = null;
    if (!p) return;
    updateWs(p.wsId, (w) => {
      if (w.state === p.prev) return w;
      const past = [...w.past, p.prev];
      if (past.length > LIMIT) past.shift();
      return { ...w, past, future: [] };
    });
  }, [updateWs]);

  const undo = useCallback(() => {
    updateWs(activeIdRef.current, (w) => {
      if (!w.past.length) return w;
      const past = [...w.past];
      const prev = past.pop()!;
      return { ...w, state: prev, past, future: [...w.future, w.state] };
    });
  }, [updateWs]);

  const redo = useCallback(() => {
    updateWs(activeIdRef.current, (w) => {
      if (!w.future.length) return w;
      const future = [...w.future];
      const next = future.pop()!;
      return { ...w, state: next, past: [...w.past, w.state], future };
    });
  }, [updateWs]);

  const addWorkspace = useCallback((bg: BgMode = 'transparent') => {
    const w = makeWorkspace(freeWsName(wsRef.current), bg);
    setWorkspaces((prev) => {
      const next = [...prev, w];
      wsRef.current = next;
      return next;
    });
    activeIdRef.current = w.id;
    stateRef.current = w.state;
    setActiveId(w.id);
    return w;
  }, []);

  /** Bir görüntüyle yeni çalışma alanı açar ve ona geçer (orijinal çalışma alanı olduğu gibi kalır). */
  const addImageWorkspace = useCallback((img: HTMLCanvasElement, name?: string) => {
    const w = makeWorkspace(name || freeWsName(wsRef.current), 'transparent', img.width, img.height);
    const l = makeLayer(img, 'Görsel', { x: img.width / 2, y: img.height / 2 });
    w.state = { ...w.state, layers: [l], selectedId: null };
    w.savedState = undefined;
    setWorkspaces((prev) => {
      const next = [...prev, w];
      wsRef.current = next;
      return next;
    });
    activeIdRef.current = w.id;
    stateRef.current = w.state;
    setActiveId(w.id);
    return w;
  }, []);

  const switchWorkspace = useCallback((id: string) => {
    const target = wsRef.current.find((w) => w.id === id);
    if (!target) return;
    activeIdRef.current = target.id;
    stateRef.current = target.state;
    setActiveId(target.id);
  }, []);

  // Var olan bir çalışma alanını (ör. açılan .pai projesi) sekme olarak ekleyip etkinleştir
  const addWorkspaceFrom = useCallback((w: Workspace) => {
    setWorkspaces((prev) => {
      // Tek ve boş, hiç kaydedilmemiş başlangıç alanı varsa onun yerine aç
      const replaceBlank = prev.length === 1 && prev[0].state.layers.length === 0 && !prev[0].filePath;
      const next = replaceBlank ? [w] : [...prev, w];
      wsRef.current = next;
      return next;
    });
    activeIdRef.current = w.id;
    stateRef.current = w.state;
    setActiveId(w.id);
  }, []);

  const closeWorkspace = useCallback((id: string) => {
    setWorkspaces((prev) => {
      const idx = prev.findIndex((w) => w.id === id);
      let next = prev.filter((w) => w.id !== id);
      // Son sekme kapatılırsa yerine boş bir çalışma alanı aç
      if (!next.length) next = [makeWorkspace(freeWsName([]))];
      wsRef.current = next;
      if (activeIdRef.current === id) {
        const pick = next[Math.max(0, idx - 1)];
        activeIdRef.current = pick.id;
        stateRef.current = pick.state;
        setActiveId(pick.id);
      }
      return next;
    });
  }, []);

  const renameWorkspace = useCallback((id: string, name: string) => {
    const clean = name.trim();
    if (!clean) return;
    updateWs(id, (w) => ({ ...w, name: clean }));
  }, [updateWs]);

  const hydrateWorkspaces = useCallback((list: Workspace[], nextActiveId: string) => {
    if (!list.length) return;
    wsRef.current = list;
    const pick = list.find((w) => w.id === nextActiveId) || list[0];
    activeIdRef.current = pick.id;
    stateRef.current = pick.state;
    setWorkspaces(list);
    setActiveId(pick.id);
  }, []);

  const getWorkspace = useCallback((id: string) => wsRef.current.find((w) => w.id === id) || null, []);

  return {
    workspaces,
    activeWs,
    activeId: activeWs.id,
    state: activeWs.state,
    stateRef,
    wsRef,
    apply,
    applyTo,
    updateWs,
    hydrateWorkspaces,
    getWorkspace,
    begin,
    live,
    end,
    undo,
    redo,
    addWorkspace,
    addWorkspaceFrom,
    addImageWorkspace,
    switchWorkspace,
    closeWorkspace,
    renameWorkspace,
    canUndo: activeWs.past.length > 0,
    canRedo: activeWs.future.length > 0,
  };
}

export type Editor = ReturnType<typeof useEditor>;

export const updateLayer = (id: string, patch: Partial<Layer> | ((l: Layer) => Partial<Layer>)) => (s: EditorState): EditorState => ({
  ...s,
  layers: s.layers.map((l) => (l.id === id ? { ...l, ...(typeof patch === 'function' ? patch(l) : patch) } : l)),
});

export const selectedLayer = (s: EditorState) => s.layers.find((l) => l.id === s.selectedId) || null;
