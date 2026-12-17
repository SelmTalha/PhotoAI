import { Fragment, useEffect, useRef, useState } from 'react';
import type React from 'react';
import type { Editor } from '../useEditor';
import { updateLayer } from '../useEditor';
import type { Layer } from '../types';
import { ICopy, IDown, IEye, IEyeOff, IImage, IPlus, ITrash, IUp } from './Icons';

function Thumb({ l }: { l: Layer }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current!;
    const g = c.getContext('2d')!;
    g.clearRect(0, 0, c.width, c.height);
    const k = Math.min(c.width / l.w, c.height / l.h);
    g.drawImage(l.src, (c.width - l.w * k) / 2, (c.height - l.h * k) / 2, l.w * k, l.h * k);
  }, [l.src, l.rev, l.w, l.h]);
  return <canvas ref={ref} width={64} height={64} className="thumb" />;
}

interface Props {
  editor: Editor;
  onAddImage: () => void;
  onAddBlank: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
  onMove: (dir: 1 | -1) => void;
  onContext: (x: number, y: number) => void;
  /** Ctrl ile çoklu seçilen katmanlar (birleştirme için) */
  multiSel?: string[];
  setMultiSel?: (ids: string[]) => void;
  onUnmerge?: (id: string) => void;
}

export default function LayersPanel({ editor, onAddImage, onAddBlank, onDuplicate, onDelete, onMove, onContext, multiSel = [], setMultiSel, onUnmerge }: Props) {
  const { state, apply } = editor;
  const [dragId, setDragId] = useState<string | null>(null);
  const [overId, setOverId] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  // Birleştirmenin içindeki parçalar ana listede değil, birleştirme satırının altındaki klasörde görünür
  const list = [...state.layers].reverse().filter((l) => !l.groupId); // üstteki katman en üstte
  const kidsOf = (gid: string) => [...state.layers].reverse().filter((x) => x.groupId === gid);
  const multi = new Set(multiSel);

  const clickRow = (e: React.MouseEvent, l: Layer) => {
    if ((e.ctrlKey || e.metaKey) && setMultiSel) {
      // Ctrl+tık: çoklu seçime ekle/çıkar (o an seçili olan katman da dahil edilir)
      const base = multiSel.length ? multiSel : state.selectedId ? [state.selectedId] : [];
      const next = base.includes(l.id) ? base.filter((x) => x !== l.id) : [...base, l.id];
      setMultiSel(next);
      if (!next.includes(state.selectedId || '') && next.length) apply((s) => ({ ...s, selectedId: next[next.length - 1] }));
      else if (state.selectedId !== l.id && next.includes(l.id)) apply((s) => ({ ...s, selectedId: l.id }));
      return;
    }
    if (multiSel.length) setMultiSel?.([]);
    if (state.selectedId !== l.id) apply((s) => ({ ...s, selectedId: l.id }));
  };

  const drop = (targetId: string) => {
    if (!dragId || dragId === targetId) return;
    apply((s) => {
      const arr = [...s.layers];
      const from = arr.findIndex((l) => l.id === dragId);
      const [m] = arr.splice(from, 1);
      const to = arr.findIndex((l) => l.id === targetId);
      arr.splice(to + 1, 0, m); // görsel listede hedefin üstüne
      return { ...s, layers: arr };
    });
  };

  return (
    <section className="panel layers">
      <header className="panel-head">
        <span>Katmanlar</span>
        <span className="muted">{multiSel.length >= 2 ? `${multiSel.length} seçili · sağ tık → Birleştir` : list.length}</span>
      </header>
      <div className="layer-list">
        {list.length === 0 && <div className="muted pad">Henüz katman yok.</div>}
        {list.map((l) => (
          <Fragment key={l.id}>
          <div
            className={'layer-row' + (l.id === state.selectedId ? ' active' : '') + (multi.has(l.id) ? ' multi' : '') + (l.groupOf ? ' merged' : '') + (overId === l.id && dragId !== l.id ? ' over' : '') + (!l.visible ? ' hidden' : '')}
            draggable={editing !== l.id}
            onDragStart={(e) => { setDragId(l.id); e.dataTransfer.effectAllowed = 'move'; }}
            onDragOver={(e) => { e.preventDefault(); setOverId(l.id); }}
            onDragLeave={() => setOverId(null)}
            onDrop={(e) => { e.preventDefault(); drop(l.id); setDragId(null); setOverId(null); }}
            onDragEnd={() => { setDragId(null); setOverId(null); }}
            onClick={(e) => clickRow(e, l)}
            onContextMenu={(e) => {
              e.preventDefault();
              // Çoklu seçimin içindeki bir satıra sağ tıklanırsa seçim korunur (Birleştir için)
              if (!multi.has(l.id) && multiSel.length) setMultiSel?.([]);
              if (state.selectedId !== l.id) apply((s) => ({ ...s, selectedId: l.id }));
              onContext(e.clientX, e.clientY);
            }}
          >
            <button
              className="icon-btn eye"
              title={l.visible ? 'Gizle' : 'Göster'}
              onClick={(e) => { e.stopPropagation(); apply(updateLayer(l.id, { visible: !l.visible })); }}
            >
              {l.visible ? <IEye /> : <IEyeOff />}
            </button>
            <Thumb l={l} />
            {l.groupOf && (
              <button
                className={'icon-btn group-toggle' + (l.groupOpen ? ' open' : '')}
                title={l.groupOpen ? 'Parçaları gizle' : 'Birleştirmenin parçalarını göster'}
                onClick={(e) => { e.stopPropagation(); apply(updateLayer(l.id, { groupOpen: !l.groupOpen })); }}
              >
                <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden><path d="M1.5 4.2c0-.8.6-1.4 1.4-1.4h3.3l1.5 1.6h5.4c.8 0 1.4.6 1.4 1.4v6.4c0 .8-.6 1.4-1.4 1.4H2.9c-.8 0-1.4-.6-1.4-1.4z" fill="currentColor" opacity=".9"/></svg>
                <span className="group-count">{kidsOf(l.groupOf).length}</span>
              </button>
            )}
            {editing === l.id ? (
              <input
                className="rename"
                autoFocus
                defaultValue={l.name}
                onBlur={(e) => { const v = e.target.value.trim(); if (v && v !== l.name) apply(updateLayer(l.id, { name: v })); setEditing(null); }}
                onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') setEditing(null); e.stopPropagation(); }}
              />
            ) : (
              <span className="layer-name" onDoubleClick={() => setEditing(l.id)} title="Yeniden adlandırmak için çift tıklayın">{l.name}</span>
            )}
            {l.opacity < 1 && <span className="muted small">{Math.round(l.opacity * 100)}%</span>}
          </div>
          {l.groupOf && l.groupOpen && (
            <div className="group-kids">
              {kidsOf(l.groupOf).map((k) => (
                <div key={k.id} className={'layer-row group-kid' + (k.prevVisible === false ? ' hidden' : '')} title="Birleştirmenin parçası — düzenlemek için sağ tık → Birleştirmeyi çöz">
                  <span className="kid-branch" />
                  <Thumb l={k} />
                  <span className="layer-name">{k.name}</span>
                </div>
              ))}
              <button className="group-unmerge" onClick={() => onUnmerge?.(l.id)}>Birleştirmeyi çöz</button>
            </div>
          )}
          </Fragment>
        ))}
      </div>
      <footer className="panel-foot">
        <button className="icon-btn" title="Görsel ekle" onClick={onAddImage}><IImage /></button>
        <button className="icon-btn" title="Boş katman" onClick={onAddBlank}><IPlus /></button>
        <button className="icon-btn" title="Çoğalt (Ctrl+J)" onClick={onDuplicate} disabled={!state.selectedId}><ICopy /></button>
        <button className="icon-btn" title="Yukarı taşı (Ctrl+])" onClick={() => onMove(1)} disabled={!state.selectedId}><IUp /></button>
        <button className="icon-btn" title="Aşağı taşı (Ctrl+[)" onClick={() => onMove(-1)} disabled={!state.selectedId}><IDown /></button>
        <span className="grow" />
        <button className="icon-btn danger" title="Sil (Delete)" onClick={onDelete} disabled={!state.selectedId}><ITrash /></button>
      </footer>
    </section>
  );
}
