import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api';
import type { GalleryData, GalleryItem } from '../api';
import { IClose, IPlus, IRefresh, ITrash } from './Icons';

function fmtSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function fmtDate(ms: number): string {
  return new Date(ms).toLocaleString('tr-TR', { dateStyle: 'short', timeStyle: 'short' });
}

export default function GalleryModal({
  onClose, onAddToCanvas, onAnalyzeImage, onNotify,
}: {
  onClose: () => void;
  onAddToCanvas: (url: string, name: string) => void;
  onAnalyzeImage: (url: string, name: string) => void;
  onNotify: (msg: string, err?: boolean) => void;
}) {
  const [data, setData] = useState<GalleryData | null>(null);
  const [loading, setLoading] = useState(true);
  const [filterMode, setFilterMode] = useState<'all' | 'favorites' | 'model' | 'imported'>('all');
  const [activeKey, setActiveKey] = useState<string>('');
  const [query, setQuery] = useState('');
  const [sortBy, setSortBy] = useState<'newest' | 'oldest' | 'size'>('newest');
  const [lightbox, setLightbox] = useState<GalleryItem | null>(null);
  const [confirmDeleteItem, setConfirmDeleteItem] = useState<GalleryItem | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [importing, setImporting] = useState(false);
  const importInputRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const g = await api.gallery();
      setData(g);
    } catch (e) {
      onNotify((e as Error).message, true);
    } finally {
      setLoading(false);
    }
  }, [onNotify]);

  useEffect(() => { load(); }, [load]);

  const filtered = useMemo(() => {
    if (!data) return [];
    let list = data.items;
    if (filterMode === 'favorites') {
      list = list.filter((it) => !!it.favorite);
    } else if (filterMode === 'imported') {
      list = list.filter((it) => !!it.isImported);
    } else if (filterMode === 'model' && activeKey) {
      list = list.filter((it) => !it.isImported && it.modelCategory === activeKey);
    }
    const q = query.trim().toLowerCase();
    if (q) {
      list = list.filter((it) =>
        it.modelCategory.toLowerCase().includes(q)
        || it.name.toLowerCase().includes(q),
      );
    }
    const sorted = [...list];
    if (sortBy === 'newest') sorted.sort((a, b) => b.mtime - a.mtime);
    else if (sortBy === 'oldest') sorted.sort((a, b) => a.mtime - b.mtime);
    else if (sortBy === 'size') sorted.sort((a, b) => b.sizeBytes - a.sizeBytes);
    return sorted;
  }, [data, filterMode, activeKey, query, sortBy]);

  // Klavye kısayolları (Esc, Sol/Sağ ok)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.closest('input,textarea,select')) return;
      if (e.key === 'Escape') {
        if (confirmDeleteItem) setConfirmDeleteItem(null);
        else if (lightbox) setLightbox(null);
        else onClose();
      } else if (lightbox && !confirmDeleteItem && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
        const idx = filtered.findIndex((x) => x.relPath === lightbox.relPath);
        if (idx < 0) return;
        const nextIdx = e.key === 'ArrowRight'
          ? (idx + 1) % filtered.length
          : (idx - 1 + filtered.length) % filtered.length;
        const nxt = filtered[nextIdx];
        if (nxt) setLightbox(nxt);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [confirmDeleteItem, filtered, lightbox, onClose]);

  const handleToggleFavorite = async (it: GalleryItem) => {
    try {
      const r = await api.galleryToggleFavorite(it.relPath);
      setData(r.gallery);
      if (lightbox && lightbox.relPath === it.relPath) {
        const updated = r.gallery.items.find((x) => x.relPath === it.relPath) || null;
        setLightbox(updated);
      }
    } catch (e) {
      onNotify((e as Error).message, true);
    }
  };

  const handleImportFiles = async (files: File[]) => {
    const imgs = files.filter((f) => f.type.startsWith('image/'));
    if (!imgs.length || importing) return;
    setImporting(true);
    try {
      let lastGal: GalleryData | null = null;
      for (const f of imgs) {
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result || ''));
          reader.onerror = () => reject(new Error('Dosya okunamadı'));
          reader.readAsDataURL(f);
        });
        const r = await api.galleryImport(f.name, dataUrl);
        lastGal = r.gallery;
      }
      if (lastGal) setData(lastGal);
      setFilterMode('imported');
      setActiveKey('');
      onNotify(`${imgs.length} görsel İçe Aktarılanlar bölümüne eklendi.`);
    } catch (e) {
      onNotify((e as Error).message, true);
    } finally {
      setImporting(false);
    }
  };

  const executeDelete = async (it: GalleryItem) => {
    if (deleting) return;
    setDeleting(true);
    try {
      const r = await api.galleryDelete([it.relPath]);
      setData(r.gallery);
      setConfirmDeleteItem(null);
      if (lightbox && lightbox.relPath === it.relPath) {
        const idx = filtered.findIndex((x) => x.relPath === lightbox.relPath);
        const nextItem = filtered[idx + 1] || filtered[idx - 1] || null;
        setLightbox(nextItem && nextItem.relPath !== it.relPath ? nextItem : null);
      }
      onNotify('Görsel kalıcı olarak silindi.');
    } catch (e) {
      onNotify((e as Error).message, true);
    } finally {
      setDeleting(false);
    }
  };

  const handleOrganizeByModel = async () => {
    try {
      const r = await api.galleryOrganizeByModel();
      setData(r.gallery);
      onNotify(r.moved > 0 ? `${r.moved} dağınık görsel model klasörlerine düzenlendi!` : 'Tüm görseller zaten düzenli klasörlerde.');
    } catch (e) { onNotify((e as Error).message, true); }
  };

  const lbIdx = lightbox ? filtered.findIndex((x) => x.relPath === lightbox.relPath) : -1;

  return (
    <div className="modal-back" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        className="modal gal-modal"
        onKeyDown={(e) => e.stopPropagation()}
        onDragOver={(e) => { e.preventDefault(); e.stopPropagation(); }}
        onDrop={(e) => {
          e.preventDefault();
          e.stopPropagation();
          const files = [...(e.dataTransfer.files || [])];
          if (files.length) handleImportFiles(files);
        }}
      >
        <header className="gal-header">
          <div className="gal-title-wrap">
            <h2>🖼 Photo AI Galeri Stüdyosu</h2>
            {data && (
              <span className="spec-pill">
                <b>{data.totalImages}</b> görsel · <b>{data.modelCategories.length}</b> model
              </span>
            )}
          </div>
          <div className="gal-head-actions">
            <button type="button" className="chip" onClick={handleOrganizeByModel} title="output klasöründeki dağınık görselleri otomatik olarak model alt klasörlerine yerleştir">
              ✨ Modellere Göre Düzenle
            </button>
            <button type="button" className="icon-btn" onClick={load} title="Galeriyi yenile"><IRefresh size={14} /></button>
            <button type="button" className="icon-btn" onClick={onClose} title="Kapat (Esc)"><IClose /></button>
          </div>
        </header>

        <div className="gal-body">
          {/* Sol Kategori Gezgini: Tüm Görseller · Favoriler · Modellere Göre · İçe Aktarılanlar */}
          <aside className="gal-side">
            <div className="gal-sec">
              <button
                type="button"
                className={'gal-nav-item' + (filterMode === 'all' ? ' on' : '')}
                onClick={() => { setFilterMode('all'); setActiveKey(''); }}
              >
                <span>Tüm Görseller</span>
                <span className="gal-cnt">{data?.totalImages || 0}</span>
              </button>
              <button
                type="button"
                className={'gal-nav-item fav-nav' + (filterMode === 'favorites' ? ' on' : '')}
                onClick={() => { setFilterMode('favorites'); setActiveKey(''); }}
              >
                <span>★ Favoriler</span>
                <span className="gal-cnt">{data?.favoritesCount || 0}</span>
              </button>
            </div>

            <div className="gal-sec">
              <div className="gal-sec-head">
                <span>Modellere Göre</span>
              </div>
              {data?.modelCategories.map((mc) => (
                <button
                  key={mc.name}
                  type="button"
                  className={'gal-nav-item' + (filterMode === 'model' && activeKey === mc.name ? ' on' : '')}
                  onClick={() => { setFilterMode('model'); setActiveKey(mc.name); }}
                >
                  <span className="gal-nav-txt">{mc.name}</span>
                  <span className="gal-cnt">{mc.count}</span>
                </button>
              ))}
            </div>

            <div className="gal-sec">
              <div className="gal-sec-head">
                <span>İçe Aktarılanlar</span>
                <button
                  type="button"
                  className="chip on"
                  disabled={importing}
                  onClick={() => importInputRef.current?.click()}
                  title="Dışarıdan referans görsel yükle"
                >
                  <IPlus size={10} /> {importing ? '…' : 'Yükle'}
                </button>
              </div>
              <button
                type="button"
                className={'gal-nav-item' + (filterMode === 'imported' ? ' on' : '')}
                onClick={() => { setFilterMode('imported'); setActiveKey(''); }}
              >
                <span className="gal-nav-txt">İçe Aktarılan Görseller</span>
                <span className="gal-cnt">{data?.importedCount || 0}</span>
              </button>
              <small className="gal-side-hint">Dışarıdan görsel sürükleyip bırakabilir veya Yükle diyebilirsiniz.</small>
              <input
                ref={importInputRef}
                type="file"
                accept="image/*"
                multiple
                hidden
                onChange={(e) => {
                  const files = [...(e.target.files || [])];
                  if (files.length) handleImportFiles(files);
                  e.target.value = '';
                }}
              />
            </div>
          </aside>

          {/* Ana Görsel Izgarası */}
          <div className="gal-main">
            <div className="gal-toolbar">
              <input
                className="gal-search"
                placeholder="Model adına göre ara…"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
              <select value={sortBy} onChange={(e) => setSortBy(e.target.value as typeof sortBy)} title="Sıralama">
                <option value="newest">En yeniden en eskiye</option>
                <option value="oldest">En eskiden en yeniye</option>
                <option value="size">Boyut (Büyük→Küçük)</option>
              </select>
              <span className="gal-found-cnt">{filtered.length} görsel</span>
            </div>

            {loading && !data ? (
              <div className="gal-empty"><span className="spinner" /> Galeri taranıyor…</div>
            ) : filtered.length === 0 ? (
              <div className="gal-empty">
                {filterMode === 'favorites'
                  ? 'Henüz favori görseliniz yok. Beğendiğiniz görsellerin sağ üstündeki ★ yıldızına tıklayarak buraya ekleyebilirsiniz.'
                  : filterMode === 'imported'
                    ? 'Henüz içe aktarılmış görsel yok. Soldaki “+ Yükle” düğmesiyle veya görsel sürükleyip bırakarak ekleyebilirsiniz.'
                    : 'Bu kategoride görsel bulunamadı.'}
              </div>
            ) : (
              <div className="gal-grid">
                {filtered.map((it) => (
                  <div key={it.relPath} className="gal-card">
                    <div
                      className="gal-card-media"
                      onClick={() => setLightbox(it)}
                    >
                      <img src={it.url} alt="" loading="lazy" />
                      <span className="gal-model-badge">{it.modelCategory}</span>
                      <button
                        type="button"
                        className={'gal-fav-btn' + (it.favorite ? ' on' : '')}
                        title={it.favorite ? 'Favorilerden çıkar' : 'Favorilere ekle'}
                        onClick={(e) => { e.stopPropagation(); handleToggleFavorite(it); }}
                      >
                        {it.favorite ? '★' : '☆'}
                      </button>
                    </div>
                    <div className="gal-card-foot">
                      <div className="gal-card-meta">
                        <span>{fmtDate(it.mtime)}</span>
                        <span>{fmtSize(it.sizeBytes)}</span>
                      </div>
                      <div className="gal-card-acts">
                        <button type="button" className="chip on" title="Tuvale yeni katman olarak ekle" onClick={() => { onAddToCanvas(it.url, it.name); onClose(); }}>
                          + Tuvale
                        </button>
                        <button type="button" className="chip" title="Görsel → İstem Stüdyosu ile analiz et" onClick={() => { onAnalyzeImage(it.url, it.name); onClose(); }}>
                          ✨ İstem
                        </button>
                        <span className="grow" />
                        <button type="button" className="chip danger" title="Görseli sil" onClick={() => setConfirmDeleteItem(it)}>
                          <ITrash size={11} /> Sil
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Tam Ekran Görsel Önizleme */}
        {lightbox && (
          <div className="gal-lb-back" onClick={() => setLightbox(null)}>
            <div className="gal-lb" onClick={(e) => e.stopPropagation()}>
              <div className="gal-lb-top">
                <div className="gal-lb-title">
                  <span className="spec-pill main">{lightbox.modelCategory}</span>
                  <span className="muted small">{fmtDate(lightbox.mtime)} · {fmtSize(lightbox.sizeBytes)}</span>
                </div>
                <button type="button" className="icon-btn" onClick={() => setLightbox(null)}><IClose /></button>
              </div>

              <div className="gal-lb-stage">
                {filtered.length > 1 && (
                  <button
                    type="button"
                    className="gal-lb-nav prev"
                    onClick={() => setLightbox(filtered[(lbIdx - 1 + filtered.length) % filtered.length])}
                  >
                    ‹
                  </button>
                )}
                <img src={lightbox.url} alt="" />
                {filtered.length > 1 && (
                  <button
                    type="button"
                    className="gal-lb-nav next"
                    onClick={() => setLightbox(filtered[(lbIdx + 1) % filtered.length])}
                  >
                    ›
                  </button>
                )}
              </div>

              <div className="gal-lb-bar">
                <button type="button" className="btn sm primary" onClick={() => { onAddToCanvas(lightbox.url, lightbox.name); onClose(); }}>
                  + Tuvale
                </button>
                <button type="button" className="btn sm" onClick={() => { onAnalyzeImage(lightbox.url, lightbox.name); onClose(); }}>
                  ✨ İstem
                </button>
                <button
                  type="button"
                  className={'btn sm' + (lightbox.favorite ? ' fav-on' : '')}
                  onClick={() => handleToggleFavorite(lightbox)}
                >
                  {lightbox.favorite ? '★ Favoride' : '☆ Favorile'}
                </button>
                <span className="grow" />
                <button type="button" className="btn sm danger-solid" onClick={() => setConfirmDeleteItem(lightbox)}>
                  <ITrash size={12} /> Sil
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Şık Uygulama İçi Silme Onay Penceresi (Tarayıcı pop-up'ı yerine!) */}
        {confirmDeleteItem && (
          <div className="gal-del-back" onClick={() => !deleting && setConfirmDeleteItem(null)}>
            <div className="gal-del-card" onClick={(e) => e.stopPropagation()}>
              <div className="gal-del-preview">
                <img src={confirmDeleteItem.url} alt="" />
                <div className="gal-del-txt">
                  <h3>Görseli kalıcı olarak sil</h3>
                  <p>Bu görsel <b>Resimler\PhotoAI</b> arşivinizden kalıcı olarak kaldırılacak. Devam etmek istiyor musunuz?</p>
                  <span className="muted small">{confirmDeleteItem.modelCategory} · {fmtDate(confirmDeleteItem.mtime)} · {fmtSize(confirmDeleteItem.sizeBytes)}</span>
                </div>
              </div>
              <div className="gal-del-acts">
                <button type="button" className="btn ghost" disabled={deleting} onClick={() => setConfirmDeleteItem(null)}>
                  Vazgeç
                </button>
                <button type="button" className="btn danger-solid" disabled={deleting} autoFocus onClick={() => executeDelete(confirmDeleteItem)}>
                  <ITrash size={12} /> {deleting ? 'Siliniyor…' : 'Evet, Kalıcı Olarak Sil'}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
