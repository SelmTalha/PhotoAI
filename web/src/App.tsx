import { useCallback, useEffect, useRef, useState } from 'react';
import Stage from './components/Stage';
import type { BatchPreviewItem, BatchStrip, LivePreview, VariantsBar, View } from './components/Stage';
import LayersPanel from './components/LayersPanel';
import PropertiesPanel from './components/PropertiesPanel';
import AIPanel from './components/AIPanel';
import { AboutModal, APP_COPYRIGHT, ApplyChoiceModal, UpdateModal, ContextMenu, ExpandModal, ImageToPromptModal, Modal, LocalSettingsModal, PreGenModal, RegenObjectModal, SettingsModal, ShutdownModal, UsageModal } from './components/Modals';
import type { ApplyDescribedPayload, ExpandOptions, MenuItem, RegenObjectOptions } from './components/Modals';
import GalleryModal from './components/GalleryModal';
import StatsModal from './components/StatsModal';
import MenuBar from './components/MenuBar';
import FacePanel, { FaceJobCard, FaceResultCard, faceThumb, refreshFaceThumbs } from './components/FacePop';
import type { FaceJob, FaceOpts, FaceResult, FaceSwapReq } from './components/FacePop';
import { ALL_PANELS, DockEdgeZone, DockSideView, useDockLayout, useRailDrag } from './components/Dock';
import type { PanelId } from './components/Dock';
import type { MenuDef } from './components/MenuBar';
import {
  IBrush, IChart, IClose, IDownload, IEraser, IExpand, IFit,
  IGear, ILasso, ILayersSplit, IMask, IMove, IPlus, IPower, IRedo,
  IRegenObj, IRemoveBg, IRemoveObj, IUndo, IUpscale,
} from './components/Icons';
import { isWorkspaceDirty, makeLayer, newId, selectedLayer, updateLayer, useEditor } from './useEditor';
import type { Workspace } from './useEditor';
import type { BgMode, Blend, EditorState, GeneratedVariant, Layer, MaskState, Pt, Tool } from './types';
import { DEFAULT_ADJUST } from './types';
import {
  applyMaskCanvas, base64ToCanvas, clipToBwMask, paintDocIntoLayer, bwMaskBase64ToRedCanvas, canvasToBase64, chromaKey,
  compositeInsideDocMask, eraseDocMaskFromLayer, extractOutsideLayerCanvas, fileToCanvas, layerTouchesDocMask, maskToDocCanvas, finalizeExpandedCanvas, flatten, invertMaskCanvas,
  layerAlphaMaskOnDoc, layerInvertedRedMaskOnDoc, makeCanvas, maskCanvasToBwBase64,
  maskHasPixels, maskStateToDocBwBase64, placeExpanded, placeOver, polygonOnLayer, polygonToMaskCanvas,
  prepareExpandCanvas, prepareLocalExpand, processed, trimCanvas,
} from './imaging';
import { DEFAULT_LOCAL_SETTINGS, FLUX_CHECKPOINT_ID, UPDATE_CHECK_KEY, api, fmtNum, fmtUsd, getDefaultPerfForModel, getModelShortLabel, isFluxModel, translatePreservingEmbeddings } from './api';
import type { AiOp, AiResult, AppUpdateInfo, Config, EngineMode, ProjectFile, RecentProject, StoredLayer, LocalGenSettings, LocalLora, LocalStatus, LoraComboPreset, SavedLoraPreset, SavedPreset, UsageRecord } from './api';

const TOOLS: { id: Tool; label: string; key: string; Icon: (p: { size?: number }) => React.ReactElement }[] = [
  { id: 'move', label: 'Taşı / Dönüştür', key: 'V', Icon: IMove },
  { id: 'lasso', label: 'Kement seçim', key: 'L', Icon: ILasso },
  { id: 'mask', label: 'Maske fırçası (AI bölge)', key: 'M', Icon: IMask },
  { id: 'brush', label: 'Fırça', key: 'B', Icon: IBrush },
  { id: 'eraser', label: 'Silgi', key: 'E', Icon: IEraser },
];

const LOCAL_STORE_KEY = 'photo_ai_local_settings_v5';
function loadLocalSettings(): LocalGenSettings {
  try {
    const raw = localStorage.getItem(LOCAL_STORE_KEY);
    if (raw) return { ...DEFAULT_LOCAL_SETTINGS, ...JSON.parse(raw) };
  } catch {}
  return { ...DEFAULT_LOCAL_SETTINGS };
}

