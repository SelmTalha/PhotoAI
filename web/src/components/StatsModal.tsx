import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '../api';
import type { ReportChart, ReportItem, ReportsData, ReportTable } from '../api';
import { IClose, IRefresh } from './Icons';

const SERIES_COLORS = ['#8b7cff', '#34d399', '#f5b84a', '#f472b6', '#60a5fa', '#fb923c'];

const pageUrl = (file: string, img: string) => `/api/reports/page?file=${encodeURIComponent(file)}&img=${encodeURIComponent(img)}`;
const pdfUrl = (file: string) => `/api/reports/pdf?file=${encodeURIComponent(file)}`;

function fmtSize(bytes: number): string {
  return bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(0)} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
function fmtDate(ms: number): string {
  return new Date(ms).toLocaleString('tr-TR', { dateStyle: 'medium', timeStyle: 'short' });
}
function fmtNum(v: number): string {
  return Number.isInteger(v) ? String(v) : v.toFixed(1);
}
function prettyName(file: string): string {
  return file.replace(/\.pdf$/i, '').replace(/[_-]+/g, ' ');
}

// ---------------- Grafikler (saf HTML/CSS) ----------------
function BarsChart({ chart, accent }: { chart: ReportChart; accent: string }) {
  const vals = chart.items.map((it) => it.value ?? 0);
  const max = chart.max ?? Math.max(...vals, 1);
  const min = chart.min ?? 0;
  const best = chart.lowerIsBetter ? Math.min(...vals) : Math.max(...vals);
  return (
    <div className="st-bars">
      {chart.items.map((it) => {
        const v = it.value ?? 0;
        const pct = Math.max(3, Math.min(100, ((v - min) / Math.max(0.0001, max - min)) * 100));
        const color = it.tone === 'bad' ? '#f87171' : it.tone === 'good' ? '#34d399' : accent;
        return (
          <div key={it.label} className="st-bar-row" title={it.note || ''}>
            <div className="st-bar-label">
              <span>{it.label}</span>
              {it.note && <small>{it.note}</small>}
            </div>
            <div className="st-bar-track">
              <div className={'st-bar-fill' + (v === best ? ' best' : '')} style={{ width: `${pct}%`, background: color }} />
            </div>
            <div className="st-bar-val">{fmtNum(v)}<small>{chart.unit === '/10' ? '' : ` ${chart.unit || ''}`}</small></div>
          </div>
        );
      })}
    </div>
  );
}

function GroupedChart({ chart }: { chart: ReportChart }) {
  const series = chart.series || [];
  const all = chart.items.flatMap((it) => (it.values || []).filter((x): x is number => x != null));
  const max = chart.max ?? Math.max(...all, 1);
  return (
    <div className="st-grouped">
      <div className="st-legend">
        {series.map((s, i) => (
          <span key={s}><i style={{ background: SERIES_COLORS[i % SERIES_COLORS.length] }} />{s}</span>
        ))}
        {chart.items.some((it) => it.pick != null) && <span><i className="pick" />Seçilen varsayılan</span>}
      </div>
      {chart.items.map((it) => (
        <div key={it.label} className="st-group">
          <div className="st-group-label">{it.label}</div>
          <div className="st-group-bars">
            {(it.values || []).map((v, i) => (
              <div key={i} className={'st-gbar' + (it.pick === i ? ' pick' : '')}>
                <div className="st-gbar-track">
                  {v == null
                    ? <span className="st-gbar-na">—</span>
                    : <div className="st-gbar-fill" style={{ width: `${Math.max(2, (v / max) * 100)}%`, background: SERIES_COLORS[i % SERIES_COLORS.length] }} />}
                </div>
                <span className="st-gbar-val">{v == null ? '' : fmtNum(v)}</span>
              </div>
            ))}
          </div>
        </div>
      ))}
      {chart.footnote && <p className="st-foot">{chart.footnote}</p>}
    </div>
  );
}

function ChartCard({ chart, accent }: { chart: ReportChart; accent: string }) {
  return (
    <section className={'st-card' + (chart.type === 'grouped' ? ' wide' : '')}>
      <h4>{chart.title}{chart.unit && <span className="st-unit">{chart.unit === '/10' ? '10 üzerinden' : chart.unit}</span>}</h4>
      {chart.type === 'bars' ? <BarsChart chart={chart} accent={accent} /> : <GroupedChart chart={chart} />}
    </section>
  );
}

