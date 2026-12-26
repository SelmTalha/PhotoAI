import { useEffect, useRef, useState } from 'react';
import type { AppUpdateInfo, AppUpdateJob, Config, DescribeImageResult, EngineMode, LocalGenSettings, LocalLora, LocalStatus, LoraComboPreset, SavedLoraPreset, SavedPreset, Usage, VisionStatus, VisionVariant } from '../api';
import { FLUX_CHECKPOINT_ID, FLUX_DEV_CHECKPOINT_ID, FLUX_LORA_COMBOS, OP_LABEL, UPDATE_CHECK_KEY, api, computeLoraDistortion, computeStackDistortion, estimateLayerSec, evaluateSettingsImpact, fmtDuration, fmtNum, fmtUsd, getDefaultPerfForModel, getModelCombos, getModelKey, getModelPerfList, getModelShortLabel, isDmdModel, isFluxDevModel, isFluxModel, normalizePerfForModel } from '../api';
import type { ExpandPad } from '../imaging';
import { IClose, IFolder, IPlus, ITrash } from './Icons';
import PrettySelect from './PrettySelect';

/** Pencere ya da (embedded) panel gövdesi olarak aynı içeriği gösterir */
function ModalOrPanel({ embedded, title, onClose, children }: { embedded: false | 'lora' | 'styles'; title: string; onClose: () => void; children: React.ReactNode }) {
  if (embedded) return <div className={'panel lora-panel' + (embedded === 'styles' ? ' styles-panel' : '')}>{children}</div>;
  return <Modal title={title} onClose={onClose} wide>{children}</Modal>;
}

export function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: React.ReactNode; wide?: boolean }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  return (
    <div className="modal-back" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={'modal' + (wide ? ' wide' : '')} onKeyDown={(e) => e.stopPropagation()}>
        <header><h2>{title}</h2><button className="icon-btn" onClick={onClose}><IClose /></button></header>
        {children}
      </div>
    </div>
  );
}

// ---------------- Hakkında ----------------
export const APP_VERSION = '1.0.1';
export const APP_COPYRIGHT = '© 2026 Selim Talha Çağlar';

export function AboutModal({ onClose }: { onClose: () => void }) {
  return (
    <Modal title="Photo AI hakkında" onClose={onClose}>
      <div className="about">
        <div className="about-head">
          <img src="/favicon.svg" alt="" width={56} height={56} />
          <div>
            <h3>Photo AI <span className="about-ver">v{APP_VERSION}</span></h3>
            <p className="muted">Katmanlı yapay zekâ fotoğraf stüdyosu</p>
          </div>
        </div>
        <p>
          Photo AI, görselleri kendi ekran kartınızda üreten ve düzenleyen katman tabanlı bir fotoğraf düzenleyicidir.
          Fooocus (SDXL) ile istemden görsel üretir, FaceFusion ile yüz bulur ve değiştirir; arka plan kaldırma, nesne ayırma,
          seçili alanı yeniden üretme, büyütme gibi yapay zekâ araçlarının yanında taşıma, kement, fırça, maske ve renk ayarları gibi
          elle düzenleme araçları da sunar. İsteğe bağlı olarak kendi anahtarınızla Google Gemini modelleri de kullanılabilir.
        </p>
        <p className="muted">
          Modeller ve motorlar resmi kaynaklarından indirilir; görselleriniz, projeleriniz ve ayarlarınız yalnızca bu bilgisayarda kalır.
          Modelleri indirmek, içe aktarmak ve onarmak için masaüstündeki <b>PhotoAI Model Yöneticisi</b>'ni kullanın.
        </p>
        <dl className="about-meta">
          <dt>Geliştirici</dt><dd>Selim Talha Çağlar</dd>
          <dt>Lisans</dt><dd>MIT (Photo AI kodu) · indirilen bileşenler kendi lisanslarıyla</dd>
          <dt>Kaynak kod</dt><dd><a href="https://github.com/SelmTalha/PhotoAI" target="_blank" rel="noreferrer">github.com/SelmTalha/PhotoAI</a></dd>
          <dt>Tanıtım</dt><dd><a href="https://selmtalha.github.io/photoai/" target="_blank" rel="noreferrer">selmtalha.github.io/photoai</a></dd>
        </dl>
        <p className="about-copy">{APP_COPYRIGHT}. Açık kaynak; MIT Lisansı ile dağıtılır.</p>
        <div className="modal-actions"><button className="btn primary" onClick={onClose}>Tamam</button></div>
      </div>
    </Modal>
  );
}

