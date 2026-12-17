import { useState } from 'react';
import type { AiOp, AiResult, Config, EngineMode, LocalGenSettings, LocalStatus, LoraComboPreset, SavedPreset, UsageRecord } from '../api';
import { DEFAULT_FOOOCUS_ASPECTS, FLUX_CHECKPOINT_ID, FLUX_DEV_CHECKPOINT_ID, api, estimateLayerSec, evaluateSettingsImpact, fmtDuration, fmtNum, fmtUsd, formatAspectLabel, getDefaultPerfForModel, getModelCombos, getModelKey, getModelPerfList, getModelShortLabel, isDmdModel, isFluxModel, normalizePerfForModel, translatePreservingEmbeddings } from '../api';
import { IFolder, IRefresh, IStop } from './Icons';
import PrettySelect from './PrettySelect';

interface Props {
  config: Config | null;
  engine: EngineMode;
  setEngine: (e: EngineMode) => void;
  localStatus: LocalStatus | null;
  localSettings: LocalGenSettings;
  setLocalSettings: (s: LocalGenSettings) => void;
  onStartLocal: () => void;
  onInterruptLocal: () => void;
  onReplaceDuringGen: (prompt: string) => void;
  openLocalSettings: () => void;
  /** LoRA panelini öne getirir (yoksa ayarlar penceresi açılır) */
  openLoraPanel?: () => void;
  openOutputFolder: () => void;
  objectOnly: boolean;
  setObjectOnly: (v: boolean) => void;
  autoLayer: boolean;
  setAutoLayer: (v: boolean) => void;
  hasSelection: boolean;
  hasLayers: boolean;
  hasMask: boolean;
  onClearMask: () => void;
  onPickMaskTool: () => void;
  maskBusy: boolean;
  busy: AiOp | null;
  isAnyBusy: boolean;
  last: AiResult | null;
  recentLocalRecords: UsageRecord[];
  prompt: string;
  setPrompt: (p: string) => void;
  promptLang: 'tr' | 'en';
  setPromptLang: (l: 'tr' | 'en') => void;
  savedPresets: SavedPreset[];
  onSavePreset: (name: string, meta?: { tag?: string; desc?: string }) => Promise<void> | void;
  onApplySavedPreset: (p: SavedPreset) => void;
  onApplyCombo: (c: LoraComboPreset, withPrompt: boolean) => void;
  source: 'layer' | 'canvas';
  setSource: (s: 'layer' | 'canvas') => void;
  run: (op: AiOp, prompt: string, opts?: { imageSize?: string; replaceLast?: boolean; randomSeed?: boolean }) => void;
  openSettings: () => void;
}