function TableCard({ table }: { table: ReportTable }) {
  return (
    <section className="st-card wide">
      <h4>{table.title}</h4>
      <div className="st-table-wrap">
        <table className="st-table">
          <thead><tr>{table.columns.map((c) => <th key={c}>{c}</th>)}</tr></thead>
          <tbody>
            {table.rows.map((row, ri) => (
              <tr key={ri}>
                {row.map((cell, ci) => {
                  const verdict = /silinmeli/i.test(cell) ? 'bad' : /tutulmal/i.test(cell) ? 'good' : /kald[ıi]r[ıi]labilir/i.test(cell) ? 'mid' : '';
                  return <td key={ci}>{verdict ? <span className={'st-verdict ' + verdict}>{cell}</span> : cell}</td>;
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

// ---------------- Ana pencere ----------------
export default function StatsModal({ onClose, onNotify }: { onClose: () => void; onNotify: (msg: string, err?: boolean) => void }) {
  const [data, setData] = useState<ReportsData | null>(null);
  const [loading, setLoading] = useState(true);
  const [active, setActive] = useState<string>('__overview');
  const [tab, setTab] = useState<'summary' | 'pages' | 'pdf'>('summary');
  const [lightbox, setLightbox] = useState<{ file: string; idx: number } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setData(await api.reports());
    } catch (e) {
      onNotify((e as Error).message, true);
    } finally {
      setLoading(false);
    }
  }, [onNotify]);

  useEffect(() => { load(); }, [load]);

  const reports = useMemo(() => data?.reports ?? [], [data]);
  const current = reports.find((r) => r.file === active) || null;
  const lbReport = lightbox ? reports.find((r) => r.file === lightbox.file) || null : null;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (lightbox && lbReport) {
        if (e.key === 'Escape') { setLightbox(null); e.stopPropagation(); return; }
        if (e.key === 'ArrowRight') setLightbox({ ...lightbox, idx: Math.min(lbReport.pages.length - 1, lightbox.idx + 1) });
        if (e.key === 'ArrowLeft') setLightbox({ ...lightbox, idx: Math.max(0, lightbox.idx - 1) });
        return;
      }
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [lightbox, lbReport, onClose]);

  const totals = useMemo(() => {
    const pages = reports.reduce((s, r) => s + (r.pageCount || 0), 0);
    const size = reports.reduce((s, r) => s + r.size, 0);
    const charts = reports.reduce((s, r) => s + (r.summary?.charts?.length || 0), 0);
    return { pages, size, charts };
  }, [reports]);

  const openReport = (file: string, t: 'summary' | 'pages' | 'pdf' = 'summary') => {
    setActive(file);
    setTab(reports.find((r) => r.file === file)?.summary ? t : (t === 'summary' ? 'pages' : t));
  };

  const accentOf = (r: ReportItem) => r.summary?.accent || '#8b7cff';

  return (
    <div className="modal-back" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal st-modal" onKeyDown={(e) => e.stopPropagation()}>
        <header className="gal-header">
          <div className="gal-title-wrap">
            <h2>📊 İstatistik ve Raporlar</h2>
            {data && (
              <span className="spec-pill">
                <b>{reports.length}</b> rapor · <b>{totals.pages}</b> sayfa · <b>{totals.charts}</b> grafik
              </span>
            )}
          </div>
          <div className="gal-head-actions">
            <button type="button" className="icon-btn" onClick={load} title="Raporları yeniden tara"><IRefresh size={14} /></button>
            <button type="button" className="icon-btn" onClick={onClose} title="Kapat (Esc)"><IClose /></button>
          </div>
        </header>

        <div className="gal-body">
          <aside className="gal-side">
            <div className="gal-sec">
              <button type="button" className={'gal-nav-item' + (active === '__overview' ? ' on' : '')} onClick={() => setActive('__overview')}>
                <span className="gal-nav-txt">◎ Genel bakış</span>
              </button>
            </div>
            <div className="gal-sec">
              <div className="gal-sec-head">Raporlar</div>
              {reports.map((r) => (
                <button
                  key={r.file}
                  type="button"
                  className={'gal-nav-item st-nav' + (active === r.file ? ' on' : '')}
                  onClick={() => openReport(r.file)}
                  title={r.file}
                >
                  <i className="st-dot" style={{ background: accentOf(r) }} />
                  <span className="gal-nav-txt">{r.summary?.title || prettyName(r.file)}</span>
                  <span className="gal-cnt">{r.pageCount}</span>
                </button>
              ))}
              {!loading && !reports.length && <p className="muted st-empty-side">Çıktı klasöründe PDF yok.</p>}
            </div>
            {data && <p className="st-dir muted" title={data.dir}>Kaynak: {data.dir}</p>}
          </aside>

          <main className="st-main">
            {loading && !data && <div className="st-loading"><span className="spinner" /> PDF sayfaları hazırlanıyor…</div>}

            {data && active === '__overview' && (
              <div className="st-scroll">
                <div className="st-kpis">
                  <div className="st-kpi"><span>Rapor</span><b>{reports.length}</b><small>çıktı klasöründeki PDF</small></div>
                  <div className="st-kpi"><span>Toplam sayfa</span><b>{totals.pages}</b><small>görselleriyle birlikte</small></div>
                  <div className="st-kpi"><span>Grafik</span><b>{totals.charts}</b><small>rapor verisinden</small></div>
                  <div className="st-kpi"><span>Toplam boyut</span><b>{fmtSize(totals.size)}</b><small>PDF dosyaları</small></div>
                </div>
                <div className="st-report-grid">
                  {reports.map((r) => (
                    <article key={r.file} className="st-report-card" style={{ ['--acc' as string]: accentOf(r) }}>
                      <button type="button" className="st-cover" onClick={() => openReport(r.file)} title="Raporu aç">
                        {r.pages[0] ? <img src={pageUrl(r.file, r.pages[0].thumb)} alt="" loading="lazy" /> : <span className="st-cover-empty">PDF</span>}
                        <span className="st-cover-badge">{r.pageCount} sayfa</span>
                      </button>
                      <div className="st-report-body">
                        <h3>{r.summary?.title || prettyName(r.file)}</h3>
                        {r.summary?.subtitle && <p className="muted">{r.summary.subtitle}</p>}
                        {r.summary?.kpis && (
                          <div className="st-mini-kpis">
                            {r.summary.kpis.slice(0, 3).map((k) => (
                              <span key={k.label}><b>{k.value}</b>{k.label}</span>
                            ))}
                          </div>
                        )}
                        {r.error && <p className="st-err">{r.error}</p>}
                        <div className="st-card-actions">
                          <button type="button" className="btn sm primary" onClick={() => openReport(r.file)}>Özeti aç</button>
                          <button type="button" className="btn sm" onClick={() => openReport(r.file, 'pages')}>Sayfalar</button>
                          <button type="button" className="btn sm" onClick={() => openReport(r.file, 'pdf')}>PDF</button>
                        </div>
                      </div>
                    </article>
                  ))}
                </div>
              </div>
            )}

            {current && (
              <div className="st-report" style={{ ['--acc' as string]: accentOf(current) }}>
                <div className="st-hero">
                  <div className="st-hero-txt">
                    <h3>{current.summary?.title || prettyName(current.file)}</h3>
                    {current.summary?.subtitle && <p>{current.summary.subtitle}</p>}
                    <div className="st-tags">
                      {(current.summary?.tags || []).map((t) => <span key={t} className="spec-pill">{t}</span>)}
                      <span className="spec-pill">{current.pageCount} sayfa · {fmtSize(current.size)}</span>
                      <span className="spec-pill">{fmtDate(current.mtime)}</span>
                    </div>
                  </div>
                  <div className="st-hero-actions">
                    <div className="seg st-tabs">
                      {current.summary && <button type="button" className={tab === 'summary' ? 'on' : ''} onClick={() => setTab('summary')}>Özet</button>}
                      <button type="button" className={tab === 'pages' ? 'on' : ''} onClick={() => setTab('pages')}>Sayfalar</button>
                      <button type="button" className={tab === 'pdf' ? 'on' : ''} onClick={() => setTab('pdf')}>PDF</button>
                    </div>
                    <button
                      type="button"
                      className="chip"
                      onClick={() => api.reportOpen(current.file).catch((e) => onNotify((e as Error).message, true))}
                      title="PDF'i varsayılan görüntüleyicide aç"
                    >
                      Dışarıda aç ↗
                    </button>
                  </div>
                </div>

                {tab === 'summary' && current.summary && (
                  <div className="st-scroll">
                    {current.summary.kpis && (
                      <div className="st-kpis">
                        {current.summary.kpis.map((k) => (
                          <div key={k.label} className="st-kpi"><span>{k.label}</span><b>{k.value}</b>{k.hint && <small>{k.hint}</small>}</div>
                        ))}
                      </div>
                    )}
                    {(() => {
                      // Yarım genişlikteki çubuk grafikler ikişer yan yana; tek kalırsa bulgular kartı yanına oturur
                      const sm = current.summary!;
                      const bars = (sm.charts || []).filter((c) => c.type === 'bars');
                      const grouped = (sm.charts || []).filter((c) => c.type !== 'bars');
                      const insightsBeside = !!sm.insights && bars.length % 2 === 1;
                      const insights = sm.insights && (
                        <section className={'st-card' + (insightsBeside ? '' : ' wide')}>
                          <h4>Öne çıkan bulgular</h4>
                          <ul className={'st-insights' + (insightsBeside ? ' col' : '')}>{sm.insights.map((t) => <li key={t}>{t}</li>)}</ul>
                        </section>
                      );
                      return (
                        <div className="st-grid">
                          {bars.map((c) => <ChartCard key={c.title} chart={c} accent={accentOf(current)} />)}
                          {insightsBeside && insights}
                          {grouped.map((c) => <ChartCard key={c.title} chart={c} accent={accentOf(current)} />)}
                          {sm.table && <TableCard table={sm.table} />}
                          {sm.table2 && <TableCard table={sm.table2} />}
                          {!insightsBeside && insights}
                        </div>
                      );
                    })()}
                    {current.pages.length > 0 && (
                      <section className="st-card wide">
                        <h4>PDF'ten görseller<span className="st-unit">tıklayınca tam boy</span></h4>
                        <div className="st-strip">
                          {current.pages.map((p, i) => (
                            <button key={p.n} type="button" className="st-strip-item" onClick={() => setLightbox({ file: current.file, idx: i })}>
                              <img src={pageUrl(current.file, p.thumb)} alt={`Sayfa ${p.n}`} loading="lazy" />
                              <span>{p.n}</span>
                            </button>
                          ))}
                        </div>
                      </section>
                    )}
                  </div>
                )}

                {tab === 'pages' && (
                  <div className="st-scroll">
                    {current.error && <p className="st-err">{current.error}</p>}
                    <div className="st-pages">
                      {current.pages.map((p, i) => (
                        <figure key={p.n} className={'st-page' + (p.landscape ? ' land' : '')}>
                          <button type="button" onClick={() => setLightbox({ file: current.file, idx: i })} title="Tam boy aç">
                            <img src={pageUrl(current.file, p.file)} alt={`Sayfa ${p.n}`} loading="lazy" />
                          </button>
                          <figcaption><b>Sayfa {p.n}</b>{p.heading && <span>{p.heading}</span>}</figcaption>
                        </figure>
                      ))}
                    </div>
                  </div>
                )}

                {tab === 'pdf' && (
                  <iframe className="st-pdf" src={pdfUrl(current.file)} title={current.file} />
                )}
              </div>
            )}
          </main>
        </div>

        {lightbox && lbReport && lbReport.pages[lightbox.idx] && (
          <div className="st-lightbox" onPointerDown={(e) => e.target === e.currentTarget && setLightbox(null)}>
            <button type="button" className="st-lb-nav prev" disabled={lightbox.idx === 0} onClick={() => setLightbox({ ...lightbox, idx: lightbox.idx - 1 })}>‹</button>
            <img src={pageUrl(lbReport.file, lbReport.pages[lightbox.idx].file)} alt="" />
            <button type="button" className="st-lb-nav next" disabled={lightbox.idx >= lbReport.pages.length - 1} onClick={() => setLightbox({ ...lightbox, idx: lightbox.idx + 1 })}>›</button>
            <div className="st-lb-cap">
              {lbReport.summary?.title || prettyName(lbReport.file)} · Sayfa {lightbox.idx + 1} / {lbReport.pages.length}
              <button type="button" className="icon-btn" onClick={() => setLightbox(null)} title="Kapat (Esc)"><IClose /></button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
