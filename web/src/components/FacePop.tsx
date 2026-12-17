import { useEffect, useRef, useState } from 'react';
import type { Editor } from '../useEditor';
import { makeLayer } from '../useEditor';
import type { MaskState } from '../types';
import { api } from '../api';
import { canvasToBase64, fileToCanvas, flatten, makeCanvas, trimCanvas } from '../imaging';

export interface Face { index: number; box: [number, number, number, number]; score: number; thumb: string; gender?: string | null; age?: [number, number] | null; angle?: number }
export interface FaceSource { data: string; thumb: string }
export interface FaceOpts {
  model: string; pixelBoost: string; weight: number;
  enhancer: string; enhanceBlend: number;
  maskBox: boolean; maskOcclusion: boolean; maskRegion: boolean; maskBlur: number;
  maskPadding: number; occluder: string; regions: string[]; detectScore: number;
}
export interface FaceSwapReq { face: Face; others: number[][]; source: FaceSource; opts: FaceOpts }
export interface FaceJob { wsId: string; faceIndex: number; startedAt: number; expectedMs: number; beforeThumb: string; sourceThumb: string; label: string }
export interface FaceResult { wsId: string; req: FaceSwapReq; patch: HTMLCanvasElement; before: string; after: string; afterCanvas: HTMLCanvasElement; beforeFace: string; afterFace: string; ms: number }

export const SWAP_MODELS = [
  { id: 'hyperswap_1a_256', label: 'HyperSwap 1A — en doğal (önerilen)' },
  { id: 'hyperswap_1b_256', label: 'HyperSwap 1B — daha keskin' },
  { id: 'hyperswap_1c_256', label: 'HyperSwap 1C — kaynağa daha benzer' },
  { id: 'simswap_unofficial_512', label: 'SimSwap 512' },
  { id: 'inswapper_128', label: 'InSwapper 128 (klasik)' },
];
export const BOOSTS = ['512x512', '768x768', '1024x1024'];
export const ENHANCERS = [
  { id: 'off', label: 'Kapalı' },
  { id: 'gfpgan_1.4', label: 'GFPGAN 1.4 — dengeli' },
  { id: 'codeformer', label: 'CodeFormer — en doğal doku' },
  { id: 'gpen_bfr_1024', label: 'GPEN 1024 — çok detaylı' },
  { id: 'gpen_bfr_2048', label: 'GPEN 2048 — en yüksek detay (yavaş)' },
  { id: 'restoreformer_plus_plus', label: 'RestoreFormer++' },
];
const OCCLUDERS = [
  { id: 'xseg_1', label: 'XSeg 1 — hızlı' },
  { id: 'xseg_2', label: 'XSeg 2 — daha hassas' },
  { id: 'xseg_3', label: 'XSeg 3 — en hassas' },
];
const REGIONS: [string, string][] = [
  ['skin', 'Cilt'], ['left-eyebrow', 'Sol kaş'], ['right-eyebrow', 'Sağ kaş'], ['left-eye', 'Sol göz'], ['right-eye', 'Sağ göz'],
  ['glasses', 'Gözlük'], ['nose', 'Burun'], ['mouth', 'Ağız'], ['upper-lip', 'Üst dudak'], ['lower-lip', 'Alt dudak'],
];
export const DEFAULT_FACE_OPTS: FaceOpts = {
  model: 'hyperswap_1a_256', pixelBoost: '1024x1024', weight: 0.5,
  enhancer: 'gfpgan_1.4', enhanceBlend: 80,
  maskBox: true, maskOcclusion: true, maskRegion: false, maskBlur: 0.3,
  maskPadding: 0, occluder: 'xseg_1', regions: REGIONS.map(([id]) => id).filter((r) => r !== 'glasses'), detectScore: 0.5,
};

// Çalışma alanı başına bulunan yüzler ve seçilen kaynaklar: panel kapanıp açılınca kaybolmaz
const memory = new Map<string, { faces: Face[]; sources: Record<number, FaceSource>; w: number; h: number }>();

const loadOpts = (): FaceOpts => {
  try { return { ...DEFAULT_FACE_OPTS, ...JSON.parse(localStorage.getItem('photo_ai_ff_opts') || '{}') }; } catch { return DEFAULT_FACE_OPTS; }
};