export default function AIPanel({
  config, engine, setEngine, localStatus, localSettings, setLocalSettings,
  onStartLocal, onInterruptLocal, onReplaceDuringGen, openLocalSettings, openOutputFolder,
  objectOnly, setObjectOnly, autoLayer, setAutoLayer,
  hasSelection, hasLayers, hasMask, onClearMask, onPickMaskTool, maskBusy,
  busy, isAnyBusy, last,
  prompt, setPrompt, promptLang, setPromptLang,
  savedPresets, onSavePreset, onApplySavedPreset, onApplyCombo,
  source, setSource, run, openSettings,
}: Props) {
  const [promptTab, setPromptTab] = useState<'pos' | 'neg'>('pos');
  const [translating, setTranslating] = useState(false);
  const [showSaveBar, setShowSaveBar] = useState(false);
  const [presetName, setPresetName] = useState('');
  const [presetTag, setPresetTag] = useState('');
  const [presetDesc, setPresetDesc] = useState('');
  const [savingPreset, setSavingPreset] = useState(false);

  const isLocal = engine === 'local';
  const model = config?.models.find((m) => m.id === config.model);
  const needSrc = source === 'layer' ? !hasSelection : !hasLayers;

  const localReady = !!localStatus?.running && !!localStatus?.ready;
  const localStarting = !!localStatus?.starting;
  const canRunAi = isLocal ? (localReady || !!localStatus?.installed) : !!config?.hasKey;
  const working = !!busy || isAnyBusy || !!localStatus?.busy;
  const disabled = working || maskBusy || !canRunAi;
  const isFlux = isFluxModel(localSettings.checkpoint);
  const impact = evaluateSettingsImpact(localSettings, localStatus);

  const pct = localStatus?.progress || 0;
  const step = localStatus?.step || 0;
  const totalSteps = localStatus?.totalSteps || 0;
  const imgIdx = localStatus?.imageIndex || 1;
  const imgTot = localStatus?.imageTotal || 1;
  const stageEta = localStatus?.etaSec || 0;
  // Katmanlı üretimde motor yalnızca o anki aşamanın süresini bilir: görsel üretimi sürerken katman aşamasının tahminini de ekle
  const statusTxt = localStatus?.status || '';
  const inLayerStage = /özne|arka ?plan|arkası|katman/i.test(statusTxt);
  const layerPending = busy === 'generate' && autoLayer && !objectOnly && !inLayerStage;
  const layerExtra = layerPending ? estimateLayerSec(localSettings.checkpoint, localSettings.performance) * imgTot : 0;
  const eta = stageEta + layerExtra;

  const aspects = localStatus?.aspectRatios?.length ? localStatus.aspectRatios : DEFAULT_FOOOCUS_ASPECTS;
  const perfOpts = getModelPerfList(localSettings.checkpoint, localStatus?.performances);
  const curPerf = normalizePerfForModel(localSettings.checkpoint, localSettings.performance);

  // Yerel GPU grafiksel süre istatistikleri

  const sdxlCkptList = localStatus?.checkpoints?.length
    ? localStatus.checkpoints
    : [isFlux ? 'juggernautXL_ragnarok.safetensors' : (localSettings.checkpoint || 'juggernautXL_ragnarok.safetensors')];
  const ckptOptions = [
    ...(localStatus?.fluxDevInstalled ? [{
      value: FLUX_DEV_CHECKPOINT_ID,
      label: 'FLUX.1-dev (GGUF Q4_K_M · 20 adım)',
      badge: 'FLUX Dev',
    }] : []),
    ...(localStatus?.fluxInstalled ? [{
      value: FLUX_CHECKPOINT_ID,
      label: 'FLUX.1-schnell (GGUF Q4 · 4 adım)',
      badge: 'FLUX',
    }] : []),
    ...sdxlCkptList.map((c) => ({
      value: c,
      label: c.replace(/\.safetensors$/i, ''),
      badge: isDmdModel(c) ? 'DMD' : 'SDXL',
    })),
  ];

  const perfSelectOptions = perfOpts.map((p) => ({
    value: p.id,
    label: p.title,
    sub: p.short,
    badge: p.recommended ? 'Önerilen' : undefined,
  }));

  const countOptions = [
    ...[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => ({ value: String(n), label: `${n} adet` })),
    ...(localSettings.imageNumber > 10 ? [{ value: '__custom', label: `${localSettings.imageNumber} adet (Özel)` }] : []),
  ];

  const sizeOptions = [
    ...aspects.map((a) => ({ value: a, label: formatAspectLabel(a) })),
    { value: '__custom', label: `Özel (${localSettings.customWidth || 1920}×${localSettings.customHeight || 1080})…` },
  ];

  const curModelKey = getModelKey(localSettings.checkpoint);
  const curModelLabel = getModelShortLabel(localSettings.checkpoint);
  const activeCombos = getModelCombos(localSettings.checkpoint);
  const modelSavedPresets = savedPresets.filter((sp) => getModelKey(sp.checkpoint) === curModelKey);
  const effectiveTab: 'pos' | 'neg' = promptTab;

  const tplOptions = [
    ...modelSavedPresets.map((sp) => {
      const cnt = (sp.target === 'flux' ? sp.fluxLoras : sp.loras).filter((l) => l.enabled).length;
      const customBadge = (sp.tag || '').trim();
      const customDesc = (sp.desc || '').trim();
      return {
        value: 'saved:' + sp.id,
        label: `★ ${sp.name}`,
        sub: customDesc || `${getModelShortLabel(sp.checkpoint)} · ${cnt} LoRA`,
        badge: customBadge || curModelLabel,
      };
    }),
    ...activeCombos.map((c) => ({
      value: 'combo:' + c.id,
      label: c.name,
      sub: c.desc,
      badge: c.tag.split('·')[0].trim() || curModelLabel,
    })),
  ];

  const handleSaveQuickPreset = async () => {
    const nm = presetName.trim();
    if (!nm || savingPreset) return;
    setSavingPreset(true);
    try {
      await onSavePreset(nm, { tag: presetTag.trim(), desc: presetDesc.trim() });
      setPresetName('');
      setPresetTag('');
      setPresetDesc('');
      setShowSaveBar(false);
    } finally {
      setSavingPreset(false);
    }
  };

  const handleManualTranslate = async () => {
    const isNeg = effectiveTab === 'neg';
    const txt = (isNeg ? localSettings.negativePrompt : prompt).trim();
    if (!txt || translating) return;
    setTranslating(true);
    try {
      const from = promptLang;
      const to = promptLang === 'tr' ? 'en' : 'tr';
      if (isNeg) {
        const translated = await translatePreservingEmbeddings(txt, from, to);
        if (translated && translated !== txt) {
          setLocalSettings({ ...localSettings, negativePrompt: translated });
          setPromptLang(to);
        }
      } else {
        const r = await api.translate(txt, from, to);
        if (r.translated && r.translated !== txt) {
          setPrompt(r.translated);
          setPromptLang(to);
        }
      }
    } catch {
      // Sessizce koru
    } finally {
      setTranslating(false);
    }
  };

  const Btn = ({ op, label, need, p, primary }: { op: AiOp; label: string; need?: boolean; p: string; primary?: boolean }) => (
    <button
      className={'btn' + (primary ? ' primary' : '') + (busy === op ? ' loading' : '')}
      disabled={disabled || (need && needSrc)}
      onClick={() => run(op, p)}
    >
      {busy === op ? <span className="spinner" /> : null}{label}
    </button>
  );

  return (
    <div className="ai-body">
      {/* Motor Seçici + LoRA Ayarları */}
      <div className="ai-toprow">
        <div className="seg grow">
          <button className={isLocal ? 'on' : ''} onClick={() => setEngine('local')}>Yerel GPU</button>
          <button className={!isLocal ? 'on' : ''} onClick={() => setEngine('gemini')}>Gemini API</button>
        </div>
        {isLocal ? (
          <button
            type="button"
            className={'engine-set-btn ' + (impact.isOptimal ? 'ok' : impact.stackRisk.level === 'danger' ? 'bad' : 'warn')}
            onClick={openLocalSettings}
            title={(impact.isOptimal ? `En İyi Denge · ~${impact.estSecPerImg} sn/görsel` : impact.warnings[0]) + ' — Yerel GPU: model, LoRA stüdyosu, stiller ve performans ayarlarını aç'}
          >
            <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden><path d="M2 4h7M12 4h2M2 12h2M7 12h7M2 8h3M8 8h6" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"/><circle cx="10.5" cy="4" r="1.6" fill="none" stroke="currentColor" strokeWidth="1.4"/><circle cx="5.5" cy="12" r="1.6" fill="none" stroke="currentColor" strokeWidth="1.4"/><circle cx="6.5" cy="8" r="1.6" fill="none" stroke="currentColor" strokeWidth="1.4"/></svg>
            <span>{impact.isOptimal ? 'En İyi Denge' : impact.stackRisk.level === 'danger' ? 'Riskli' : 'Dikkat'}</span>
          </button>
        ) : (
          <button className="chip" onClick={openSettings} title="Gemini modeli ve API anahtarı">{model?.label || 'Gemini'}</button>
        )}
      </div>

      {/* Yalnızca üretim sürerken veya motor kapalıyken ince durum çubuğu (Hazır durumu üst çubukta!) */}
      {isLocal && working && (
        <div className="gpu-bar ok active compact">
          <div className="gpu-head">
            <span className="gpu-dot" />
            <div className="gpu-info">
              <div className="gpu-title">{localStatus?.status || 'İşleniyor…'}</div>
              <div className="gpu-metrics">
                <b>%{pct}</b>
                {totalSteps > 0 && <span>Adım {step}/{totalSteps}</span>}
                {imgTot > 1 && <span>Görsel {imgIdx}/{imgTot}</span>}
                {eta > 0 && (
                  <span title={layerExtra ? `Görsel üretimi ${fmtDuration(stageEta)} + katmanlara ayırma ${fmtDuration(layerExtra)}` : 'Tahmini kalan süre'}>
                    Kalan {fmtDuration(eta)}{inLayerStage && busy === 'generate' ? ' · katmanlar' : ''}
                  </span>
                )}
              </div>
            </div>
          </div>
          <div className="gpu-prog"><span style={{ width: Math.max(2, pct) + '%' }} /></div>
        </div>
      )}
      {isLocal && !working && !localReady && !localStarting && (
        <div className="gpu-bar off compact">
          <div className="gpu-head">
            <span className="gpu-dot" />
            <div className="gpu-info">
              <div className="gpu-title">{localStatus?.installed ? 'Yerel motor kapalı' : 'Fooocus klasörü bulunamadı'}</div>
            </div>
            <button className="chip" onClick={localStatus?.installed ? onStartLocal : openSettings}>
              {localStatus?.installed ? 'Başlat' : 'Yolu seç'}
            </button>
          </div>
        </div>
      )}
      {!isLocal && !config?.hasKey && (
        <div className="notice">
          Gemini API için anahtar gerekir. <button className="link" onClick={openSettings}>Anahtarı girin</button> veya <b>Yerel GPU</b> motoruna geçin.
        </div>
      )}

      {/* Model ve Kalite/Hız Seçicileri (Alt alta, tam genişlikte, özel tasarım) */}
      {isLocal && (
        <>
          <div className="stacked-selects">
            <PrettySelect
              prefix="Model"
              title="Ana Model (SDXL veya FLUX.1-schnell)"
              value={localSettings.checkpoint}
              options={ckptOptions}
              onChange={(ckpt) => {
                setLocalSettings({
                  ...localSettings,
                  checkpoint: ckpt,
                  performance: getDefaultPerfForModel(ckpt),
                });
              }}
            />
            <PrettySelect
              prefix="Kalite"
              title="Seçili modelin desteklediği hız ve adım modları"
              value={curPerf}
              options={perfSelectOptions}
              onChange={(perf) => setLocalSettings({ ...localSettings, performance: perf })}
            />
          </div>

          {/* Üretim Adedi (1–10 + serbest giriş) + Üretim Boyutu (Özel tasarım) */}
          <div className="count-size-grid">
            <div className="res-row">
              <span className="mini-lbl">Adet (1–10 veya yaz)</span>
              <div className="count-combo">
                <PrettySelect
                  title="Hızlı adet seçimi (1–10)"
                  value={localSettings.imageNumber <= 10 ? String(localSettings.imageNumber) : '__custom'}
                  options={countOptions}
                  onChange={(v) => {
                    if (v !== '__custom') setLocalSettings({ ...localSettings, imageNumber: Number(v) });
                  }}
                />
                <input
                  type="number"
                  min={1}
                  max={100}
                  title="İstediğiniz adedi elle yazın (örn. 20, 30)"
                  value={localSettings.imageNumber}
                  onChange={(e) => {
                    const n = Math.max(1, Math.min(100, Math.round(Number(e.target.value) || 1)));
                    setLocalSettings({ ...localSettings, imageNumber: n });
                  }}
                  onKeyDown={(e) => e.stopPropagation()}
                />
              </div>
            </div>

            <div className="res-row">
              <span className="mini-lbl">Görsel üretim boyutu</span>
              <PrettySelect
                title="Oluşturulacak görselin çözünürlüğü"
                value={localSettings.useCustomSize || !aspects.includes(localSettings.genAspect) ? '__custom' : localSettings.genAspect}
                options={sizeOptions}
                onChange={(v) => {
                  if (v === '__custom') {
                    const [cw, ch] = (localSettings.genAspect || '1920*1080').split('*').map(Number);
                    setLocalSettings({
                      ...localSettings,
                      useCustomSize: true,
                      customWidth: localSettings.customWidth || cw || 1920,
                      customHeight: localSettings.customHeight || ch || 1080,
                    });
                  } else {
                    const [nw, nh] = v.split('*').map(Number);
                    setLocalSettings({
                      ...localSettings,
                      useCustomSize: false,
                      genAspect: v,
                      customWidth: nw || 1920,
                      customHeight: nh || 1080,
                    });
                  }
                }}
              />
            </div>
          </div>

          {(localSettings.useCustomSize || !aspects.includes(localSettings.genAspect)) && (
            <div className="custom-dim-bar">
              <label>
                <span>G</span>
                <input
                  type="number"
                  min={256}
                  max={4096}
                  step={16}
                  value={localSettings.customWidth || 1920}
                  onChange={(e) => {
                    const w = Math.max(256, Math.min(4096, Math.round(Number(e.target.value) || 1024)));
                    const h = localSettings.customHeight || 1080;
                    setLocalSettings({ ...localSettings, useCustomSize: true, customWidth: w, genAspect: `${w}*${h}` });
                  }}
                  onKeyDown={(e) => e.stopPropagation()}
                />
              </label>
              <span className="muted">×</span>
              <label>
                <span>Y</span>
                <input
                  type="number"
                  min={256}
                  max={4096}
                  step={16}
                  value={localSettings.customHeight || 1080}
                  onChange={(e) => {
                    const h = Math.max(256, Math.min(4096, Math.round(Number(e.target.value) || 1024)));
                    const w = localSettings.customWidth || 1920;
                    setLocalSettings({ ...localSettings, useCustomSize: true, customHeight: h, genAspect: `${w}*${h}` });
                  }}
                  onKeyDown={(e) => e.stopPropagation()}
                />
              </label>
              <button
                type="button"
                className="chip"
                title="Varsayılan 1920×1080 boyutuna dön"
                onClick={() => setLocalSettings({ ...localSettings, useCustomSize: false, genAspect: '1920*1080', customWidth: 1920, customHeight: 1080 })}
              >
                16:9
              </button>
            </div>
          )}

        </>
      )}

      {/* Düzenleme Kaynağı */}
      <div className="src-inline">
        <span className="mini-lbl">Kaynak</span>
        <div className="seg mini-seg">
          <button
            className={source === 'layer' ? 'on' : ''}
            onClick={() => setSource('layer')}
            title="Yalnızca Katmanlar sekmesinde seçili tek katmanı düzenler"
          >
            Seçili katman
          </button>
          <button
            className={source === 'canvas' ? 'on' : ''}
            onClick={() => setSource('canvas')}
            title="Tüm görünür katmanları ve arka planı birleşik sahne olarak düzenler"
          >
            Tüm sahne
          </button>
        </div>
      </div>

      {/* Aktif Maske Bildirimi */}
      {hasMask && (
        <div className="mask-banner">
          <span>Aktif maske — yalnızca boyalı alana uygulanır</span>
          <div className="mask-banner-btns">
            <button className="link" onClick={onPickMaskTool}>Boya (M)</button>
            <button className="link danger" onClick={onClearMask}>Temizle</button>
          </div>
        </div>
      )}

      {/* Modele Özel Hazır İstem + LoRA Kombinasyonu Seçici ve Kaydet Düğmesi */}
      {isLocal && !hasMask && (
        <div className="tpl-save-wrap">
          <div className="tpl-save-row">
            <PrettySelect
              className="tpl-pselect"
              value=""
              placeholder={`✨ ${curModelLabel} — Hazır Kombinasyon / İstem seç…`}
              options={tplOptions}
              onChange={(val) => {
                if (val.startsWith('saved:')) {
                  const sp = modelSavedPresets.find((x) => x.id === val.slice(6));
                  if (sp) onApplySavedPreset(sp);
                } else if (val.startsWith('combo:')) {
                  const cm = activeCombos.find((x) => x.id === val.slice(6));
                  if (cm) onApplyCombo(cm, true);
                }
              }}
            />
            <button
              type="button"
              className={'chip save-preset-btn' + (showSaveBar ? ' on' : '')}
              title={`Mevcut istemi + aktif LoRA kombinasyonunu "${curModelLabel}" modeli için Hazır İstem olarak kaydet`}
              onClick={() => setShowSaveBar((v) => !v)}
            >
              ★ Kaydet
            </button>
          </div>
          {showSaveBar && (
            <div className="quick-save-box">
              <div className="quick-save-bar">
                <input
                  autoFocus
                  placeholder="Kombinasyon başlığı…"
                  value={presetName}
                  onChange={(e) => setPresetName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') handleSaveQuickPreset();
                    if (e.key === 'Escape') setShowSaveBar(false);
                    e.stopPropagation();
                  }}
                />
                <input
                  className="tag-inp"
                  placeholder="Etiket (ör. Cilt, Atmosfer…)"
                  value={presetTag}
                  onChange={(e) => setPresetTag(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') handleSaveQuickPreset();
                    if (e.key === 'Escape') setShowSaveBar(false);
                    e.stopPropagation();
                  }}
                />
              </div>
              <div className="quick-save-bar">
                <input
                  placeholder="Kısa açıklama (ör. Gözenekli doğal cilt, keskin gözler…)"
                  value={presetDesc}
                  onChange={(e) => setPresetDesc(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') handleSaveQuickPreset();
                    if (e.key === 'Escape') setShowSaveBar(false);
                    e.stopPropagation();
                  }}
                />
                <button type="button" className="btn sm primary" disabled={!presetName.trim() || savingPreset} onClick={handleSaveQuickPreset}>
                  Kaydet
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Tek Kutulu Geniş İstem Alanı: Pozitif / Negatif + Türkçe / İngilizce Seçici */}
      <div className="prompt-block">
        <div className="prompt-head">
          <div className="pol-toggle" title="Aynı metin kutusunda Pozitif ve Negatif istem arasında dilediğiniz zaman geçiş yapın">
            <button
              type="button"
              className={effectiveTab === 'pos' ? 'on' : ''}
              onClick={() => setPromptTab('pos')}
            >
              Pozitif
            </button>
            <button
              type="button"
              className={effectiveTab === 'neg' ? 'on neg' : ''}
              title="Görselde istemediğiniz öğeleri yazın (her modelde ve boş tuvalde her zaman düzenlenebilir)"
              onClick={() => setPromptTab('neg')}
            >
              Negatif{localSettings.negativePrompt?.trim() ? <i className="neg-dot" /> : null}
            </button>
          </div>
          <div className="prompt-head-right">
            <div className="lang-toggle" title="Türkçe seçiliyken yazdığınız pozitif ve negatif istem üretim anında otomatik İngilizceye çevrilir">
              <button
                type="button"
                className={promptLang === 'tr' ? 'on' : ''}
                onClick={() => setPromptLang('tr')}
              >
                TR · Oto
              </button>
              <button
                type="button"
                className={promptLang === 'en' ? 'on' : ''}
                onClick={() => setPromptLang('en')}
              >
                EN
              </button>
            </div>
            <button
              type="button"
              className="chip mini-tr"
              disabled={!(effectiveTab === 'neg' ? localSettings.negativePrompt : prompt).trim() || translating}
              title={promptLang === 'tr' ? 'Aktif kutudaki metni İngilizceye çevir (gömmeler korunur)' : 'Aktif kutudaki metni Türkçeye çevir (gömmeler korunur)'}
              onClick={handleManualTranslate}
            >
              {translating ? '…' : promptLang === 'tr' ? 'TR→EN' : 'EN→TR'}
            </button>
          </div>
        </div>
        <textarea
          className={'prompt-area' + (effectiveTab === 'neg' ? ' neg' : '')}
          placeholder={effectiveTab === 'neg'
            ? (promptLang === 'tr'
                ? 'Görselde İSTEMEDİĞİNİZ öğeleri Türkçe yazın — üretirken otomatik İngilizceye çevrilir (gömmeler korunur)…'
                : 'Olumsuz istem (İngilizce): örn. blurry, lowres, plastic skin, extra fingers…')
            : hasMask
              ? (promptLang === 'tr'
                  ? 'Maskeli alanda ne değişsin? Türkçe yazın, otomatik İngilizceye çevrilir…'
                  : 'Maskeli alanda ne değişsin? Örn. “red leather jacket”, “blue eyes”…')
              : objectOnly
                ? (promptLang === 'tr'
                    ? 'Saydam arka planlı karakter veya objeyi Türkçe tarif edin (otomatik İngilizceye çevrilir)…'
                    : 'Saydam arka planlı karakter veya obje tarifi yazın…')
                : (promptLang === 'tr'
                    ? 'Oluşturmak istediğiniz sahneyi Türkçe yazın — üretirken otomatik İngilizceye çevrilir…'
                    : 'Oluşturmak istediğiniz sahneyi veya düzenlemeyi yazın…')}
          value={effectiveTab === 'neg' ? localSettings.negativePrompt : prompt}
          onChange={(e) => {
            if (effectiveTab === 'neg') setLocalSettings({ ...localSettings, negativePrompt: e.target.value });
            else setPrompt(e.target.value);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && prompt.trim() && !disabled) {
              run(hasMask ? 'edit' : 'generate', prompt);
            }
            e.stopPropagation();
          }}
        />
      </div>

      <div className="ai-checks">
        <label className="check small" title="Arka planı olmayan tek bir özne üretir (insan, hayvan, araba, eşya…). İstem buna göre ayarlanır ve sonuç ekrana gelmeden arka planı silinir; saydam PNG olarak katmana eklenir.">
          <input
            type="checkbox"
            checked={objectOnly}
            onChange={(e) => setObjectOnly(e.target.checked)}
          />
          <span>Obje üret (arka plansız)</span>
        </label>
        {!objectOnly && (
          <label className="check small" title="Sahneyi bağımsız katmanlarla üretir: öznenin arkası temizlenmiş arka plan, ayrı gölge katmanı ve her özne için ayrı katman. Özneyi sürüklediğinizde arkada kopyası kalmaz. Orijinal sahne gizli katman olarak saklanır.">
            <input type="checkbox" checked={autoLayer} onChange={(e) => setAutoLayer(e.target.checked)} />
            <span>Katmanlı üret (arka plan · gölge · özne)</span>
            {autoLayer && (
              <span className="mini-hint" title="Görsel başına ek süre (tahmini, RTX 3060 Ti)">
                +{fmtDuration(estimateLayerSec(localSettings.checkpoint, localSettings.performance)).replace('~', '')}
              </span>
            )}
          </label>
        )}
        <span className="mini-hint">
          {effectiveTab === 'neg'
            ? (promptLang === 'tr' ? 'Türkçe Negatif' : 'İngilizce Negatif')
            : (promptLang === 'tr' ? 'Türkçe Pozitif' : 'İngilizce Pozitif')}
        </span>
      </div>

      {/* Ana Kontrol Satırı */}
      <div className="gen-controls">
        <Btn op="generate" label={busy === 'generate' ? 'Oluşturuluyor…' : 'Oluştur'} p={prompt} primary={!hasMask && !working} />
        <button
          className={'btn' + (working ? ' active-change' : '')}
          disabled={!working}
          title={working ? 'Mevcut üretimi beğenmediyseniz anında yeni bir oluşturmaya geçer' : 'Üretim başladığında etkinleşir'}
          onClick={() => onReplaceDuringGen(prompt)}
        >
          <IRefresh size={13} /> Değiştir
        </button>
        <button
          className={'btn' + (working ? ' danger-solid' : '')}
          disabled={!working}
          title={working ? 'Üretimi anında durdur' : 'Üretim başladığında etkinleşir'}
          onClick={onInterruptLocal}
        >
          <IStop size={11} /> Durdur
        </button>
      </div>

      <div className="row1">
        <Btn op="edit" label={hasMask ? 'Maskeli alanı düzenle' : 'Seçili kaynağı istemle düzenle'} need p={prompt} primary={hasMask} />
      </div>

      {/* Yerel GPU süre grafiği kaldırıldı (süreler Raporlar'da); Gemini modunda token/ücret satırı kalır */}
      {isLocal ? null : (
        <div className="ai-foot">
          {last ? (
            <span className="last"><b>{fmtNum(last.usage.total)}</b> token · {fmtUsd(last.cost)} · {(last.record.ms / 1000).toFixed(1)} sn</span>
          ) : (
            <span className="last">Otomatik kayıt: Resimler\PhotoAI</span>
          )}
          <button className="link small" onClick={openOutputFolder} title={config?.outputDir || 'Resimler\\PhotoAI'}>
            <IFolder size={12} /> Kayıt klasörü
          </button>
        </div>
      )}
    </div>
  );
}
