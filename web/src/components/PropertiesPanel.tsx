import { useRef } from 'react';
import type { Editor } from '../useEditor';
import { selectedLayer, updateLayer } from '../useEditor';
import type { Adjust, Blend } from '../types';
import { DEFAULT_ADJUST } from '../types';
import { IReset } from './Icons';

const BLENDS: [Blend, string][] = [
  ['source-over', 'Normal'], ['multiply', 'Çarp'], ['screen', 'Ekran'], ['overlay', 'Bindirme'], ['soft-light', 'Yumuşak ışık'],
  ['darken', 'Koyulaştır'], ['lighten', 'Açıklaştır'], ['difference', 'Fark'], ['color', 'Renk'], ['luminosity', 'Parlaklık'],
];

const ADJ: { k: keyof Adjust; label: string; min: number; max: number; step: number; cls?: string }[] = [
  { k: 'exposure', label: 'Pozlama', min: -2, max: 2, step: 0.05 },
  { k: 'brightness', label: 'Parlaklık', min: -100, max: 100, step: 1 },
  { k: 'contrast', label: 'Kontrast', min: -100, max: 100, step: 1 },
  { k: 'saturation', label: 'Doygunluk', min: -100, max: 100, step: 1, cls: 'sat' },
  { k: 'temperature', label: 'Sıcaklık', min: -100, max: 100, step: 1, cls: 'temp' },
  { k: 'tint', label: 'Renk tonu', min: -100, max: 100, step: 1, cls: 'tint' },
];

function Slider({ label, value, min, max, step, fmt, onLive, onStart, onEnd, onReset, cls }: {
  label: string; value: number; min: number; max: number; step: number; fmt?: (v: number) => string; cls?: string;
  onLive: (v: number) => void; onStart: () => void; onEnd: () => void; onReset: () => void;
}) {
  return (
    <div className="slider">
      <div className="slider-top">
        <span>{label}</span>
        <span className="val" onDoubleClick={onReset} title="Sıfırlamak için çift tıklayın">{fmt ? fmt(value) : Math.round(value)}</span>
      </div>
      <input
        type="range" className={cls} min={min} max={max} step={step} value={value}
        onPointerDown={onStart} onPointerUp={onEnd} onKeyDown={onStart} onKeyUp={onEnd}
        onDoubleClick={onReset}
        onChange={(e) => onLive(Number(e.target.value))}
      />
    </div>
  );
}

export default function PropertiesPanel({ editor, maskActive = false, maskIsInvert = false, onIsolateMask }: {
  editor: Editor;
  /** Maske / ters seçim etkin mi */
  maskActive?: boolean;
  maskIsInvert?: boolean;
  /** Maskeli alanı ayrı katmana alır ve yeni katmanın kimliğini döndürür */
  onIsolateMask?: () => string | null;
}) {
  const { state, apply, begin, live, end } = editor;
  const l = selectedLayer(state);
  // Kaydırıcı sürüklenirken ayarın gideceği katman (maske etkinse önce seçili alan ayrı katmana alınır)
  const target = useRef<string | null>(null);
  if (!l && !maskActive) return (
    <section className="panel props">
      <header className="panel-head"><span>Özellikler</span></header>
      <div className="muted pad">Düzenlemek için bir katman seçin.</div>
    </section>
  );
  if (!l) return (
    <section className="panel props">
      <header className="panel-head"><span>Özellikler</span></header>
      <div className="mask-adjust-note">
        <b>{maskIsInvert ? 'Ters seçim etkin' : 'Maske etkin'}</b>
        <span>Seçili alanın ışık, renk ve opaklığını ayarlamak için onu ayrı katmana alın.</span>
        <button className="btn sm primary" onClick={() => onIsolateMask?.()}>Seçili alanı düzenle</button>
      </div>
    </section>
  );
  const startAdjust = () => {
    if (target.current) return; // aynı sürükleme/tuş basışı içinde tekrar ayırma yapma
    target.current = l.id;
    if (maskActive && onIsolateMask) {
      const id = onIsolateMask();
      if (id) target.current = id;
    }
    begin();
  };
  const tid = () => target.current || l.id;
  const set = (patch: Parameters<typeof updateLayer>[1]) => live(updateLayer(tid(), patch));
  const num = (v: number, k: 'x' | 'y') => apply(updateLayer(l.id, { [k]: v }));
  const deg = Math.round(((l.rot * 180) / Math.PI) * 10) / 10;

  return (
    <section className="panel props">
      <header className="panel-head">
        <span>Özellikler</span>
        <button className="link" onClick={() => apply(updateLayer(l.id, { adj: { ...DEFAULT_ADJUST }, opacity: 1 }))} title="Ayarları sıfırla"><IReset size={14} /> Sıfırla</button>
      </header>
      {maskActive && (
        <div className="mask-adjust-note">
          <b>{maskIsInvert ? 'Ters seçim etkin' : 'Maske etkin'}</b>
          <span>Bir ayarı değiştirdiğinizde {maskIsInvert ? 'objenin dışındaki alan' : 'maskeli alan'} otomatik olarak ayrı katmana alınır; ayar yalnızca oraya uygulanır.</span>
          <button className="btn sm" onClick={() => onIsolateMask?.()}>Şimdi ayrı katmana al</button>
        </div>
      )}
      <div className="props-body">
        <div className="grid4">
          <label>X<input type="number" value={Math.round(l.x)} onChange={(e) => num(Number(e.target.value), 'x')} /></label>
          <label>Y<input type="number" value={Math.round(l.y)} onChange={(e) => num(Number(e.target.value), 'y')} /></label>
          <label>G<input type="number" value={Math.round(l.w * l.sx)} onChange={(e) => apply(updateLayer(l.id, { sx: Math.max(1, Number(e.target.value)) / l.w }))} /></label>
          <label>Y<input type="number" value={Math.round(l.h * l.sy)} onChange={(e) => apply(updateLayer(l.id, { sy: Math.max(1, Number(e.target.value)) / l.h }))} /></label>
          <label>Açı<input type="number" value={deg} onChange={(e) => apply(updateLayer(l.id, { rot: (Number(e.target.value) * Math.PI) / 180 }))} /></label>
          <label className="span3">Karışım
            <select value={l.blend} onChange={(e) => apply(updateLayer(l.id, { blend: e.target.value as Blend }))}>
              {BLENDS.map(([v, t]) => <option key={v} value={v}>{t}</option>)}
            </select>
          </label>
        </div>
        <Slider label="Opaklık" value={l.opacity * 100} min={0} max={100} step={1} fmt={(v) => Math.round(v) + '%'}
          onStart={startAdjust} onEnd={() => { end(); target.current = null; }} onLive={(v) => set({ opacity: v / 100 })} onReset={() => apply(updateLayer(l.id, { opacity: 1 }))} />
        <div className="sep" />
        {ADJ.map((a) => (
          <Slider key={a.k} label={a.label} value={l.adj[a.k]} min={a.min} max={a.max} step={a.step} cls={a.cls}
            fmt={a.k === 'exposure' ? (v) => (v > 0 ? '+' : '') + v.toFixed(2) : (v) => (v > 0 ? '+' : '') + Math.round(v)}
            onStart={startAdjust} onEnd={() => { end(); target.current = null; }}
            onLive={(v) => set((x) => ({ adj: { ...x.adj, [a.k]: v } }))}
            onReset={() => apply(updateLayer(l.id, (x) => ({ adj: { ...x.adj, [a.k]: 0 } })))} />
        ))}
      </div>
    </section>
  );
}