export function faceThumb(c: HTMLCanvasElement, box: Face['box'], size = 72) {
  const [x0, y0, x1, y1] = box;
  const pad = Math.round(Math.max(x1 - x0, y1 - y0) * 0.15);
  const sx = Math.max(0, x0 - pad), sy = Math.max(0, y0 - pad);
  const sw = Math.min(c.width - sx, x1 - x0 + pad * 2), sh = Math.min(c.height - sy, y1 - y0 + pad * 2);
  const t = makeCanvas(size, size);
  const k = Math.max(size / sw, size / sh);
  t.getContext('2d')!.drawImage(c, sx, sy, sw, sh, (size - sw * k) / 2, (size - sh * k) / 2, sw * k, sh * k);
  return t.toDataURL('image/jpeg', 0.88);
}

/** Bir yüz değiştikten sonra o çalışma alanındaki yüzlerin küçük resimlerini yeniler. */
export function refreshFaceThumbs(wsId: string, flat: HTMLCanvasElement) {
  const m = memory.get(wsId);
  if (m) memory.set(wsId, { ...m, faces: m.faces.map((f) => ({ ...f, thumb: faceThumb(flat, f.box) })) });
}

const faceInfo = (f: Face) => {
  const g = f.gender === 'female' ? 'Kadın' : f.gender === 'male' ? 'Erkek' : '';
  const a = f.age ? `${f.age[0]}–${f.age[1]} yaş` : '';
  return [g, a].filter(Boolean).join(' · ');
};

/** Sağ paneldeki Face Swap sekmesi: FaceFusion ile yüzleri bulur; her yüz maskelenebilir,
 *  ayrı katmana alınabilir ya da seçilen bir kaynak yüzle değiştirilebilir. */