export default function App() {
  const editor = useEditor();
  const { state, activeWs, activeId, workspaces, apply, applyTo, updateWs, undo, redo } = editor;
  const [tool, setTool] = useState<Tool>('move');
  const [view, setView] = useState<View>({ zoom: 1, panX: 0, panY: 0 });
  const [fitSignal, setFitSignal] = useState(0);
  const dock = useDockLayout();
  const [dockDragging, setDockDragging] = useState(false);
  const setRightTab = dock.showPanel;
  const [maskMode, setMaskMode] = useState<'add' | 'erase'>('add');
  const [maskBusy, setMaskBusy] = useState(false);
  const [brush, setBrush] = useState({ size: 36, color: '#ffffff', hardness: 0.8 });
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [config, setConfig] = useState<Config | null>(null);
  const [engine, setEngine] = useState<EngineMode>('local');
  const [localStatus, setLocalStatus] = useState<LocalStatus | null>(null);
  const [localSettings, setLocalSettingsState] = useState<LocalGenSettings>(loadLocalSettings);
  const [autoLayer, setAutoLayer] = useState(true);
  // Obje üret: arka plansız tek özne (saydam PNG). Kapalıyken normal sahne üretilir.
  const [objectOnly, setObjectOnly] = useState(false);
  const [objectQuery, setObjectQuery] = useState('');
  const [promptLang, setPromptLangState] = useState<'tr' | 'en'>(() => (localStorage.getItem('photo_ai_prompt_lang') === 'en' ? 'en' : 'tr'));
  const setPromptLang = useCallback((l: 'tr' | 'en') => {
    setPromptLangState(l);
    try { localStorage.setItem('photo_ai_prompt_lang', l); } catch {}
  }, []);
  const [showSettings, setShowSettings] = useState(false);
  const [showLocalSettings, setShowLocalSettings] = useState(false);
  const [showUsage, setShowUsage] = useState(false);
  const [showShutdown, setShowShutdown] = useState(false);
  const [shutdownDone, setShutdownDone] = useState(false);
  const [showRegenObj, setShowRegenObj] = useState(false);
  const [showImageToPrompt, setShowImageToPrompt] = useState(false);
  /** Görselden İstem'den gelen kompozisyon kılavuzu; yalnızca aktarıldığı çalışma alanında, kaldırılana dek geçerli */
  const [compGuide, setCompGuide] = useState<{ wsId: string; data: string } | null>(null);
  const [itpInitialImg, setItpInitialImg] = useState<{ url: string; name: string } | null>(null);
  const [showGallery, setShowGallery] = useState(false);
  const [showStats, setShowStats] = useState(false);
  const [showAbout, setShowAbout] = useState(false);
  const [showUpdate, setShowUpdate] = useState(false);
  const [updateInfo, setUpdateInfo] = useState<AppUpdateInfo | null>(null);
  // Kapatılmak istenen ama kaydedilmemiş değişikliği olan çalışma alanı
  const [closeAskId, setCloseAskId] = useState<string | null>(null);
  const [recentProjects, setRecentProjects] = useState<RecentProject[]>([]);
  const [savingWs, setSavingWs] = useState<string | null>(null);
  // Katmanlar panelinde Ctrl ile çoklu seçim
  const [multiSel, setMultiSel] = useState<string[]>([]);
  // Silinen katmanlar ve çalışma alanı değişince çoklu seçim temizlenir
  useEffect(() => {
    setMultiSel((m) => {
      const ids = new Set(editor.state.layers.filter((x) => !x.groupId).map((x) => x.id));
      const next = m.filter((x) => ids.has(x));
      return next.length === m.length ? m : next;
    });
  }, [editor.state.layers]);
  useEffect(() => { setMultiSel([]); }, [editor.activeId]);
  // Sol araç çubuğundaki "Nesne ara" açılır kutusu (konumu: düğmenin yanı)
  const [objSearch, setObjSearch] = useState<{ x: number; y: number } | null>(null);
  const [faceJob, setFaceJob] = useState<FaceJob | null>(null);
  const [faceResult, setFaceResult] = useState<FaceResult | null>(null);
  const [faceMemVersion, setFaceMemVersion] = useState(0);
  // AI sonucunu doğrudan görüntüye mi işleyelim, ayrı katman mı? (her seferinde kullanıcıya sorulur)
  const [applyAsk, setApplyAsk] = useState<{ title: string; detail: string; resolve: (m: 'direct' | 'layer' | null) => void } | null>(null);
  const askApply = useCallback((title: string, detail: string) =>
    new Promise<'direct' | 'layer' | null>((resolve) => setApplyAsk({ title, detail, resolve })), []);
  /** Belge koordinatındaki sonucu, altında kalan katmanın piksellerine işler (yeni katman açmaz). */
  const paintResultInto = useCallback((wsId: string, docImg: HTMLCanvasElement, preferId?: string | null) => {
    const st0 = editor.getWorkspace(wsId)?.state;
    if (!st0) return false;
    const pref = preferId ? st0.layers.find((l) => l.id === preferId && l.visible) : undefined;
    const tgt = pref || [...st0.layers].reverse().find((l) => !l.groupId && layerTouchesDocMask(st0.doc, l, docImg));
    if (!tgt) return false;
    applyTo(wsId, (st) => ({
      ...st,
      layers: st.layers.map((l) => (l.id === tgt.id ? { ...l, src: paintDocIntoLayer(l, docImg), rev: l.rev + 1 } : l)),
    }));
    return true;
  }, [applyTo, editor]);
  useEffect(() => {
    if (!objSearch) return;
    const onDown = (e: PointerEvent) => {
      if (!(e.target as HTMLElement).closest('.obj-pop, .toolrail')) setObjSearch(null);
    };
    window.addEventListener('pointerdown', onDown, true);
    return () => window.removeEventListener('pointerdown', onDown, true);
  }, [objSearch]);
  // Otomatik kaydet: açıkken, daha önce .pai olarak kaydedilmiş ve değişmiş projeler belirli aralıkla sessizce kaydedilir
  const [autosave, setAutosaveRaw] = useState<{ enabled: boolean; sec: number }>(() => {
    try { const v = JSON.parse(localStorage.getItem('photo_ai_autosave') || 'null'); if (v && typeof v.sec === 'number') return { enabled: !!v.enabled, sec: v.sec }; } catch {}
    return { enabled: false, sec: 60 };
  });
  const setAutosave = useCallback((v: { enabled: boolean; sec: number }) => {
    setAutosaveRaw(v);
    try { localStorage.setItem('photo_ai_autosave', JSON.stringify(v)); } catch {}
  }, []);
  const [pendingGen, setPendingGen] = useState<{ prompt: string; opts?: { imageSize?: string; replaceLast?: boolean; randomSeed?: boolean } } | null>(null);
  const [expandTarget, setExpandTarget] = useState<{ wsId: string; canvas: HTMLCanvasElement; label: string; ref: Layer; base: Layer | null; source: 'layer' | 'canvas' } | null>(null);
  const [busyByWs, setBusyByWs] = useState<Record<string, AiOp | undefined>>({});
  const [last, setLast] = useState<AiResult | null>(null);
  const [aiSource, setAiSource] = useState<'layer' | 'canvas'>('layer');
  const [toast, setToast] = useState<{ msg: string; err?: boolean } | null>(null);
  const [totals, setTotals] = useState<{ tokens: number; cost: number } | null>(null);
  const [recentLocalRecords, setRecentLocalRecords] = useState<UsageRecord[]>([]);
  const [savedPresets, setSavedPresets] = useState<SavedPreset[]>([]);
  const [savedLoraPresets, setSavedLoraPresets] = useState<SavedLoraPreset[]>([]);
  const [previewImg, setPreviewImg] = useState<{ wsId: string | null; rev: number; img: HTMLImageElement } | null>(null);
  const [batchCompleted, setBatchCompleted] = useState<BatchPreviewItem[]>([]);
  // Bu üretimde biten görseller (yalnızca yeni üretim başlarken sıfırlanır; durdurma/hata anında kurtarmak için)
  const jobCompletedRef = useRef<BatchPreviewItem[]>([]);
  const [batchSelectedSlot, setBatchSelectedSlot] = useState<'live' | number>('live');
  const [editingWsId, setEditingWsId] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const hydratedDefaults = useRef(false);
  const sessionLoaded = useRef(false);
  const layerPngCache = useRef<Map<string, { rev: number; data: string }>>(new Map());
  const clientIdRef = useRef('C' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6));
  const abortRefs = useRef<Map<string, AbortController>>(new Map());
  const lastPreviewRev = useRef(0);
  const fetchedCompletedRef = useRef(0);
  const batchJobTagRef = useRef(1);

  const sel = selectedLayer(state);
  const mask = activeWs.mask;
  const lasso = activeWs.lasso;
  const busy = busyByWs[activeId] || null;
  const isAnyBusy = Object.values(busyByWs).some(Boolean);

  const setMask = useCallback((m: MaskState | null | ((prev: MaskState | null) => MaskState | null)) => {
    updateWs(activeId, (w) => ({ ...w, mask: typeof m === 'function' ? m(w.mask) : m }));
  }, [activeId, updateWs]);

  const setLasso = useCallback((p: Pt[] | null) => {
    updateWs(activeId, (w) => ({ ...w, lasso: p }));
  }, [activeId, updateWs]);

  const setBgMode = useCallback((bg: BgMode) => {
    apply((s) => ({ ...s, bg }));
  }, [apply]);

  const setLocalSettings = useCallback((next: LocalGenSettings) => {
    setLocalSettingsState(next);
    try { localStorage.setItem(LOCAL_STORE_KEY, JSON.stringify(next)); } catch {}
  }, []);

  const notify = useCallback((msg: string, err = false) => {
    setToast({ msg, err });
    window.clearTimeout((notify as unknown as { t?: number }).t);
    (notify as unknown as { t?: number }).t = window.setTimeout(() => setToast(null), err ? 7000 : 3500);
  }, []);

  // Açılışta bir kez: GitHub'da yeni Photo AI sürümü var mı? (Güncellemeler penceresinden kapatılabilir)
  useEffect(() => {
    if (localStorage.getItem(UPDATE_CHECK_KEY) === '0') return;
    const t = setTimeout(() => {
      api.appUpdate().then((i) => {
        setUpdateInfo(i);
        if (i.ok && i.newer) notify(`Yeni Photo AI sürümü var: v${i.latest}. Sağ üstteki “Güncelleme var” düğmesinden kurabilirsiniz.`);
      }).catch(() => {});
    }, 2500);
    return () => clearTimeout(t);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const refreshTotals = useCallback(() => {
    api.usage().then((u) => {
      setTotals({ tokens: u.totals.totalTokens, cost: u.totals.cost });
      setRecentLocalRecords(u.records.filter((r) => r.source === 'local'));
    }).catch(() => {});
  }, []);

  const refreshLocal = useCallback(() => {
    api.localStatus().then((st) => {
      setLocalStatus(st);
      if (st.busy && st.previewRev && st.previewRev !== lastPreviewRev.current) {
        lastPreviewRev.current = st.previewRev;
        const img = new Image();
        const targetWs = st.workspaceId || null;
        const rev = st.previewRev;
        img.onload = () => setPreviewImg({ wsId: targetWs, rev, img });
        img.src = `/api/local/preview?r=${rev}`;
      } else if (!st.busy && lastPreviewRev.current !== 0) {
        lastPreviewRev.current = 0;
        setPreviewImg(null);
      }
      // Çoklu üretimde tamamlanan her görseli ANINDA canlı üretim şeridine ekle
      const compCnt = st.busy ? (st.completedCount || 0) : 0;
      if (st.busy && compCnt > fetchedCompletedRef.current) {
        const startIdx = fetchedCompletedRef.current;
        fetchedCompletedRef.current = compCnt;
        const jobTag = batchJobTagRef.current;
        for (let i = startIdx; i < compCnt; i++) {
          const url = `/api/local/completed/${i}?j=${jobTag}`;
          const im = new Image();
          im.onload = () => {
            if (!jobCompletedRef.current.some((x) => x.index === i)) jobCompletedRef.current = [...jobCompletedRef.current, { index: i, url, img: im }];
            setBatchCompleted((prev) => {
              if (prev.some((x) => x.index === i)) return prev;
              return [...prev, { index: i, url, img: im }].sort((a, b) => a.index - b.index);
            });
          };
          im.src = url;
        }
      } else if (!st.busy && fetchedCompletedRef.current > 0) {
        fetchedCompletedRef.current = 0;
        setBatchCompleted([]);
        setBatchSelectedSlot('live');
      }
      if (st.running && st.defaults && !hydratedDefaults.current) {
        hydratedDefaults.current = true;
        const hasSavedV3 = !!localStorage.getItem(LOCAL_STORE_KEY);
        setLocalSettingsState((prev) => {
          const ckpt = prev.checkpoint && st.checkpoints.includes(prev.checkpoint) ? prev.checkpoint : st.defaults!.checkpoint;
          const availLoras = new Set(st.loras);
          const filteredPrevLoras = prev.loras.filter((l) => availLoras.has(l.name));
          // İlk açılışta (veya eski silinmiş LoRA'lar boşaldıysa) test edilmiş en iyi varsayılan paketi otomatik yükle
          const loras = (hasSavedV3 && filteredPrevLoras.length > 0)
            ? filteredPrevLoras
            : (st.defaults!.loras || []).map((l) => ({ ...l }));
          const styles = (hasSavedV3 && prev.styles.length > 0)
            ? prev.styles
            : (st.defaults!.styles || DEFAULT_LOCAL_SETTINGS.styles);
          const next: LocalGenSettings = {
            ...prev,
            checkpoint: ckpt,
            loras,
            styles,
            cfgScale: hasSavedV3 ? prev.cfgScale : st.defaults!.cfgScale,
            sharpness: hasSavedV3 ? prev.sharpness : st.defaults!.sharpness,
            genAspect: prev.genAspect || '1152*896',
            negativePrompt: hasSavedV3 && prev.negativePrompt ? prev.negativePrompt : st.defaults!.negativePrompt,
          };
          try { localStorage.setItem(LOCAL_STORE_KEY, JSON.stringify(next)); } catch {}
          return next;
        });
      }
    }).catch(() => {});
  }, []);

  useEffect(() => {
    api.config().then((c) => {
      setConfig(c);
      setEngine(c.engine || 'local');
    }).catch(() => notify('Arka uca ulaşılamadı — AI özellikleri kapalı. Elle düzenleme çalışır.', true));
    refreshTotals();
    refreshLocal();
    api.listPresets().then((r) => setSavedPresets(r.presets || [])).catch(() => {});
    api.listLoraPresets().then((r) => setSavedLoraPresets(r.presets || [])).catch(() => {});

    // Kalıcı oturum hafızasını (tüm çalışma alanları + katmanlar) geri yükle
    api.loadSession().then(async ({ session }) => {
      if (session && Array.isArray(session.workspaces) && session.workspaces.length) {
        const restored: Workspace[] = [];
        for (const sw of session.workspaces) {
          const layers: Layer[] = [];
          for (const sl of sw.layers || []) {
            let c: HTMLCanvasElement;
            if (sl.data) {
              try {
                c = await base64ToCanvas(sl.data, 'image/png');
                layerPngCache.current.set(sl.id, { rev: 0, data: sl.data });
              } catch {
                c = makeCanvas(sl.w || 64, sl.h || 64);
              }
            } else {
              c = makeCanvas(sl.w || 64, sl.h || 64);
            }
            layers.push({
              id: sl.id,
              name: sl.name,
              src: c,
              rev: 0,
              w: c.width,
              h: c.height,
              visible: sl.visible !== false,
              opacity: typeof sl.opacity === 'number' ? sl.opacity : 1,
              blend: (sl.blend as Blend) || 'source-over',
              x: sl.x,
              y: sl.y,
              sx: sl.sx,
              sy: sl.sy,
              rot: sl.rot || 0,
              flipX: !!sl.flipX,
              flipY: !!sl.flipY,
              adj: { ...DEFAULT_ADJUST, ...(sl.adj || {}) },
              groupOf: sl.groupOf, groupOpen: !!sl.groupOpen, groupId: sl.groupId, prevVisible: sl.prevVisible,
            });
          }
          restored.push({
            id: sw.id,
            name: sw.name || 'Çalışma Alanı',
            state: {
              doc: sw.doc && sw.doc.w > 0 && sw.doc.h > 0 ? { w: sw.doc.w, h: sw.doc.h } : { w: 1920, h: 1080 },
              // Tuval artık varsayılan olarak saydam; eski oturumlardaki beyaz varsayılan taşınmaz
              bg: 'transparent',
              layers,
              selectedId: sw.selectedId || layers[layers.length - 1]?.id || null,
            },
            past: [],
            future: [],
            mask: null,
            lasso: null,
            variants: [],
            activeVariant: 0,
            lastGenLayerIds: sw.lastGenLayerIds || [],
            lastPrompt: sw.lastPrompt || '',
            filePath: sw.filePath || null,
          });
          // Kaydedilmemiş değişiklik bilgisi yeniden başlatmadan sonra da korunur
          const last = restored[restored.length - 1];
          last.savedState = sw.dirty ? null : last.state;
        }
        if (restored.length) {
          editor.hydrateWorkspaces(restored, session.activeId || restored[0].id);
          setFitSignal((n) => n + 1);
        }
      }
      sessionLoaded.current = true;
    }).catch(() => { sessionLoaded.current = true; });
  }, [notify, refreshLocal, refreshTotals, editor.hydrateWorkspaces]);

  // Tüm çalışma alanlarını ve katmanları otomatik olarak kalıcı hafızaya kaydet
  useEffect(() => {
    if (!sessionLoaded.current) return;
    const t = window.setTimeout(() => {
      const payload = {
        activeId,
        workspaces: workspaces.map((w) => ({
          id: w.id,
          name: w.name,
          doc: w.state.doc,
          bg: w.state.bg,
          selectedId: w.state.selectedId,
          lastPrompt: w.lastPrompt,
          lastGenLayerIds: w.lastGenLayerIds,
          filePath: w.filePath || null,
          dirty: isWorkspaceDirty(w),
          layers: w.state.layers.map((l) => {
            const cached = layerPngCache.current.get(l.id);
            let data: string | undefined;
            if (!cached || cached.rev !== l.rev) {
              data = canvasToBase64(l.src);
              layerPngCache.current.set(l.id, { rev: l.rev, data });
            }
            return {
              id: l.id, name: l.name, w: l.w, h: l.h, visible: l.visible, opacity: l.opacity,
              blend: l.blend, x: l.x, y: l.y, sx: l.sx, sy: l.sy, rot: l.rot,
              flipX: l.flipX, flipY: l.flipY, adj: l.adj, data, groupOf: l.groupOf, groupOpen: l.groupOpen, groupId: l.groupId, prevVisible: l.prevVisible,
            };
          }),
        })),
      };
      api.saveSession(payload).catch(() => {});
    }, 650);
    return () => window.clearTimeout(t);
  }, [workspaces, activeId]);

  // Pencere açık kalp atışı + pencere çarpı (X) ile kapatılınca tray.ps1'e onay penceresi tetikle
  useEffect(() => {
    const cid = clientIdRef.current;
    const ping = () => api.clientPing(cid).then(async (r) => {
      const files = r?.openFiles || [];
      if (!files.length) return;
      // Oturum geri yüklemesi bitmeden açılırsa geri yükleme onu ezer: önce bitmesini bekle
      for (let i = 0; i < 100 && !sessionLoaded.current; i++) await new Promise((res) => setTimeout(res, 100));
      for (const f of files) await openProjectRef.current(f);
    });
    ping();
    const id = window.setInterval(ping, 1500);
    const onClose = () => {
      try {
        const blob = new Blob([JSON.stringify({ id: cid })], { type: 'application/json' });
        navigator.sendBeacon('/api/client/closed', blob);
      } catch {}
    };
    window.addEventListener('pagehide', onClose);
    window.addEventListener('beforeunload', onClose);
    return () => {
      window.clearInterval(id);
      window.removeEventListener('pagehide', onClose);
      window.removeEventListener('beforeunload', onClose);
    };
  }, []);

  useEffect(() => {
    if (engine !== 'local') return;
    const active = isAnyBusy || maskBusy || !!localStatus?.busy;
    const booting = !!localStatus?.starting;
    const ms = active ? 250 : booting ? 1000 : 8000;
    const id = window.setInterval(refreshLocal, ms);
    return () => window.clearInterval(id);
  }, [engine, isAnyBusy, maskBusy, localStatus?.starting, localStatus?.busy, refreshLocal]);

  useEffect(() => {
    setFitSignal((n) => n + 1);
  }, [activeId]);

  useEffect(() => {
    const up = () => editor.end();
    window.addEventListener('pointerup', up);
    return () => window.removeEventListener('pointerup', up);
  }, [editor.end]);

  const startLocal = async () => {
    try {
      const st = await api.localStart();
      setLocalStatus(st);
      notify('Yerel Fooocus GPU motoru başlatılıyor…');
    } catch (e) {
      notify((e as Error).message, true);
    }
  };

  /** Çoklu üretim durdurulduğunda o ana kadar biten görselleri çalışma alanına varyant olarak ekler. */
  const keepPartialBatch = (wsId: string, items: BatchPreviewItem[]) => {
    const done = items.filter((x) => x.img && x.img.naturalWidth > 0).sort((a, b) => a.index - b.index);
    if (!done.length || !editor.getWorkspace(wsId)) return 0;
    const prompt = editor.getWorkspace(wsId)?.lastPrompt || '';
    const short = prompt.slice(0, 24) || 'Oluşturulan';
    const canvases = done.map((x) => {
      const c = makeCanvas(x.img.naturalWidth, x.img.naturalHeight);
      c.getContext('2d')!.drawImage(x.img, 0, 0);
      return c;
    });
    const genDoc = { w: canvases[0].width, h: canvases[0].height };
    const newLayers: Layer[] = [];
    const variants: GeneratedVariant[] = [];
    canvases.forEach((c, i) => {
      const l = makeLayer(c, `${short} #${done[i].index + 1}`, { x: genDoc.w / 2, y: genDoc.h / 2, visible: i === 0 });
      newLayers.push(l);
      variants.push({ id: l.id, thumb: c.toDataURL('image/jpeg', 0.85), layerIds: [l.id], prompt });
    });
    applyTo(wsId, (st) => {
      const dx = (genDoc.w - st.doc.w) / 2, dy = (genDoc.h - st.doc.h) / 2;
      const layers = [...st.layers.map((x) => (dx || dy ? { ...x, x: x.x + dx, y: x.y + dy } : x)), ...newLayers];
      return { ...st, doc: { ...genDoc }, layers, selectedId: null };
    });
    updateWs(wsId, (w) => ({ ...w, variants, activeVariant: 0, lastGenLayerIds: newLayers.map((l) => l.id) }));
    setFitSignal((n) => n + 1);
    return done.length;
  };

  const interruptLocal = async () => {
    // Durdurulan çoklu üretimin biten görselleri kaybolmasın
    const genWs = Object.entries(busyByWs).find(([, op]) => op === 'generate')?.[0] || localStatus?.workspaceId || null;
    const kept = genWs && jobCompletedRef.current.length ? keepPartialBatch(genWs, jobCompletedRef.current) : 0;
    jobCompletedRef.current = [];
    abortRefs.current.forEach((ctrl) => { try { ctrl.abort(); } catch {} });
    abortRefs.current.clear();
    setBusyByWs({});
    setMaskBusy(false);
    setPreviewImg(null);
    lastPreviewRev.current = 0;
    fetchedCompletedRef.current = 0;
    setBatchCompleted([]);
    setBatchSelectedSlot('live');
    setLocalStatus((s) => (s ? { ...s, busy: false, progress: 0, status: 'Hazır' } : s));
    await api.localInterrupt().catch(() => {});
    notify(kept ? `Üretim durduruldu · biten ${kept} görsel çalışma alanına eklendi.` : 'İşlem durduruldu.');
  };

  const openOutputFolder = () => {
    api.openOutput().catch((e) => notify((e as Error).message, true));
  };

  const handleShutdownAll = async () => {
    setShowShutdown(false);
    setShutdownDone(true);
    try { await api.shutdown(); } catch {}
    try { window.close(); } catch {}
  };

  const handleWindowOnly = () => {
    setShowShutdown(false);
    window.close();
  };

  // ---------- Katman işlemleri ----------
  const addCanvases = useCallback(async (canvases: { c: HTMLCanvasElement; name: string }[], at?: Pt) => {
    apply((s) => {
      const added = canvases.map(({ c, name }) => {
        const k = Math.min(1, (s.doc.w * 0.95) / c.width, (s.doc.h * 0.95) / c.height);
        const pos = s.layers.length ? at : undefined;
        return makeLayer(c, name, { x: pos?.x ?? s.doc.w / 2, y: pos?.y ?? s.doc.h / 2, sx: k, sy: k });
      });
      return { ...s, layers: [...s.layers, ...added], selectedId: added[added.length - 1]?.id ?? s.selectedId };
    });
    // İçe aktarılan görselin boyutunu otomatik olarak Görsel Üretim Boyutu'na eşle!
    const first = canvases[0]?.c;
    if (first && first.width >= 64 && first.height >= 64) {
      const w = Math.max(256, Math.min(4096, Math.round(first.width)));
      const h = Math.max(256, Math.min(4096, Math.round(first.height)));
      setLocalSettingsState((prev) => {
        const next: LocalGenSettings = {
          ...prev,
          useCustomSize: true,
          customWidth: w,
          customHeight: h,
          genAspect: `${w}*${h}`,
        };
        try { localStorage.setItem(LOCAL_STORE_KEY, JSON.stringify(next)); } catch {}
        return next;
      });
      notify(`Görsel eklendi (${w}×${h} px) — üretim boyutu otomatik bu ölçüye ayarlandı.`);
    }
  }, [apply, notify]);

  const onFiles = useCallback(async (files: File[], at?: Pt) => {
    try {
      const cs = await Promise.all(files.map(async (f) => ({ c: await fileToCanvas(f), name: f.name.replace(/\.[^.]+$/, '') })));
      addCanvases(cs, at);
    } catch (e) { notify((e as Error).message, true); }
  }, [addCanvases, notify]);

  const deleteSelected = useCallback(() => {
    const s = editor.stateRef.current;
    const l = selectedLayer(s);
    if (!l) return;
    if (lasso) {
      apply(updateLayer(l.id, { src: polygonOnLayer(l, lasso, 'erase'), rev: l.rev + 1 }));
      return;
    }
    apply((st) => {
      const idx = st.layers.findIndex((x) => x.id === l.id);
      // Birleştirme siliniyorsa içindeki gizli parçalar da gider
      const layers = st.layers.filter((x) => x.id !== l.id && !(l.groupOf && x.groupId === l.groupOf));
      return { ...st, layers, selectedId: layers.filter((x) => !x.groupId)[Math.max(0, idx - 1)]?.id ?? layers.filter((x) => !x.groupId).pop()?.id ?? null };
    });
  }, [apply, editor.stateRef, lasso]);

  const duplicate = useCallback(() => {
    const l = selectedLayer(editor.stateRef.current);
    if (!l) return;
    const copy: Layer = { ...l, id: newId(), name: l.name + ' kopya', x: l.x + 16, y: l.y + 16 };
    apply((s) => {
      const i = s.layers.findIndex((x) => x.id === l.id);
      const layers = [...s.layers];
      layers.splice(i + 1, 0, copy);
      return { ...s, layers, selectedId: copy.id };
    });
  }, [apply, editor.stateRef]);

  const moveLayer = useCallback((dir: 1 | -1 | 'top' | 'bottom') => {
    apply((s) => {
      const i = s.layers.findIndex((x) => x.id === s.selectedId);
      if (i < 0) return s;
      const layers = [...s.layers];
      const [m] = layers.splice(i, 1);
      const to = dir === 'top' ? layers.length : dir === 'bottom' ? 0 : Math.max(0, Math.min(layers.length, i + dir));
      if (to === i) return s;
      layers.splice(to, 0, m);
      return { ...s, layers };
    });
  }, [apply]);

  const addBlank = () => {
    const s = editor.stateRef.current;
    const l = makeLayer(makeCanvas(s.doc.w, s.doc.h), 'Katman ' + (s.layers.length + 1));
    apply((st) => ({ ...st, layers: [...st.layers, l], selectedId: l.id }));
  };

  const selectionToLayer = (cut: boolean) => {
    const l = selectedLayer(editor.stateRef.current);
    if (!l || !lasso) return;
    const piece = polygonOnLayer(l, lasso, 'keep');
    const nl = makeLayer(piece, l.name + ' parça', { ...placeOver(l, piece, true), opacity: l.opacity, adj: { ...l.adj }, blend: l.blend });
    apply((s: EditorState) => {
      let layers = s.layers;
      if (cut) layers = layers.map((x) => (x.id === l.id ? { ...x, src: polygonOnLayer(l, lasso, 'erase'), rev: x.rev + 1 } : x));
      const i = layers.findIndex((x) => x.id === l.id);
      layers = [...layers];
      layers.splice(i + 1, 0, nl);
      return { ...s, layers, selectedId: nl.id };
    });
    setLasso(null);
    setTool('move');
  };

  const selectionToMask = () => {
    const l = selectedLayer(editor.stateRef.current);
    if (!l || !lasso) return;
    const mc = polygonToMaskCanvas(l, lasso);
    setMask({ layerId: l.id, canvas: mc, rev: (mask?.rev || 0) + 1 });
    setLasso(null);
    setTool('mask');
    notify('Kement seçimi maskeye çevrildi — fırçayla düzeltebilir veya AI ile düzenleyebilirsiniz.');
  };

  const maskToLayer = (cut: boolean) => {
    const s = editor.stateRef.current;
    if (!mask || !maskHasPixels(mask.canvas)) { notify('Önce bir alan maskeleyin.', true); return; }
    const l = mask.layerId ? s.layers.find((x) => x.id === mask.layerId) || null : null;
    if (l) {
      const piece = applyMaskCanvas(processed(l), mask.canvas, 'keep');
      const nl = makeLayer(piece, l.name + ' (maske)', { ...placeOver(l, piece, true), opacity: l.opacity, blend: l.blend });
      apply((st) => {
        let layers = st.layers;
        if (cut) layers = layers.map((x) => (x.id === l.id ? { ...x, src: applyMaskCanvas(l.src, mask.canvas, 'erase'), rev: x.rev + 1 } : x));
        const i = layers.findIndex((x) => x.id === l.id);
        layers = [...layers];
        layers.splice(i + 1, 0, nl);
        return { ...st, layers, selectedId: nl.id };
      });
    } else {
      if (!s.layers.length) return;
      const flat = flatten(s.doc, s.layers);
      const piece = applyMaskCanvas(flat, mask.canvas, 'keep');
      const ref = makeLayer(flat, 'tuval', { x: s.doc.w / 2, y: s.doc.h / 2 });
      const nl = makeLayer(piece, 'Maske parçası', placeOver(ref, piece, true));
      apply((st) => ({ ...st, layers: [...st.layers, nl], selectedId: nl.id }));
    }
    setMask(null);
    setTool('move');
    notify(cut ? 'Maskeli alan yeni katmana kesildi.' : 'Maskeli alan yeni katmana ayrıldı.');
  };

  const runAutoMask = async (mode: 'subject' | 'object', objectPrompt?: string) => {
    const wsId = activeId;
    const s = editor.stateRef.current;
    const base = selectedLayer(s);
    let srcCanvas: HTMLCanvasElement;
    let targetLayerId: string | null = null;
    if (aiSource === 'canvas' || !base) {
      if (!s.layers.length) { notify('Maskelemek için önce bir görsel ekleyin.', true); return; }
      srcCanvas = flatten(s.doc, s.layers, s.bg === 'white' ? '#ffffff' : undefined);
      targetLayerId = null;
    } else {
      srcCanvas = processed(base);
      targetLayerId = base.id;
    }
    setMaskBusy(true);
    try {
      const res = await api.localMask({
        image: canvasToBase64(srcCanvas),
        mode,
        objectPrompt,
        samModel: localSettings.samModel,
        erodeDilate: localSettings.erodeDilate,
      });
      const redCanvas = await bwMaskBase64ToRedCanvas(res.mask, srcCanvas.width, srcCanvas.height);
      updateWs(wsId, (w) => ({ ...w, mask: { layerId: targetLayerId, canvas: redCanvas, rev: (w.mask?.rev || 0) + 1 } }));
      setTool('mask');
      notify(mode === 'subject'
        ? 'Ana nesne ekran kartıyla maskelendi — gerekirse Maske Fırçası (M) ile düzeltin.'
        : `"${objectPrompt}" bulundu (${res.detections} bölge) — gerekirse fırçayla düzeltin.`);
    } catch (e) {
      notify((e as Error).message, true);
    } finally {
      setMaskBusy(false);
    }
  };

  // Yalnızca kayıt klasörüne (Resimler\PhotoAI\YYYY-AA-GG) kaydet — İndirilenler'e kopya atma!
  const exportPng = async () => {
    const s = editor.stateRef.current;
    const flat = flatten(s.doc, s.layers, s.bg === 'white' ? '#ffffff' : undefined);
    try {
      const res = await api.saveExport(canvasToBase64(flat), activeWs.name);
      const file = res.files?.[0] || 'Resimler\\PhotoAI';
      notify(`Kaydedildi: ${file}`);
    } catch (e) {
      notify((e as Error).message, true);
    }
  };

  // Seçilen konuma (Masaüstü vb.) seçilen biçimde görsel yazar; kopyası galeriye eklenir
  const writeImageTo = async (target: string, canvas: HTMLCanvasElement) => {
    const ext = (target.split('.').pop() || 'png').toLowerCase();
    let data: string;
    if (ext === 'png') data = canvasToBase64(canvas);
    else {
      // JPEG saydamlık taşımaz: beyaz zemine bas
      const c = makeCanvas(canvas.width, canvas.height);
      const g = c.getContext('2d')!;
      if (ext !== 'webp') { g.fillStyle = '#ffffff'; g.fillRect(0, 0, c.width, c.height); }
      g.drawImage(canvas, 0, 0);
      data = c.toDataURL(ext === 'webp' ? 'image/webp' : 'image/jpeg', 0.95).split(',')[1];
    }
    const res = await api.imageWrite(target, data);
    notify(`Dışa aktarıldı: ${res.path}`);
  };
  const exportToLocation = async () => {
    const s = editor.stateRef.current;
    try {
      const r = await api.projectDialog('save', activeWs.name, 'image');
      if (!r.path) return;
      await writeImageTo(r.path, flatten(s.doc, s.layers, s.bg === 'white' ? '#ffffff' : undefined));
    } catch (e) {
      notify((e as Error).message, true);
    }
  };

  const exportLayerPng = async (l: Layer) => {
    try {
      const res = await api.saveExport(canvasToBase64(processed(l)), l.name);
      const file = res.files?.[0] || 'Resimler\\PhotoAI';
      notify(`Katman kaydedildi: ${file}`);
    } catch (e) {
      notify((e as Error).message, true);
    }
  };

  // ---------- Photo AI projeleri (.pai) ----------
  const layerToStored = (l: Layer): Omit<StoredLayer, 'data'> => ({
    id: l.id, name: l.name, w: l.w, h: l.h, visible: l.visible, opacity: l.opacity,
    blend: l.blend, x: l.x, y: l.y, sx: l.sx, sy: l.sy, rot: l.rot, flipX: l.flipX, flipY: l.flipY, adj: l.adj, groupOf: l.groupOf, groupOpen: l.groupOpen, groupId: l.groupId, prevVisible: l.prevVisible,
  });
  const layerPngData = (l: Layer): string => {
    const cached = layerPngCache.current.get(l.id);
    if (cached && cached.rev === l.rev && cached.data) return cached.data;
    const data = canvasToBase64(l.src);
    layerPngCache.current.set(l.id, { rev: l.rev, data });
    return data;
  };
  const refreshRecent = useCallback(() => {
    api.projectRecent().then((r) => setRecentProjects(r.recent || [])).catch(() => {});
  }, []);
  useEffect(() => { refreshRecent(); }, [refreshRecent]);

  const baseName = (p: string) => p.split(/[\\/]/).pop()!.replace(/\.pai$/i, '');

  /** Çalışma alanını .pai olarak kaydeder. Başarılıysa true döner (iptal edilirse false). */
  const saveWorkspace = async (wsId: string, saveAs = false, silent = false): Promise<boolean> => {
    const w = editor.getWorkspace(wsId);
    if (!w) return false;
    let target = !saveAs && w.filePath ? w.filePath : null;
    try {
      if (!target) {
        const r = await api.projectDialog('save', w.name, saveAs ? 'any' : 'pai');
        if (!r.path) return false;
        target = r.path;
      }
      // Farklı kaydet'te görsel biçimi seçildiyse: proje değil, düzleştirilmiş görsel kaydedilir
      if (!/\.pai$/i.test(target)) {
        const st = w.state;
        await writeImageTo(target, flatten(st.doc, st.layers, st.bg === 'white' ? '#ffffff' : undefined));
        return true;
      }
      setSavingWs(wsId);
      const snap = w.state; // kaydedilen anın durumu (sonradan yapılan değişiklikler "kaydedilmemiş" sayılır)
      const layers: Record<string, string> = {};
      for (const l of snap.layers) layers[l.id] = layerPngData(l);
      const flat = flatten(snap.doc, snap.layers, snap.bg === 'white' ? '#ffffff' : undefined);
      const k = Math.min(1, 512 / Math.max(flat.width, flat.height));
      const pv = makeCanvas(Math.max(1, Math.round(flat.width * k)), Math.max(1, Math.round(flat.height * k)));
      pv.getContext('2d')!.drawImage(flat, 0, 0, pv.width, pv.height);
      const name = baseName(target);
      const project: ProjectFile = {
        name, doc: snap.doc, bg: snap.bg, selectedId: snap.selectedId,
        lastPrompt: w.lastPrompt, lastGenLayerIds: w.lastGenLayerIds,
        layers: snap.layers.map(layerToStored), savedAt: new Date().toISOString(), app: 'Photo AI',
      };
      const res = await api.projectSave({ path: target, project, layers, preview: canvasToBase64(pv) });
      const finalPath = res.path;
      updateWs(wsId, (cur) => ({ ...cur, filePath: finalPath, savedState: snap, name }));
      if (!silent) { notify(`Kaydedildi: ${finalPath}`); refreshRecent(); }
      return true;
    } catch (e) {
      notify((e as Error).message, true);
      return false;
    } finally {
      setSavingWs(null);
    }
  };

  const openProjectPath = async (path: string) => {
    const already = editor.wsRef.current.find((w) => w.filePath && w.filePath.toLowerCase() === path.toLowerCase());
    if (already) { editor.switchWorkspace(already.id); notify(`Zaten açık: ${already.name}`); return; }
    try {
      const { project, layers: data } = await api.projectOpen(path);
      const layers: Layer[] = [];
      for (const sl of project.layers || []) {
        let c: HTMLCanvasElement;
        const b64 = data[sl.id];
        try { c = b64 ? await base64ToCanvas(b64, 'image/png') : makeCanvas(sl.w || 64, sl.h || 64); } catch { c = makeCanvas(sl.w || 64, sl.h || 64); }
        if (b64) layerPngCache.current.set(sl.id, { rev: 0, data: b64 });
        layers.push({
          id: sl.id, name: sl.name, src: c, rev: 0, w: c.width, h: c.height,
          visible: sl.visible !== false, opacity: typeof sl.opacity === 'number' ? sl.opacity : 1,
          blend: (sl.blend as Blend) || 'source-over', x: sl.x, y: sl.y, sx: sl.sx, sy: sl.sy,
          rot: sl.rot || 0, flipX: !!sl.flipX, flipY: !!sl.flipY, adj: { ...DEFAULT_ADJUST, ...(sl.adj || {}) }, groupOf: sl.groupOf, groupOpen: !!sl.groupOpen, groupId: sl.groupId, prevVisible: sl.prevVisible,
        });
      }
      const st: EditorState = {
        doc: project.doc?.w > 0 ? { w: project.doc.w, h: project.doc.h } : { w: 1920, h: 1080 },
        bg: project.bg === 'white' ? 'white' : 'transparent',
        layers,
        selectedId: project.selectedId && layers.some((l) => l.id === project.selectedId) ? project.selectedId : layers[layers.length - 1]?.id || null,
      };
      const ws: Workspace = {
        id: 'W' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
        name: baseName(path), state: st, past: [], future: [], mask: null, lasso: null,
        variants: [], activeVariant: 0, lastGenLayerIds: project.lastGenLayerIds || [], lastPrompt: project.lastPrompt || '',
        filePath: path, savedState: st,
      };
      editor.addWorkspaceFrom(ws);
      setFitSignal((n) => n + 1);
      notify(`Proje açıldı: ${ws.name} · ${layers.length} katman`);
      refreshRecent();
    } catch (e) {
      notify((e as Error).message, true);
    }
  };
  const openProjectRef = useRef(openProjectPath);
  openProjectRef.current = openProjectPath;

  const openProjectDialog = async () => {
    try {
      const r = await api.projectDialog('open');
      if (r.path) await openProjectPath(r.path);
    } catch (e) {
      notify((e as Error).message, true);
    }
  };

  const saveWorkspaceRef = useRef(saveWorkspace);
  saveWorkspaceRef.current = saveWorkspace;
  const autosaveBusy = useRef(false);
  useEffect(() => {
    if (!autosave.enabled) return;
    const t = window.setTimeout(async () => {
      if (autosaveBusy.current) return;
      autosaveBusy.current = true;
      try {
        for (const w of editor.wsRef.current) {
          if (w.filePath && isWorkspaceDirty(w)) await saveWorkspaceRef.current(w.id, false, true);
        }
      } finally { autosaveBusy.current = false; }
    }, Math.max(5, autosave.sec) * 1000);
    return () => window.clearTimeout(t);
  }, [workspaces, autosave, editor.wsRef]);

  /** Kapatmadan önce kaydedilmemiş değişiklik varsa sor */
  const requestCloseWorkspace = (id: string) => {
    const w = editor.getWorkspace(id);
    if (w && isWorkspaceDirty(w)) setCloseAskId(id);
    else editor.closeWorkspace(id);
  };

  // ---------- Yapay zekâ ----------
  const openExpand = useCallback((forceLayer?: Layer) => {
    const wsId = activeId;
    const s = editor.stateRef.current;
    if (forceLayer) {
      setExpandTarget({ wsId, canvas: processed(forceLayer), label: forceLayer.name, ref: forceLayer, base: forceLayer, source: 'layer' });
      return;
    }
    if (aiSource === 'canvas') {
      if (!s.layers.length) { notify('Genişletmek için önce bir görsel ekleyin.', true); return; }
      const flat = flatten(s.doc, s.layers, s.bg === 'white' ? '#ffffff' : undefined);
      setExpandTarget({ wsId, canvas: flat, label: 'Tüm alan', ref: makeLayer(flat, 'tuval', { x: s.doc.w / 2, y: s.doc.h / 2 }), base: null, source: 'canvas' });
      return;
    }
    const base = selectedLayer(s);
    if (!base) { notify('Genişletmek için önce bir katman seçin.', true); return; }
    setExpandTarget({ wsId, canvas: processed(base), label: base.name, ref: base, base, source: 'layer' });
  }, [activeId, aiSource, editor.stateRef, notify]);

  const applyExpandedLayer = useCallback((wsId: string, newLayer: Layer, target: { base: Layer | null; source: 'layer' | 'canvas' }) => {
    applyTo(wsId, (st) => {
      let layers = [...st.layers];
      let at = target.source === 'layer' && target.base ? layers.findIndex((x) => x.id === target.base!.id) + 1 : layers.length;
      if (at <= 0) at = layers.length;
      layers.splice(at, 0, newLayer);
      if (target.source === 'layer' && target.base) {
        layers = layers.map((x) => (x.id === target.base!.id ? { ...x, visible: false } : x));
      } else if (target.source === 'canvas') {
        layers = layers.map((x) => (x.id === newLayer.id ? x : { ...x, visible: false }));
      }
      return { ...st, layers, selectedId: newLayer.id };
    });
  }, [applyTo]);

  // Sağ tık: Seçili obje katmanının DIŞINI ters seçim maskesi yap (etraftaki alanı koruyup/düzenlemek için)
  const invertLayerSelectionToMask = useCallback((l: Layer) => {
    const s = editor.stateRef.current;
    const invCanvas = layerInvertedRedMaskOnDoc(s.doc, l);
    setMask({ layerId: null, canvas: invCanvas, rev: (mask?.rev || 0) + 1, invertOf: l.id });
    setAiSource('canvas');
    setTool('mask');
    notify(`"${l.name}" dışındaki tüm alan seçildi (Ters seçim) — düzenleyebilir veya ayrı katmana ayırabilirsiniz.`);
  }, [editor.stateRef, mask?.rev, notify, setMask]);

  // Sağ tık: Seçili objenin DIŞINDA kalan alanı tek tıkla ayrı katman yap (obje dokunulmadan renk/ışık ayarı için!)
  const extractOutsideToLayer = useCallback((l: Layer) => {
    const s = editor.stateRef.current;
    const outCanvas = extractOutsideLayerCanvas(s.doc, s.layers, l, s.bg === 'white' ? '#ffffff' : undefined);
    const outsideLayer = makeLayer(outCanvas, `${l.name} dışı (çevre)`, { x: s.doc.w / 2, y: s.doc.h / 2 });
    apply((st) => {
      const idx = st.layers.findIndex((x) => x.id === l.id);
      const layers = st.layers.map((x) => (x.id === l.id ? x : { ...x, visible: false }));
      layers.splice(Math.max(0, idx), 0, outsideLayer);
      return { ...st, layers, selectedId: outsideLayer.id };
    });
    setRightTab('props');
    notify(`"${l.name}" dışındaki çevre ayrı katmana ayrıldı — Özellikler & Renk sekmesinden bağımsız ayarlayabilirsiniz.`);
  }, [apply, editor.stateRef, notify]);

  // ---------- Maske / ters seçim etkinken Özellikler ayarları: önce seçili alanı ayrı katmana al ----------
  // (Böylece opaklık, ışık, renk ayarları yalnızca seçili/ters seçili alana uygulanır; gerisi dokunulmadan kalır.)
  const isolateMaskToLayer = useCallback((): string | null => {
    const m = mask;
    if (!m || !maskHasPixels(m.canvas)) return null;
    const s = editor.stateRef.current;
    const maskLayer = m.layerId ? s.layers.find((x) => x.id === m.layerId) || null : null;
    const docMask = maskToDocCanvas(s.doc, m.canvas, maskLayer);
    const affected = s.layers.filter((x) => !x.groupId && x.visible && x.id !== m.invertOf && layerTouchesDocMask(s.doc, x, docMask));
    if (!affected.length) { notify('Maskeli alanda düzenlenecek piksel yok.', true); return null; }
    const inside = compositeInsideDocMask(s.doc, affected, docMask);
    const t = trimCanvas(inside);
    if (!t) return null;
    const nl = makeLayer(t.canvas, m.invertOf ? `${s.layers.find((x) => x.id === m.invertOf)?.name || 'Obje'} dışı (seçili alan)` : 'Seçili alan', {
      x: t.ox + t.canvas.width / 2, y: t.oy + t.canvas.height / 2,
    });
    const ids = new Set(affected.map((x) => x.id));
    apply((st) => {
      const layers = st.layers.map((x) => (ids.has(x.id) ? { ...x, src: eraseDocMaskFromLayer(x, docMask), rev: x.rev + 1 } : x));
      // Etkilenen en üstteki katmanın hemen üstüne koy (ters seçimde obje yine önde kalır)
      let top = -1;
      layers.forEach((x, i) => { if (ids.has(x.id)) top = i; });
      layers.splice(top + 1, 0, nl);
      return { ...st, layers, selectedId: nl.id };
    });
    setMask(null);
    setTool('move');
    notify('Seçili alan ayrı katmana alındı — ayarlar artık yalnızca bu alana uygulanıyor.');
    return nl.id;
  }, [mask, editor.stateRef, apply, notify, setMask]);

  // ---------- Çoklu seçim + Birleştir (grup klasörü) / Çöz ----------
  const mergeLayers = useCallback((ids: string[]) => {
    const s = editor.stateRef.current;
    const picked = s.layers.filter((x) => ids.includes(x.id) && !x.groupId);
    if (picked.length < 2) return;
    const flat = flatten(s.doc, picked.map((x) => ({ ...x, visible: true })));
    const t = trimCanvas(flat);
    if (!t) { notify('Seçili katmanlar boş.', true); return; }
    const gid = 'G' + Date.now().toString(36);
    const merged = makeLayer(t.canvas, `Birleştirme (${picked.length} katman)`, {
      x: t.ox + t.canvas.width / 2, y: t.oy + t.canvas.height / 2, groupOf: gid, groupOpen: false,
    });
    const pickedIds = new Set(picked.map((x) => x.id));
    apply((st) => {
      const top = Math.max(...st.layers.map((x, i) => (pickedIds.has(x.id) ? i : -1)));
      const kids = st.layers.filter((x) => pickedIds.has(x.id)).map((x) => ({ ...x, groupId: gid, prevVisible: x.visible, visible: false }));
      const rest = st.layers.filter((x) => !pickedIds.has(x.id));
      // Ekleme yeri: en üstteki seçili katmanın yerine (seçililer çıkarıldıktan sonraki karşılığı)
      const before = st.layers.slice(0, top + 1).filter((x) => !pickedIds.has(x.id)).length;
      const layers = [...rest.slice(0, before), ...kids, merged, ...rest.slice(before)];
      return { ...st, layers, selectedId: merged.id };
    });
    setMultiSel([]);
    notify(`${picked.length} katman birleştirildi — parçalar "Birleştirme" klasöründe saklı; sağ tık → Birleştirmeyi çöz ile geri alınır.`);
  }, [apply, editor.stateRef, notify]);

  const unmergeLayer = useCallback((id: string) => {
    apply((st) => {
      const m = st.layers.find((x) => x.id === id);
      if (!m?.groupOf) return st;
      const kids = st.layers.filter((x) => x.groupId === m.groupOf).map((x) => ({ ...x, visible: x.prevVisible !== false, groupId: undefined, prevVisible: undefined }));
      const rest = st.layers.filter((x) => x.groupId !== m.groupOf);
      const at = rest.findIndex((x) => x.id === id);
      rest.splice(at, 1, ...kids);
      return { ...st, layers: rest, selectedId: kids[kids.length - 1]?.id ?? null };
    });
    notify('Birleştirme çözüldü — parçalar yeniden ayrı katmanlar.');
  }, [apply, notify]);

  const runExpand = async (opts: ExpandOptions) => {
    const target = expandTarget;
    if (!target) return;
    const wsId = target.wsId;
    if (opts.mode === 'transparent') {
      const prep = prepareExpandCanvas(target.canvas, opts.pad, 'transparent');
      const nl = makeLayer(prep.canvas, `${target.label} (genişletildi)`, placeExpanded(target.ref, prep.canvas, opts.pad));
      applyExpandedLayer(wsId, nl, target);
      setExpandTarget(null);
      notify(`Katman genişletildi (${prep.outW}×${prep.outH} px)`);
      return;
    }
    const ctrl = new AbortController();
    abortRefs.current.set(wsId, ctrl);
    setBusyByWs((b) => ({ ...b, [wsId]: 'expand' }));
    setExpandTarget(null);
    try {
      let finalCanvas: HTMLCanvasElement;
      let res: AiResult;
      if (engine === 'local') {
        const lp = prepareLocalExpand(target.canvas, opts.pad);
        res = await api.ai({
          engine: 'local',
          workspaceId: wsId,
          op: 'expand',
          prompt: opts.prompt,
          image: canvasToBase64(lp.image),
          mask: canvasToBase64(lp.mask),
          width: lp.outW,
          height: lp.outH,
          ...localSettings,
        }, ctrl.signal);
        setLast(res);
        const aiCanvas = await base64ToCanvas(res.images[0].data, res.images[0].mime);
        const prepLike = { canvas: lp.image, apiW: lp.outW, apiH: lp.outH, outW: lp.outW, outH: lp.outH, extraL: 0, extraT: 0 };
        finalCanvas = finalizeExpandedCanvas(aiCanvas, target.canvas, opts.pad, prepLike, opts.keepOriginal);
      } else {
        const prep = prepareExpandCanvas(target.canvas, opts.pad, 'ai');
        res = await api.ai({
          engine: 'gemini',
          workspaceId: wsId,
          op: 'expand',
          prompt: opts.prompt,
          image: canvasToBase64(prep.canvas),
          mime: 'image/png',
          width: prep.apiW,
          height: prep.apiH,
        }, ctrl.signal);
        setLast(res);
        const aiCanvas = await base64ToCanvas(res.images[0].data, res.images[0].mime);
        finalCanvas = finalizeExpandedCanvas(aiCanvas, target.canvas, opts.pad, prep, opts.keepOriginal);
      }
      const nl = makeLayer(finalCanvas, `${target.label} (AI genişletme)`, placeExpanded(target.ref, finalCanvas, opts.pad));
      applyExpandedLayer(wsId, nl, target);
      notify(`Katman genişletildi (${finalCanvas.width}×${finalCanvas.height}) · ${(res.record.ms / 1000).toFixed(1)} sn`);
    } catch (e) {
      if ((e as Error).name !== 'AbortError') notify((e as Error).message, true);
    } finally {
      abortRefs.current.delete(wsId);
      setBusyByWs((b) => ({ ...b, [wsId]: undefined }));
      setPreviewImg(null);
      refreshTotals();
      refreshLocal();
    }
  };

  // Hazır LoRA kombinasyonunu (FLUX veya SDXL) uygula (isteğe bağlı olarak örnek istemle birlikte)
  const handleApplyCombo = useCallback((combo: LoraComboPreset, withPrompt: boolean) => {
    const [tw, th] = combo.aspect.split('*').map(Number);
    const isFl = combo.target === 'flux';
    const nextCkpt = isFl
      ? FLUX_CHECKPOINT_ID
      : (isFluxModel(localSettings.checkpoint) ? (localStatus?.checkpoints?.[0] || 'juggernautXL_ragnarok.safetensors') : localSettings.checkpoint);
    const nextSettings: LocalGenSettings = {
      ...localSettings,
      checkpoint: nextCkpt,
      performance: getDefaultPerfForModel(nextCkpt),
      ...(isFl
        ? { fluxLoras: combo.loras.map((x) => ({ ...x })) }
        : { loras: combo.loras.map((x) => ({ ...x })) }),
      ...(withPrompt
        ? { genAspect: combo.aspect, useCustomSize: false, customWidth: tw || 832, customHeight: th || 1216 }
        : {}),
    };
    setLocalSettings(nextSettings);
    if (withPrompt && combo.samplePrompt) {
      updateWs(activeId, (w) => ({ ...w, lastPrompt: combo.samplePrompt }));
      setPromptLang('en');
    }
    notify(withPrompt ? `Kombinasyon ve istem uygulandı: ${combo.name}` : `LoRA kombinasyonu uygulandı: ${combo.name}`);
  }, [activeId, localSettings, localStatus, notify, setLocalSettings, setPromptLang, updateWs]);

  // Mevcut tüm uygulama ayarlarını + aktif LoRA kombinasyonunu + istemi kalıcı Hazır İstem / Kombinasyon Kartı olarak kaydet
  const handleSaveCurrentPreset = useCallback(async (
    name: string,
    overrides?: { prompt?: string; loras?: LocalLora[]; fluxLoras?: LocalLora[]; genAspect?: string; tag?: string; desc?: string },
  ) => {
    const isFl = isFluxModel(localSettings.checkpoint);
    const ws = editor.getWorkspace(activeId);
    try {
      const res = await api.savePreset({
        name,
        tag: (overrides?.tag || '').trim() || getModelShortLabel(localSettings.checkpoint),
        desc: (overrides?.desc || '').trim(),
        target: isFl ? 'flux' : 'sdxl',
        checkpoint: localSettings.checkpoint,
        performance: localSettings.performance,
        genAspect: overrides?.genAspect || localSettings.genAspect,
        useCustomSize: !!localSettings.useCustomSize,
        customWidth: localSettings.customWidth || 1920,
        customHeight: localSettings.customHeight || 1080,
        bgMode: objectOnly ? 'transparent' : 'white',
        autoLayer,
        prompt: overrides?.prompt !== undefined ? overrides.prompt : (ws?.lastPrompt || ''),
        negativePrompt: localSettings.negativePrompt || '',
        promptLang,
        cfgScale: localSettings.cfgScale,
        sharpness: localSettings.sharpness,
        styles: localSettings.styles || [],
        loras: overrides?.loras || localSettings.loras || [],
        fluxLoras: overrides?.fluxLoras || localSettings.fluxLoras || [],
      });
      setSavedPresets(res.presets || []);
      notify(`"${name}" kombinasyon kartı olarak kaydedildi (${getModelShortLabel(localSettings.checkpoint)})`);
    } catch (e) {
      notify((e as Error).message, true);
    }
  }, [activeId, autoLayer, objectOnly, editor, localSettings, notify, promptLang]);

  const handleApplySavedPreset = useCallback((sp: SavedPreset, withPrompt = true) => {
    const isFl = sp.target === 'flux' || isFluxModel(sp.checkpoint);
    if (!withPrompt) {
      setLocalSettings({
        ...localSettings,
        ...(isFl
          ? { fluxLoras: (sp.fluxLoras || []).map((x) => ({ ...x })) }
          : { loras: (sp.loras || []).map((x) => ({ ...x })) }),
      });
      notify(`Kayıtlı LoRA ağırlıkları uygulandı: "${sp.name}"`);
      return;
    }
    setLocalSettings({
      ...localSettings,
      checkpoint: sp.checkpoint || localSettings.checkpoint,
      performance: sp.performance || getDefaultPerfForModel(sp.checkpoint),
      genAspect: sp.genAspect || '1920*1080',
      useCustomSize: !!sp.useCustomSize,
      customWidth: sp.customWidth || 1920,
      customHeight: sp.customHeight || 1080,
      negativePrompt: sp.negativePrompt ?? localSettings.negativePrompt,
      cfgScale: sp.cfgScale ?? localSettings.cfgScale,
      sharpness: sp.sharpness ?? localSettings.sharpness,
      styles: sp.styles?.length ? sp.styles : localSettings.styles,
      loras: sp.loras ? sp.loras.map((x) => ({ ...x })) : localSettings.loras,
      fluxLoras: sp.fluxLoras ? sp.fluxLoras.map((x) => ({ ...x })) : localSettings.fluxLoras,
    });
    setObjectOnly(sp.bgMode === 'transparent');
    setAutoLayer(sp.autoLayer !== false);
    setPromptLang(sp.promptLang === 'en' ? 'en' : 'tr');
    updateWs(activeId, (w) => ({ ...w, lastPrompt: sp.prompt || '' }));
    notify(`Kayıtlı kombinasyon ve istem yüklendi: "${sp.name}"`);
  }, [activeId, localSettings, notify, setLocalSettings, setPromptLang, updateWs]);

  const handleDeleteSavedPreset = useCallback(async (id: string) => {
    try {
      const res = await api.deletePreset(id);
      setSavedPresets(res.presets || []);
      notify('Kayıtlı kombinasyon silindi.');
    } catch (e) {
      notify((e as Error).message, true);
    }
  }, [notify]);

  const handleSaveLoraPreset = useCallback(async (name: string) => {
    const isFl = isFluxModel(localSettings.checkpoint);
    try {
      const res = await api.saveLoraPreset({
        name,
        target: isFl ? 'flux' : 'sdxl',
        modelHint: localSettings.checkpoint,
        loras: (isFl ? (localSettings.fluxLoras || []) : (localSettings.loras || [])).map((x) => ({ ...x })),
      });
      setSavedLoraPresets(res.presets || []);
      notify(`LoRA profili kaydedildi: "${name}"`);
    } catch (e) {
      notify((e as Error).message, true);
    }
  }, [localSettings, notify]);

  const handleDeleteLoraPreset = useCallback(async (id: string) => {
    try {
      const res = await api.deleteLoraPreset(id);
      setSavedLoraPresets(res.presets || []);
      notify('LoRA profili silindi.');
    } catch (e) {
      notify((e as Error).message, true);
    }
  }, [notify]);

  const selectVariant = (idx: number) => {
    const ws = editor.getWorkspace(activeId);
    if (!ws || !ws.variants[idx]) return;
    const allIds = new Set(ws.variants.flatMap((v) => v.layerIds));
    const showIds = new Set(ws.variants[idx].layerIds);
    applyTo(activeId, (st) => ({
      ...st,
      layers: st.layers.map((l) => (allIds.has(l.id) ? { ...l, visible: showIds.has(l.id) } : l)),
      selectedId: ws.variants[idx].layerIds[ws.variants[idx].layerIds.length - 1] || st.selectedId,
    }));
    updateWs(activeId, (w) => ({ ...w, activeVariant: idx }));
  };

  const runAI = async (op: AiOp, prompt: string, opts?: { imageSize?: string; replaceLast?: boolean; randomSeed?: boolean; performanceOverride?: string; skipPreModal?: boolean }) => {
    const wsId = activeId;
    const wsSnap = editor.getWorkspace(wsId);
    if (!wsSnap) return;
    const s = wsSnap.state;
    const base = selectedLayer(s);

    if ((op === 'segment' || op === 'generate' || op === 'edit') && !prompt.trim()) {
      notify(op === 'segment' ? 'Ayırmak istediğiniz nesneyi yazın.' : 'Önce bir istem yazın.', true);
      return;
    }

    // Üretmeden önce kullanıcıya hız / kalite profilini sor (varsayılan açık; "Değiştir" ile hızlı tekrarda sormaz)
    if (op === 'generate' && engine === 'local' && localSettings.askBeforeGen !== false && !opts?.skipPreModal && !opts?.replaceLast) {
      setPendingGen({ prompt, opts });
      return;
    }

    let image: string | undefined, width: number | undefined, height: number | undefined;
    let maskB64: string | undefined;
    let ref: Layer | null = null;
    if (op !== 'generate') {
      if (aiSource === 'canvas') {
        const flat = flatten(s.doc, s.layers, s.bg === 'white' ? '#ffffff' : undefined);
        image = canvasToBase64(flat); width = flat.width; height = flat.height;
        ref = makeLayer(flat, 'tuval', { x: s.doc.w / 2, y: s.doc.h / 2 });
        if (op === 'edit' && wsSnap.mask && wsSnap.mask.layerId === null && maskHasPixels(wsSnap.mask.canvas)) {
          maskB64 = maskCanvasToBwBase64(wsSnap.mask.canvas);
        }
      } else {
        if (!base) { notify('Önce bir katman seçin.', true); return; }
        const src = processed(base);
        image = canvasToBase64(src); width = src.width; height = src.height;
        ref = base;
        if (op === 'edit' && wsSnap.mask && wsSnap.mask.layerId === base.id && maskHasPixels(wsSnap.mask.canvas)) {
          maskB64 = maskCanvasToBwBase64(wsSnap.mask.canvas);
        }
      }
    } else {
      // Görsel üretim boyutu: özel ölçü seçiliyse (veya görsel içe aktarıldıysa) onu, değilse listedeki çözünürlüğü kullan
      if (localSettings.useCustomSize && localSettings.customWidth && localSettings.customHeight) {
        width = localSettings.customWidth;
        height = localSettings.customHeight;
      } else {
        const [gw, gh] = (localSettings.genAspect || '1920*1080').split('*').map(Number);
        width = gw || s.doc.w;
        height = gh || s.doc.h;
      }
    }

    const ctrl = new AbortController();
    abortRefs.current.set(wsId, ctrl);
    setBusyByWs((b) => ({ ...b, [wsId]: op }));
    setPreviewImg(null);
    lastPreviewRev.current = 0;
    fetchedCompletedRef.current = 0;
    batchJobTagRef.current += 1;
    jobCompletedRef.current = [];
    setBatchCompleted([]);
    setBatchSelectedSlot('live');
    if (op === 'generate') updateWs(wsId, (w) => ({ ...w, lastPrompt: prompt }));

    try {
      let sendPrompt = prompt;
      let sendNegPrompt = localSettings.negativePrompt;
      if (engine === 'local' && promptLang === 'tr' && prompt.trim() && (op === 'generate' || op === 'edit' || op === 'segment')) {
        try {
          const tr = await api.translate(prompt, 'tr', 'en');
          if (tr.translated) sendPrompt = tr.translated;
        } catch {}
      }
      if (engine === 'local' && !isFluxModel(localSettings.checkpoint) && promptLang === 'tr' && sendNegPrompt.trim() && (op === 'generate' || op === 'edit')) {
        sendNegPrompt = await translatePreservingEmbeddings(sendNegPrompt, 'tr', 'en');
      }

      const payload = engine === 'local'
        ? {
            engine: 'local' as const,
            workspaceId: wsId,
            op,
            prompt: sendPrompt,
            objectPrompt: op === 'segment' ? sendPrompt : undefined,
            backgroundMode: (objectOnly ? 'transparent' : 'white') as 'transparent' | 'white',
            autoLayer: autoLayer && !objectOnly,
            image,
            mask: maskB64,
            width,
            height,
            ...localSettings,
            negativePrompt: sendNegPrompt,
            performance: opts?.performanceOverride || localSettings.performance,
            exactSize: op === 'generate' && !!localSettings.useCustomSize,
            qualityTier: (op === 'upscale' ? '4K' : '1K') as LocalGenSettings['qualityTier'],
            seed: opts?.randomSeed ? -1 : localSettings.seed,
            compositionImage: op === 'generate' && !objectOnly && compGuide?.wsId === wsId && !isFluxModel(localSettings.checkpoint) ? compGuide.data : undefined,
          }
        : {
            engine: 'gemini' as const,
            workspaceId: wsId,
            op,
            prompt,
            image,
            mime: 'image/png',
            width,
            height,
            imageSize: opts?.imageSize,
          };

      const res = await api.ai(payload, ctrl.signal);
      setLast(res);

      let canvases = await Promise.all(res.images.map((im) => base64ToCanvas(im.data, im.mime)));
      if (res.chroma) canvases = canvases.map(chromaKey);
      const cutoutCanvases = res.cutouts
        ? await Promise.all(res.cutouts.map((c) => (c ? base64ToCanvas(c.data, c.mime) : Promise.resolve(null))))
        : [];
      // Katmanlı üretim: her görsel için temiz arka plan + gölge + özne katmanları
      const layerSetCanvases = res.layerSets
        ? await Promise.all(res.layerSets.map((set) => (set
          ? Promise.all(set.map(async (l) => ({ role: l.role, canvas: await base64ToCanvas(l.data, l.mime) })))
          : Promise.resolve(null))))
        : [];

      const short = (prompt || '').slice(0, 24);
      const names: Record<AiOp, string> = {
        generate: short || 'Oluşturulan',
        edit: (maskB64 ? 'Maske: ' : 'Düzenleme: ') + short,
        segment: prompt.slice(0, 30),
        removeBg: 'Arka plansız',
        removeObject: 'Temiz arka plan',
        regenObject: 'Yenilenen obje',
        decompose: 'Katman',
        expand: 'Genişletme',
        upscale: 'Kalite artırıldı',
      };

      const newLayers: Layer[] = [];
      const variants: GeneratedVariant[] = [];
      let genDoc: { w: number; h: number } | null = null;

      if (op === 'generate') {
        // Görsel kendi çözünürlüğünde kalır: tuval üretilen boyuta uyarlanır, beyaz/siyah dolgu eklenmez.
        // Obje üretiminde tuvalde başka görünür içerik varsa tuval korunur, obje kendi piksel boyutunda ortaya konur.
        const isTransparent = objectOnly;
        const prevGen = new Set(editor.getWorkspace(wsId)?.lastGenLayerIds || []);
        const hasOtherContent = s.layers.some((l) => l.visible && !prevGen.has(l.id));
        const first = canvases[0];
        if (first && !(isTransparent && hasOtherContent)) genDoc = { w: first.width, h: first.height };
        const docW = genDoc ? genDoc.w : s.doc.w;
        const docH = genDoc ? genDoc.h : s.doc.h;
        canvases.forEach((c, i) => {
          const k = isTransparent && !genDoc ? Math.min(1, (docW * 0.86) / c.width, (docH * 0.86) / c.height) : 1;
          const cx = docW / 2;
          const cy = docH / 2;
          const idxLabel = canvases.length > 1 ? ` #${i + 1}` : '';
          const visible = i === 0;
          const lset = !isTransparent ? layerSetCanvases[i] : null;
          if (lset && lset.length) {
            // Bağımsız katmanlar: özne sürüklenince arkada kopyası kalmaz, gölge ayrı katmanda
            const bg = lset.find((l) => l.role === 'background')!;
            const bgLayer = makeLayer(bg.canvas, `Arka plan (temiz)${idxLabel}`, { x: cx, y: cy, sx: k, sy: k, visible });
            const origLayer = makeLayer(c, `Orijinal sahne${idxLabel}`, { x: cx, y: cy, sx: k, sy: k, visible: false });
            const ids = [bgLayer.id];
            newLayers.push(origLayer, bgLayer);
            const shadow = lset.find((l) => l.role === 'shadow');
            if (shadow) {
              const shLayer = makeLayer(shadow.canvas, `Gölge${idxLabel}`, { ...placeOver(bgLayer, shadow.canvas, true), visible });
              newLayers.push(shLayer);
              ids.push(shLayer.id);
            }
            lset.filter((l) => l.role === 'subject').forEach((sub, si, arr) => {
              const nm = arr.length > 1 ? `Özne ${si + 1}${idxLabel}` : `Özne${idxLabel}`;
              const subLayer = makeLayer(sub.canvas, nm, { ...placeOver(bgLayer, sub.canvas, true), visible });
              newLayers.push(subLayer);
              ids.push(subLayer.id);
            });
            variants.push({
              id: bgLayer.id,
              thumb: `data:${res.images[i].mime};base64,${res.images[i].data}`,
              layerIds: ids,
              prompt,
            });
            return;
          }
          const baseName = isTransparent ? `Saydam obje: ${short}${idxLabel}` : (cutoutCanvases[i] ? `Sahne${idxLabel}` : `${names.generate}${idxLabel}`);
          const mainLayer = makeLayer(c, baseName, { x: cx, y: cy, sx: k, sy: k, visible });
          const varLayerIds = [mainLayer.id];
          newLayers.push(mainLayer);

          const cut = cutoutCanvases[i];
          if (cut && !isTransparent) {
            const cutLayer = makeLayer(cut, `Özne (ışık/renk)${idxLabel}`, {
              ...placeOver(mainLayer, cut, true),
              visible,
            });
            varLayerIds.push(cutLayer.id);
            newLayers.push(cutLayer);
          }

          variants.push({
            id: mainLayer.id,
            thumb: `data:${res.images[i].mime};base64,${res.images[i].data}`,
            layerIds: varLayerIds,
            prompt,
          });
        });
      } else {
        canvases.forEach((c, i) => {
          const trim = op === 'segment' || op === 'removeBg' || (op === 'decompose' && i > 0);
          const name = op === 'decompose' ? (i === 0 ? 'Arka plan' : `Nesne ${i}`) : names[op] + (canvases.length > 1 ? ` #${i + 1}` : '');
          newLayers.push(makeLayer(c, name, placeOver(ref!, c, trim)));
        });
      }

      const replaceIds = opts?.replaceLast ? new Set(editor.getWorkspace(wsId)?.lastGenLayerIds || []) : null;

      applyTo(wsId, (st) => {
        let layers = replaceIds ? st.layers.filter((x) => !replaceIds.has(x.id)) : [...st.layers];
        let at = op !== 'generate' && aiSource === 'layer' && base ? layers.findIndex((x) => x.id === base.id) + 1 : layers.length;
        if (at <= 0) at = layers.length;
        layers.splice(at, 0, ...newLayers);
        if ((op === 'removeBg' || op === 'decompose' || op === 'edit' || op === 'upscale') && base && aiSource === 'layer') {
          layers = layers.map((x) => (x.id === base.id ? { ...x, visible: false } : x));
        }
        if ((op === 'decompose' || op === 'edit' || op === 'upscale') && aiSource === 'canvas') {
          const keep = new Set(newLayers.map((n) => n.id));
          layers = layers.map((x) => (keep.has(x.id) ? x : { ...x, visible: false }));
        }
        const firstVisible = [...newLayers].reverse().find((l) => l.visible) || newLayers[newLayers.length - 1];
        if (genDoc && (genDoc.w !== st.doc.w || genDoc.h !== st.doc.h)) {
          // Tuval üretilen görselin boyutuna geçer; önceki katmanlar merkeze göre yerinde kalır
          const dx = (genDoc.w - st.doc.w) / 2;
          const dy = (genDoc.h - st.doc.h) / 2;
          const fresh = new Set(newLayers.map((n) => n.id));
          layers = layers.map((x) => (fresh.has(x.id) ? x : { ...x, x: x.x + dx, y: x.y + dy }));
          return { ...st, doc: { ...genDoc }, layers, selectedId: firstVisible?.id ?? st.selectedId };
        }
        return { ...st, layers, selectedId: firstVisible?.id ?? st.selectedId };
      });

      if (op === 'generate') {
        updateWs(wsId, (w) => ({
          ...w,
          variants,
          activeVariant: 0,
          lastGenLayerIds: newLayers.map((l) => l.id),
          lastPrompt: prompt,
        }));
      }
      if (op === 'edit' && maskB64) {
        updateWs(wsId, (w) => ({ ...w, mask: null }));
      }
      const wsName = editor.getWorkspace(wsId)?.name || 'Çalışma Alanı';
      const savedNote = '';
      notify(engine === 'local'
        ? `${wsName}: ${newLayers.length} katman hazır · ${(res.record.ms / 1000).toFixed(1)} sn${savedNote}`
        : `${wsName}: ${newLayers.length} katman · ${fmtNum(res.usage.total)} token · ${fmtUsd(res.cost)}${savedNote}`);
    } catch (e) {
      if ((e as Error).name !== 'AbortError') {
        // Üretim yarıda kesildiyse (motor kapandı, hata) o ana kadar biten görseller kaybolmasın
        const kept = op === 'generate' && jobCompletedRef.current.length ? keepPartialBatch(wsId, jobCompletedRef.current) : 0;
        notify(kept ? `Üretim yarıda kaldı (${(e as Error).message}) · biten ${kept} görsel çalışma alanına eklendi.` : (e as Error).message, true);
      }
    } finally {
      jobCompletedRef.current = [];
      abortRefs.current.delete(wsId);
      setBusyByWs((b) => ({ ...b, [wsId]: undefined }));
      setPreviewImg(null);
      lastPreviewRev.current = 0;
      fetchedCompletedRef.current = 0;
      setBatchCompleted([]);
      setBatchSelectedSlot('live');
      refreshTotals();
      refreshLocal();
    }
  };

  // Seçili objeyi veya boyalı maskeyi kaldırıp arkasındaki boşluğu temiz arka planla doldur
  const runRemoveObject = async () => {
    const wsId = activeId;
    const wsSnap = editor.getWorkspace(wsId);
    if (!wsSnap) return;
    const s = wsSnap.state;
    const base = selectedLayer(s);
    const hasActiveMask = !!wsSnap.mask && maskHasPixels(wsSnap.mask.canvas);
    if (!hasActiveMask && !base) { notify('Kaldırmak için bir katman seçin veya Maske Fırçası (M) ile boyayın.', true); return; }

    const flat = flatten(s.doc, s.layers, s.bg === 'white' ? '#ffffff' : undefined);
    const maskLayer = wsSnap.mask?.layerId ? s.layers.find((x) => x.id === wsSnap.mask!.layerId) || null : null;
    const maskB64 = hasActiveMask
      ? maskStateToDocBwBase64(s.doc, wsSnap.mask!.canvas, maskLayer)
      : layerAlphaMaskOnDoc(s.doc, base!);

    const ctrl = new AbortController();
    abortRefs.current.set(wsId, ctrl);
    setBusyByWs((b) => ({ ...b, [wsId]: 'removeObject' }));
    try {
      const res = await api.ai({
        engine: 'local',
        workspaceId: wsId,
        op: 'removeObject',
        image: canvasToBase64(flat),
        mask: maskB64,
        width: s.doc.w,
        height: s.doc.h,
        ...localSettings,
      }, ctrl.signal);
      setLast(res);
      const cleanCanvas = await base64ToCanvas(res.images[0].data, res.images[0].mime);
      const ref = makeLayer(flat, 'tuval', { x: s.doc.w / 2, y: s.doc.h / 2 });
      const bgLayer = makeLayer(cleanCanvas, 'Temiz arka plan', placeOver(ref, cleanCanvas, false));
      applyTo(wsId, (st) => {
        let layers = st.layers.map((x) => (base && !hasActiveMask && x.id === base.id ? { ...x, visible: false } : { ...x, visible: false }));
        layers = [bgLayer, ...layers.filter((x) => !(base && !hasActiveMask && x.id === base.id))];
        return { ...st, layers, selectedId: bgLayer.id };
      });
      if (hasActiveMask) updateWs(wsId, (w) => ({ ...w, mask: null }));
      notify(`Obje kaldırıldı ve arka plan temizlendi · ${(res.record.ms / 1000).toFixed(1)} sn`);
    } catch (e) {
      if ((e as Error).name !== 'AbortError') notify((e as Error).message, true);
    } finally {
      abortRefs.current.delete(wsId);
      setBusyByWs((b) => ({ ...b, [wsId]: undefined }));
      setPreviewImg(null);
      refreshTotals();
      refreshLocal();
    }
  };

  // Seçili obje veya maskeli bölgeyi yeni istemle yerinde yeniden üret (kıyafet / karakter değiştirme)
  const runRegenObject = async (opts: RegenObjectOptions) => {
    const wsId = activeId;
    const wsSnap = editor.getWorkspace(wsId);
    if (!wsSnap) return;
    const s = wsSnap.state;
    const base = selectedLayer(s);
    const hasActiveMask = !!wsSnap.mask && maskHasPixels(wsSnap.mask.canvas);
    if (!base && !hasActiveMask) return;

    const flat = flatten(s.doc, s.layers, s.bg === 'white' ? '#ffffff' : undefined);
    const maskLayer = wsSnap.mask?.layerId ? s.layers.find((x) => x.id === wsSnap.mask!.layerId) || null : null;
    const maskB64 = opts.useMask && hasActiveMask
      ? maskStateToDocBwBase64(s.doc, wsSnap.mask!.canvas, maskLayer)
      : base
        ? layerAlphaMaskOnDoc(s.doc, base)
        : maskStateToDocBwBase64(s.doc, wsSnap.mask!.canvas, maskLayer);

    setShowRegenObj(false);
    const ctrl = new AbortController();
    abortRefs.current.set(wsId, ctrl);
    setBusyByWs((b) => ({ ...b, [wsId]: 'regenObject' }));
    try {
      let regenPrompt = opts.prompt;
      if (promptLang === 'tr' && regenPrompt.trim()) {
        try {
          const tr = await api.translate(regenPrompt, 'tr', 'en');
          if (tr.translated) regenPrompt = tr.translated;
        } catch {}
      }
      const res = await api.ai({
        engine: 'local',
        workspaceId: wsId,
        op: 'regenObject',
        prompt: regenPrompt,
        regenMode: opts.regenMode,
        extractCutout: opts.extractCutout,
        image: canvasToBase64(flat),
        mask: maskB64,
        width: s.doc.w,
        height: s.doc.h,
        ...localSettings,
        // Pencerede seçilen model ve adım (model değiştiyse o modelin önerilen kalite modu)
        ...(opts.checkpoint && opts.checkpoint !== localSettings.checkpoint
          ? { checkpoint: opts.checkpoint, performance: getDefaultPerfForModel(opts.checkpoint) }
          : {}),
        ...(opts.steps > 0 ? { regenSteps: opts.steps } : {}),
        // Pencerede seçilen LoRA'lar dışındakiler bu üretimde kapalı
        loras: localSettings.loras.map((l) => ({ ...l, enabled: l.enabled && opts.loraNames.includes(l.name) })),
        fluxLoras: (localSettings.fluxLoras || []).map((l) => ({ ...l, enabled: l.enabled && opts.loraNames.includes(l.name) })),
      }, ctrl.signal);
      setLast(res);
      const ref = makeLayer(flat, 'tuval', { x: s.doc.w / 2, y: s.doc.h / 2 });
      const short = opts.prompt.slice(0, 24);
      const cutData = opts.extractCutout ? res.cutouts?.[0] : null;
      const outCanvas = await base64ToCanvas((cutData || res.images[0]).data, (cutData || res.images[0]).mime);
      const nl = makeLayer(outCanvas, `Yenilendi: ${short}`, placeOver(ref, outCanvas, !!cutData));
      setBusyByWs((b) => ({ ...b, [wsId]: undefined }));
      setPreviewImg(null);
      const choice = await askApply('Yeniden üretilen obje nasıl uygulansın?',
        'Doğrudan üzerine işle: sonuç mevcut görüntüye yerleşir, yeni katman açılmaz (Ctrl+Z ile geri alınır). Ayrı katman: sonuç taşınabilir ayrı bir katman olur, orijinal altta kalır.');
      if (!choice) { notify('Sonuç uygulanmadı.'); return; }
      if (choice === 'direct') {
        const docImg = flatten(s.doc, [nl]);
        const clipped = cutData ? docImg : clipToBwMask(docImg, await base64ToCanvas(maskB64, 'image/png'), 3);
        if (paintResultInto(wsId, clipped, base?.id)) {
          if (opts.useMask) updateWs(wsId, (w) => ({ ...w, mask: null }));
          notify(`Seçili obje yeniden üretildi ve görüntüye işlendi · ${(res.record.ms / 1000).toFixed(1)} sn`);
          return;
        }
      }
      applyTo(wsId, (st) => {
        // Yama katmanı yalnızca değişen bölgeyi taşır: orijinal katmanlar görünür kalır, yama en üste eklenir.
        // Yama yoksa birleşik sonuç tek katman olarak gelir; o zaman alttakiler gizlenir.
        const layers = cutData
          ? [...st.layers, nl]
          : [...st.layers.map((x) => ({ ...x, visible: false })), nl];
        return { ...st, layers, selectedId: null };
      });
      if (opts.useMask) updateWs(wsId, (w) => ({ ...w, mask: null }));
      notify(`Seçili obje yeniden üretildi · ${(res.record.ms / 1000).toFixed(1)} sn`);
    } catch (e) {
      if ((e as Error).name !== 'AbortError') notify((e as Error).message, true);
    } finally {
      abortRefs.current.delete(wsId);
      setBusyByWs((b) => ({ ...b, [wsId]: undefined }));
      setPreviewImg(null);
      refreshTotals();
      refreshLocal();
    }
  };

  // Çalışırken "Değiştir"e basıldığında: çoklu üretimde sonraki görsele geç, tekli üretimde durdurup yeni tohumla hemen yeniden oluştur
  const handleReplaceDuringGen = async (currentPrompt: string) => {
    const imgTot = localStatus?.imageTotal || 1;
    const imgIdx = localStatus?.imageIndex || 1;
    if (imgTot > 1 && imgIdx < imgTot) {
      await api.localSkip().catch(() => {});
      notify('Sonraki görsele geçildi…');
      return;
    }
    const p = currentPrompt.trim() || activeWs.lastPrompt.trim();
    await interruptLocal();
    if (p) {
      notify('Yeni varyasyon başlatılıyor…');
      window.setTimeout(() => {
        runAI('generate', p, { replaceLast: true, randomSeed: true });
      }, 350);
    }
  };

  // ---------- Face Swap (FaceFusion) ----------
  const runFaceSwap = async (req: FaceSwapReq) => {
    const wsId = activeId;
    const ws = editor.getWorkspace(wsId);
    if (!ws || faceJob) return;
    const st = ws.state;
    const flat = flatten(st.doc, st.layers, st.bg === 'white' ? '#ffffff' : undefined);
    const msKey = `photo_ai_ff_ms_${req.opts.pixelBoost}_${req.opts.enhancer}`;
    setFaceJob({
      wsId, faceIndex: req.face.index, startedAt: Date.now(),
      expectedMs: Number(localStorage.getItem(msKey)) || 30000,
      beforeThumb: faceThumb(flat, req.face.box, 96), sourceThumb: req.source.thumb,
      label: `Yüz ${req.face.index + 1} değiştiriliyor`,
    });
    try {
      const o = req.opts;
      const maskTypes = [o.maskBox && 'box', o.maskOcclusion && 'occlusion', o.maskRegion && 'region'].filter(Boolean) as string[];
      const res = await api.facesSwap({
        image: canvasToBase64(flat), source: req.source.data, box: req.face.box, others: req.others,
        model: o.model, pixelBoost: o.pixelBoost, weight: o.weight,
        enhance: o.enhancer !== 'off', enhancer: o.enhancer === 'off' ? 'gfpgan_1.4' : o.enhancer, enhanceBlend: o.enhanceBlend,
        maskTypes: maskTypes.length ? maskTypes : ['box'], maskBlur: o.maskBlur,
        maskPadding: o.maskPadding, occluder: o.occluder, regions: o.regions,
      });
      localStorage.setItem(msKey, String(res.ms));
      const patch = await base64ToCanvas(res.patch, 'image/png');
      if (!trimCanvas(patch)) { notify('Yüz değişmedi (kaynakta yüz bulunamamış olabilir).', true); return; }
      const after = makeCanvas(flat.width, flat.height);
      const ag = after.getContext('2d')!;
      ag.drawImage(flat, 0, 0);
      ag.drawImage(patch, 0, 0);
      // Görselin dolu alanı (çalışma alanının boş/saydam kenarları karta ve yeni çalışma alanına girmesin)
      const tb = trimCanvas(flat);
      const crop = (c: HTMLCanvasElement) => {
        if (!tb) return c;
        const o = makeCanvas(tb.canvas.width, tb.canvas.height);
        o.getContext('2d')!.drawImage(c, -tb.ox, -tb.oy);
        return o;
      };
      const prev = (c0: HTMLCanvasElement) => {
        const c = crop(c0);
        const k = Math.min(1, 1400 / Math.max(c.width, c.height));
        const t = makeCanvas(Math.round(c.width * k), Math.round(c.height * k));
        t.getContext('2d')!.drawImage(c, 0, 0, t.width, t.height);
        return t.toDataURL('image/jpeg', 0.9);
      };
      setFaceResult({
        wsId, req, patch, before: prev(flat), after: prev(after), afterCanvas: crop(after),
        beforeFace: faceThumb(flat, req.face.box, 160), afterFace: faceThumb(after, req.face.box, 160), ms: res.ms,
      });
    } catch (e) {
      notify((e as Error).message, true);
    } finally {
      setFaceJob(null);
    }
  };

  const faceResultToNewWs = () => {
    if (!faceResult) return;
    const src = editor.getWorkspace(faceResult.wsId);
    const base = (src?.name || 'Görsel').replace(/ · Face Swap( \d+)?$/, '');
    const used = new Set(workspaces.map((w) => w.name));
    let name = `${base} · Face Swap`;
    for (let n = 2; used.has(name); n++) name = `${base} · Face Swap ${n}`;
    editor.addImageWorkspace(faceResult.afterCanvas, name);
    setFitSignal((n) => n + 1);
    setFaceResult(null);
    notify(`Yeni çalışma alanına yönlendirildin: ${name} — orijinal fotoğraf kendi sekmesinde duruyor.`);
  };

  const faceResultApplyHere = () => {
    if (!faceResult) return;
    const r = faceResult;
    setFaceResult(null);
    if (activeId !== r.wsId) editor.switchWorkspace(r.wsId);
    if (paintResultInto(r.wsId, r.patch)) {
      refreshFaceThumbs(r.wsId, r.afterCanvas);
      setFaceMemVersion((n) => n + 1);
      notify(`Yüz ${r.req.face.index + 1} fotoğrafa işlendi (Ctrl+Z ile geri alınır).`);
    } else notify('Yüz işlenecek katman bulunamadı.', true);
  };

  const faceRetry = (opts: FaceOpts) => {
    const r = faceResult;
    setFaceResult(null);
    if (!r) return;
    try { localStorage.setItem('photo_ai_ff_opts', JSON.stringify(opts)); } catch {}
    if (activeId !== r.wsId) editor.switchWorkspace(r.wsId);
    window.setTimeout(() => runFaceSwap({ ...r.req, opts }), 50);
  };

  // ---------- Klavye ----------
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.closest('input,textarea,select,[contenteditable]')) return;
      const ctrl = e.ctrlKey || e.metaKey;
      const k = e.key.toLowerCase();
      if (ctrl && k === 'q') { e.preventDefault(); setShowShutdown(true); return; }
      if (ctrl && k === 'z' && !e.shiftKey) { e.preventDefault(); undo(); return; }
      if (ctrl && (k === 'y' || (k === 'z' && e.shiftKey))) { e.preventDefault(); redo(); return; }
      if (ctrl && k === 'j') { e.preventDefault(); duplicate(); return; }
      if (ctrl && k === 'g' && !e.shiftKey) { e.preventDefault(); if (multiSel.length >= 2) mergeLayers(multiSel); return; }
      if (ctrl && k === 'g' && e.shiftKey) { e.preventDefault(); if (sel?.groupOf) unmergeLayer(sel.id); return; }
      if (ctrl && k === 'd') { e.preventDefault(); setLasso(null); apply((s) => ({ ...s, selectedId: null })); return; }
      if (ctrl && k === '0') { e.preventDefault(); setFitSignal((n) => n + 1); return; }
      if (ctrl && k === 's') { e.preventDefault(); saveWorkspace(activeId, e.shiftKey); return; }
      if (ctrl && k === 'o') { e.preventDefault(); openProjectDialog(); return; }
      if (ctrl && k === 'e') { e.preventDefault(); exportPng(); return; }
      if (ctrl && e.altKey && k === 'n') { e.preventDefault(); editor.addWorkspace('transparent'); return; }
      if (ctrl && e.altKey && k === 'w') { e.preventDefault(); requestCloseWorkspace(activeId); return; }
      if (ctrl && (k === '+' || k === '=')) { e.preventDefault(); setView((v) => ({ ...v, zoom: Math.min(32, v.zoom * 1.25) })); return; }
      if (ctrl && k === '-') { e.preventDefault(); setView((v) => ({ ...v, zoom: Math.max(0.05, v.zoom / 1.25) })); return; }
      if (ctrl && e.key === ']') { e.preventDefault(); moveLayer(e.shiftKey ? 'top' : 1); return; }
      if (ctrl && e.key === '[') { e.preventDefault(); moveLayer(e.shiftKey ? 'bottom' : -1); return; }
      if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); deleteSelected(); return; }
      if (e.key === 'Escape') { setLasso(null); setMenu(null); return; }
      if (e.key.startsWith('Arrow') && sel) {
        e.preventDefault();
        const d = e.shiftKey ? 10 : 1;
        const dx = e.key === 'ArrowLeft' ? -d : e.key === 'ArrowRight' ? d : 0;
        const dy = e.key === 'ArrowUp' ? -d : e.key === 'ArrowDown' ? d : 0;
        apply(updateLayer(sel.id, (l) => ({ x: l.x + dx, y: l.y + dy })));
        return;
      }
      if (ctrl) return;
      const tl = TOOLS.find((x) => x.key.toLowerCase() === k);
      if (tl) setTool(tl.id);
      if (k === 'x') openExpand();
      if (k === '[') setBrush((b) => ({ ...b, size: Math.max(1, Math.round(b.size / 1.2)) }));
      if (k === ']') setBrush((b) => ({ ...b, size: Math.min(500, Math.round(b.size * 1.2)) }));
    };
    const onPaste = async (e: ClipboardEvent) => {
      if (showImageToPrompt || showGallery || showStats || showLocalSettings || showSettings || showRegenObj || expandTarget) return;
      const files = [...(e.clipboardData?.files || [])].filter((f) => f.type.startsWith('image/'));
      if (files.length) { e.preventDefault(); onFiles(files); }
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('paste', onPaste);
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('paste', onPaste); };
  });

  // ---------- Sağ tık menüsü ----------
  const menuItems = (): MenuItem[] => {
    const l = sel;
    const items: MenuItem[] = [];
    if (lasso && l) {
      items.push(
        { label: 'Seçimi AI maskesine çevir', onClick: selectionToMask },
        { label: 'Seçimi yeni katmana kopyala', onClick: () => selectionToLayer(false) },
        { label: 'Seçimi yeni katmana kes', onClick: () => selectionToLayer(true) },
        { label: 'Seçili pikselleri sil', hint: 'Del', danger: true, onClick: deleteSelected },
        { label: 'Seçimi kaldır', hint: 'Ctrl+D', onClick: () => setLasso(null) },
        { sep: true },
      );
    }
    if (mask) {
      items.push(
        { label: 'Maskeli alanı yeni katmana ayır', onClick: () => maskToLayer(false) },
        { label: 'Maskeli alanı yeni katmana kes', onClick: () => maskToLayer(true) },
        { label: 'Maskeyi ters çevir', onClick: () => setMask((m) => (m ? { ...m, canvas: invertMaskCanvas(m.canvas), rev: m.rev + 1, invertOf: undefined } : null)) },
        { label: 'Maskeyi temizle', danger: true, onClick: () => setMask(null) },
        { sep: true },
      );
    }
    if (!l) {
      items.push(
        { label: 'Görsel ekle…', onClick: () => fileRef.current?.click() },
        { label: 'Boş katman', onClick: addBlank },
        { label: state.bg === 'white' ? 'Arka planı saydam yap' : 'Arka planı beyaz yap', onClick: () => setBgMode(state.bg === 'white' ? 'transparent' : 'white') },
        { sep: true },
        { label: 'Geri al', hint: 'Ctrl+Z', onClick: undo, disabled: !editor.canUndo },
        { label: 'Yinele', hint: 'Ctrl+Y', onClick: redo, disabled: !editor.canRedo },
      );
      return items;
    }
    items.push(
      ...(multiSel.length >= 2 ? [
        { label: `Katmanları birleştir (${multiSel.length})`, hint: 'Ctrl+G', onClick: () => mergeLayers(multiSel) },
        { sep: true } as MenuItem,
      ] : []),
      ...(l.groupOf ? [
        { label: 'Birleştirmeyi çöz', hint: 'Ctrl+Shift+G', onClick: () => unmergeLayer(l.id) },
        { label: l.groupOpen ? 'Grup klasörünü kapat' : 'Grup klasörünü aç', onClick: () => apply(updateLayer(l.id, { groupOpen: !l.groupOpen })) },
        { sep: true } as MenuItem,
      ] : []),
      { label: 'Sil', hint: 'Del', danger: true, onClick: () => { setLasso(null); apply((s) => ({ ...s, layers: s.layers.filter((x) => x.id !== l.id && !(l.groupOf && x.groupId === l.groupOf)), selectedId: null })); } },
      { label: 'Çoğalt', hint: 'Ctrl+J', onClick: duplicate },
      { sep: true },
      { label: 'En öne getir', hint: 'Ctrl+Shift+]', onClick: () => moveLayer('top') },
      { label: 'Öne getir', hint: 'Ctrl+]', onClick: () => moveLayer(1) },
      { label: 'Arkaya gönder', hint: 'Ctrl+[', onClick: () => moveLayer(-1) },
      { label: 'En arkaya gönder', hint: 'Ctrl+Shift+[', onClick: () => moveLayer('bottom') },
      { sep: true },
      { label: 'Yatay çevir', onClick: () => apply(updateLayer(l.id, { flipX: !l.flipX })) },
      { label: 'Dikey çevir', onClick: () => apply(updateLayer(l.id, { flipY: !l.flipY })) },
      { label: 'Dönüşümü sıfırla', onClick: () => apply(updateLayer(l.id, { sx: 1, sy: 1, rot: 0, flipX: false, flipY: false })) },
      { label: l.visible ? 'Gizle' : 'Göster', onClick: () => apply(updateLayer(l.id, { visible: !l.visible })) },
      { sep: true },
      { label: 'Ters seçim yap (Obje dışını maskele)', onClick: () => invertLayerSelectionToMask(l) },
      { label: 'Obje dışını ayrı katman yap (Renk / Işık)', onClick: () => extractOutsideToLayer(l) },
      { sep: true },
      { label: 'Seçili objeyi yeniden üret…', disabled: !!busy || maskBusy || !localStatus?.installed, onClick: () => setShowRegenObj(true) },
      { label: 'Objeyi kaldır ve arka planı doldur (AI)', danger: true, disabled: !!busy || maskBusy || !localStatus?.installed, onClick: runRemoveObject },
      { label: 'Katmanı genişlet…', hint: 'X', disabled: !!busy, onClick: () => openExpand(l) },
      { label: 'Ana nesneyi maskele (GPU)', disabled: !!busy || maskBusy || !localStatus?.installed, onClick: () => { setAiSource('layer'); runAutoMask('subject'); } },
      { label: 'Kaliteyi artır (AI)', disabled: (engine === 'gemini' && !config?.hasKey) || !!busy, onClick: () => { setAiSource('layer'); runAI('upscale', ''); } },
      { label: 'Arka planı kaldır (AI)', disabled: (engine === 'gemini' && !config?.hasKey) || !!busy, onClick: () => { setAiSource('layer'); runAI('removeBg', ''); } },
      { label: 'Katmanı galeriye PNG kaydet', onClick: () => exportLayerPng(l) },
    );
    return items;
  };

  // ---------- Üst menü ----------
  const aiBusyAny = !!busy || isAnyBusy;
  const activeDirty = isWorkspaceDirty(activeWs);
  const menuDefs: MenuDef[] = [
    {
      id: 'file', label: 'Dosya', items: [
        { label: 'Yeni çalışma alanı', shortcut: 'Ctrl+Alt+N', onClick: () => editor.addWorkspace('transparent') },
        { label: 'Proje aç…', shortcut: 'Ctrl+O', onClick: openProjectDialog },
        ...(recentProjects.length
          ? [{ header: 'Son açılanlar' }, ...recentProjects.slice(0, 6).map((r) => ({ label: r.name, hint: r.path, onClick: () => openProjectPath(r.path) }))]
          : []),
        { sep: true },
        { label: activeDirty ? 'Kaydet  ●' : 'Kaydet', shortcut: 'Ctrl+S', onClick: () => saveWorkspace(activeId) },
        { label: 'Farklı kaydet… (proje veya PNG / JPEG / WEBP)', shortcut: 'Ctrl+Shift+S', onClick: () => saveWorkspace(activeId, true) },
        { label: `Otomatik kaydet (${autosave.sec < 60 ? autosave.sec + ' sn' : autosave.sec / 60 + ' dk'})`, checked: autosave.enabled, hint: 'Daha önce .pai olarak kaydedilmiş projeleri değişiklikten sonra sessizce kaydeder. Süre: Düzen → Ayarlar', onClick: () => { setAutosave({ ...autosave, enabled: !autosave.enabled }); notify(autosave.enabled ? 'Otomatik kaydet kapatıldı' : 'Otomatik kaydet açıldı'); } },
        { label: 'Tüm açık projeleri kaydet', disabled: !workspaces.some((w) => isWorkspaceDirty(w) && w.filePath), onClick: async () => {
          for (const w of workspaces) if (isWorkspaceDirty(w) && w.filePath) await saveWorkspace(w.id);
        } },
        { sep: true },
        { label: 'Görsel içe aktar…', shortcut: 'Ctrl+V ile de', onClick: () => fileRef.current?.click() },
        { label: 'Dışa aktar… (konum ve biçim seç)', onClick: exportToLocation },
        { label: 'PNG olarak dışa aktar (galeriye)', shortcut: 'Ctrl+E', onClick: exportPng },
        { label: 'Seçili katmanı PNG dışa aktar', disabled: !sel, onClick: () => sel && exportLayerPng(sel) },
        { sep: true },
        { label: 'Proje dosyasını klasörde göster', disabled: !activeWs.filePath, onClick: () => api.projectReveal(activeWs.filePath) },
        { label: 'Projeler klasörünü aç', onClick: () => api.projectReveal(null) },
        { label: 'Görsel kayıt klasörünü aç', onClick: () => api.openOutput().catch((e) => notify((e as Error).message, true)) },
        { sep: true },
        { label: 'Çalışma alanını kapat', shortcut: 'Ctrl+Alt+W', onClick: () => requestCloseWorkspace(activeId) },
        { label: 'Photo AI’ı kapat', shortcut: 'Ctrl+Q', danger: true, onClick: () => setShowShutdown(true) },
      ],
    },
    {
      id: 'edit', label: 'Düzen', items: [
        { label: 'Geri al', shortcut: 'Ctrl+Z', disabled: !editor.canUndo, onClick: undo },
        { label: 'Yinele', shortcut: 'Ctrl+Y', disabled: !editor.canRedo, onClick: redo },
        { sep: true },
        { label: 'Çoğalt', shortcut: 'Ctrl+J', disabled: !sel, onClick: duplicate },
        { label: 'Sil', shortcut: 'Del', disabled: !sel && !lasso, danger: true, onClick: deleteSelected },
        { label: 'Seçimi kaldır', shortcut: 'Ctrl+D', onClick: () => { setLasso(null); apply((s) => ({ ...s, selectedId: null })); } },
        { sep: true },
        { label: 'Ayarlar…', onClick: () => setShowSettings(true) },
        { label: 'Yerel motor ve LoRA ayarları…', onClick: () => setShowLocalSettings(true) },
      ],
    },
    {
      id: 'view', label: 'Görünüm', items: [
        { label: 'Görseli ortala (varsayılan görünüm)', shortcut: 'Ctrl+0', onClick: () => setFitSignal((n) => n + 1) },
        { label: 'Yakınlaştır', shortcut: 'Ctrl++', onClick: () => setView((v) => ({ ...v, zoom: Math.min(32, v.zoom * 1.25) })) },
        { label: 'Uzaklaştır', shortcut: 'Ctrl+-', onClick: () => setView((v) => ({ ...v, zoom: Math.max(0.05, v.zoom / 1.25) })) },
        { sep: true },
        { header: 'Paneller' },
        ...ALL_PANELS.map((p) => ({
          label: p === 'ai' ? 'Yapay Zekâ' : p === 'faceswap' ? 'Face Swap' : p === 'lora' ? 'LoRA ve hazır kombinasyonlar' : p === 'styles' ? 'Stiller' : p === 'props' ? 'Özellikler & Renk' : 'Katmanlar',
          checked: dock.isVisible(p),
          onClick: () => (dock.isVisible(p) ? dock.hidePanel(p) : dock.showPanel(p)),
        })),
        { header: 'Araç çubuğu' },
        { label: 'Solda', checked: dock.layout.rail === 'left', onClick: () => dock.setRail('left') },
        { label: 'Sağda', checked: dock.layout.rail === 'right', onClick: () => dock.setRail('right') },
        { label: 'Altta', checked: dock.layout.rail === 'bottom', onClick: () => dock.setRail('bottom') },
        { sep: true },
        { label: 'Panel yerleşimini sıfırla', hint: 'Tüm paneller sağda tek grupta (varsayılan)', onClick: dock.reset },
        { sep: true },
        { header: 'Araçlar' },
        ...TOOLS.map((t) => ({ label: t.label, shortcut: t.key, checked: tool === t.id, onClick: () => setTool(t.id) })),
      ],
    },
    {
      id: 'layer', label: 'Katman', items: [
        { label: 'Yeni boş katman', onClick: addBlank },
        { label: 'Görsel ekle…', onClick: () => fileRef.current?.click() },
        { sep: true },
        { label: 'En öne getir', shortcut: 'Ctrl+Shift+]', disabled: !sel, onClick: () => moveLayer('top') },
        { label: 'Öne getir', shortcut: 'Ctrl+]', disabled: !sel, onClick: () => moveLayer(1) },
        { label: 'Arkaya gönder', shortcut: 'Ctrl+[', disabled: !sel, onClick: () => moveLayer(-1) },
        { label: 'En arkaya gönder', shortcut: 'Ctrl+Shift+[', disabled: !sel, onClick: () => moveLayer('bottom') },
        { sep: true },
        { label: 'Yatay çevir', disabled: !sel, onClick: () => sel && apply(updateLayer(sel.id, { flipX: !sel.flipX })) },
        { label: 'Dikey çevir', disabled: !sel, onClick: () => sel && apply(updateLayer(sel.id, { flipY: !sel.flipY })) },
        { label: 'Dönüşümü sıfırla', disabled: !sel, onClick: () => sel && apply(updateLayer(sel.id, { sx: 1, sy: 1, rot: 0, flipX: false, flipY: false })) },
        { label: sel && !sel.visible ? 'Göster' : 'Gizle', disabled: !sel, onClick: () => sel && apply(updateLayer(sel.id, { visible: !sel.visible })) },
        { sep: true },
        { label: 'Katmanı genişlet…', shortcut: 'X', disabled: !sel || aiBusyAny, onClick: () => openExpand() },
      ],
    },
    {
      id: 'ai', label: 'Yapay Zekâ', items: [
        { label: 'Arka planı kaldır', disabled: !sel || aiBusyAny, onClick: () => { setAiSource('layer'); runAI('removeBg', ''); } },
        { label: 'Seçili objeyi yeniden üret…', disabled: (!sel && !(!!mask && maskHasPixels(mask.canvas))) || aiBusyAny, onClick: () => setShowRegenObj(true) },
        { label: 'Objeyi kaldır ve arka planı doldur', disabled: (!sel && !(!!mask && maskHasPixels(mask.canvas))) || aiBusyAny, onClick: runRemoveObject },
        { label: 'Ana nesneyi maskele', disabled: !sel || aiBusyAny || maskBusy, onClick: () => { setAiSource('layer'); runAutoMask('subject'); } },
        { label: 'Kaliteyi artır', disabled: !sel || aiBusyAny, onClick: () => { setAiSource('layer'); runAI('upscale', ''); } },
        { sep: true },
        { label: 'Görselden istem çıkar…', onClick: () => { setItpInitialImg(null); setShowImageToPrompt(true); } },
        { label: 'Galeri', onClick: () => setShowGallery(true) },
        { label: 'Raporlar', onClick: () => setShowStats(true) },
        { label: 'Kullanım ve işlem geçmişi', onClick: () => setShowUsage(true) },
      ],
    },
    {
      id: 'gallery', label: 'Galeri', items: [], action: () => setShowGallery(true), active: showGallery,
      hint: 'Galeri — tüm görsellerinizi modellere göre görüntüleyin, yeniden adlandırın, klasörleyin',
      icon: <svg width="13" height="13" viewBox="0 0 16 16" aria-hidden><rect x="1.5" y="2.5" width="13" height="11" rx="2" fill="none" stroke="currentColor" strokeWidth="1.4"/><circle cx="5.5" cy="6" r="1.3" fill="currentColor"/><path d="M2.5 12l3.5-3.5 2.5 2.5 2-2 3 3" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round"/></svg>,
    },
    {
      id: 'stats', label: 'Raporlar', items: [], action: () => setShowStats(true), active: showStats,
      hint: 'Raporlar ve istatistik — model karşılaştırma PDF\'lerinin grafikli özeti',
      icon: <svg width="13" height="13" viewBox="0 0 16 16" aria-hidden><path d="M2 14h12" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round"/><rect x="3" y="8" width="2.4" height="5" rx=".6" fill="currentColor"/><rect x="6.8" y="4" width="2.4" height="9" rx=".6" fill="currentColor" opacity=".85"/><rect x="10.6" y="6.5" width="2.4" height="6.5" rx=".6" fill="currentColor" opacity=".7"/></svg>,
    },
    {
      id: 'help', label: 'Yardım', items: [
        { header: 'Sık kullanılan kısayollar' },
        { label: 'Kaydet / Farklı kaydet', shortcut: 'Ctrl+S / Ctrl+Shift+S' },
        { label: 'Proje aç', shortcut: 'Ctrl+O' },
        { label: 'PNG dışa aktar', shortcut: 'Ctrl+E' },
        { label: 'Geri al / Yinele', shortcut: 'Ctrl+Z / Ctrl+Y' },
        { label: 'Fırça boyutu', shortcut: '[ ve ]' },
        { label: 'Tuvali kaydır', shortcut: 'Boşluk' },
        { sep: true },
        { label: 'Güncelleştirmeleri denetle…', hint: 'GitHub\'da yeni Photo AI sürümü var mı bak; varsa buradan kur', onClick: () => setShowUpdate(true) },
        { label: 'Photo AI hakkında…', hint: 'Uygulamanın ne yaptığı, sürümü ve geliştiricisi', onClick: () => setShowAbout(true) },
        { label: 'Proje dosyaları (.pai) hakkında', hint: '.pai bir ZIP arşividir: project.json + her katman ayrı PNG', onClick: () => notify('.pai proje dosyası: tüm katmanlar, konumları, görünürlükleri ve tuval boyutu tek dosyada. Çift tıklayınca Photo AI’da açılır (kurulum için “Photo AI Kurulum.bat”).') },
      ],
    },
  ];

  const usedPct = totals && config?.budget ? Math.min(100, (totals.cost / config.budget) * 100) : 0;

  // Aktif çalışma alanında canlı önizleme veya çoklu üretim şeridi (yalnızca bu çalışma alanının kendi işlemi!)
  const isGeneratingInThisWs = !!localStatus?.busy && (localStatus.workspaceId === activeId || (!!busyByWs[activeId] && !localStatus.workspaceId));
  const activeLivePreview: LivePreview | null = isGeneratingInThisWs && (previewImg || batchCompleted.length > 0)
    ? {
        img: previewImg && (!previewImg.wsId || previewImg.wsId === activeId) ? previewImg.img : null,
        pct: localStatus?.progress || 1,
        step: localStatus?.step || 0,
        totalSteps: localStatus?.totalSteps || 0,
        status: localStatus?.status || 'Oluşturuluyor…',
        label: typeof batchSelectedSlot === 'number'
          ? `Görsel #${batchSelectedSlot + 1} (Tamamlandı) · Arka planda #${localStatus?.imageIndex || 1}/${localStatus?.imageTotal || 1} devam ediyor`
          : undefined,
      }
    : null;

  const activeBatchStrip: BatchStrip | null =
    isGeneratingInThisWs && (localStatus?.imageTotal || 1) > 1
      ? {
          total: localStatus?.imageTotal || 1,
          currentIndex: localStatus?.imageIndex || 1,
          completed: batchCompleted,
          selectedSlot: batchSelectedSlot,
          onSelectSlot: setBatchSelectedSlot,
        }
      : null;

  const activeVariantsBar: VariantsBar | null =
    !activeBatchStrip && activeWs.variants.length > 1
      ? {
          variants: activeWs.variants,
          active: activeWs.activeVariant,
          onSelect: selectVariant,
        }
      : null;

  const hasMaskActive = !!mask && maskHasPixels(mask.canvas);
  const needAiSrc = aiSource === 'layer' ? !sel : state.layers.length === 0;
  const aiEngineReady = engine === 'local' ? (!!localStatus?.running || !!localStatus?.installed) : !!config?.hasKey;
  const railAiDisabled = !!busy || isAnyBusy || !!localStatus?.busy || maskBusy || !aiEngineReady;

  const localReadyTop = !!localStatus?.running && !!localStatus?.ready;
  const localStartingTop = !!localStatus?.starting;
  const localBusyTop = !!localStatus?.busy || !!busy || isAnyBusy;
  const shortGpuName = (localStatus?.gpu || 'Yerel GPU').replace(/^NVIDIA\s+GeForce\s+/i, '');

  // ---------- Panel yuvaları (IDE yerleşimi) ----------
  const activeLoraCount = (isFluxModel(localSettings.checkpoint) ? localSettings.fluxLoras || [] : localSettings.loras).filter((l) => l.enabled).length;
  const panelLabel = (p: PanelId) => (p === 'ai' ? 'Yapay Zekâ' : p === 'faceswap' ? 'Face Swap' : p === 'lora' ? `LoRA (${activeLoraCount})` : p === 'styles' ? `Stiller (${localSettings.styles.length})` : p === 'props' ? 'Özellikler & Renk' : `Katmanlar (${state.layers.filter((x) => !x.groupId).length})`);
  const panelIcon = (p: PanelId) => (p === 'ai' ? '✦' : p === 'faceswap' ? '☺' : p === 'lora' ? '❖' : p === 'styles' ? '✧' : p === 'props' ? '◐' : '▤');
  const renderPanel = (p: PanelId) => {
    if (p === 'ai') return (<>
              {compGuide?.wsId === activeId && !isFluxModel(localSettings.checkpoint) && (
                <div className="comp-guide">
                  <img src={`data:image/jpeg;base64,${compGuide.data}`} alt="" />
                  <span><b>Kompozisyon kılavuzu açık</b><small>Yeni görseller bu poz ve yerleşimi izler.</small></span>
                  <button type="button" className="chip" onClick={() => setCompGuide(null)}>Kaldır</button>
                </div>
              )}
              <AIPanel
                config={config}
                engine={engine}
                setEngine={setEngine}
                localStatus={localStatus}
                localSettings={localSettings}
                setLocalSettings={setLocalSettings}
                onStartLocal={startLocal}
                onInterruptLocal={interruptLocal}
                onReplaceDuringGen={handleReplaceDuringGen}
                openLocalSettings={() => setShowLocalSettings(true)}
                openLoraPanel={() => dock.showPanel('lora')}
                openOutputFolder={openOutputFolder}
                objectOnly={objectOnly}
                setObjectOnly={setObjectOnly}
                autoLayer={autoLayer}
                setAutoLayer={setAutoLayer}
                hasSelection={!!sel}
                hasLayers={state.layers.length > 0}
                hasMask={hasMaskActive}
                onClearMask={() => setMask(null)}
                onPickMaskTool={() => setTool('mask')}
                maskBusy={maskBusy}
                busy={busy}
                isAnyBusy={isAnyBusy}
                last={last}
                recentLocalRecords={recentLocalRecords}
                prompt={activeWs.lastPrompt}
                setPrompt={(p) => updateWs(activeId, (w) => ({ ...w, lastPrompt: p }))}
                promptLang={promptLang}
                setPromptLang={setPromptLang}
                savedPresets={savedPresets}
                onSavePreset={handleSaveCurrentPreset}
                onApplySavedPreset={handleApplySavedPreset}
                onApplyCombo={handleApplyCombo}
                source={aiSource}
                setSource={setAiSource}
                run={runAI}
                openSettings={() => setShowSettings(true)}
              /></>);
    if (p === 'faceswap') return (
      <FacePanel editor={editor} notify={notify} setMask={(m) => setMask(m)} onMaskTool={() => setTool('mask')}
        job={faceJob} onSwap={runFaceSwap} memVersion={faceMemVersion} />
    );
    if (p === 'props') return <PropertiesPanel editor={editor} maskActive={hasMaskActive} maskIsInvert={!!mask?.invertOf} onIsolateMask={isolateMaskToLayer} />;
    if (p === 'lora' || p === 'styles') return (
      <LocalSettingsModal
        embedded={p}
        status={localStatus}
        value={localSettings}
        onChange={setLocalSettings}
        onClose={() => {}}
        savedPresets={savedPresets}
        onApplySavedPreset={handleApplySavedPreset}
        onDeleteSavedPreset={handleDeleteSavedPreset}
        onApplyCombo={handleApplyCombo}
        onSaveCurrentPreset={handleSaveCurrentPreset}
        savedLoraPresets={savedLoraPresets}
        onSaveLoraPreset={handleSaveLoraPreset}
        onDeleteLoraPreset={handleDeleteLoraPreset}
      />
    );
    return (
              <LayersPanel
                editor={editor} onAddImage={() => fileRef.current?.click()} onAddBlank={addBlank}
                onDuplicate={duplicate} onDelete={deleteSelected} onMove={(d) => moveLayer(d)}
                onContext={(x, y) => setMenu({ x, y })}
                multiSel={multiSel}
                setMultiSel={setMultiSel}
                onUnmerge={unmergeLayer}
              />);
  };
  const railDrag = useRailDrag(dock);
  const railPos = dock.layout.rail;

  if (shutdownDone) {
    return (
      <div className="app" style={{ display: 'grid', placeItems: 'center', background: '#111116', color: '#e8e8ee' }}>
        <div style={{ textAlign: 'center', maxWidth: 420, padding: 28, borderRadius: 14, background: '#191922', border: '1px solid #2b2b38' }}>
          <h2 style={{ margin: '0 0 10px', fontSize: 18 }}>Photo AI tamamen kapatıldı</h2>
          <p style={{ margin: 0, color: '#a5a4b2', fontSize: 13, lineHeight: 1.5 }}>
            Yerel ekran kartı motoru (VRAM), arka plan sunucuları ve sistem tepsisi simgesi durduruldu. Bu pencereyi güvenle kapatabilirsiniz.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="app">
      <header className="topbar">
        <MenuBar menus={menuDefs} />
        <div className="top-actions">
          <button className="icon-btn" title="Geri al (Ctrl+Z)" onClick={undo} disabled={!editor.canUndo}><IUndo /></button>
          <button className="icon-btn" title="Yinele (Ctrl+Y)" onClick={redo} disabled={!editor.canRedo}><IRedo /></button>
          <span className="vsep" />
          <button className="icon-btn" title="Görseli ortala — varsayılan görünüme dön (Ctrl+0)" onClick={() => setFitSignal((n) => n + 1)}><IFit /></button>
          <span className="vsep" />
          <button
            type="button"
            className={'btn sm top-itp-btn' + (showImageToPrompt ? ' on' : '')}
            title="Görselden İstem & Tahmini Üretim Metadata Stüdyosunu aç — beğendiğiniz bir fotoğrafı sürükleyip pozitif/negatif istem ve tüm tahmini ayarları çıkarın"
            onClick={() => { setItpInitialImg(null); setShowImageToPrompt(true); }}
          >
            <svg className="itp-ic" width="14" height="14" viewBox="0 0 16 16" aria-hidden><path d="M8 1.5l1.4 3.6L13 6.5 9.4 7.9 8 11.5 6.6 7.9 3 6.5l3.6-1.4z" fill="currentColor"/><path d="M13 10.5l.6 1.4 1.4.6-1.4.6-.6 1.4-.6-1.4-1.4-.6 1.4-.6z" fill="currentColor" opacity=".7"/></svg>
            <span>Görselden İstem</span>
          </button>
        </div>
        <div className="top-right">
          <button
            className={'usage-pill' + (engine === 'local' ? (localBusyTop ? ' busy' : localReadyTop ? ' ok' : localStartingTop ? ' boot' : ' off') : '')}
            onClick={() => setShowUsage(true)}
            title={engine === 'local'
              ? `${localStatus?.gpu || 'Yerel GPU'}${localStatus?.vramTotalGb ? ` · ${localStatus.vramFreeGb?.toFixed(1)}/${localStatus.vramTotalGb.toFixed(0)} GB boş VRAM` : ''} — Kullanım ve işlem geçmişini aç`
              : 'Kullanım ve işlem geçmişi'}
          >
            <IChart size={14} />
            {engine === 'local' ? (
              <>
                <span className={'top-gpu-dot' + (localBusyTop ? ' busy' : localReadyTop ? ' ok' : localStartingTop ? ' boot' : ' off')} />
                <span>
                  {localBusyTop
                    ? `%${localStatus?.progress || 1} · ${shortGpuName}`
                    : localReadyTop
                      ? `Hazır · ${shortGpuName}`
                      : localStartingTop
                        ? 'Yükleniyor…'
                        : 'Motor Kapalı'}
                </span>
              </>
            ) : (
              <>
                <span>{totals ? fmtNum(totals.tokens) : '—'} token</span>
                <span className="muted">·</span>
                <span>{totals ? fmtUsd(totals.cost) : '—'}</span>
                <span className="mini-bar"><span style={{ width: usedPct + '%' }} /></span>
              </>
            )}
          </button>
          {updateInfo?.newer && (
            <button className="top-update-btn" onClick={() => setShowUpdate(true)} title="Yeni Photo AI sürümünü görüntüle ve kur">
              <span className="dot" /> Güncelleme var · v{updateInfo.latest}
            </button>
          )}
          <button className="icon-btn" title="Ayarlar" onClick={() => setShowSettings(true)}><IGear /></button>
          <button className="top-export-btn" onClick={exportToLocation} title="Görseli istediğiniz konuma PNG, JPEG veya WEBP olarak dışa aktarın"><IDownload size={14} /> Dışa aktar</button>
          <button className="icon-btn danger" title="Photo AI ve yerel GPU motorunu kapat (Ctrl+Q)" onClick={() => setShowShutdown(true)}><IPower /></button>
        </div>
      </header>

      {/* Çoklu Çalışma Alanı Sekmeleri */}
      <div className="ws-bar">
        {workspaces.map((w) => {
          const wBusy = !!busyByWs[w.id];
          const isRunningHere = localStatus?.busy && localStatus?.workspaceId === w.id;
          return (
            <div
              key={w.id}
              className={'ws-tab' + (w.id === activeId ? ' on' : ' off')}
              onClick={() => editor.switchWorkspace(w.id)}
              onDoubleClick={(e) => { e.stopPropagation(); setEditingWsId(w.id); }}
              title={w.id === activeId ? 'Aktif çalışma alanı · Adını değiştirmek için çift tıklayın' : 'Bu çalışma alanına geç · Adını değiştirmek için çift tıklayın'}
            >
              {wBusy ? <span className="ws-spin" /> : <span className={'ws-dot' + (w.id === activeId ? ' on' : '')} />}
              {editingWsId === w.id ? (
                <input
                  className="ws-rename"
                  autoFocus
                  defaultValue={w.name}
                  onClick={(e) => e.stopPropagation()}
                  onBlur={(e) => { editor.renameWorkspace(w.id, e.target.value); setEditingWsId(null); }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') { editor.renameWorkspace(w.id, (e.target as HTMLInputElement).value); setEditingWsId(null); }
                    if (e.key === 'Escape') setEditingWsId(null);
                    e.stopPropagation();
                  }}
                />
              ) : (
                <span className="ws-name" title={w.filePath || 'Henüz kaydedilmedi'}>{w.name}</span>
              )}
              {savingWs === w.id ? <span className="ws-spin" /> : isWorkspaceDirty(w) && <span className="ws-dirty" title="Kaydedilmemiş değişiklikler var (Ctrl+S)">●</span>}
              {isRunningHere && <span className="ws-pct">%{localStatus?.progress || 1}</span>}
              {(workspaces.length > 1 || w.state.layers.length > 0 || !!w.filePath) && (
                <button
                  className="ws-close"
                  title="Çalışma alanını kapat (Ctrl+Alt+W)"
                  onClick={(e) => { e.stopPropagation(); requestCloseWorkspace(w.id); }}
                >
                  <IClose size={11} />
                </button>
              )}
            </div>
          );
        })}
        <button className="ws-add" title="Yeni 1920×1080 çalışma alanı aç" onClick={() => editor.addWorkspace('transparent')}>
          <IPlus size={13} /> Yeni çalışma alanı
        </button>
      </div>

      <div className={`main rail-${railPos}`}>
        <nav className={'toolrail' + (railPos === 'bottom' ? ' horiz' : '')}>
          <div className="rail-grip" onPointerDown={railDrag.start} title="Araç çubuğunu tutup sola, sağa ya da alta sürükleyin" onDoubleClick={() => dock.setRail(railPos === 'left' ? 'right' : railPos === 'right' ? 'bottom' : 'left')}>
            <span /><span /><span />
          </div>
          {TOOLS.map(({ id, label, key, Icon }) => (
            <button key={id} className={'tool' + (tool === id ? ' on' : '')} title={`${label} (${key})`} onClick={() => setTool(id)}><Icon size={18} /></button>
          ))}
          <span className="hsep" />
          <button
            className={'tool ai-act' + (objSearch ? ' on' : '')}
            title="Nesneyi yazarak ara ve seç (ör. yüz, saç, köpek) — AI ile maskele ya da ayrı katmana ayır"
            onClick={(e) => {
              if (objSearch) { setObjSearch(null); return; }
              const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
              const W = 330, H = 190;
              let x = r.right + 10, y = r.top - 6;
              if (railPos === 'right') x = r.left - W - 10;
              if (railPos === 'bottom') { x = Math.min(window.innerWidth - W - 8, Math.max(8, r.left - W / 2)); y = r.top - H - 10; }
              setObjSearch({ x, y: Math.max(54, Math.min(window.innerHeight - H - 36, y)) });
            }}
          >
            {(maskBusy || busy === 'segment') ? <span className="spinner" /> : (
              <svg width="18" height="18" viewBox="0 0 20 20" aria-hidden><circle cx="8.5" cy="8.5" r="5.2" fill="none" stroke="currentColor" strokeWidth="1.6"/><path d="M12.5 12.5 17 17" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"/><path d="M8.5 6v5M6 8.5h5" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" opacity=".7"/></svg>
            )}
          </button>
          <button
            className={'tool ai-act' + (showRegenObj ? ' on' : '')}
            title="Objeyi yeniden üret… (Seçili obje veya maskeli bölgeyi değiştir)"
            disabled={railAiDisabled || (!sel && !hasMaskActive)}
            onClick={() => setShowRegenObj(true)}
          >
            {busy === 'regenObject' ? <span className="spinner" /> : <IRegenObj size={18} />}
          </button>
          <button
            className="tool ai-act"
            title="Objeyi sil ve arka planı doldur (AI)"
            disabled={railAiDisabled || (!sel && !hasMaskActive)}
            onClick={runRemoveObject}
          >
            {busy === 'removeObject' ? <span className="spinner" /> : <IRemoveObj size={18} />}
          </button>
          <button
            className="tool ai-act"
            title="Arka planı kaldır (AI)"
            disabled={railAiDisabled || needAiSrc}
            onClick={() => runAI('removeBg', '')}
          >
            {busy === 'removeBg' ? <span className="spinner" /> : <IRemoveBg size={18} />}
          </button>
          <button
            className="tool ai-act"
            title="Katmanlara ayır (AI)"
            disabled={railAiDisabled || needAiSrc}
            onClick={() => runAI('decompose', objectQuery)}
          >
            {busy === 'decompose' ? <span className="spinner" /> : <ILayersSplit size={18} />}
          </button>
          <button
            className={'tool ai-act' + (expandTarget ? ' on' : '')}
            title="Katmanı genişlet… (X)"
            disabled={!!busy || isAnyBusy || maskBusy || needAiSrc}
            onClick={() => openExpand()}
          >
            {busy === 'expand' ? <span className="spinner" /> : <IExpand size={18} />}
          </button>
          <button
            className="tool ai-act"
            title="Kalite artır (AI 4K süper çözünürlük)"
            disabled={railAiDisabled || needAiSrc}
            onClick={() => runAI('upscale', activeWs.lastPrompt)}
          >
            {busy === 'upscale' ? <span className="spinner" /> : <IUpscale size={18} />}
          </button>
        </nav>
        <DockSideView side="left" dock={dock} render={renderPanel} label={panelLabel} icon={panelIcon} dragging={dockDragging} setDragging={setDockDragging} />

        <div className="stage-wrap">
          <DockEdgeZone side="left" dock={dock} dragging={dockDragging} setDragging={setDockDragging} />
          <DockEdgeZone side="right" dock={dock} dragging={dockDragging} setDragging={setDockDragging} />
          {(tool === 'brush' || tool === 'eraser') && (
            <div className="optbar">
              <span>{tool === 'brush' ? 'Fırça' : 'Silgi'}</span>
              {tool === 'brush' && <input type="color" value={brush.color} onChange={(e) => setBrush({ ...brush, color: e.target.value })} title="Renk" />}
              <label>Boyut<input type="range" min={1} max={300} value={brush.size} onChange={(e) => setBrush({ ...brush, size: Number(e.target.value) })} /><b>{brush.size}px</b></label>
              <label>Sertlik<input type="range" min={0} max={100} value={Math.round(brush.hardness * 100)} onChange={(e) => setBrush({ ...brush, hardness: Number(e.target.value) / 100 })} /><b>{Math.round(brush.hardness * 100)}%</b></label>
            </div>
          )}
          {(tool === 'mask' || mask) && tool !== 'brush' && tool !== 'eraser' && (
            <div className="optbar mask-bar">
              <div className="seg mini">
                <button className={maskMode === 'add' ? 'on' : ''} onClick={() => { setMaskMode('add'); setTool('mask'); }}>Maske boya</button>
                <button className={maskMode === 'erase' ? 'on' : ''} onClick={() => { setMaskMode('erase'); setTool('mask'); }}>Maske sil</button>
              </div>
              <label>Boyut<input type="range" min={4} max={300} value={brush.size} onChange={(e) => setBrush({ ...brush, size: Number(e.target.value) })} /><b>{brush.size}px</b></label>
              {localStatus?.installed && (
                <button className="chip" disabled={maskBusy || !!busy || !state.layers.length} onClick={() => runAutoMask('subject')} title="Ana nesneyi ekran kartıyla otomatik maskele">
                  {maskBusy ? 'Maskeleniyor…' : 'Otomatik (Ana nesne)'}
                </button>
              )}
              {mask && (
                <>
                  <button className="chip" onClick={() => setMask((m) => (m ? { ...m, canvas: invertMaskCanvas(m.canvas), rev: m.rev + 1, invertOf: undefined } : null))}>Ters çevir</button>
                  <button className="chip" onClick={() => maskToLayer(false)}>Katmana ayır</button>
                  <button className="chip on" disabled={!!busy} onClick={() => setShowRegenObj(true)}>Yeniden üret…</button>
                  <button className="chip danger" disabled={!!busy} onClick={runRemoveObject}>Sil ve doldur</button>
                  <button className="chip" onClick={() => setMask(null)}>Temizle</button>
                </>
              )}
            </div>
          )}
          <Stage
            editor={editor} tool={tool} view={view} setView={setView} brush={brush}
            mask={mask} setMask={setMask} maskMode={maskMode}
            lasso={lasso} setLasso={setLasso} livePreview={activeLivePreview} batchStrip={activeBatchStrip} variantsBar={activeVariantsBar} fitSignal={fitSignal}
            onContext={(x, y) => setMenu({ x, y })} onFiles={onFiles}
          />
        </div>

        {/* IDE tarzı sağ panel yuvası: sekmeler sürüklenip sola/alta taşınabilir */}
        <DockSideView side="right" dock={dock} render={renderPanel} label={panelLabel} icon={panelIcon} dragging={dockDragging} setDragging={setDockDragging} />
      </div>

      {railDrag.overlay}
      {objSearch && (
        <div className="obj-pop" style={{ left: objSearch.x, top: objSearch.y }} onPointerDown={(e) => e.stopPropagation()}>
          <div className="obj-pop-head">
            <span>Nesneyi yazarak seç</span>
            <button className="icon-btn" title="Kapat (Esc)" onClick={() => setObjSearch(null)}><IClose size={12} /></button>
          </div>
                <div className="obj-pop-row">
                  <input
                    className="obj-pop-input" autoFocus
                    placeholder="Nesne (örn. yüz, saç, ceket, köpek…)"
                    value={objectQuery}
                    onChange={(e) => setObjectQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && objectQuery.trim() && !railAiDisabled && !needAiSrc) {
                        if (engine === 'local') runAutoMask('object', objectQuery);
                        else runAI('segment', objectQuery);
                      }
                      if (e.key === 'Escape') setObjSearch(null);
                      e.stopPropagation();
                    }}
                  />
                  {engine === 'local' && (
                    <button
                      className={'btn sm' + (maskBusy ? ' loading' : '')}
                      disabled={railAiDisabled || needAiSrc || !objectQuery.trim()}
                      title="Ekran kartıyla nesneyi otomatik maskele (gerekirse fırçayla düzelt)"
                      onClick={() => runAutoMask('object', objectQuery)}
                    >
                      {maskBusy ? <span className="spinner" /> : null}Maskele
                    </button>
                  )}
                  <button
                    className={'btn sm' + (busy === 'segment' ? ' loading' : '')}
                    disabled={railAiDisabled || needAiSrc || !objectQuery.trim()}
                    title="Yazılan nesneyi yeni katmana ayır"
                    onClick={() => runAI('segment', objectQuery)}
                  >
                    {busy === 'segment' ? <span className="spinner" /> : null}Ayır
                  </button>
                </div>
          <div className="obj-pop-chips">
            {['yüz', 'saç', 'kıyafet', 'gökyüzü', 'kedi', 'köpek', 'araba'].map((q) => (
              <button key={q} className="chip" onClick={() => setObjectQuery(q)}>{q}</button>
            ))}
          </div>
          <p className="obj-pop-hint">{needAiSrc ? 'Önce bir katman seçin.' : 'Maskele: bulunan alan maske olur (fırçayla düzeltebilirsiniz). Ayır: nesne yeni katmana kopyalanır.'}</p>
        </div>
      )}
      {faceJob && <FaceJobCard job={faceJob} />}
      {faceResult && (
        <FaceResultCard result={faceResult} onNewWorkspace={faceResultToNewWs} onApplyHere={faceResultApplyHere}
          onRetry={faceRetry} onDiscard={() => { setFaceResult(null); notify('Değişiklik uygulanmadı; görsel olduğu gibi duruyor.'); }} />
      )}
      {applyAsk && (
        <ApplyChoiceModal title={applyAsk.title} detail={applyAsk.detail}
          onPick={(m) => { applyAsk.resolve(m); setApplyAsk(null); }} />
      )}
      <footer className="statusbar">
        <span>{TOOLS.find((t) => t.id === tool)?.label}</span>
        <span className="muted">
          {tool === 'move' && 'Sürükle: taşı · köşe: orantılı ölçek (Shift: serbest) · üst tutamaç: döndür · Tekerlek: yakınlaş/uzaklaş · Boşluk+sürükle: kaydır · Ctrl+0: ortala · Ctrl+Q: kapat'}
          {tool === 'lasso' && 'Nesnenin çevresini çizin → Sağ tık: AI maskesine çevir veya yeni katmana kopyala/kes'}
          {tool === 'mask' && 'Düzenlemek istediğiniz alanı boyayın → sağ panelden istem girip yalnızca o alanı değiştirin · [ ] boyut'}
          {(tool === 'brush' || tool === 'eraser') && 'Seçili katmana boyar · [ ] boyut · Katman yoksa yeni katman açılır'}
          {tool === 'hand' && 'Sürükleyerek kaydırın · fare tekerleği: yakınlaştır'}
        </span>
        <span className="grow" />
        {(isAnyBusy || maskBusy) && (
          <span className="busy">
            <span className="spinner" />
            {engine === 'local'
              ? `%${localStatus?.progress || 1} · ${localStatus?.status || 'Yerel GPU çalışıyor…'}${localStatus?.totalSteps ? ` (${localStatus.step}/${localStatus.totalSteps})` : ''}`
              : 'Gemini çalışıyor…'}
          </span>
        )}
        <button type="button" className="copyright" title="Photo AI hakkında" onClick={() => setShowAbout(true)}>{APP_COPYRIGHT}</button>
      </footer>

      <input ref={fileRef} type="file" accept="image/*" multiple hidden onChange={(e) => { onFiles([...(e.target.files || [])]); e.target.value = ''; }} />
      {menu && <ContextMenu x={menu.x} y={menu.y} items={menuItems()} onClose={() => setMenu(null)} />}
      {showSettings && (
        <SettingsModal
          config={config}
          autosave={autosave}
          setAutosave={setAutosave}
          onClose={() => setShowSettings(false)}
          onSaved={(c) => { setConfig(c); setEngine(c.engine || 'local'); refreshLocal(); notify('Ayarlar kaydedildi'); }}
        />
      )}
      {showLocalSettings && (
        <LocalSettingsModal
          status={localStatus}
          value={localSettings}
          onChange={setLocalSettings}
          onClose={() => setShowLocalSettings(false)}
          savedPresets={savedPresets}
          onApplySavedPreset={(sp, withPrompt) => { handleApplySavedPreset(sp, withPrompt); if (withPrompt) setShowLocalSettings(false); }}
          onDeleteSavedPreset={handleDeleteSavedPreset}
          onApplyCombo={handleApplyCombo}
          onSaveCurrentPreset={handleSaveCurrentPreset}
          savedLoraPresets={savedLoraPresets}
          onSaveLoraPreset={handleSaveLoraPreset}
          onDeleteLoraPreset={handleDeleteLoraPreset}
        />
      )}
      {showUsage && <UsageModal onClose={() => { setShowUsage(false); refreshTotals(); }} />}
      {showShutdown && (
        <ShutdownModal
          onClose={() => setShowShutdown(false)}
          onWindowOnly={handleWindowOnly}
          onShutdownAll={handleShutdownAll}
        />
      )}
      {showRegenObj && (
        <RegenObjectModal
          layerName={sel?.name || 'Maskeli alan'}
          hasMask={!!mask && maskHasPixels(mask.canvas)}
          busy={busy === 'regenObject'}
          onClose={() => setShowRegenObj(false)}
          onApply={runRegenObject}
          settings={localSettings}
          status={localStatus}
        />
      )}
      {closeAskId && (() => {
        const w = editor.getWorkspace(closeAskId);
        if (!w) return null;
        return (
          <Modal title="Kaydedilmemiş değişiklikler" onClose={() => setCloseAskId(null)}>
            <div className="form">
              <p style={{ margin: 0, lineHeight: 1.55 }}>
                <b>{w.name}</b> çalışma alanında kaydedilmemiş değişiklikler var. Kapatmadan önce kaydetmek ister misiniz?
              </p>
              {w.filePath && <p className="muted" style={{ margin: 0, fontSize: 12, wordBreak: 'break-all' }}>{w.filePath}</p>}
              <div className="actions">
                <button className="btn ghost" onClick={() => setCloseAskId(null)}>Vazgeç</button>
                <span className="grow" />
                <button className="btn" onClick={() => { const id = closeAskId; setCloseAskId(null); editor.closeWorkspace(id); }}>Kaydetme</button>
                <button
                  className="btn primary"
                  autoFocus
                  onClick={async () => {
                    const id = closeAskId;
                    setCloseAskId(null);
                    if (await saveWorkspace(id)) editor.closeWorkspace(id);
                  }}
                >
                  Kaydet
                </button>
              </div>
            </div>
          </Modal>
        );
      })()}
      {showAbout && <AboutModal onClose={() => setShowAbout(false)} />}
      {showUpdate && <UpdateModal initial={updateInfo} onInfo={setUpdateInfo} onClose={() => setShowUpdate(false)} />}
      {showStats && <StatsModal onClose={() => setShowStats(false)} onNotify={notify} />}
      {showGallery && (
        <GalleryModal
          onClose={() => setShowGallery(false)}
          onNotify={notify}
          onAddToCanvas={async (url, name) => {
            try {
              const resp = await fetch(url);
              const blob = await resp.blob();
              const f = new File([blob], name, { type: blob.type || 'image/png' });
              await onFiles([f]);
            } catch (e) {
              notify((e as Error).message, true);
            }
          }}
          onAnalyzeImage={(url, name) => {
            setItpInitialImg({ url, name });
            setShowImageToPrompt(true);
          }}
        />
      )}
      {showImageToPrompt && (
        <ImageToPromptModal
          onClose={() => { setShowImageToPrompt(false); setItpInitialImg(null); }}
          initialImage={itpInitialImg}
          hasCanvas={state.layers.length > 0}
          hasSelectedLayer={!!sel}
          availableCheckpoints={localStatus?.checkpoints || []}
          fluxInstalled={!!localStatus?.fluxInstalled}
          onGrabCanvas={() => {
            if (!state.layers.length) return null;
            const flat = flatten(state.doc, state.layers, state.bg === 'white' ? '#ffffff' : undefined);
            return canvasToBase64(flat);
          }}
          onGrabLayer={() => (sel ? canvasToBase64(processed(sel)) : null)}
          onApply={(p: ApplyDescribedPayload) => {
            updateWs(activeId, (w) => ({ ...w, lastPrompt: p.positivePrompt }));
            setCompGuide(p.compositionImage ? { wsId: activeId, data: p.compositionImage } : null);
            setPromptLang('en');
            const availSdxlLoras = new Set(localStatus?.loras || []);
            const availFluxLoras = new Set(localStatus?.fluxLoras || []);
            let nextSettings: LocalGenSettings = {
              ...localSettings,
              negativePrompt: p.negativePrompt,
            };
            if (p.applyFullSettings) {
              const [aw, ah] = (p.aspect || '896*1152').split('*').map(Number);
              const filteredSdxl = p.loras
                ? p.loras.filter((x) => !availSdxlLoras.size || availSdxlLoras.has(x.name)).map((x) => ({ ...x }))
                : undefined;
              const filteredFlux = p.fluxLoras
                ? p.fluxLoras.filter((x) => !availFluxLoras.size || availFluxLoras.has(x.name)).map((x) => ({ ...x }))
                : undefined;
              nextSettings = {
                ...nextSettings,
                checkpoint: p.model || nextSettings.checkpoint,
                performance: p.performance || getDefaultPerfForModel(p.model || nextSettings.checkpoint),
                cfgScale: p.useFluxTarget ? nextSettings.cfgScale : (p.cfgScale ?? nextSettings.cfgScale),
                sharpness: p.sharpness ?? nextSettings.sharpness,
                genAspect: p.aspect || nextSettings.genAspect,
                useCustomSize: false,
                customWidth: aw || 896,
                customHeight: ah || 1152,
                ...(p.useFluxTarget && filteredFlux ? { fluxLoras: filteredFlux } : {}),
                ...(!p.useFluxTarget && filteredSdxl ? { loras: filteredSdxl } : {}),
              };
            }
            setLocalSettings(nextSettings);
            notify(p.applyFullSettings
              ? 'Pozitif + Negatif istem, model, LoRA ve tüm ayarlar hazır — istediğinizde Oluştur’a basabilirsiniz.'
              : 'Pozitif ve Negatif istem aktarıldı.');
          }}
        />
      )}
      {pendingGen && !showLocalSettings && (
        <PreGenModal
          settings={localSettings}
          status={localStatus}
          layered={autoLayer && !objectOnly}
          width={localSettings.useCustomSize && localSettings.customWidth ? localSettings.customWidth : (Number((localSettings.genAspect || '1920*1080').split('*')[0]) || 1920)}
          height={localSettings.useCustomSize && localSettings.customHeight ? localSettings.customHeight : (Number((localSettings.genAspect || '1920*1080').split('*')[1]) || 1080)}
          onClose={() => setPendingGen(null)}
          onOpenLora={() => setShowLocalSettings(true)}
          onConfirm={(perf, dontAsk) => {
            const p = pendingGen;
            setPendingGen(null);
            setLocalSettings({
              ...localSettings,
              performance: perf,
              askBeforeGen: dontAsk ? false : localSettings.askBeforeGen,
            });
            runAI('generate', p.prompt, { ...p.opts, performanceOverride: perf, skipPreModal: true });
          }}
        />
      )}
      {expandTarget && (
        <ExpandModal
          sourceCanvas={expandTarget.canvas}
          sourceLabel={expandTarget.label}
          canAi={engine === 'local' ? (!!localStatus?.running || !!localStatus?.installed) : !!config?.hasKey}
          engineLabel={engine === 'local' ? 'GPU' : 'Gemini'}
          busy={busy === 'expand'}
          onClose={() => !busy && setExpandTarget(null)}
          onApply={runExpand}
        />
      )}
      {toast && <div className={'toast' + (toast.err ? ' err' : '')}>{toast.msg}</div>}
    </div>
  );
}