// ---------------- Güncellemeler ----------------
function ReleaseNotes({ text }: { text: string }) {
  const inline = (s: string) => s.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).map((part, i) =>
    part.startsWith('**') ? <b key={i}>{part.slice(2, -2)}</b> : part.startsWith('`') ? <code key={i}>{part.slice(1, -1)}</code> : part);
  return (
    <div className="upd-notes">
      {text.split(/\r?\n/).map((line, i) => {
        const t = line.trim();
        if (!t) return null;
        if (t.startsWith('#')) return <h4 key={i}>{inline(t.replace(/^#+\s*/, ''))}</h4>;
        if (/^[-*]\s/.test(t)) return <p key={i} className="li">{inline(t.slice(2))}</p>;
        return <p key={i}>{inline(t)}</p>;
      })}
    </div>
  );
}

export function UpdateModal({ onClose, initial, onInfo }: { onClose: () => void; initial: AppUpdateInfo | null; onInfo: (i: AppUpdateInfo) => void }) {
  const [info, setInfo] = useState<AppUpdateInfo | null>(initial);
  const [checking, setChecking] = useState(false);
  const [job, setJob] = useState<AppUpdateJob | null>(initial?.job && initial.job.state !== 'idle' ? initial.job : null);
  const [err, setErr] = useState('');
  const [auto, setAuto] = useState(() => localStorage.getItem(UPDATE_CHECK_KEY) !== '0');

  const checkNow = async () => {
    setChecking(true); setErr('');
    try { const i = await api.appUpdate(true); setInfo(i); onInfo(i); if (!i.ok) setErr(i.error || 'Denetlenemedi.'); }
    catch (e) { setErr((e as Error).message); }
    finally { setChecking(false); }
  };
  useEffect(() => { checkNow(); /* pencere açılınca bir kez taze bilgi al */ }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // İndirme/kurulum sürerken ilerlemeyi izle; kurulum başlayınca sunucu kapanır, bu beklenen bir durum.
  useEffect(() => {
    if (!job || (job.state !== 'downloading' && job.state !== 'installing')) return;
    const t = setInterval(async () => {
      try { setJob(await api.appUpdateStatus()); } catch { setJob((j) => (j ? { ...j, state: 'installing' } : j)); }
    }, 600);
    return () => clearInterval(t);
  }, [job?.state]); // eslint-disable-line react-hooks/exhaustive-deps

  const install = async () => {
    setErr('');
    try { const r = await api.appUpdateInstall(); setJob(r.job); }
    catch (e) { setErr((e as Error).message); }
  };
  const mb = (n: number) => (n / 1048576).toFixed(1).replace('.', ',') + ' MB';
  const busy = job?.state === 'downloading' || job?.state === 'installing';
  const date = info?.publishedAt ? new Date(info.publishedAt).toLocaleDateString('tr-TR', { day: 'numeric', month: 'long', year: 'numeric' }) : '';

  return (
    <Modal title="Güncellemeler" onClose={busy ? () => {} : onClose}>
      <div className="upd">
        <div className="upd-versions">
          <div><span>Kurulu sürüm</span><b>v{info?.current || '…'}</b></div>
          <div className="upd-arrow">→</div>
          <div><span>GitHub'daki son sürüm</span><b>{info?.latest ? 'v' + info.latest : checking ? 'denetleniyor…' : '—'}</b></div>
        </div>

        {err && <p className="upd-msg err">{err}</p>}
        {!err && info?.ok && !info.newer && !busy && <p className="upd-msg ok">Photo AI güncel. Yeni bir sürüm yayınlandığında burada görünecek.</p>}
        {!err && info?.ok && info.newer && !busy && (
          <p className="upd-msg new">Yeni sürüm hazır: <b>{info.name}</b>{date && <> · {date}</>}{info.asset && <> · {mb(info.asset.size)}</>}</p>
        )}

        {job?.state === 'downloading' && (
          <div className="upd-progress">
            <div className="upd-bar"><i style={{ width: job.pct + '%' }} /></div>
            <span>İndiriliyor… %{job.pct} · {mb(job.received)}{job.total ? ' / ' + mb(job.total) : ''}</span>
          </div>
        )}
        {job?.state === 'installing' && (
          <p className="upd-msg new">Doğrulandı, kuruluyor. Photo AI birazdan kapanacak; kurulum bitince kendiliğinden yeniden açılır. Modelleriniz ve ayarlarınız korunur.</p>
        )}
        {job?.state === 'error' && <p className="upd-msg err">{job.error}</p>}

        {info?.ok && info.newer && info.notes && !busy && <ReleaseNotes text={info.notes} />}

        {info && !info.installed && (
          <p className="upd-msg muted">Bu bir geliştirme kopyası; buradan kendini güncellemez. Kurulmuş Photo AI'da bu düğme güncellemeyi indirip kurar.</p>
        )}

        <label className="upd-auto">
          <input type="checkbox" checked={auto} onChange={(e) => { setAuto(e.target.checked); localStorage.setItem(UPDATE_CHECK_KEY, e.target.checked ? '1' : '0'); }} />
          Her açılışta yeni sürümü denetle
        </label>

        <div className="modal-actions upd-actions">
          {info?.url && <a className="btn" href={info.url} target="_blank" rel="noreferrer">GitHub'da aç</a>}
          <span className="grow" />
          <button className="btn" onClick={checkNow} disabled={checking || busy}>{checking ? 'Denetleniyor…' : 'Şimdi denetle'}</button>
          {info?.newer && info.installed && info.asset && (
            <button className="btn primary" onClick={install} disabled={busy}>{busy ? 'Güncelleniyor…' : `v${info.latest} sürümüne güncelle`}</button>
          )}
        </div>
      </div>
    </Modal>
  );
}

// ---------------- Sonucu nasıl uygula? ----------------
export function ApplyChoiceModal({ title, detail, onPick }: { title: string; detail: string; onPick: (m: 'direct' | 'layer' | null) => void }) {
  return (
    <Modal title={title} onClose={() => onPick(null)}>
      <p className="muted" style={{ margin: '4px 0 14px', lineHeight: 1.5 }}>{detail}</p>
      <div className="actions">
        <button className="btn ghost" onClick={() => onPick(null)}>Vazgeç</button>
        <span className="grow" />
        <button className="btn" onClick={() => onPick('layer')}>Ayrı katman olarak ekle</button>
        <button className="btn primary" autoFocus onClick={() => onPick('direct')}>Doğrudan üzerine işle</button>
      </div>
    </Modal>
  );
}

// ---------------- Ayarlar ----------------
export function SettingsModal({ config, onClose, onSaved, autosave, setAutosave }: {
  config: Config | null; onClose: () => void; onSaved: (c: Config) => void;
  autosave?: { enabled: boolean; sec: number }; setAutosave?: (v: { enabled: boolean; sec: number }) => void;
}) {
  const [engine, setEngine] = useState<EngineMode>(config?.engine || 'local');
  const [fooocusPath, setFooocusPath] = useState(config?.fooocusPath || '');
  const [outputDir, setOutputDir] = useState(config?.outputDir || '');
  const [key, setKey] = useState('');
  const [model, setModel] = useState(config?.model || 'gemini-nano-banana-3');
  const [customModel, setCustomModel] = useState('');
  const [apiMode, setApiMode] = useState(config?.apiMode || 'interactions');
  const [imageSize, setImageSize] = useState(config?.imageSize || '1K');
  const [budget, setBudget] = useState(String(config?.budget ?? 5));
  const [persist, setPersist] = useState(true);
  const [err, setErr] = useState('');
  const known = config?.models.some((m) => m.id === model);
  const sizes = config?.models.find((m) => m.id === model)?.sizes || ['1K', '2K', '4K'];

  const save = async (clearKey = false) => {
    try {
      const c = await api.saveSettings({ engine, fooocusPath, outputDir, apiKey: key, model: customModel.trim() || model, apiMode, imageSize, budget: Number(budget), persist, clearKey });
      onSaved(c);
      onClose();
    } catch (e) { setErr((e as Error).message); }
  };

  return (
    <Modal title="Ayarlar" onClose={onClose}>
      <div className="form">
        {autosave && setAutosave && (
          <div className="set-section">
            <div className="set-title">Proje dosyaları (.pai)</div>
            <label className="check">
              <input type="checkbox" checked={autosave.enabled} onChange={(e) => setAutosave({ ...autosave, enabled: e.target.checked })} />
              Otomatik kaydet
            </label>
            <label>Değişiklikten sonra kaydetme süresi
              <select value={autosave.sec} disabled={!autosave.enabled} onChange={(e) => setAutosave({ ...autosave, sec: Number(e.target.value) })}>
                <option value={10}>10 saniye</option>
                <option value={30}>30 saniye</option>
                <option value={60}>1 dakika</option>
                <option value={120}>2 dakika</option>
                <option value={300}>5 dakika</option>
              </select>
            </label>
            <p className="hint">Yalnızca daha önce Ctrl+S ile bir .pai dosyasına kaydedilmiş projeler otomatik kaydedilir. Bu ayar hemen uygulanır.</p>
          </div>
        )}
        <label>Varsayılan yapay zekâ motoru
          <select value={engine} onChange={(e) => setEngine(e.target.value as EngineMode)}>
            <option value="local">Yerel GPU Motoru (Fooocus — çevrimdışı, sınırsız)</option>
            <option value="gemini">Gemini API (bulut)</option>
          </select>
        </label>
        <label>Yerel Fooocus klasör yolu
          <input value={fooocusPath} onChange={(e) => setFooocusPath(e.target.value)} placeholder="...\Photo AI\engines\fooocus" />
          <small>Mevcut Fooocus kurulumunuz, modelleriniz ve LoRA’larınız değiştirilmeden doğrudan buradan okunur.</small>
        </label>
        <label>Otomatik görsel kayıt klasörü (tarihe göre alt klasörler)
          <input value={outputDir} onChange={(e) => setOutputDir(e.target.value)} placeholder="C:\Users\...\Pictures\PhotoAI" />
          <small>Üretilen tüm görseller otomatik olarak bu klasörde YYYY-AA-GG şeklinde arşivlenir.</small>
        </label>
        <div className="sep" />
        <label>Gemini API anahtarı (isteğe bağlı)
          <input type="password" autoComplete="off" placeholder={config?.hasKey ? `Kayıtlı (${config.keyHint}) — değiştirmek için yazın` : 'AIza… (aistudio.google.com/apikey)'} value={key} onChange={(e) => setKey(e.target.value)} />
          <small>Yalnızca Gemini API motorunu seçtiğinizde kullanılır; yerel sunucuda tutulur.</small>
        </label>
        <label>Gemini modeli
          <select value={known ? model : '__custom'} onChange={(e) => { if (e.target.value !== '__custom') { setModel(e.target.value); setCustomModel(''); } }}>
            {config?.models.map((m) => <option key={m.id} value={m.id}>{m.label} — {m.id}</option>)}
            <option value="__custom">Özel model kimliği…</option>
          </select>
          <input placeholder="İsteğe bağlı: özel model kimliği" value={customModel} onChange={(e) => setCustomModel(e.target.value)} />
        </label>
        <div className="grid2">
          <label>API
            <select value={apiMode} onChange={(e) => setApiMode(e.target.value)}>
              <option value="interactions">Interactions (önerilen)</option>
              <option value="generateContent">generateContent (eski)</option>
            </select>
          </label>
          <label>Çıktı boyutu
            <select value={imageSize} onChange={(e) => setImageSize(e.target.value)}>
              {sizes.map((s) => <option key={s}>{s}</option>)}
            </select>
          </label>
        </div>
        <label>Bütçe / kredi (USD)
          <input type="number" min={0} step={0.5} value={budget} onChange={(e) => setBudget(e.target.value)} />
          <small>Kullanım panelinde kalan kredi bu tutardan hesaplanır.</small>
        </label>
        <label className="check"><input type="checkbox" checked={persist} onChange={(e) => setPersist(e.target.checked)} /> Kalıcı olarak <code>.env</code> dosyasına kaydet</label>
        {err && <div className="error">{err}</div>}
        <div className="actions">
          {config?.hasKey && <button className="btn ghost" onClick={() => save(true)}>Anahtarı kaldır</button>}
          <span className="grow" />
          <button className="btn ghost" onClick={onClose}>Vazgeç</button>
          <button className="btn primary" onClick={() => save()}>Kaydet</button>
        </div>
      </div>
    </Modal>
  );
}

// ---------------- Kullanım ----------------
export function UsageModal({ onClose }: { onClose: () => void }) {
  const [u, setU] = useState<Usage | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => { api.usage().then(setU).catch((e) => setErr(e.message)); }, []);

  if (!u) return <Modal title="Kullanım ve maliyet" onClose={onClose} wide><div className="pad muted">{err || 'Yükleniyor…'}</div></Modal>;
  const t = u.totals;
  const ok = u.records.filter((r) => r.ok);
  const successRate = t.requests ? (t.success / t.requests) * 100 : 0;
  const perEdit = t.success ? Math.round(t.totalTokens / t.success) : 0;
  const costPerImg = t.images ? t.cost / t.images : 0;
  const left = Math.max(0, u.budget - t.cost);
  const usedPct = u.budget ? Math.min(100, (t.cost / u.budget) * 100) : 0;
  const inOutRatio = t.outputTokens ? t.inputTokens / t.outputTokens : 0;

  // İşleme göre döküm
  const byOp = new Map<string, { n: number; tokens: number; cost: number }>();
  for (const r of ok) {
    const e = byOp.get(r.op) || { n: 0, tokens: 0, cost: 0 };
    e.n++; e.tokens += r.totalTokens || 0; e.cost += r.cost || 0;
    byOp.set(r.op, e);
  }
  const bars = u.records.slice(0, 30).reverse();
  const maxTok = Math.max(1, ...bars.map((r) => r.totalTokens || 0));

  return (
    <Modal title="Kullanım ve maliyet" onClose={onClose} wide>
      <div className="usage">
        <div className="kpis">
          <div className="kpi"><span>Toplam istek</span><b>{fmtNum(t.requests)}</b><small>{t.success} başarılı · {t.failed} hatalı</small></div>
          <div className="kpi"><span>Başarı oranı</span><b>{successRate.toFixed(0)}%</b><small>ort. {(t.avgMs / 1000).toFixed(1)} sn / istek</small></div>
          <div className="kpi"><span>Toplam token</span><b>{fmtNum(t.totalTokens)}</b><small>giriş {fmtNum(t.inputTokens)} · çıkış {fmtNum(t.outputTokens)}</small></div>
          <div className="kpi"><span>Token / düzenleme</span><b>{fmtNum(perEdit)}</b><small>giriş:çıkış {inOutRatio.toFixed(2)}</small></div>
          <div className="kpi"><span>Tahmini maliyet</span><b>{fmtUsd(t.cost)}</b><small>{t.images} görsel · {fmtUsd(costPerImg)} / görsel</small></div>
        </div>
        <div className="credit">
          <div className="credit-top"><span>Kredi (bütçe {fmtUsd(u.budget)})</span><span><b>{fmtUsd(left)}</b> kaldı</span></div>
          <div className="bar"><div style={{ width: usedPct + '%' }} /></div>
        </div>
        <div className="usage-grid">
          <div className="card">
            <h3>Son 30 isteğin token kullanımı</h3>
            {bars.length === 0 ? <div className="muted">Henüz istek yok.</div> : (
              <div className="bars">
                {bars.map((r) => (
                  <div key={r.id} className={'b' + (r.ok ? '' : ' fail')} style={{ height: Math.max(3, ((r.totalTokens || 0) / maxTok) * 100) + '%' }}
                    title={`${OP_LABEL[r.op] || r.op} · ${fmtNum(r.totalTokens || 0)} token · ${fmtUsd(r.cost || 0)}`} />
                ))}
              </div>
            )}
          </div>
          <div className="card">
            <h3>İşleme göre</h3>
            <table className="tbl">
              <thead><tr><th>İşlem</th><th>Adet</th><th>Ort. token</th><th>Maliyet</th></tr></thead>
              <tbody>
                {[...byOp.entries()].map(([op, e]) => (
                  <tr key={op}><td>{OP_LABEL[op] || op}</td><td>{e.n}</td><td>{fmtNum(Math.round(e.tokens / e.n))}</td><td>{fmtUsd(e.cost)}</td></tr>
                ))}
                {byOp.size === 0 && <tr><td colSpan={4} className="muted">—</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
        <div className="card">
          <h3>İstek geçmişi</h3>
          <div className="tbl-wrap">
            <table className="tbl">
              <thead><tr><th>Zaman</th><th>İşlem</th><th>Model</th><th>Kaynak</th><th>Giriş</th><th>Çıkış</th><th>Toplam</th><th>Maliyet</th><th>Süre</th><th>Durum</th></tr></thead>
              <tbody>
                {u.records.map((r) => (
                  <tr key={r.id} title={r.prompt}>
                    <td>{new Date(r.time).toLocaleString('tr-TR', { dateStyle: 'short', timeStyle: 'short' })}</td>
                    <td>{OP_LABEL[r.op] || r.op}</td>
                    <td className="mono">{r.model}</td>
                    <td>{r.source === 'mcp' ? 'MCP' : r.source === 'local' ? 'Yerel GPU' : 'Gemini'}</td>
                    <td>{fmtNum(r.inputTokens || 0)}</td>
                    <td>{fmtNum(r.outputTokens || 0)}</td>
                    <td>{fmtNum(r.totalTokens || 0)}</td>
                    <td>{fmtUsd(r.cost || 0)}</td>
                    <td>{(r.ms / 1000).toFixed(1)} sn</td>
                    <td>{r.ok ? <span className="ok">✓</span> : <span className="fail-t" title={r.error}>Hata</span>}</td>
                  </tr>
                ))}
                {u.records.length === 0 && <tr><td colSpan={10} className="muted">Henüz istek yok. Token sayıları API yanıtının kullanım bilgisinden okunur.</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
        <div className="actions">
          <small className="muted">Maliyet, modelin yayımlanmış token fiyatlarıyla hesaplanan tahmindir. Gerçek fatura için Google AI Studio’ya bakın.</small>
          <span className="grow" />
          <button className="btn ghost" onClick={() => { if (confirm('Tüm kullanım kaydı silinsin mi?')) api.resetUsage().then(setU); }}>Kaydı sıfırla</button>
        </div>
      </div>
    </Modal>
  );
}

// ---------------- Sağ tık menüsü ----------------
export interface MenuItem { label?: string; hint?: string; onClick?: () => void; danger?: boolean; disabled?: boolean; sep?: boolean }
export function ContextMenu({ x, y, items, onClose }: { x: number; y: number; items: MenuItem[]; onClose: () => void }) {
  useEffect(() => {
    const close = () => onClose();
    window.addEventListener('pointerdown', close);
    window.addEventListener('blur', close);
    return () => { window.removeEventListener('pointerdown', close); window.removeEventListener('blur', close); };
  }, [onClose]);
  const h = items.reduce((a, i) => a + (i.sep ? 9 : 30), 12);
  const left = Math.min(x, window.innerWidth - 230), top = Math.min(y, window.innerHeight - h - 8);
  return (
    <div className="ctx" style={{ left, top }} onPointerDown={(e) => e.stopPropagation()} onContextMenu={(e) => e.preventDefault()}>
      {items.map((it, i) => it.sep ? <div key={i} className="ctx-sep" /> : (
        <button key={i} className={it.danger ? 'danger' : ''} disabled={it.disabled} onClick={() => { it.onClick?.(); onClose(); }}>
          <span>{it.label}</span>{it.hint && <kbd>{it.hint}</kbd>}
        </button>
      ))}
    </div>
  );
}

// ---------------- Katman Genişlet (Outpaint / Şeffaf) ----------------
export interface ExpandOptions {
  pad: ExpandPad;
  mode: 'ai' | 'transparent';
  prompt: string;
  expandDoc: boolean;
  keepOriginal: boolean;
}

export function ExpandModal({
  sourceCanvas, sourceLabel, canAi, engineLabel, busy, onClose, onApply,
}: {
  sourceCanvas: HTMLCanvasElement;
  sourceLabel: string;
  canAi: boolean;
  engineLabel: string;
  busy: boolean;
  onClose: () => void;
  onApply: (opts: ExpandOptions) => void;
}) {
  const sw = sourceCanvas.width, sh = sourceCanvas.height;
  const def = Math.round(Math.min(sw, sh) * 0.25);
  const [pad, setPad] = useState<ExpandPad>({ top: def, right: def, bottom: def, left: def });
  const [prompt, setPrompt] = useState('');
  const [expandDoc, setExpandDoc] = useState(true);
  const [keepOriginal, setKeepOriginal] = useState(true);
  const previewRef = useRef<HTMLCanvasElement>(null);

  const outW = sw + pad.left + pad.right;
  const outH = sh + pad.top + pad.bottom;
  const hasPad = pad.top + pad.right + pad.bottom + pad.left > 0;
  const maxPad = Math.max(sw, sh) * 2;

  const setSide = (k: keyof ExpandPad, v: number) => {
    const n = Math.max(0, Math.min(maxPad, Math.round(Number.isFinite(v) ? v : 0)));
    setPad((p) => ({ ...p, [k]: n }));
  };

  const applyPct = (pct: number) => {
    const px = Math.round(sw * pct), py = Math.round(sh * pct);
    setPad({ top: py, bottom: py, left: px, right: px });
  };

  const applyAspect = (ax: number, ay: number) => {
    const target = ax / ay;
    const cur = sw / sh;
    if (Math.abs(cur - target) < 0.01) {
      applyPct(0.2);
      return;
    }
    if (cur < target) {
      const needW = Math.ceil(sh * target) - sw;
      const l = Math.floor(needW / 2);
      setPad({ top: 0, bottom: 0, left: l, right: needW - l });
    } else {
      const needH = Math.ceil(sw / target) - sh;
      const t = Math.floor(needH / 2);
      setPad({ top: t, bottom: needH - t, left: 0, right: 0 });
    }
  };

  useEffect(() => {
    const c = previewRef.current;
    if (!c) return;
    const g = c.getContext('2d')!;
    const cw = c.width, ch = c.height;
    g.clearRect(0, 0, cw, ch);
    const scale = Math.min((cw - 24) / outW, (ch - 24) / outH);
    const rw = outW * scale, rh = outH * scale;
    const rx = (cw - rw) / 2, ry = (ch - rh) / 2;

    // Genişleyen bölge (dama tahtası + mor vurgu)
    g.save();
    g.beginPath(); g.rect(rx, ry, rw, rh); g.clip();
    const cs = 10;
    for (let y = 0; y < rh; y += cs) {
      for (let x = 0; x < rw; x += cs) {
        g.fillStyle = ((Math.floor(x / cs) + Math.floor(y / cs)) % 2 === 0) ? '#2b2838' : '#23212e';
        g.fillRect(rx + x, ry + y, cs, cs);
      }
    }
    g.fillStyle = 'rgba(139,124,255,0.14)';
    g.fillRect(rx, ry, rw, rh);
    g.restore();

    // Orijinal görsel konumu
    const ix = rx + pad.left * scale;
    const iy = ry + pad.top * scale;
    const iw = sw * scale;
    const ih = sh * scale;
    g.drawImage(sourceCanvas, ix, iy, iw, ih);

    // Çerçeveler
    g.strokeStyle = 'rgba(255,255,255,0.45)';
    g.lineWidth = 1;
    g.setLineDash([4, 3]);
    g.strokeRect(ix + 0.5, iy + 0.5, iw - 1, ih - 1);
    g.setLineDash([]);
    g.strokeStyle = '#8b7cff';
    g.lineWidth = 1.5;
    g.strokeRect(rx + 0.5, ry + 0.5, rw - 1, rh - 1);
  }, [sourceCanvas, sw, sh, pad, outW, outH]);

  return (
    <Modal title={`Katman genişlet — ${sourceLabel}`} onClose={onClose}>
      <div className="form">
        <div className="expand-preview">
          <canvas ref={previewRef} width={420} height={190} />
          <div className="expand-dims">
            <span>{sw}×{sh}</span>
            <span className="muted">→</span>
            <b>{outW}×{outH} px</b>
          </div>
        </div>

        <div className="preset-row">
          <button type="button" className="chip" onClick={() => applyPct(0.15)}>+%15</button>
          <button type="button" className="chip" onClick={() => applyPct(0.25)}>+%25</button>
          <button type="button" className="chip" onClick={() => applyPct(0.5)}>+%50</button>
          <button type="button" className="chip" onClick={() => applyAspect(16, 9)}>16:9</button>
          <button type="button" className="chip" onClick={() => applyAspect(9, 16)}>9:16</button>
          <button type="button" className="chip" onClick={() => applyAspect(1, 1)}>1:1</button>
          <button type="button" className="chip" onClick={() => applyAspect(4, 3)}>4:3</button>
          <button type="button" className="chip" onClick={() => applyAspect(4, 5)}>4:5</button>
          <button type="button" className="chip" onClick={() => setPad({ top: 0, right: 0, bottom: 0, left: 0 })}>Sıfırla</button>
        </div>

        <div className="grid4">
          <label>Üst (px)<input type="number" min={0} max={maxPad} value={pad.top} onChange={(e) => setSide('top', Number(e.target.value))} /></label>
          <label>Alt (px)<input type="number" min={0} max={maxPad} value={pad.bottom} onChange={(e) => setSide('bottom', Number(e.target.value))} /></label>
          <label>Sol (px)<input type="number" min={0} max={maxPad} value={pad.left} onChange={(e) => setSide('left', Number(e.target.value))} /></label>
          <label>Sağ (px)<input type="number" min={0} max={maxPad} value={pad.right} onChange={(e) => setSide('right', Number(e.target.value))} /></label>
        </div>

        <label>AI yönlendirmesi (isteğe bağlı)
          <input placeholder="Boş bırakılırsa sahne doğal biçimde devam ettirilir…" value={prompt} onChange={(e) => setPrompt(e.target.value)} />
        </label>

        <div className="check-col">
          <label className="check"><input type="checkbox" checked={expandDoc} onChange={(e) => setExpandDoc(e.target.checked)} /> Belge tuvalini de otomatik genişlet</label>
          <label className="check"><input type="checkbox" checked={keepOriginal} onChange={(e) => setKeepOriginal(e.target.checked)} /> Orijinal iç bölgeyi koru (kenarlarda yumuşak geçiş)</label>
        </div>

        <div className="actions">
          <button className="btn ghost" disabled={!hasPad || busy} onClick={() => onApply({ pad, mode: 'transparent', prompt, expandDoc, keepOriginal })}>
            Şeffaf genişlet
          </button>
          <span className="grow" />
          <button className="btn ghost" onClick={onClose}>Vazgeç</button>
          <button
            className="btn primary"
            disabled={!canAi || !hasPad || busy}
            title={!canAi ? 'Yapay zekâ genişletmesi için yerel GPU motorunu başlatın veya Gemini API anahtarı girin' : ''}
            onClick={() => onApply({ pad, mode: 'ai', prompt, expandDoc, keepOriginal })}
          >
            {busy ? <span className="spinner" /> : null}AI ile genişlet ({engineLabel})
          </button>
        </div>
      </div>
    </Modal>
  );
}

// ---------------- Tuval Boyutu ----------------
export function ResizeDocModal({
  w, h, onClose, onApply,
}: {
  w: number;
  h: number;
  onClose: () => void;
  onApply: (nw: number, nh: number, scaleLayers: boolean) => void;
}) {
  const [nw, setNw] = useState(w);
  const [nh, setNh] = useState(h);
  const [lock, setLock] = useState(true);
  const [scaleLayers, setScaleLayers] = useState(false);
  const ratio = w / Math.max(1, h);

  const changeW = (v: number) => {
    const val = Math.max(16, Math.min(16384, Math.round(v || 16)));
    setNw(val);
    if (lock) setNh(Math.max(16, Math.round(val / ratio)));
  };
  const changeH = (v: number) => {
    const val = Math.max(16, Math.min(16384, Math.round(v || 16)));
    setNh(val);
    if (lock) setNw(Math.max(16, Math.round(val * ratio)));
  };

  return (
    <Modal title="Tuval boyutu" onClose={onClose}>
      <div className="form">
        <div className="preset-row">
          <button type="button" className="chip" onClick={() => { setNw(1920); setNh(1080); }}>1920×1080 (16:9)</button>
          <button type="button" className="chip" onClick={() => { setNw(1080); setNh(1920); }}>1080×1920 (IG 9:16)</button>
          <button type="button" className="chip" onClick={() => { setNw(1080); setNh(1350); }}>1080×1350 (IG 4:5)</button>
          <button type="button" className="chip" onClick={() => { setNw(1080); setNh(1080); }}>1080×1080 (IG 1:1)</button>
          <button type="button" className="chip" onClick={() => { setNw(Math.round(w * 0.5)); setNh(Math.round(h * 0.5)); }}>%50</button>
          <button type="button" className="chip" onClick={() => { setNw(Math.round(w * 1.5)); setNh(Math.round(h * 1.5)); }}>%150</button>
        </div>
        <div className="grid2">
          <label>Genişlik (px)<input type="number" min={16} max={16384} value={nw} onChange={(e) => changeW(Number(e.target.value))} /></label>
          <label>Yükseklik (px)<input type="number" min={16} max={16384} value={nh} onChange={(e) => changeH(Number(e.target.value))} /></label>
        </div>
        <div className="check-col">
          <label className="check"><input type="checkbox" checked={lock} onChange={(e) => setLock(e.target.checked)} /> En-boy oranını koru</label>
          <label className="check"><input type="checkbox" checked={scaleLayers} onChange={(e) => setScaleLayers(e.target.checked)} /> Katmanları da yeni boyuta ölçekle</label>
        </div>
        <div className="actions">
          <span className="grow" />
          <button className="btn ghost" onClick={onClose}>Vazgeç</button>
          <button className="btn primary" onClick={() => { onApply(nw, nh, scaleLayers); onClose(); }}>Uygula</button>
        </div>
      </div>
    </Modal>
  );
}

// ---------------- Yerel GPU Model & LoRA Ayarları ----------------
export function LocalSettingsModal({
  status, value, onChange, onClose,
  savedPresets = [], onApplySavedPreset, onDeleteSavedPreset, onApplyCombo, onSaveCurrentPreset,
  savedLoraPresets = [], onSaveLoraPreset, onDeleteLoraPreset, embedded = false,
}: {
  /** Pencere yerine panel içinde: 'lora' → kombinasyonlar + LoRA stüdyosu, 'styles' → yalnızca stiller */
  embedded?: false | 'lora' | 'styles';
  status: LocalStatus | null;
  value: LocalGenSettings;
  onChange: (next: LocalGenSettings) => void;
  onClose: () => void;
  savedPresets?: SavedPreset[];
  onApplySavedPreset?: (p: SavedPreset, withPrompt: boolean) => void;
  onDeleteSavedPreset?: (id: string) => void;
  onApplyCombo?: (c: LoraComboPreset, withPrompt: boolean) => void;
  onSaveCurrentPreset?: (name: string, overrides?: { prompt?: string; loras?: LocalLora[]; fluxLoras?: LocalLora[]; genAspect?: string; tag?: string; desc?: string }) => Promise<void> | void;
  savedLoraPresets?: SavedLoraPreset[];
  onSaveLoraPreset?: (name: string) => Promise<void> | void;
  onDeleteLoraPreset?: (id: string) => void;
}) {
  const [styleQuery, setStyleQuery] = useState('');
  const [saveName, setSaveName] = useState('');
  const [saveTag, setSaveTag] = useState('');
  const [saveDesc, setSaveDesc] = useState('');
  const [savingPreset, setSavingPreset] = useState(false);
  const [loraProfName, setLoraProfName] = useState('');
  // Kartları başlığından katlayıp açma (tercih hatırlanır)
  const [fold, setFoldRaw] = useState<Record<string, boolean>>(() => {
    try { return JSON.parse(localStorage.getItem('photo_ai_lora_fold') || '{}'); } catch { return {}; }
  });
  const toggleFold = (k: string) => setFoldRaw((f) => {
    const n = { ...f, [k]: !f[k] };
    try { localStorage.setItem('photo_ai_lora_fold', JSON.stringify(n)); } catch {}
    return n;
  });
  const foldHead = (k: string) => ({
    className: 'fold-h3',
    onClick: () => toggleFold(k),
    title: fold[k] ? 'Kartı aç' : 'Kartı katla',
  });
  const specOpen = !embedded || fold.spec === false;
  const [savingLoraProf, setSavingLoraProf] = useState(false);

  const isFlux = isFluxModel(value.checkpoint);
  const curModelKey = getModelKey(value.checkpoint);
  const curModelLabel = getModelShortLabel(value.checkpoint);
  const checkpoints = status?.checkpoints || [];
  const allLoras = status?.loras || [];
  const allFluxLoras = status?.fluxLoras || [];
  const fluxLorasVal = value.fluxLoras || [];
  const profiles = status?.loraProfiles || {};
  const fluxProfiles = status?.fluxLoraProfiles || {};
  const negEmbeddings = (status?.embeddings || []).filter((e) => !e.toLowerCase().includes('positive'));
  const allStyles = status?.styles || [];
  const samModels = status?.samModels || ['vit_b'];
  const perfOpts = getModelPerfList(value.checkpoint, status?.performances);
  const curPerf = normalizePerfForModel(value.checkpoint, value.performance);

  const patch = (p: Partial<LocalGenSettings>) => onChange({ ...value, ...p });

  const impact = evaluateSettingsImpact(value, status);
  const stackRisk = isFlux
    ? computeStackDistortion(fluxLorasVal.filter((l) => l.enabled), fluxProfiles)
    : impact.stackRisk;
  const totalWeight = (isFlux ? fluxLorasVal : value.loras).filter((l) => l.enabled).reduce((acc, l) => acc + Math.abs(l.weight), 0);

  // FLUX klasöründeki tüm dosyaları aktif/pasif durumu ile tam listele (hepsinin altında/yanında açıklama görünsün!)
  const fluxEntryMap = new Map(fluxLorasVal.map((x) => [x.name, x]));
  const fullFluxRows = allFluxLoras.map((fname) => {
    const existing = fluxEntryMap.get(fname);
    const prof = fluxProfiles[fname];
    return existing || { enabled: false, name: fname, weight: prof?.optimalWeight ?? 0.55 };
  });
  const setFluxRow = (fname: string, upd: Partial<{ enabled: boolean; weight: number }>) => {
    const map = new Map(fluxLorasVal.map((x) => [x.name, { ...x }]));
    const prof = fluxProfiles[fname];
    const cur = map.get(fname) || { enabled: false, name: fname, weight: prof?.optimalWeight ?? 0.55 };
    map.set(fname, { ...cur, ...upd });
    patch({ fluxLoras: [...map.values()].filter((x) => allFluxLoras.includes(x.name)) });
  };

  const combos = getModelCombos(value.checkpoint);
  const matchingSaved = savedPresets.filter((p) => getModelKey(p.checkpoint) === curModelKey);
  const matchingLoraProfs = savedLoraPresets.filter((p) => (isFlux ? p.target === 'flux' : p.target !== 'flux'));

  const handleSavePresetClick = async () => {
    const nm = saveName.trim();
    if (!nm || !onSaveCurrentPreset || savingPreset) return;
    setSavingPreset(true);
    try {
      await onSaveCurrentPreset(nm, { tag: saveTag.trim(), desc: saveDesc.trim() });
      setSaveName('');
      setSaveTag('');
      setSaveDesc('');
    } finally {
      setSavingPreset(false);
    }
  };

  const handleSaveLoraProfClick = async () => {
    const nm = loraProfName.trim();
    if (!nm || !onSaveLoraPreset || savingLoraProf) return;
    setSavingLoraProf(true);
    try {
      await onSaveLoraPreset(nm);
      setLoraProfName('');
    } finally {
      setSavingLoraProf(false);
    }
  };

  const addLora = () => {
    const used = new Set(value.loras.map((x) => x.name));
    const next = allLoras.find((n) => !used.has(n)) || allLoras[0] || '';
    if (!next) return;
    const defW = profiles[next]?.optimalWeight ?? 0.5;
    patch({ loras: [...value.loras, { enabled: true, name: next, weight: defW }] });
  };

  const loadDefaults = () => {
    if (!status?.defaults) return;
    const saved = status.defaults.loras || status.defaults.savedFooocusLoras || [];
    patch({
      checkpoint: status.defaults.checkpoint || value.checkpoint,
      loras: saved.map((l) => ({ ...l })),
      negativePrompt: status.defaults.negativePrompt || value.negativePrompt,
      cfgScale: status.defaults.cfgScale,
      sharpness: status.defaults.sharpness,
      performance: status.defaults.performance || value.performance,
      styles: status.defaults.styles || value.styles,
    });
  };

  const toggleEmbedding = (embName: string) => {
    const token = `embedding:${embName}`;
    const cur = value.negativePrompt || '';
    if (cur.includes(token)) {
      const cleaned = cur
        .split(',')
        .map((s) => s.trim())
        .filter((s) => s && s !== token)
        .join(', ');
      patch({ negativePrompt: cleaned });
    } else {
      patch({ negativePrompt: cur.trim() ? `${token}, ${cur.trim()}` : token });
    }
  };

  const toggleStyle = (s: string) => {
    const has = value.styles.includes(s);
    patch({ styles: has ? value.styles.filter((x) => x !== s) : [...value.styles, s] });
  };

  const shownStyles = (styleQuery.trim()
    ? allStyles.filter((s) => s.toLowerCase().includes(styleQuery.toLowerCase()))
    : embedded === 'styles' ? allStyles : allStyles.slice(0, 36));

  return (
    <ModalOrPanel embedded={embedded} title="Yerel GPU — Model, LoRA Stüdyosu ve Performans Ayarları" onClose={onClose}>
      <div className={'form local-form' + (embedded === 'lora' ? ' lora-embedded' : embedded === 'styles' ? ' styles-embedded' : '')}>
        {embedded === 'styles' && isFlux && <p className="hint" style={{ margin: 0 }}>Stiller yalnızca SDXL modellerinde kullanılır; FLUX seçiliyken etkisizdir.</p>}
        {/* Aktif Yapılandırma Bilgi Çubuğu (Model, Adım, Çözünürlük, Aktif LoRA’lar ve Parametreler) */}
        {embedded && (
          <button type="button" className="spec-toggle" onClick={() => setFoldRaw((f) => { const n = { ...f, spec: f.spec === false ? true : false }; try { localStorage.setItem('photo_ai_lora_fold', JSON.stringify(n)); } catch {} return n; })} title={specOpen ? 'Ayrıntıları gizle' : 'Model, mod, boyut ve parametre ayrıntılarını göster'}>
            <span className="fold-chev">{specOpen ? '▾' : '▸'}</span>
            <b>{curModelLabel}</b>
            <span className="muted">· {(isFlux ? fluxLorasVal : value.loras).filter((l) => l.enabled).length} LoRA</span>
            <span className={'spec-risk risk-' + stackRisk.level}>%{stackRisk.pct}</span>
          </button>
        )}
        {specOpen && <div className="active-spec-bar">
          <span className="spec-pill main"><b>Model:</b> {curModelLabel}</span>
          <span className="spec-pill"><b>Mod:</b> {perfOpts.find((p) => p.id === curPerf)?.title || curPerf}</span>
          <span className="spec-pill"><b>Boyut:</b> {value.useCustomSize ? `${value.customWidth}×${value.customHeight}` : value.genAspect.replace('*', '×')}</span>
          <span className="spec-pill"><b>Aktif LoRA:</b> {(isFlux ? fluxLorasVal : value.loras).filter((l) => l.enabled).length} ({totalWeight.toFixed(2)})</span>
          {!isFlux && <span className="spec-pill"><b>CFG:</b> {value.cfgScale} · <b>Keskinlik:</b> {value.sharpness}</span>}
          <span className={'spec-pill risk-' + stackRisk.level}><b>Bozulma:</b> %{stackRisk.pct}</span>
        </div>}

        {/* Genel Performans ve Kalite Özeti */}
        <div className={'impact-summary ' + (impact.isOptimal ? 'ok' : stackRisk.level === 'danger' ? 'danger' : 'warn')}>
          <div className="impact-sum-head">
            <b>
              {impact.isOptimal
                ? `✓ Tüm ayarlar en iyi performans ve görsel kalitesinde (~${impact.estSecPerImg} sn/görsel)`
                : `⚠ ${impact.warnings.length} ayarda varsayılan dengeden sapma var (~${impact.estSecPerImg} sn/görsel)`}
            </b>
            {status?.defaults && !impact.isOptimal && (
              <button type="button" className="chip on" onClick={loadDefaults}>Tümünü En İyi Ayara Sıfırla</button>
            )}
          </div>
          {!impact.isOptimal && (
            <ul className="impact-sum-list">
              {impact.warnings.map((w, i) => <li key={i}>{w}</li>)}
            </ul>
          )}
        </div>

        <div className="grid2">
          <label>Ana Model (SDXL / FLUX)
            <select
              value={value.checkpoint}
              onChange={(e) => {
                const ckpt = e.target.value;
                patch({ checkpoint: ckpt, performance: getDefaultPerfForModel(ckpt) });
              }}
            >
              {status?.fluxDevInstalled && <option value={FLUX_DEV_CHECKPOINT_ID}>FLUX.1-dev (GGUF Q4_K_M · 20 adım · Yüksek Detay)</option>}
              {status?.fluxInstalled && <option value={FLUX_CHECKPOINT_ID}>FLUX.1-schnell (GGUF Q4 · 4 adım · Hızlı)</option>}
              {checkpoints.length === 0 && !isFlux && <option value={value.checkpoint}>{value.checkpoint || 'Motor başlatılıyor…'}</option>}
              {checkpoints.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
            <span className={'field-impact tone-' + (isFlux || value.checkpoint.includes('ragnarok') ? 'optimal' : 'mild')}>
              {isFluxDevModel(value.checkpoint)
                ? '✦ FLUX.1-dev Q4_K_M etkin — 20 adımda yüksek cilt/ışık ve en iyi FLUX LoRA uyumu (512 token). SDXL LoRA’ları kapalıdır.'
                : isFlux
                  ? '✦ FLUX.1-schnell etkin — 4 adımda hızlı üretim (~50 sn). SDXL LoRA’ları kapalıdır; yalnızca FLUX LoRA’ları görünür.'
                : isDmdModel(value.checkpoint)
                  ? '⚡ Damıtmalı DMD/Hızlı model — yalnızca 4 ve 8 adım modları gösterilir (Önerilen: 8 adım).'
                  : value.checkpoint.includes('ragnarok')
                    ? '✓ Juggernaut XL Ragnarok — 30 adımda çok dengeli ve hızlı.'
                    : 'Standart SDXL model — bu model için canlı testle seçilen en verimli adım otomatik atanır.'}
            </span>
          </label>
          <label>Desteklenen Adım / Performans Modu
            <select value={curPerf} onChange={(e) => patch({ performance: e.target.value })}>
              {perfOpts.map((p) => (
                <option key={p.id} value={p.id}>{p.title}</option>
              ))}
            </select>
            <span className={'field-impact tone-' + impact.perf.tone}>{impact.perf.text}</span>
          </label>
        </div>

        {/* Modele Özel Hazır LoRA Kombinasyonları & Kullanıcının Eklediği Kartlar (Her model için ayrı!) */}
        <div className={'card combo-studio-card' + (fold.combo ? ' folded' : '')}>
          <div className="lora-head">
            <h3 {...foldHead('combo')}>
              <span className="fold-chev">{fold.combo ? '▸' : '▾'}</span>
              {curModelLabel} — Hazır LoRA Kombinasyonları ({combos.length} Küratörlü Paket{matchingSaved.length ? ` + ${matchingSaved.length} Özel Kart` : ''})
            </h3>
          </div>
          {onSaveCurrentPreset && (
            <div className="preset-save-grid">
              <input
                placeholder="Kombinasyon başlığı…"
                value={saveName}
                onChange={(e) => setSaveName(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') handleSavePresetClick(); e.stopPropagation(); }}
              />
              <input
                placeholder="Etiket (ör. Cilt, Atmosfer, Işık…)"
                value={saveTag}
                onChange={(e) => setSaveTag(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') handleSavePresetClick(); e.stopPropagation(); }}
              />
              <input
                placeholder="Kısa açıklama (ör. Gözenekli doğal cilt, ince çiller…)"
                value={saveDesc}
                onChange={(e) => setSaveDesc(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') handleSavePresetClick(); e.stopPropagation(); }}
              />
              <button type="button" className="btn sm primary" disabled={!saveName.trim() || savingPreset} onClick={handleSavePresetClick}>
                ★ Kart Ekle
              </button>
            </div>
          )}

          <div className="combo-grid">
            {/* Kullanıcının eklediği özel kombinasyon kartları (LoRA'ları Uygula + İstemle Uygula + Sil) */}
            {matchingSaved.map((sp) => {
              const spLoras = (sp.target === 'flux' ? sp.fluxLoras : sp.loras).filter((l) => l.enabled);
              return (
                <div key={sp.id} className="combo-card user-saved">
                  <div className="combo-top">
                    <b>★ {sp.name}</b>
                    <div className="combo-top-r">
                      <span className="combo-tag user">{sp.tag?.trim() || curModelLabel}</span>
                      {onDeleteSavedPreset && (
                        <button type="button" className="icon-btn danger" title="Bu özel kartı sil" onClick={() => onDeleteSavedPreset(sp.id)}>
                          <ITrash size={12} />
                        </button>
                      )}
                    </div>
                  </div>
                  <p className="combo-desc">
                    {sp.desc?.trim()
                      || (sp.prompt ? sp.prompt.slice(0, 110) + (sp.prompt.length > 110 ? '…' : '') : `${getModelShortLabel(sp.checkpoint)} · ${sp.genAspect.replace('*', '×')}`)}
                  </p>
                  <div className="combo-loras">
                    {spLoras.length === 0 ? (
                      <span className="chip">LoRA Kapalı</span>
                    ) : (
                      spLoras.map((l) => (
                        <span key={l.name} className="chip">
                          {l.name.replace(/\.safetensors$/i, '').replace(/^FLUX_/, '')} ({l.weight.toFixed(2)})
                        </span>
                      ))
                    )}
                  </div>
                  <div className="combo-actions">
                    <button
                      type="button"
                      className="btn sm"
                      title="Yalnızca bu karttaki LoRA ağırlıklarını uygula (mevcut isteminiz korunur)"
                      onClick={() => onApplySavedPreset?.(sp, false)}
                    >
                      LoRA’ları Uygula
                    </button>
                    <button
                      type="button"
                      className="btn sm primary"
                      title="Bu karttaki LoRA’ları, boyutu ve kayıtlı istemi birlikte uygula"
                      onClick={() => onApplySavedPreset?.(sp, true)}
                    >
                      İstemle Uygula
                    </button>
                  </div>
                </div>
              );
            })}

            {/* Modele özel küratörlü paket kartları */}
            {combos.map((c) => {
              const availSet = new Set(isFlux ? allFluxLoras : allLoras);
              const missing = c.loras.filter((l) => !availSet.has(l.name));
              return (
                <div key={c.id} className="combo-card">
                  <div className="combo-top">
                    <b>{c.name}</b>
                    <span className="combo-tag">{c.tag}</span>
                  </div>
                  <p className="combo-desc">{c.desc}</p>
                  <div className="combo-loras">
                    {c.loras.length === 0 ? (
                      <span className="chip">LoRA Kapalı</span>
                    ) : (
                      c.loras.map((l) => (
                        <span key={l.name} className="chip">
                          {l.name.replace(/\.safetensors$/i, '').replace(/^FLUX_/, '')} ({l.weight.toFixed(2)})
                        </span>
                      ))
                    )}
                  </div>
                  <div className="combo-actions">
                    <button
                      type="button"
                      className="btn sm"
                      disabled={missing.length > 0}
                      title="Yalnızca bu LoRA kombinasyonunu ve ağırlıklarını uygula (mevcut isteminiz korunur)"
                      onClick={() => onApplyCombo ? onApplyCombo(c, false) : patch(isFlux ? { fluxLoras: c.loras.map((x) => ({ ...x })) } : { loras: c.loras.map((x) => ({ ...x })) })}
                    >
                      LoRA’ları Uygula
                    </button>
                    <button
                      type="button"
                      className="btn sm primary"
                      disabled={missing.length > 0}
                      title="Bu LoRA kombinasyonunu + ideal ölçüyü + örnek istemi birlikte uygula"
                      onClick={() => {
                        if (onApplyCombo) onApplyCombo(c, true);
                        else patch(isFlux ? { fluxLoras: c.loras.map((x) => ({ ...x })), genAspect: c.aspect } : { loras: c.loras.map((x) => ({ ...x })), genAspect: c.aspect });
                        onClose();
                      }}
                    >
                      İstemle Uygula
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Saf LoRA Profil Kayıt Şeridi */}
          {onSaveLoraPreset && (
            <div className="lora-prof-bar">
              <span className="mini-lbl">Kayıtlı LoRA Ağırlık Profilleri ({matchingLoraProfs.length})</span>
              <div className="lora-prof-row">
                <input
                  placeholder="Yalnızca LoRA ağırlık profili adı…"
                  value={loraProfName}
                  onChange={(e) => setLoraProfName(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') handleSaveLoraProfClick(); e.stopPropagation(); }}
                />
                <button type="button" className="btn sm" disabled={!loraProfName.trim() || savingLoraProf} onClick={handleSaveLoraProfClick}>
                  Profili Kaydet
                </button>
              </div>
              {matchingLoraProfs.length > 0 && (
                <div className="style-chips">
                  {matchingLoraProfs.map((lp) => (
                    <span key={lp.id} className="lora-prof-chip">
                      <button
                        type="button"
                        className="chip"
                        onClick={() => patch(lp.target === 'flux' ? { fluxLoras: lp.loras.map((x) => ({ ...x })) } : { loras: lp.loras.map((x) => ({ ...x })) })}
                      >
                        {lp.name} ({lp.loras.filter((x) => x.enabled).length})
                      </button>
                      {onDeleteLoraPreset && (
                        <button type="button" className="icon-btn danger" title="Profili sil" onClick={() => onDeleteLoraPreset(lp.id)}>
                          <IClose size={10} />
                        </button>
                      )}
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {/* FLUX seçiliyken yalnızca FLUX LoRA'ları göster, SDXL LoRA/Gömme/Stilleri gizle */}
        {isFlux ? (
          <div className={'card lora-studio-card' + (fold.lora ? ' folded' : '')}>
            <div className="lora-head">
              <h3 {...foldHead('lora')}><span className="fold-chev">{fold.lora ? '▸' : '▾'}</span>FLUX.1 LoRA Stüdyosu ({fullFluxRows.filter((l) => l.enabled).length} aktif / {allFluxLoras.length} kurulu)</h3>
              <div className="lora-head-btns">
                <button type="button" className="chip" onClick={() => api.openFluxLoras().catch(() => {})}>
                  <IFolder size={11} /> FLUX LoRA Klasörünü Aç
                </button>
                <button
                  type="button"
                  className="chip on"
                  onClick={() => patch({ fluxLoras: FLUX_LORA_COMBOS[0].loras.map((x) => ({ ...x })) })}
                  title="En dengeli FLUX Cilt & Keskinlik ikilisini aç"
                >
                  En Dengeli FLUX Ayarı
                </button>
                <button type="button" className="chip" onClick={() => patch({ fluxLoras: [] })}>Tümünü Kapat</button>
              </div>
            </div>

            {/* FLUX Canlı Toplam Bozulma Riski Ölçeri */}
            <div className={'distort-meter risk-' + stackRisk.level}>
              <div className="distort-head">
                <span>FLUX Tahmini Görsel Bozulma Oranı: <b>%{stackRisk.pct}</b> · {stackRisk.label}</span>
                <span className="muted">Toplam ağırlık: {totalWeight.toFixed(2)} (önerilen ≤ 1.65)</span>
              </div>
              <div className="distort-track">
                <span className="distort-fill" style={{ width: Math.max(3, stackRisk.pct) + '%' }} />
              </div>
            </div>

            <div className="notice" style={{ marginBottom: 8 }}>
              SDXL LoRA’ları, olumsuz gömmeler ve Fooocus stilleri FLUX ile uyumsuz olduğu için otomatik devre dışıdır.
              Aşağıda <b>models\flux\loras</b> klasöründeki tüm dosyaların mimari uyumluluğu, ne işe yaradığı, tetikleyici kelimesi ve önerilen ağırlığı listelenir.
            </div>

            {fullFluxRows.length === 0 ? (
              <div className="muted small">Kurulu FLUX LoRA yok — FLUX.1-schnell temel motoru tek başına yüksek kaliteyle çalışır.</div>
            ) : (
              <div className="lora-card-list tall">
                {fullFluxRows.map((l) => {
                  const prof = fluxProfiles[l.name];
                  const compat = prof?.compatible !== false;
                  const est = computeLoraDistortion(l.weight, prof);
                  return (
                    <div key={l.name} className={'lora-item-card' + (!compat ? ' incompat' : l.enabled ? '' : ' off')}>
                      <div className="lora-item-top">
                        <input
                          type="checkbox"
                          disabled={!compat}
                          checked={compat && l.enabled}
                          onChange={(e) => setFluxRow(l.name, { enabled: e.target.checked })}
                        />
                        <div className="lora-item-title">
                          <div className="lora-title-line">
                            <b>{prof?.title || l.name.replace(/\.safetensors$/i, '')}</b>
                            <span className={'arch-tag ' + (compat ? 'ok' : 'bad')}>
                              {prof?.arch || 'FLUX.1'}{prof?.rank ? ` · R${prof.rank}` : ''}
                            </span>
                            {prof?.triggerWords && (
                              <span className="trigger-tag" title="İsteme eklenirse etkisi güçlenir">Tetikleyici: {prof.triggerWords}</span>
                            )}
                          </div>
                          {prof?.role && <span className="lora-role">{prof.role}</span>}
                          <span className="lora-fname">{l.name}</span>
                        </div>
                        <span className={'risk-pill risk-' + (!compat ? 'danger' : l.enabled ? est.level : 'optimal')}>
                          {!compat ? 'Uyumsuz (Devre Dışı)' : l.enabled ? `Bozulma %${est.pct} · ${est.label}` : 'Kapalı'}
                        </span>
                      </div>
                      {compat && (
                        <div className="lora-item-ctrl">
                          <input
                            type="range"
                            min={0}
                            max={1.4}
                            step={0.05}
                            value={l.weight}
                            onChange={(e) => setFluxRow(l.name, { weight: Number(e.target.value), enabled: true })}
                          />
                          <span className="lora-w">{l.weight.toFixed(2)}</span>
                          {prof && (
                            <button
                              type="button"
                              className="chip"
                              title={`Önerilen ağırlığa (${prof.optimalWeight.toFixed(2)}) getir`}
                              onClick={() => setFluxRow(l.name, { weight: prof.optimalWeight })}
                            >
                              Önerilen ({prof.optimalWeight.toFixed(2)})
                            </button>
                          )}
                        </div>
                      )}
                      {prof?.civitaiNote && (
                        <div className="lora-note">{prof.civitaiNote}</div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        ) : (
        <>
        {/* LoRA Stüdyosu + Canlı Bozulma Riski Göstergesi */}
        <div className={'card lora-studio-card' + (fold.lora ? ' folded' : '')}>
          <div className="lora-head">
            <h3 {...foldHead('lora')}><span className="fold-chev">{fold.lora ? '▸' : '▾'}</span>LoRA Stüdyosu ({value.loras.filter((l) => l.enabled).length} aktif / {allLoras.length} kurulu)</h3>
            <div className="lora-head-btns">
              {status?.defaults && (
                <button type="button" className="chip on" onClick={loadDefaults} title="Civitai ve RTX 3060 Ti testleriyle belirlenen en iyi ayarlara dön">
                  En İyi Ayara Sıfırla (Önerilen)
                </button>
              )}
              {value.loras.length > 0 && (
                <button type="button" className="chip" onClick={() => patch({ loras: value.loras.map((l) => ({ ...l, enabled: false })) })}>Tümünü Kapat</button>
              )}
              <button type="button" className="btn sm" disabled={!allLoras.length} onClick={addLora}><IPlus size={13} /> LoRA ekle</button>
            </div>
          </div>

          {/* Canlı Toplam Bozulma Riski Ölçeri */}
          <div className={'distort-meter risk-' + stackRisk.level}>
            <div className="distort-head">
              <span>Tahmini Görsel Bozulma Oranı: <b>%{stackRisk.pct}</b> · {stackRisk.label}</span>
              <span className="muted">Toplam ağırlık: {totalWeight.toFixed(2)} (önerilen ≤ 2.50)</span>
            </div>
            <div className="distort-track">
              <span className="distort-fill" style={{ width: Math.max(3, stackRisk.pct) + '%' }} />
            </div>
          </div>

          {value.loras.length === 0 ? (
            <div className="muted small">Etkin LoRA yok. “En İyi Ayara Sıfırla (Önerilen)” ile kalibre edilmiş paketi yükleyebilirsiniz.</div>
          ) : (
            <div className="lora-card-list">
              {value.loras.map((l, idx) => {
                const prof = profiles[l.name];
                const est = computeLoraDistortion(l.weight, prof);
                return (
                  <div key={idx} className={'lora-item-card' + (l.enabled ? '' : ' off')}>
                    <div className="lora-item-top">
                      <input type="checkbox" checked={l.enabled} onChange={(e) => {
                        const arr = value.loras.map((x, i) => (i === idx ? { ...x, enabled: e.target.checked } : x));
                        patch({ loras: arr });
                      }} />
                      <div className="lora-item-title">
                        <b>{prof?.title || l.name.replace(/\.safetensors$/i, '')}</b>
                        {prof?.role && <span className="lora-role">{prof.role}</span>}
                      </div>
                      <span className={'risk-pill risk-' + (l.enabled ? est.level : 'optimal')}>
                        {l.enabled ? `Bozulma %${est.pct} · ${est.label}` : 'Kapalı'}
                      </span>
                      <button type="button" className="icon-btn danger" title="Kaldır" onClick={() => patch({ loras: value.loras.filter((_, i) => i !== idx) })}><ITrash size={13} /></button>
                    </div>
                    <div className="lora-item-ctrl">
                      <select value={l.name} onChange={(e) => {
                        const nextName = e.target.value;
                        const optW = profiles[nextName]?.optimalWeight ?? l.weight;
                        const arr = value.loras.map((x, i) => (i === idx ? { ...x, name: nextName, weight: optW } : x));
                        patch({ loras: arr });
                      }}>
                        {allLoras.map((n) => <option key={n} value={n}>{n}</option>)}
                      </select>
                      <input type="range" min={-1} max={2} step={0.05} value={l.weight} onChange={(e) => {
                        const arr = value.loras.map((x, i) => (i === idx ? { ...x, weight: Number(e.target.value) } : x));
                        patch({ loras: arr });
                      }} />
                      <span className="lora-w">{l.weight.toFixed(2)}</span>
                      {prof && (
                        <button
                          type="button"
                          className="chip"
                          title={`Önerilen ağırlığa (${prof.optimalWeight.toFixed(2)}) getir`}
                          onClick={() => {
                            const arr = value.loras.map((x, i) => (i === idx ? { ...x, weight: prof.optimalWeight } : x));
                            patch({ loras: arr });
                          }}
                        >
                          Önerilen ({prof.optimalWeight.toFixed(2)})
                        </button>
                      )}
                    </div>
                    {prof?.civitaiNote && (
                      <div className="lora-note">{prof.civitaiNote}</div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Negatif Gömmeler (Embeddings) + Olumsuz İstem */}
        <div className="card emb-card">
          <div className="lora-head">
            <h3>Negatif Gömmeler (Embeddings) ve Olumsuz İstem</h3>
            <span className="muted small">Önerilen 3’lü açık; diğerleri alternatif (hepsini açmak modeli daraltır)</span>
          </div>
          {negEmbeddings.length > 0 && (
            <div className="style-chips" style={{ marginBottom: 8 }}>
              {negEmbeddings.map((em) => {
                const on = (value.negativePrompt || '').includes(`embedding:${em}`);
                return (
                  <button key={em} type="button" className={'chip' + (on ? ' on' : '')} onClick={() => toggleEmbedding(em)}>
                    {on ? '✓ ' : '+ '}{em}
                  </button>
                );
              })}
            </div>
          )}
          <textarea rows={2} value={value.negativePrompt} onChange={(e) => patch({ negativePrompt: e.target.value })} placeholder="Görselde istemediğiniz öğeler…" />
          <span className={'field-impact tone-' + (impact.embeddings?.tone || 'optimal')} style={{ marginTop: 6 }}>{impact.embeddings?.text || ''}</span>
        </div>
        </>
        )}

        {/* İç Boyama & Büyütme & Örnekleme */}
        <div className="grid3">
          <label>Maskeli Alan (İç Boyama) Modu
            <select value={value.inpaintMode} onChange={(e) => patch({ inpaintMode: e.target.value as LocalGenSettings['inpaintMode'] })}>
              <option value="default">Varsayılan (Dengeli)</option>
              <option value="modify">İçerik Değiştir / Nesne Ekle</option>
              <option value="detail">Detay İyileştir (Yüz, el, göz)</option>
            </select>
          </label>
          <label>Değişim Gücü ({Math.round(value.inpaintStrength * 100)}%)
            <input type="range" min={0.15} max={1} step={0.05} value={value.inpaintStrength} onChange={(e) => patch({ inpaintStrength: Number(e.target.value) })} />
          </label>
          <label>Maske Kenarı ({value.erodeDilate > 0 ? '+' : ''}{value.erodeDilate} px)
            <input type="range" min={-32} max={32} step={2} value={value.erodeDilate} onChange={(e) => patch({ erodeDilate: Number(e.target.value) })} />
          </label>
        </div>

        <div className="grid4">
          <label>CFG Ölçeği (Önerilen: 4.5)
            <input type="number" min={1} max={15} step={0.5} value={value.cfgScale} onChange={(e) => patch({ cfgScale: Number(e.target.value) })} />
            <span className={'field-impact tone-' + impact.cfg.tone}>{impact.cfg.text}</span>
          </label>
          <label>Keskinlik (Önerilen: 2.0)
            <input type="number" min={0} max={10} step={0.5} value={value.sharpness} onChange={(e) => patch({ sharpness: Number(e.target.value) })} />
            <span className={'field-impact tone-' + impact.sharp.tone}>{impact.sharp.text}</span>
          </label>
          <label>Görsel Sayısı (1–100)
            <input
              type="number"
              min={1}
              max={100}
              value={value.imageNumber}
              onChange={(e) => patch({ imageNumber: Math.max(1, Math.min(100, Math.round(Number(e.target.value) || 1))) })}
            />
            <span className="field-impact tone-mild">Toplam ~{Math.round(impact.estSecPerImg * value.imageNumber)} sn</span>
          </label>
          <label>Tohum (-1 rastgele)
            <input type="number" value={value.seed} onChange={(e) => patch({ seed: Number(e.target.value) })} />
            <span className="field-impact tone-optimal">{value.seed < 0 ? '✓ Her görsel farklı üretilir.' : 'Sabit tohum aktif.'}</span>
          </label>
        </div>

        <label className="check">
          <input
            type="checkbox"
            checked={value.askBeforeGen !== false}
            onChange={(e) => patch({ askBeforeGen: e.target.checked })}
          />
          Üretmeden önce hız / kalite profilini (Hızlı · En İyi Denge · En Kusursuz) sor
        </label>

        <div className="grid2">
          <label>Kalite Artırma (Büyütme) Modu
            <select value={value.upscaleMode} onChange={(e) => patch({ upscaleMode: e.target.value as LocalGenSettings['upscaleMode'] })}>
              <option value="Upscale (Fast 2x)">Hızlı 2x (Sinir ağı — saniyeler içinde)</option>
              <option value="Upscale (1.5x)">1.5x Detaylı (Difüzyon destekli)</option>
              <option value="Upscale (2x)">2x Detaylı (Difüzyon destekli)</option>
            </select>
          </label>
          <label>Otomatik Nesne Maskeleme Modeli (SAM)
            <select value={value.samModel} onChange={(e) => patch({ samModel: e.target.value })}>
              {samModels.map((m) => <option key={m} value={m}>{m === 'vit_h' ? 'vit_h (En hassas)' : m === 'vit_l' ? 'vit_l (Dengeli)' : 'vit_b (En hızlı)'}</option>)}
            </select>
          </label>
        </div>

        {/* Stiller (Yalnızca SDXL) */}
        {!isFlux && allStyles.length > 0 && (
          <div className="card styles-card">
            <div className="lora-head">
              <h3>Stiller ({value.styles.length} seçili)</h3>
              <input className="style-search" placeholder="Stil ara…" value={styleQuery} onChange={(e) => setStyleQuery(e.target.value)} />
            </div>
            <span className={'field-impact tone-' + impact.styles.tone} style={{ marginBottom: 6, display: 'block' }}>{impact.styles.text}</span>
            <div className="style-tiles">
              {[...value.styles, ...shownStyles.filter((s) => !value.styles.includes(s))].map((s) => {
                const on = value.styles.includes(s);
                return (
                  <button key={s} type="button" className={'style-tile' + (on ? ' on' : '')} onClick={() => toggleStyle(s)} title={on ? `${s} — seçimi kaldır` : `${s} — seç`}>
                    <span className="style-thumb">
                      <img
                        src={`/api/style-preview?name=${encodeURIComponent(s)}`}
                        alt=""
                        loading="lazy"
                        onError={(e) => { (e.currentTarget as HTMLImageElement).style.visibility = 'hidden'; }}
                      />
                      {on && <span className="style-check">✓</span>}
                    </span>
                    <span className="style-name">{s}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        <div className="actions">
          <span className="muted small">Cihaz: {status?.gpu || 'Yerel GPU'}</span>
          <span className="grow" />
          <button className="btn primary" onClick={onClose}>Tamam</button>
        </div>
      </div>
    </ModalOrPanel>
  );
}

// ---------------- Tam Kapatma Onayı ----------------
export function ShutdownModal({
  onClose, onWindowOnly, onShutdownAll,
}: {
  onClose: () => void;
  onWindowOnly: () => void;
  onShutdownAll: () => void;
}) {
  return (
    <Modal title="Photo AI’ı Kapat" onClose={onClose}>
      <div className="form">
        <div className="shutdown-msg">
          Arka planda çalışan <b>yerel Fooocus ekran kartı motoru</b> ve portları dinleyen tüm sunucular da tamamen kapatılsın mı?
        </div>
        <small className="muted">
          “Evet, hepsini kapat” seçerseniz ekran kartı belleği (VRAM) ve arka plan servisleri tamamen durdurulur; ayrıca kapatma dosyası çalıştırmanız gerekmez.
        </small>
        <div className="actions">
          <button className="btn ghost" onClick={onClose}>Vazgeç</button>
          <span className="grow" />
          <button className="btn" onClick={onWindowOnly}>Arka planda kalsın</button>
          <button className="btn danger-solid" onClick={onShutdownAll}>Evet, hepsini kapat</button>
        </div>
      </div>
    </Modal>
  );
}

// ---------------- Seçili Objeyi Yeniden Üret (Kıyafet / Karakter Değiştirme) ----------------
export interface RegenObjectOptions {
  prompt: string;
  regenMode: 'clothes' | 'replace';
  useMask: boolean;
  extractCutout: boolean;
  /** Bu üretim için model (boşsa paneldeki model) */
  checkpoint: string;
  /** Elle seçilen adım sayısı; 0 = otomatik */
  steps: number;
  /** Bu üretimde açık kalacak LoRA dosya adları */
  loraNames: string[];
}

/** "Yeniden üret" otomatik adım sayısı (motorların inpaint varsayılanlarıyla aynı) */
function regenAutoSteps(ckpt: string, perf: string): number {
  if (isFluxDevModel(ckpt)) return perf === 'Lightning' ? 15 : perf === 'Quality' ? 30 : perf === 'Extreme Speed' ? 12 : 20;
  if (isFluxModel(ckpt)) return 8;
  if (isDmdModel(ckpt)) return perf === 'Lightning' ? 4 : 8;
  return perf === 'Quality' ? 60 : perf === 'Speed' ? 30 : 16;
}
function regenStepChoices(ckpt: string): number[] {
  if (isFluxDevModel(ckpt)) return [12, 16, 20, 28];
  if (isFluxModel(ckpt)) return [4, 6, 8, 12];
  if (isDmdModel(ckpt)) return [4, 6, 8, 10];
  return [12, 16, 20, 30];
}

export function RegenObjectModal({
  layerName, hasMask, busy, onClose, onApply, settings, status,
}: {
  layerName: string;
  hasMask: boolean;
  busy: boolean;
  settings: LocalGenSettings;
  status: LocalStatus | null;
  onClose: () => void;
  onApply: (opts: RegenObjectOptions) => void;
}) {
  const [prompt, setPrompt] = useState('');
  const [regenMode, setRegenMode] = useState<'clothes' | 'replace'>('clothes');
  const [useMask, setUseMask] = useState(hasMask);
  const [extractCutout, setExtractCutout] = useState(true);
  const [ckpt, setCkpt] = useState(settings.checkpoint);
  // Son seçilen adım bu pencere için hatırlanır (model değişince o modelin otomatiğine döner)
  const [steps, setSteps] = useState<number>(() => {
    try {
      const v = JSON.parse(localStorage.getItem('photo_ai_regen_steps') || 'null');
      return v && v.ckpt === settings.checkpoint ? Number(v.steps) || 0 : 0;
    } catch { return 0; }
  });
  const perf = ckpt === settings.checkpoint ? normalizePerfForModel(ckpt, settings.performance) : getDefaultPerfForModel(ckpt);
  const autoSteps = regenAutoSteps(ckpt, perf);
  const sdxlList = status?.checkpoints?.length ? status.checkpoints : (isFluxModel(settings.checkpoint) ? [] : [settings.checkpoint]);
  const ckptOptions = [
    ...(status?.fluxDevInstalled ? [{ value: FLUX_DEV_CHECKPOINT_ID, label: 'FLUX.1-dev', badge: 'FLUX Dev' }] : []),
    ...(status?.fluxInstalled ? [{ value: FLUX_CHECKPOINT_ID, label: 'FLUX.1-schnell', badge: 'FLUX' }] : []),
    ...sdxlList.map((c) => ({ value: c, label: c.replace(/\.safetensors$/i, ''), badge: isDmdModel(c) ? 'DMD' : 'SDXL' })),
  ];
  if (!ckptOptions.some((o) => o.value === ckpt)) ckptOptions.unshift({ value: ckpt, label: getModelShortLabel(ckpt), badge: 'Seçili' });
  // LoRA'lar: paneldeki açık olanlar listelenir. FLUX'ta karakter LoRA'ları küçük bir nesne maskesine
  // yeni bir kişi çizdirebildiği için varsayılan kapalı; SDXL'de paneldeki gibi açık.
  const ckptFlux = isFluxModel(ckpt);
  const loraPool = ((ckptFlux ? settings.fluxLoras : settings.loras) || []).filter((l) => l.enabled);
  const [loraOn, setLoraOn] = useState<Record<string, boolean>>({});
  const loraIsOn = (n: string) => loraOn[n] ?? !ckptFlux;
  const apply = () => {
    try { localStorage.setItem('photo_ai_regen_steps', JSON.stringify({ ckpt, steps })); } catch {}
    onApply({ prompt: prompt.trim(), regenMode, useMask, extractCutout, checkpoint: ckpt, steps, loraNames: loraPool.filter((l) => loraIsOn(l.name)).map((l) => l.name) });
  };

  return (
    <Modal title={`Seçili objeyi yeniden üret — ${layerName}`} onClose={onClose}>
      <div className="form">
        <div className="seg">
          <button type="button" className={regenMode === 'clothes' ? 'on' : ''} onClick={() => setRegenMode('clothes')}>
            Kıyafet / Detay Değiştir
          </button>
          <button type="button" className={regenMode === 'replace' ? 'on' : ''} onClick={() => setRegenMode('replace')}>
            Karakteri / Objeyi Değiştir
          </button>
        </div>
        <p className="hint">
          {regenMode === 'clothes'
            ? 'Duruş, beden ve kıvrımlar korunur; yalnızca seçili alanın yüzeyi değişir (renk, kumaş, gözlük, aksesuar). Maske sıkı tutulur.'
            : 'Seçili alan tamamen yeniden çizilir; yerine bambaşka bir karakter veya obje gelir. Kenarlar sahneye kaynaşsın diye maske biraz genişletilir.'}
          {' '}Maskenin dışı hiç değişmez, görsel boyutu aynı kalır.
        </p>
        <div className="regen-engine">
          <PrettySelect
            prefix="Model"
            title="Bu yeniden üretimde kullanılacak model (paneldeki seçim değişmez)"
            value={ckpt}
            options={ckptOptions}
            onChange={(v) => { setCkpt(v); setSteps(0); }}
          />
          <div className="regen-steps" role="group" aria-label="Adım sayısı">
            <span className="mini-lbl">Adım</span>
            <button type="button" className={steps === 0 ? 'on' : ''} onClick={() => setSteps(0)} title="Modelin ve kalite modunun varsayılanı">
              Oto <small>{autoSteps}</small>
            </button>
            {regenStepChoices(ckpt).filter((n) => n !== autoSteps).map((n) => (
              <button type="button" key={n} className={steps === n ? 'on' : ''} onClick={() => setSteps(n)}>{n}</button>
            ))}
          </div>
          {loraPool.length > 0 && (
            <div className="regen-loras">
              <span className="mini-lbl">LoRA</span>
              {loraPool.map((l) => (
                <button type="button" key={l.name} className={loraIsOn(l.name) ? 'on' : ''} title={`${l.name} · ağırlık ${l.weight}`}
                  onClick={() => setLoraOn((m) => ({ ...m, [l.name]: !loraIsOn(l.name) }))}>
                  {l.name.replace(/\.safetensors$/i, '')}
                </button>
              ))}
            </div>
          )}
          <small className="muted">Az adım daha hızlı, çok adım daha detaylı.{ckptFlux && loraPool.length ? ' FLUX\'ta karakter LoRA\'ları nesnenin yerine yeni bir kişi çizdirebilir; gerekmedikçe kapalı tutun.' : ''} Seçimler yalnızca bu üretim için.</small>
        </div>
        <label>Bu seçili obje yerine ne üretilsin?
          <textarea
            rows={3}
            autoFocus
            placeholder={regenMode === 'clothes'
              ? 'Örn. “beyaz şık takım elbise ve güneş gözlüğü”, “kırmızı deri ceket”…'
              : 'Örn. “gümüş zırhlı kadın şövalye”, “siyah smokinli erkek”…'}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
          />
        </label>
        <div className="check-col">
          {hasMask && (
            <label className="check">
              <input type="checkbox" checked={useMask} onChange={(e) => setUseMask(e.target.checked)} />
              Yalnızca elle boyadığım maske alanına uygula
            </label>
          )}
          <label className="check">
            <input type="checkbox" checked={extractCutout} onChange={(e) => setExtractCutout(e.target.checked)} />
            Sonucu ayrı saydam yama katmanı olarak ekle (orijinal katman korunur)
          </label>
        </div>
        <div className="actions">
          <button className="btn ghost" onClick={onClose}>Vazgeç</button>
          <span className="grow" />
          <button
            className="btn primary"
            disabled={!prompt.trim() || busy}
            onClick={apply}
          >
            {busy ? <span className="spinner" /> : null}Seçili objeyi yeniden üret
          </button>
        </div>
      </div>
    </Modal>
  );
}

// ---------------- Üretim Öncesi Hız / Kalite Profili Seçimi ----------------
export function PreGenModal({
  settings, status, width, height, layered = false, onClose, onOpenLora, onConfirm,
}: {
  settings: LocalGenSettings;
  layered?: boolean;
  status: LocalStatus | null;
  width: number;
  height: number;
  onClose: () => void;
  onOpenLora: () => void;
  onConfirm: (performance: string, dontAskAgain: boolean) => void;
}) {
  const perfOpts = getModelPerfList(settings.checkpoint, status?.performances);
  const [picked, setPicked] = useState(normalizePerfForModel(settings.checkpoint, settings.performance));
  const [dontAsk, setDontAsk] = useState(false);

  const isFlux = isFluxModel(settings.checkpoint);
  const count = Math.max(1, settings.imageNumber || 1);
  const stackRisk = isFlux
    ? computeStackDistortion((settings.fluxLoras || []).filter((l) => l.enabled), status?.fluxLoraProfiles)
    : computeStackDistortion(settings.loras, status?.loraProfiles);
  const meta = perfOpts.find((x) => x.id === picked) || perfOpts[perfOpts.length - 1];
  const layerSecFor = (perfId: string) => (layered ? estimateLayerSec(settings.checkpoint, perfId) : 0);
  const totalSec = (meta.secPerImg + layerSecFor(meta.id)) * count;
  const fmtDur = fmtDuration;

  return (
    <Modal title="Üretim Öncesi — Hız ve Kalite Profili Seçin" onClose={onClose} wide>
      <div className="form">
        <div className="pregen-summary">
          <span className="spec-pill main"><b>Model:</b> {getModelShortLabel(settings.checkpoint)}</span>
          <span><b>{count} görsel</b> · {width}×{height} px</span>
          <span>Tahmini toplam süre: <b>{fmtDur(totalSec)}</b></span>
          {layered && (
            <span className="spec-pill" title="Özneyi ayırma, öznenin arkasını temizleme ve gölge katmanı (görsel başına)">
              Katmanlı üretim: +{fmtDur(layerSecFor(meta.id)).replace('~', '')} / görsel
            </span>
          )}
          <button
            type="button"
            className={'risk-pill clickable risk-' + stackRisk.level}
            onClick={onOpenLora}
            title="LoRA ağırlıklarını ve ayarlarını son kez kontrol edip düzenleyin"
          >
            {isFlux
              ? `FLUX LoRA (${(settings.fluxLoras || []).filter((l) => l.enabled).length}) · İncele / Düzenle ↗`
              : `LoRA Bozulma Riski: %${stackRisk.pct} · İncele / Düzenle ↗`}
          </button>
        </div>

        <div className="pregen-grid">
          {perfOpts.map((m) => {
            const on = picked === m.id;
            return (
              <button
                key={m.id}
                type="button"
                className={'pregen-card' + (on ? ' on' : '') + (m.recommended ? ' rec' : '')}
                onClick={() => setPicked(m.id)}
              >
                <div className="pregen-card-head">
                  <b>{m.title}</b>
                  {m.recommended && <span className="rec-badge">Önerilen</span>}
                </div>
                <div className="pregen-card-sub">{m.short} · Toplam {fmtDur((m.secPerImg + layerSecFor(m.id)) * count)}</div>
                <p>{m.qualityNote}</p>
              </button>
            );
          })}
        </div>

        <label className="check">
          <input type="checkbox" checked={dontAsk} onChange={(e) => setDontAsk(e.target.checked)} />
          Bir dahaki sefere sormadan bu profili kullan (Ayarlar’dan tekrar açabilirsiniz)
        </label>

        <div className="actions">
          <button className="btn ghost" onClick={onClose}>Vazgeç</button>
          <span className="grow" />
          <button className="btn primary" autoFocus onClick={() => onConfirm(picked, dontAsk)}>
            Üretimi Başlat ({count} görsel · {fmtDur(totalSec)})
          </button>
        </div>
      </div>
    </Modal>
  );
}

// ---------------- Görselden İstem & Tahmini Üretim Metadata Stüdyosu ----------------
export interface ApplyDescribedPayload {
  positivePrompt: string;
  negativePrompt: string;
  applyFullSettings: boolean;
  startGenerate: boolean;
  useFluxTarget: boolean;
  model?: string;
  performance?: string;
  cfgScale?: number;
  sharpness?: number;
  aspect?: string;
  loras?: LocalLora[];
  fluxLoras?: LocalLora[];
  /** Kaynağın küçültülmüş hâli (base64): üretimde kaba kompozisyon kılavuzu olur */
  compositionImage?: string;
}

const visionGb = (n: number) => (n / 1e9).toLocaleString('tr-TR', { maximumFractionDigits: 1 }) + ' GB';

/** Kompozisyon kılavuzu için küçük JPEG (saydam alanlar beyaz) */
async function guideJpeg(dataUrl: string): Promise<string> {
  const im = new Image();
  im.src = dataUrl;
  await im.decode();
  const k = Math.min(1, 1216 / Math.max(im.naturalWidth, im.naturalHeight));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(im.naturalWidth * k));
  c.height = Math.max(1, Math.round(im.naturalHeight * k));
  const g = c.getContext('2d')!;
  g.fillStyle = '#fff';
  g.fillRect(0, 0, c.width, c.height);
  g.drawImage(im, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.92).split(',')[1];
}

/** İsteğe bağlı gelişmiş betimleme modeli: donanıma göre öneri, seçim kullanıcıda */
function VisionModelCard({ st, setSt }: { st: VisionStatus; setSt: (s: VisionStatus) => void }) {
  const [err, setErr] = useState('');
  const [open, setOpen] = useState(false);
  const running = !!st.job;
  useEffect(() => {
    if (!running) return;
    const t = window.setInterval(() => { api.vision().then(setSt).catch(() => {}); }, 1200);
    return () => window.clearInterval(t);
  }, [running, setSt]);
  const act = (p: Promise<VisionStatus>) => { setErr(''); p.then(setSt).catch((e) => setErr((e as Error).message)); };
  const any = st.variants.some((v) => v.installed) && st.runner;
  if (any && !running && !open && !err && !st.error) {
    return (
      <div className="itp-vision-ok">
        <span>✓ Gelişmiş betimleme kurulu</span>
        <button type="button" className="chip" onClick={() => setOpen(true)}>Modeller</button>
      </div>
    );
  }
  return (
    <div className="card itp-vision">
      <div className="itp-fx-head">
        <b>{any ? 'Betimleme modelleri' : 'Daha iyi sonuç için: gelişmiş betimleme modeli'}</b>
        {any && !running && <button type="button" className="chip" onClick={() => setOpen(false)}>Kapat</button>}
      </div>
      {!any && <p className="muted small">İsteğe bağlıdır. Kurarsanız pozu, kimin nerede durduğunu, bakışları ve kadrajı cümlelerle anlatır. Kurmazsanız temel analiz çalışmaya devam eder.</p>}
      <p className="muted small">{st.recommended.reason}</p>
      {st.variants.map((v) => (
        <div key={v.id} className="itp-vision-row">
          <div>
            <b>{v.label}</b>{st.recommended.variant === v.id && <span className="combo-tag">Size önerilen</span>}
            <small className="muted">{visionGb(v.bytes)} · {v.id === 'large' ? 'daha isabetli, en az 6 GB ekran kartı' : 'daha hızlı, 4 GB ekran kartı ya da işlemci'}</small>
          </div>
          {st.job?.variant === v.id
            ? <button type="button" className="btn sm" onClick={() => act(api.visionCancel())}>%{st.job.percent} · Durdur</button>
            : v.installed && st.runner
              ? <span className="combo-tag">Kurulu</span>
              : <button type="button" className={'btn sm' + (st.recommended.variant === v.id ? ' primary' : '')} disabled={running} onClick={() => act(api.visionInstall(v.id))}>Kur</button>}
        </div>
      ))}
      {(err || st.error) && <div className="error">{err || st.error}</div>}
    </div>
  );
}

export function ImageToPromptModal({
  onClose, hasCanvas, hasSelectedLayer, onGrabCanvas, onGrabLayer, onApply, availableCheckpoints = [], fluxInstalled = false, initialImage,
}: {
  onClose: () => void;
  hasCanvas: boolean;
  hasSelectedLayer: boolean;
  onGrabCanvas: () => string | null;
  onGrabLayer: () => string | null;
  onApply: (p: ApplyDescribedPayload) => void;
  availableCheckpoints?: string[];
  fluxInstalled?: boolean;
  initialImage?: { url: string; name: string } | null;
}) {
  const [imgDataUrl, setImgDataUrl] = useState<string>('');
  const [fileName, setFileName] = useState<string>('');
  const [mode, setMode] = useState<'realistic' | 'blip' | 'wd14'>('realistic');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [res, setRes] = useState<DescribeImageResult | null>(null);
  const [posText, setPosText] = useState('');
  const [negText, setNegText] = useState('');
  const [targetEngine, setTargetEngine] = useState<'sdxl' | 'flux'>('sdxl');
  const [copied, setCopied] = useState('');
  const [dragging, setDragging] = useState(false);
  const fileInpRef = useRef<HTMLInputElement>(null);
  const initLoadedRef = useRef(false);
  const [prepPct, setPrepPct] = useState<number | null>(null);
  const [visionSt, setVisionSt] = useState<VisionStatus | null>(null);
  const [visionPick, setVisionPick] = useState<VisionVariant | 'off' | ''>('');
  const [keepComp, setKeepComp] = useState(true);
  useEffect(() => {
    api.vision().then((s) => {
      // Model, Model Yöneticisi'nden indirilmişse yalnızca küçük çalıştırıcı eksiktir
      const have = s.variants.find((v) => v.installed);
      if (have && !s.runner && !s.job) return api.visionInstall(have.id).then(setVisionSt);
      setVisionSt(s);
    }).catch(() => {});
  }, []);
  const visionReady = visionSt?.runner ? visionSt.variants.filter((v) => v.installed) : [];
  const closedRef = useRef(false);
  useEffect(() => { closedRef.current = false; return () => { closedRef.current = true; }; }, []);

  useEffect(() => {
    if (!initialImage || initLoadedRef.current) return;
    initLoadedRef.current = true;
    setFileName(initialImage.name);
    fetch(initialImage.url)
      .then((r) => r.blob())
      .then((blob) => {
        const reader = new FileReader();
        reader.onload = () => {
          const url = String(reader.result || '');
          setImgDataUrl(url);
          runAnalyze(url, 'realistic');
        };
        reader.readAsDataURL(blob);
      })
      .catch(() => setErr('Galeriden görsel okunamadı.'));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialImage]);

  const runAnalyze = async (dataUrl: string, runMode: 'realistic' | 'blip' | 'wd14' = mode) => {
    if (!dataUrl) return;
    setBusy(true);
    setErr('');
    try {
      // Analiz modelleri kurulumda inmemişse ilk kullanımda iner
      let m = await api.describeModels();
      if (!m.ready) m = await api.describeModels(true);
      while (!m.ready) {
        if (m.error && !m.downloading) throw new Error(m.error);
        setPrepPct(m.percent);
        await new Promise((r) => window.setTimeout(r, 1000));
        if (closedRef.current) return;
        m = await api.describeModels();
      }
      setPrepPct(null);
      const out = await api.describeImage({ image: dataUrl, mode: runMode, vision: visionPick || undefined });
      setRes(out);
      setPosText(out.positivePrompt || '');
      setNegText(out.negativePrompt || '');
    } catch (e) {
      setErr((e as Error).message || 'Görsel analizi başarısız oldu.');
    } finally {
      setPrepPct(null);
      setBusy(false);
    }
  };

  const loadFile = (file: File) => {
    if (!file.type.startsWith('image/')) { setErr('Lütfen geçerli bir görsel dosyası (PNG, JPG, WebP) seçin.'); return; }
    setFileName(file.name);
    const reader = new FileReader();
    reader.onload = () => {
      const url = String(reader.result || '');
      setImgDataUrl(url);
      runAnalyze(url, mode);
    };
    reader.readAsDataURL(file);
  };

  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const f = [...(e.clipboardData?.files || [])].find((x) => x.type.startsWith('image/'));
      if (f) {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        loadFile(f);
      }
    };
    window.addEventListener('paste', onPaste, true);
    return () => window.removeEventListener('paste', onPaste, true);
  });

  const grabFromEditor = (which: 'canvas' | 'layer') => {
    const b64 = which === 'canvas' ? onGrabCanvas() : onGrabLayer();
    if (!b64) return;
    const url = b64.startsWith('data:') ? b64 : `data:image/png;base64,${b64}`;
    setFileName(which === 'canvas' ? 'Aktif Tuval' : 'Seçili Katman');
    setImgDataUrl(url);
    runAnalyze(url, mode);
  };

  const copyText = (txt: string, key: string) => {
    if (!txt) return;
    navigator.clipboard?.writeText(txt).then(() => {
      setCopied(key);
      window.setTimeout(() => setCopied(''), 1800);
    }).catch(() => {});
  };

  const useEmbedded = () => {
    if (!res?.embeddedMetadata?.found) return;
    if (res.embeddedMetadata.prompt) setPosText(res.embeddedMetadata.prompt);
    if (res.embeddedMetadata.negativePrompt) setNegText(res.embeddedMetadata.negativePrompt);
  };

  const resolveModel = () => {
    if (targetEngine === 'flux' && fluxInstalled) return FLUX_CHECKPOINT_ID;
    const rec = res?.metadata.recommendedModel || '';
    if (rec && availableCheckpoints.includes(rec)) return rec;
    return availableCheckpoints[0] || rec || 'juggernautXL_ragnarok.safetensors';
  };

  const buildPayload = (applyFullSettings: boolean, startGenerate: boolean): ApplyDescribedPayload => {
    const useFl = targetEngine === 'flux' && fluxInstalled;
    return {
      positivePrompt: posText.trim(),
      negativePrompt: negText.trim(),
      applyFullSettings,
      startGenerate,
      useFluxTarget: useFl,
      model: resolveModel(),
      performance: useFl ? 'Lightning' : (res?.metadata.recommendedPerf || 'Speed'),
      cfgScale: useFl ? 0 : (res?.metadata.cfgScale ?? 4.5),
      sharpness: res?.metadata.sharpness ?? 2.0,
      aspect: res?.metadata.aspect || '896*1152',
      loras: res?.metadata.recommendedLoras,
      fluxLoras: res?.metadata.recommendedFluxLoras,
    };
  };

  return (
    <Modal title="✨ Görselden İstem ve Tahmini Üretim Metadata Stüdyosu" onClose={onClose} wide>
      <div
        className="itp-root"
        onDragOver={(e) => { e.preventDefault(); e.stopPropagation(); }}
        onDrop={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setDragging(false);
          const f = e.dataTransfer.files?.[0];
          if (f) loadFile(f);
        }}
      >
        <div className="itp-grid">
          {/* Sol Sütun: Görsel Yükleme + Önizleme + Analiz Modu + Görsel Adli Raporu */}
          <div className="itp-left">
            <div
              className={'itp-drop' + (dragging ? ' drag' : '') + (imgDataUrl ? ' has-img' : '')}
              onDragOver={(e) => { e.preventDefault(); e.stopPropagation(); setDragging(true); }}
              onDragLeave={(e) => { e.stopPropagation(); setDragging(false); }}
              onDrop={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setDragging(false);
                const f = e.dataTransfer.files?.[0];
                if (f) loadFile(f);
              }}
              onClick={() => fileInpRef.current?.click()}
            >
              {imgDataUrl ? (
                <>
                  <img src={imgDataUrl} alt="Analiz görseli" />
                  <span className="itp-fname">{fileName || 'Görsel yüklendi'}</span>
                </>
              ) : (
                <div className="itp-drop-empty">
                  <b>Fotoğrafı buraya sürükleyip bırakın</b>
                  <span>veya tıklayıp dosya seçin · Ctrl+V ile yapıştırın</span>
                  <small>PNG / JPG / WebP — gömülü metadata varsa otomatik okur, yoksa yapay zekâyla tahmin eder</small>
                </div>
              )}
              <input
                ref={fileInpRef}
                type="file"
                accept="image/*"
                hidden
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) loadFile(f);
                  e.target.value = '';
                }}
              />
            </div>

            <div className="itp-src-btns">
              <button type="button" className="btn sm" onClick={() => fileInpRef.current?.click()}>Dosya Seç</button>
              <button type="button" className="btn sm" disabled={!hasCanvas} onClick={() => grabFromEditor('canvas')}>Aktif Tuvalden Al</button>
              <button type="button" className="btn sm" disabled={!hasSelectedLayer} onClick={() => grabFromEditor('layer')}>Seçili Katmandan Al</button>
            </div>

            <div className="itp-mode-row">
              <select value={mode} onChange={(e) => setMode(e.target.value as 'realistic' | 'blip' | 'wd14')}>
                <option value="realistic">Tam Betimleme (kişiler, poz, kompozisyon, ışık)</option>
                <option value="blip">Doğal Fotoğraf Cümlesi (BLIP)</option>
                <option value="wd14">Detaylı Etiket Listesi (WD14)</option>
              </select>
              <button
                type="button"
                className="btn sm primary"
                disabled={!imgDataUrl || busy}
                onClick={() => runAnalyze(imgDataUrl, mode)}
              >
                {busy ? <><span className="spinner" /> {prepPct !== null ? `İndiriliyor %${prepPct}` : 'Analiz…'}</> : 'Yeniden Analiz Et'}
              </button>
            </div>

            {mode === 'realistic' && visionReady.length > 0 && (
              <div className="itp-mode-row">
                <select value={visionPick} onChange={(e) => setVisionPick(e.target.value as VisionVariant | 'off' | '')}>
                  <option value="">Betimleme modeli: otomatik (kurulu en iyisi)</option>
                  {visionReady.map((v) => <option key={v.id} value={v.id}>{v.label}</option>)}
                  <option value="off">Temel analiz (BLIP + WD14)</option>
                </select>
              </div>
            )}
            {visionSt?.supported && <VisionModelCard st={visionSt} setSt={setVisionSt} />}

            {err && <div className="error">{err}</div>}
            {res?.visionError && <div className="error">Gelişmiş betimleme modeli çalışmadı, temel analiz kullanıldı.</div>}

            {res && (
              <div className="card itp-fx-card">
                <div className="itp-fx-head">
                  <b>Görsel Okuma & Işık Analizi</b>
                  <span className="combo-tag">{res.genreTr}</span>
                </div>
                <div className="itp-fx-pills">
                  <span className="spec-pill"><b>Ölçü:</b> {res.forensics.width}×{res.forensics.height}</span>
                  <span className="spec-pill"><b>Önerilen:</b> {res.forensics.recommendedSize} ({res.forensics.orientationLabel})</span>
                  <span className="spec-pill"><b>Işık:</b> {res.forensics.lightingTr}</span>
                  <span className="spec-pill"><b>Ton:</b> {res.forensics.toneTr}</span>
                  <span className="spec-pill"><b>Keskinlik:</b> {res.forensics.sharpnessScore}</span>
                  <span className="spec-pill"><b>Kumlanma:</b> {res.forensics.grainScore}</span>
                </div>
                <p className="lora-test-verdict">{res.whyTr}</p>
              </div>
            )}
          </div>

          {/* Sağ Sütun: Gömülü Metadata + Pozitif/Negatif İstem + Tahmini Metadata Ayarları */}
          <div className="itp-right">
            {busy && !res && (
              <div className="lora-test-running">
                <span className="spinner" />
                <span>{prepPct !== null
                  ? `Görsel analiz modelleri bir kereye mahsus indiriliyor (1,2 GB) · %${prepPct}`
                  : 'Görsel okunuyor; kişiler, poz, kompozisyon ve ışık çıkarılıyor…'}</span>
              </div>
            )}

            {res?.embeddedMetadata?.found && (
              <div className="itp-embed-card">
                <div className="itp-fx-head">
                  <b>★ Dosyada Gömülü Orijinal Metadata Bulundu ({res.embeddedMetadata.source})</b>
                  <button type="button" className="btn sm primary" onClick={useEmbedded}>Orijinal İstemi Kullan</button>
                </div>
                <div className="itp-fx-pills">
                  {res.embeddedMetadata.model && <span className="spec-pill main"><b>Model:</b> {res.embeddedMetadata.model}</span>}
                  {res.embeddedMetadata.steps && <span className="spec-pill"><b>Adım:</b> {res.embeddedMetadata.steps}</span>}
                  {res.embeddedMetadata.cfgScale && <span className="spec-pill"><b>CFG:</b> {res.embeddedMetadata.cfgScale}</span>}
                  {res.embeddedMetadata.sampler && <span className="spec-pill"><b>Örnekleyici:</b> {res.embeddedMetadata.sampler}</span>}
                  {res.embeddedMetadata.seed !== undefined && res.embeddedMetadata.seed !== null && <span className="spec-pill"><b>Tohum:</b> {res.embeddedMetadata.seed}</span>}
                </div>
              </div>
            )}

            <div className="itp-field">
              <div className="itp-field-head">
                <b>Pozitif İstem</b>
                <button type="button" className="chip" disabled={!posText} onClick={() => copyText(posText, 'pos')}>
                  {copied === 'pos' ? '✓ Kopyalandı' : 'Kopyala'}
                </button>
              </div>
              <textarea
                rows={4}
                placeholder="Görsel yüklediğinizde detaylı pozitif istem burada oluşur…"
                value={posText}
                onChange={(e) => setPosText(e.target.value)}
              />
              {res?.positivePromptTr && (
                <div className="itp-tr-preview">
                  <b>Türkçe özeti:</b> {res.positivePromptTr}
                </div>
              )}
            </div>

            <div className="itp-field">
              <div className="itp-field-head">
                <b>Tahmini Negatif İstem (Görselin Türüne Özel)</b>
                <button type="button" className="chip" disabled={!negText} onClick={() => copyText(negText, 'neg')}>
                  {copied === 'neg' ? '✓ Kopyalandı' : 'Kopyala'}
                </button>
              </div>
              <textarea
                rows={2}
                className="neg-area"
                placeholder="Görselin ışık ve tarzına uygun olumsuz istem…"
                value={negText}
                onChange={(e) => setNegText(e.target.value)}
              />
            </div>

            {res && (
              <div className="card itp-meta-card">
                <div className="itp-fx-head">
                  <b>Tahmini Üretim Metadata & Önerilen Motor Ayarları</b>
                  {fluxInstalled && (
                    <div className="seg mini-seg" style={{ width: 170 }}>
                      <button type="button" className={targetEngine === 'sdxl' ? 'on' : ''} onClick={() => setTargetEngine('sdxl')}>SDXL Reçete</button>
                      <button type="button" className={targetEngine === 'flux' ? 'on' : ''} onClick={() => setTargetEngine('flux')}>FLUX Reçete</button>
                    </div>
                  )}
                </div>

                <div className="itp-meta-grid">
                  <div className="itp-kv"><span>Önerilen Model</span><b>{targetEngine === 'flux' ? 'FLUX.1-schnell (GGUF Q4)' : res.metadata.recommendedModelLabel}</b></div>
                  <div className="itp-kv"><span>Adım (Steps)</span><b>{targetEngine === 'flux' ? '4 adım (Lightning)' : `${res.metadata.steps} adım`}</b></div>
                  <div className="itp-kv"><span>CFG Ölçeği</span><b>{targetEngine === 'flux' ? '0 (Oto · FLUX)' : res.metadata.cfgScale}</b></div>
                  <div className="itp-kv"><span>Örnekleyici</span><b>{targetEngine === 'flux' ? 'FlowMatchEuler' : `${res.metadata.sampler} · ${res.metadata.scheduler}`}</b></div>
                  <div className="itp-kv"><span>Keskinlik</span><b>{targetEngine === 'flux' ? 'Doğal' : res.metadata.sharpness}</b></div>
                  <div className="itp-kv"><span>Çözünürlük & Tohum</span><b>{res.metadata.size} · #{res.metadata.seed}</b></div>
                </div>

                <div className="combo-loras">
                  {(targetEngine === 'flux' ? res.metadata.recommendedFluxLoras : res.metadata.recommendedLoras).map((l) => (
                    <span key={l.name} className="chip">
                      {l.name.replace(/\.safetensors$/i, '').replace(/^FLUX_/, '')} ({l.weight.toFixed(2)})
                    </span>
                  ))}
                </div>

                <div className="itp-raw-meta">
                  <div className="itp-field-head">
                    <span className="mini-lbl">Kopyalanabilir Tam Metadata Bloğu (A1111 / Civitai Biçimi)</span>
                    <button type="button" className="chip" onClick={() => copyText(res.metadata.formattedMetadata, 'meta')}>
                      {copied === 'meta' ? '✓ Kopyalandı' : 'Metadata Kopyala'}
                    </button>
                  </div>
                  <pre className="itp-code">{res.metadata.formattedMetadata}</pre>
                </div>
              </div>
            )}
          </div>
        </div>

        <div className="actions">
          <button type="button" className="btn ghost" onClick={onClose}>Kapat</button>
          <label className="itp-comp" title="Kaynağın yalnızca kaba yerleşimi üretime yön verir; yüz, kıyafet ve doku yeniden üretilir. SDXL modellerinde çalışır.">
            <input type="checkbox" checked={keepComp} disabled={targetEngine === 'flux' && fluxInstalled} onChange={(e) => setKeepComp(e.target.checked)} />
            Poz ve kompozisyonu koru
          </label>
          <span className="muted small" style={{ marginLeft: 4 }}>Siz Oluştur’a basmadan üretim başlamaz.</span>
          <span className="grow" />
          <button
            type="button"
            className="btn"
            disabled={!posText.trim()}
            onClick={() => { onApply(buildPayload(false, false)); onClose(); }}
          >
            Yalnızca İstemleri Aktar
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={!posText.trim() || !res}
            onClick={async () => {
              const p = buildPayload(true, false);
              if (keepComp && !p.useFluxTarget) p.compositionImage = await guideJpeg(imgDataUrl).catch(() => undefined);
              onApply(p);
              onClose();
            }}
          >
            ★ Uygula ve Benzerini Üretmeye Hazırla
          </button>
        </div>
      </div>
    </Modal>
  );
}