export default function FacePanel({ editor, notify, setMask, onMaskTool, job, onSwap, memVersion }: {
  editor: Editor;
  notify: (msg: string, err?: boolean) => void;
  setMask: (m: MaskState | null) => void;
  onMaskTool: () => void;
  job: FaceJob | null;
  onSwap: (req: FaceSwapReq) => void;
  memVersion: number;
}) {
  const wsId = editor.activeId;
  const doc = editor.stateRef.current.doc;
  const fromMemory = () => {
    const m = memory.get(wsId);
    return m && m.w === doc.w && m.h === doc.h ? m : null;
  };
  const [faces, setFaces] = useState<Face[] | null>(() => fromMemory()?.faces ?? null);
  const [sources, setSources] = useState<Record<number, FaceSource>>(() => fromMemory()?.sources ?? {});
  const [detecting, setDetecting] = useState(false);
  const [opts, setOpts] = useState<FaceOpts>(loadOpts);
  const [installed, setInstalled] = useState<boolean | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const pickFor = useRef<number>(-1);
  // Bu listedeki yüzler hangi çalışma alanına ait (sekme değişiminde eski yüzler yeni alana yazılmasın)
  const owner = useRef(wsId);

  useEffect(() => { api.facesStatus().then((s) => setInstalled(s.installed)).catch(() => setInstalled(false)); }, []);
  useEffect(() => { localStorage.setItem('photo_ai_ff_opts', JSON.stringify(opts)); }, [opts]);
  useEffect(() => {
    if (faces && owner.current === wsId) memory.set(wsId, { faces, sources, w: doc.w, h: doc.h });
  }, [faces, sources, wsId, doc.w, doc.h]);
  // Çalışma alanı değişince ya da bir yüz uygulanınca hatırlananları yeniden oku
  useEffect(() => {
    const m = fromMemory();
    owner.current = wsId;
    setFaces(m ? m.faces : null);
    setSources(m ? m.sources : {});
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wsId, doc.w, doc.h, memVersion]);

  const set = <K extends keyof FaceOpts>(k: K, v: FaceOpts[K]) => setOpts((o) => ({ ...o, [k]: v }));

  const flat = () => {
    const s = editor.stateRef.current;
    return flatten(s.doc, s.layers, s.bg === 'white' ? '#ffffff' : undefined);
  };

  const detect = async () => {
    setDetecting(true);
    try {
      const c = flat();
      const res = await api.facesDetect(canvasToBase64(c), opts.detectScore);
      const list: Face[] = res.faces.map((f) => ({ ...f, thumb: faceThumb(c, f.box) }));
      setFaces(list);
      setSources({});
      notify(list.length ? `${list.length} yüz bulundu.` : 'Bu görselde yüz bulunamadı. Algılama hassasiyetini düşürüp tekrar deneyin.', !list.length);
    } catch (e) {
      notify((e as Error).message, true);
    } finally {
      setDetecting(false);
    }
  };

  // Yüz kutusundan yumuşak elips maske (belge koordinatı)
  const faceEllipse = (f: Face, color: string, grow = 0.12) => {
    const s = editor.stateRef.current;
    const c = makeCanvas(s.doc.w, s.doc.h);
    const g = c.getContext('2d')!;
    const [x0, y0, x1, y1] = f.box;
    const w = x1 - x0, h = y1 - y0;
    g.fillStyle = color;
    g.beginPath();
    g.ellipse((x0 + x1) / 2, (y0 + y1) / 2 - h * 0.04, (w / 2) * (1 + grow), (h / 2) * (1 + grow * 1.3), 0, 0, Math.PI * 2);
    g.fill();
    return c;
  };

  const maskFace = (f: Face) => {
    setMask({ layerId: null, canvas: faceEllipse(f, '#ff446c'), rev: Date.now() });
    onMaskTool();
    notify(`Yüz ${f.index + 1} maskelendi — fırçayla düzeltebilir veya "Yeniden üret" ile değiştirebilirsiniz.`);
  };

  const extractFace = (f: Face) => {
    const src = flat();
    const out = makeCanvas(src.width, src.height);
    const g = out.getContext('2d')!;
    g.drawImage(faceEllipse(f, '#000', 0.2), 0, 0);
    g.globalCompositeOperation = 'source-in';
    g.drawImage(src, 0, 0);
    const t = trimCanvas(out);
    if (!t) return;
    const nl = makeLayer(t.canvas, `Yüz ${f.index + 1}`, { x: t.ox + t.canvas.width / 2, y: t.oy + t.canvas.height / 2 });
    editor.apply((st) => ({ ...st, layers: [...st.layers, nl] }));
    notify(`Yüz ${f.index + 1} ayrı katmana alındı.`);
  };

  const pickSource = (i: number) => { pickFor.current = i; fileRef.current?.click(); };
  const onSourceFile = async (file: File | undefined) => {
    const i = pickFor.current;
    if (!file || i < 0) return;
    const c = await fileToCanvas(file);
    const k = Math.min(1, 1536 / Math.max(c.width, c.height));
    const r = makeCanvas(Math.round(c.width * k), Math.round(c.height * k));
    r.getContext('2d')!.drawImage(c, 0, 0, r.width, r.height);
    const t = makeCanvas(48, 48);
    const tk = Math.max(48 / r.width, 48 / r.height);
    t.getContext('2d')!.drawImage(r, (48 - r.width * tk) / 2, (48 - r.height * tk) / 2, r.width * tk, r.height * tk);
    setSources((m) => ({ ...m, [i]: { data: canvasToBase64(r), thumb: t.toDataURL('image/jpeg', 0.85) } }));
  };

  const swap = (f: Face) => {
    const source = sources[f.index];
    if (!source) return;
    onSwap({ face: f, others: (faces || []).filter((o) => o.index !== f.index).map((o) => o.box), source, opts });
  };

  if (installed === false) {
    return <div className="face-panel"><p className="obj-pop-hint">FaceFusion kurulu değil. "Photo AI Kurulum" dosyasını çalıştırın.</p></div>;
  }
  const busyHere = !!job;

  return (
    <div className="face-panel">
      <div className="face-panel-hero">
        <b>Face Swap</b>
        <span>FaceFusion 3.9 · ekran kartında çalışır</span>
      </div>

      <section className="face-sec">
        <h4><i>1</i> Yüzleri bul</h4>
        <div className="obj-pop-row">
          <button className={'btn sm primary' + (detecting ? ' loading' : '')} disabled={detecting || installed === null} onClick={detect}>
            {detecting ? <span className="spinner" /> : null}{faces ? 'Yüzleri yeniden bul' : 'Görseldeki yüzleri bul'}
          </button>
          {faces && <span className="muted small">{faces.length} yüz hatırlanıyor</span>}
        </div>
        <label className="face-slider">Algılama hassasiyeti <span className="val">{Math.round(opts.detectScore * 100)}%</span>
          <input type="range" min={0.2} max={0.9} step={0.05} value={opts.detectScore} onChange={(e) => set('detectScore', Number(e.target.value))} />
          <small>Düşük değer küçük veya yandan görünen yüzleri de bulur; yüksek değer yanlış bulmaları azaltır.</small>
        </label>
      </section>

      {faces && faces.length > 0 && (
        <section className="face-sec">
          <h4><i>2</i> Yüz seç ve kaynağı belirle</h4>
          <div className="face-list">
            {faces.map((f) => {
              const s = sources[f.index];
              const running = job?.wsId === wsId && job.faceIndex === f.index;
              return (
                <div key={f.index} className={'face-row' + (running ? ' running' : '')}>
                  <span className="face-thumb"><img src={f.thumb} alt="" /><b>{f.index + 1}</b></span>
                  <div className="face-acts">
                    <div className="face-meta">{faceInfo(f) || 'Yüz'} <em>%{Math.round(f.score * 100)} güven</em></div>
                    <div className="face-acts-top">
                      <button className="chip" onClick={() => maskFace(f)}>Maskele</button>
                      <button className="chip" onClick={() => extractFace(f)}>Katmana ayır</button>
                    </div>
                    <div className="face-acts-swap">
                      <button className={'face-src' + (s ? ' set' : '')} onClick={() => pickSource(f.index)} title="Bu yüzün yerine gelecek kaynak yüz fotoğrafı">
                        {s ? <img src={s.thumb} alt="" /> : '+'}
                      </button>
                      <button className={'btn sm' + (running ? ' loading' : '')} disabled={!s || busyHere} onClick={() => swap(f)}>
                        {running ? <span className="spinner" /> : null}{running ? 'Değiştiriliyor…' : 'Yüzü değiştir'}
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      <section className="face-sec face-opts">
        <h4><i>3</i> Yüz değiştirici</h4>
        <label>Model
          <select value={opts.model} onChange={(e) => set('model', e.target.value)}>
            {SWAP_MODELS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
          </select>
        </label>
        <label>Piksel artırma
          <div className="face-seg">
            {BOOSTS.map((b) => (
              <button key={b} className={opts.pixelBoost === b ? 'on' : ''} onClick={() => set('pixelBoost', b)}>
                {b.split('x')[0]}{b === '1024x1024' ? ' · en net' : ''}
              </button>
            ))}
          </div>
        </label>
        <label className="face-slider">Kaynağa benzerlik <span className="val">{Math.round(opts.weight * 100)}%</span>
          <input type="range" min={0} max={1} step={0.05} value={opts.weight} onChange={(e) => set('weight', Number(e.target.value))} />
        </label>
      </section>

      <section className="face-sec face-opts">
        <h4><i>4</i> Yüz iyileştirici</h4>
        <label>Model
          <select value={opts.enhancer} onChange={(e) => set('enhancer', e.target.value)}>
            {ENHANCERS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
          </select>
        </label>
        {opts.enhancer !== 'off' && (
          <label className="face-slider">İyileştirme gücü <span className="val">{opts.enhanceBlend}%</span>
            <input type="range" min={0} max={100} step={5} value={opts.enhanceBlend} onChange={(e) => set('enhanceBlend', Number(e.target.value))} />
          </label>
        )}
      </section>

      <section className="face-sec face-opts">
        <h4><i>5</i> Yüz maskesi</h4>
        <div className="face-mask-opts">
          <label className="check small" title="Yüz kutusu (temel)"><input type="checkbox" checked={opts.maskBox} onChange={(e) => set('maskBox', e.target.checked)} /> Kutu</label>
          <label className="check small" title="Saç, el, gözlük gibi yüzün önündeki şeyleri korur"><input type="checkbox" checked={opts.maskOcclusion} onChange={(e) => set('maskOcclusion', e.target.checked)} /> Önündekileri koru</label>
          <label className="check small" title="Yalnızca seçilen yüz bölgelerini değiştirir"><input type="checkbox" checked={opts.maskRegion} onChange={(e) => set('maskRegion', e.target.checked)} /> Yüz bölgeleri</label>
        </div>
        {opts.maskOcclusion && (
          <label>Engel algılama modeli
            <select value={opts.occluder} onChange={(e) => set('occluder', e.target.value)}>
              {OCCLUDERS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
            </select>
          </label>
        )}
        {opts.maskRegion && (
          <div className="face-regions">
            {REGIONS.map(([id, name]) => (
              <button key={id} className={'chip' + (opts.regions.includes(id) ? ' on' : '')}
                onClick={() => set('regions', opts.regions.includes(id) ? opts.regions.filter((r) => r !== id) : [...opts.regions, id])}>{name}</button>
            ))}
          </div>
        )}
        <label className="face-slider">Kenar yumuşaklığı <span className="val">{Math.round(opts.maskBlur * 100)}%</span>
          <input type="range" min={0} max={1} step={0.05} value={opts.maskBlur} onChange={(e) => set('maskBlur', Number(e.target.value))} />
        </label>
        <label className="face-slider">Maske dolgusu <span className="val">{opts.maskPadding}%</span>
          <input type="range" min={0} max={30} step={1} value={opts.maskPadding} onChange={(e) => set('maskPadding', Number(e.target.value))} />
          <small>Değişen alanı yüzün kenarlarından içeri çeker (alın, çene çizgisi korunur).</small>
        </label>
        <button className="face-opts-reset" onClick={() => setOpts(DEFAULT_FACE_OPTS)}>Tüm ayarları varsayılana döndür</button>
      </section>

      <p className="obj-pop-hint">Sonuç önce önizleme kartında gösterilir; beğenirseniz yeni çalışma alanında açar ya da bu görsele işlersiniz. Yalnızca kendi fotoğraflarınızı veya izni olan kişilerin yüzlerini kullanın.</p>
      <input ref={fileRef} type="file" accept="image/*" hidden onChange={(e) => { onSourceFile(e.target.files?.[0]); e.target.value = ''; }} />
    </div>
  );
}

/** Çalışırken görünen önizleme kartı: hedef yüz → kaynak yüz, geçen süre ve tahmini ilerleme. */
export function FaceJobCard({ job }: { job: FaceJob }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = window.setInterval(() => setNow(Date.now()), 250); return () => window.clearInterval(t); }, []);
  const el = now - job.startedAt;
  const p = Math.min(0.96, el / Math.max(5000, job.expectedMs));
  const stage = p < 0.15 ? 'Yüz analiz ediliyor…' : p < 0.6 ? 'Yüz değiştiriliyor…' : p < 0.9 ? 'Yüz iyileştiriliyor…' : 'Son rötuşlar…';
  return (
    <div className="face-job">
      <div className="face-job-pics">
        <span className="face-job-pic scan"><img src={job.beforeThumb} alt="" /></span>
        <span className="face-job-arrow">←</span>
        <span className="face-job-pic"><img src={job.sourceThumb} alt="" /></span>
      </div>
      <div className="face-job-info">
        <b>{job.label}</b>
        <span>{stage} · {(el / 1000).toFixed(0)} sn</span>
        <div className="face-job-bar"><i style={{ width: `${Math.round(p * 100)}%` }} /></div>
      </div>
    </div>
  );
}

/** Sonuç kartı: önce/sonra karşılaştırma; Beğendim → yeni çalışma alanı ya da bu görsele işle; Beğenmedim → yeniden dene ya da tuvale dön. */
export function FaceResultCard({ result, onNewWorkspace, onApplyHere, onRetry, onDiscard }: {
  result: FaceResult;
  onNewWorkspace: () => void;
  onApplyHere: () => void;
  onRetry: (opts: FaceOpts) => void;
  onDiscard: () => void;
}) {
  const [split, setSplit] = useState(50);
  const [stage, setStage] = useState<'ask' | 'liked' | 'disliked'>('ask');
  const [ro, setRo] = useState<FaceOpts>(result.req.opts);
  const boxRef = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onDiscard(); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onDiscard]);
  const moveSplit = (clientX: number) => {
    const r = boxRef.current?.getBoundingClientRect();
    if (r) setSplit(Math.max(0, Math.min(100, ((clientX - r.left) / r.width) * 100)));
  };
  return (
    <div className="modal-back">
      <div className="modal wide face-result" onKeyDown={(e) => e.stopPropagation()}>
        <header><h2>Yüz {result.req.face.index + 1} değiştirildi · {(result.ms / 1000).toFixed(1)} sn</h2></header>
        <div className="face-result-body">
          <div
            ref={boxRef}
            className="face-compare"
            onPointerDown={(e) => { dragging.current = true; (e.target as HTMLElement).setPointerCapture(e.pointerId); moveSplit(e.clientX); }}
            onPointerMove={(e) => { if (dragging.current) moveSplit(e.clientX); }}
            onPointerUp={() => { dragging.current = false; }}
          >
            <img src={result.after} alt="Sonra" draggable={false} />
            <img src={result.before} alt="Önce" draggable={false} className="before" style={{ clipPath: `inset(0 ${100 - split}% 0 0)` }} />
            <span className="face-compare-line" style={{ left: `${split}%` }}><i /></span>
            <span className="face-compare-tag l">Önce</span>
            <span className="face-compare-tag r">Sonra</span>
          </div>
          <div className="face-closeups">
            <figure><img src={result.beforeFace} alt="" /><figcaption>Önce</figcaption></figure>
            <figure><img src={result.req.source.thumb} alt="" /><figcaption>Kaynak</figcaption></figure>
            <figure><img src={result.afterFace} alt="" /><figcaption>Sonra</figcaption></figure>
          </div>
        </div>

        {stage === 'ask' && (
          <div className="face-verdict">
            <span>Sonuç nasıl olmuş?</span>
            <button className="btn" onClick={() => setStage('disliked')}>👎 Beğenmedim</button>
            <button className="btn primary" autoFocus onClick={() => setStage('liked')}>👍 Beğendim</button>
          </div>
        )}
        {stage === 'liked' && (
          <div className="face-verdict col">
            <p>Bu görseli nasıl tutalım? (Katman oluşturulmaz.)</p>
            <div className="actions">
              <button className="btn ghost" onClick={() => setStage('ask')}>Geri</button>
              <span className="grow" />
              <button className="btn" onClick={onApplyHere}>Bu görselin üzerine işle</button>
              <button className="btn primary" autoFocus onClick={onNewWorkspace}>Yeni çalışma alanında aç (orijinal korunur)</button>
            </div>
          </div>
        )}
        {stage === 'disliked' && (
          <div className="face-verdict col">
            <p>Ayarları değiştirip yeniden deneyelim mi?</p>
            <div className="face-retry-opts">
              <label>Model
                <select value={ro.model} onChange={(e) => setRo({ ...ro, model: e.target.value })}>
                  {SWAP_MODELS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
                </select>
              </label>
              <label>İyileştirici
                <select value={ro.enhancer} onChange={(e) => setRo({ ...ro, enhancer: e.target.value })}>
                  {ENHANCERS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
                </select>
              </label>
              <label>Piksel
                <select value={ro.pixelBoost} onChange={(e) => setRo({ ...ro, pixelBoost: e.target.value })}>
                  {BOOSTS.map((b) => <option key={b} value={b}>{b.split('x')[0]} px</option>)}
                </select>
              </label>
              <label>Benzerlik {Math.round(ro.weight * 100)}%
                <input type="range" min={0} max={1} step={0.05} value={ro.weight} onChange={(e) => setRo({ ...ro, weight: Number(e.target.value) })} />
              </label>
            </div>
            <div className="actions">
              <button className="btn ghost" onClick={onDiscard}>Beni tuvale götür</button>
              <span className="grow" />
              <button className="btn primary" autoFocus onClick={() => onRetry(ro)}>Yeniden dene</button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
