export type EngineMode = 'local' | 'gemini';
export interface ModelInfo { id: string; label: string; input: number; outText: number; outImage: number; segmentation?: boolean; sizes: string[] }
export interface Config {
  engine: EngineMode;
  fooocusPath: string;
  outputDir: string;
  hasKey: boolean;
  keyHint: string;
  model: string;
  apiMode: string;
  imageSize: string;
  budget: number;
  models: ModelInfo[];
}
export interface LocalLora { enabled: boolean; name: string; weight: number }
export interface LocalDefaults {
  checkpoint: string;
  loras: LocalLora[];
  savedFooocusLoras?: LocalLora[];
  prompt: string;
  negativePrompt: string;
  cfgScale: number;
  sharpness: number;
  performance: string;
  styles: string[];
}
export interface LoraProfile {
  title: string;
  role: string;
  optimalWeight: number;
  safeMin: number;
  safeMax: number;
  warnAt: number;
  dangerAt: number;
  defaultEnabled?: boolean;
  civitaiNote: string;
  compatible?: boolean;
  arch?: string;
  archNote?: string;
  rank?: string;
  triggerWords?: string;
}

export interface LocalStatus {
  installed: boolean;
  resolvedPath?: string;
  running: boolean;
  starting: boolean;
  ready: boolean;
  busy: boolean;
  progress: number;
  step?: number;
  totalSteps?: number;
  imageIndex?: number;
  imageTotal?: number;
  etaSec?: number;
  previewRev?: number;
  completedCount?: number;
  workspaceId?: string | null;
  status: string;
  gpu: string;
  vramFreeGb?: number;
  vramTotalGb?: number;
  cuda?: boolean;
  checkpoints: string[];
  loras: string[];
  loraProfiles?: Record<string, LoraProfile>;
  embeddings?: string[];
  styles: string[];
  samModels: string[];
  performances: string[];
  aspectRatios?: string[];
  defaults: LocalDefaults | null;
  lastError?: string;
  fluxInstalled?: boolean;
  fluxDevInstalled?: boolean;
  fluxRunning?: boolean;
  fluxReady?: boolean;
  fluxLoras?: string[];
  fluxLoraProfiles?: Record<string, LoraProfile>;
  activeBackend?: 'sdxl' | 'flux';
}

export interface DistortionEstimate {
  pct: number; // 0..100
  level: 'optimal' | 'mild' | 'warn' | 'danger';
  label: string;
}

/** Tek bir LoRA ağırlığının Civitai + RTX 3060 Ti test eşiklerine göre tahmini görsel bozulma oranını hesaplar. */
export function computeLoraDistortion(weight: number, profile?: LoraProfile): DistortionEstimate {
  const safeMin = profile?.safeMin ?? -0.5;
  const safeMax = profile?.safeMax ?? 1.0;
  const warnAt = profile?.warnAt ?? 1.15;
  const dangerAt = profile?.dangerAt ?? 1.5;
  const opt = profile?.optimalWeight ?? 0.6;

  let pct = 0;
  if (weight >= safeMin && weight <= safeMax) {
    const distOpt = Math.abs(weight - opt);
    const span = Math.max(0.25, (safeMax - safeMin) / 2);
    pct = Math.round(Math.min(14, 2 + (distOpt / span) * 10));
  } else if (weight > safeMax) {
    const over = weight - safeMax;
    const wSpan = Math.max(0.15, warnAt - safeMax);
    const dSpan = Math.max(0.25, dangerAt - warnAt);
    if (weight <= warnAt) {
      pct = Math.round(15 + (over / wSpan) * 20);
    } else if (weight <= dangerAt) {
      pct = Math.round(35 + ((weight - warnAt) / dSpan) * 40);
    } else {
      pct = Math.round(Math.min(100, 75 + (weight - dangerAt) * 35));
    }
  } else {
    const under = safeMin - weight;
    pct = Math.round(Math.min(100, 18 + under * 55));
  }

  if (pct <= 15) return { pct, level: 'optimal', label: 'En iyi denge' };
  if (pct <= 35) return { pct, level: 'mild', label: 'Belirgin stil' };
  if (pct <= 65) return { pct, level: 'warn', label: 'Orta bozulma riski' };
  return { pct, level: 'danger', label: 'Yüksek bozulma riski!' };
}

/** Etkin tüm LoRA yığınının toplam görsel bozulma riskini hesaplar (RTX 3060 Ti kalibrasyonu). */
export function computeStackDistortion(loras: LocalLora[], profiles?: Record<string, LoraProfile>): DistortionEstimate {
  const active = loras.filter((l) => l.enabled);
  if (!active.length) return { pct: 0, level: 'optimal', label: 'LoRA kapalı (Temel model)' };

  let maxSingle = 0;
  let sumAbs = 0;
  for (const l of active) {
    const est = computeLoraDistortion(l.weight, profiles?.[l.name]);
    if (est.pct > maxSingle) maxSingle = est.pct;
    sumAbs += Math.abs(l.weight);
  }
  let stackRisk = 0;
  if (sumAbs <= 2.5) {
    stackRisk = Math.round(Math.min(12, sumAbs * 3.2));
  } else if (sumAbs <= 3.6) {
    stackRisk = Math.round(12 + ((sumAbs - 2.5) / 1.1) * 28);
  } else {
    stackRisk = Math.round(Math.min(100, 40 + (sumAbs - 3.6) * 26));
  }
  const pct = Math.min(100, Math.max(maxSingle, stackRisk));
  if (pct <= 15) return { pct, level: 'optimal', label: 'En iyi denge · Bozulma yok' };
  if (pct <= 35) return { pct, level: 'mild', label: 'Güçlü etki · Hafif risk' };
  if (pct <= 65) return { pct, level: 'warn', label: 'Dikkat · Doku/yüz bozulabilir' };
  return { pct, level: 'danger', label: 'Yüksek bozulma riski! Ağırlığı düşürün' };
}
export interface LocalGenSettings {
  checkpoint: string;
  loras: LocalLora[];
  fluxLoras?: LocalLora[];
  negativePrompt: string;
  styles: string[];
  performance: string;
  genAspect: string; // örn. "1920*1080", "768*1344" veya özel "W*H"
  useCustomSize?: boolean;
  customWidth?: number;
  customHeight?: number;
  askBeforeGen?: boolean;
  qualityTier: '1K' | '2K' | '4K' | '8K';
  cfgScale: number;
  sharpness: number;
  seed: number;
  imageNumber: number;
  inpaintMode: 'default' | 'detail' | 'modify';
  inpaintStrength: number;
  invertMask: boolean;
  erodeDilate: number;
  upscaleMode: 'Upscale (Fast 2x)' | 'Upscale (1.5x)' | 'Upscale (2x)';
  samModel: string;
}

export interface PerfModeMeta {
  id: string;
  title: string;
  short: string;
  secPerImg: number;
  qualityNote: string;
  impactNote: string;
  recommended?: boolean;
  tone: 'optimal' | 'mild' | 'warn';
}

export const PERF_META: Record<string, PerfModeMeta> = {
  Lightning: {
    id: 'Lightning',
    title: 'Çok Hızlı · Taslak (4 adım)',
    short: 'Çok hızlı (~10 sn) · Daha fazla kusur',
    secPerImg: 10,
    qualityNote: 'Hızlı fikir denemeleri için uygundur; ince detay, cilt dokusu ve ellerde kusur olasılığı yüksektir.',
    impactNote: 'Hız çok yüksek (~10 sn) ancak kalite ve detay belirgin biçimde düşer.',
    tone: 'warn',
  },
  'Extreme Speed': {
    id: 'Extreme Speed',
    title: 'Hızlı · Günlük Denge (8 adım)',
    short: 'Hızlı (~18 sn) · Orta kusur',
    secPerImg: 18,
    qualityNote: 'Hızlı sonuç verir; genel kompozisyon iyidir fakat mikro cilt ve zırh dokuları orta düzeydedir.',
    impactNote: 'Hız yüksek (~18 sn), mikro detay kalitesi önerilen moda göre biraz düşer.',
    tone: 'mild',
  },
  Speed: {
    id: 'Speed',
    title: 'En İyi Performans ve Kalite (30 adım)',
    short: 'Önerilen (~34 sn) · Az kusur, yüksek kalite',
    secPerImg: 34,
    qualityNote: 'Hız ve görsel kusursuzluk arasında en verimli dengedir; gerçekçi cilt, keskin göz ve temiz eller verir.',
    impactNote: '✓ En iyi performans-kalite dengesi (Önerilen).',
    recommended: true,
    tone: 'optimal',
  },
  Quality: {
    id: 'Quality',
    title: 'En Kusursuz · Sinematik (60 adım)',
    short: 'En yavaş (~68 sn) · En kusursuz detay',
    secPerImg: 68,
    qualityNote: 'En yüksek mikro detay, en pürüzsüz ışık geçişi ve en düşük kusur oranı; üretim süresi 2 katına çıkar.',
    impactNote: 'Performans düşer (süre ~2 kat uzar), ancak en kusursuz çıktı elde edilir.',
    tone: 'mild',
  },
};

export interface SettingImpact {
  isOptimal: boolean;
  tone: 'optimal' | 'mild' | 'warn' | 'danger';
  text: string;
}

export const FLUX_CHECKPOINT_ID = '__FLUX1_SCHNELL__';
export const FLUX_DEV_CHECKPOINT_ID = '__FLUX1_DEV__';

export function isFluxDevModel(checkpoint?: string): boolean {
  const s = (checkpoint || '').toLowerCase();
  return checkpoint === FLUX_DEV_CHECKPOINT_ID || (s.includes('flux') && s.includes('dev'));
}

export function isFluxModel(checkpoint?: string): boolean {
  const s = (checkpoint || '').toLowerCase();
  return checkpoint === FLUX_CHECKPOINT_ID || checkpoint === FLUX_DEV_CHECKPOINT_ID || s.includes('flux');
}

// Katmanlı üretimin (temiz arka plan + gölge + özne) görsel başına ek süresi, RTX 3060 Ti için saniye
// Özne ayırma ve katman birleştirme işlemcide (~8 sn); temiz arka plan seçili modelle üretilir.
export function estimateLayerSec(checkpoint: string, performance: string): number {
  const cpu = 8;
  if (isFluxDevModel(checkpoint)) {
    const m = FLUX_DEV_PERF_META[performance] || FLUX_DEV_PERF_META.Speed;
    return Math.round(cpu + m.secPerImg * 0.85); // aynı adım sayısı, ~1 MP kırpılmış bölge
  }
  if (isFluxModel(checkpoint)) return cpu + 60; // 8 adımlı FLUX.1-schnell inpaint
  if (isDmdModel(checkpoint)) return cpu + 12; // DMD 8 adım
  return cpu + 20; // SDXL 14 adım inpaint
}

export function fmtDuration(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  if (s < 60) return `~${s} sn`;
  const m = Math.floor(s / 60);
  const r = s % 60;
  return r ? `~${m} dk ${r} sn` : `~${m} dk`;
}

export function isDmdModel(checkpoint?: string): boolean {
  if (isFluxModel(checkpoint)) return false;
  const s = (checkpoint || '').toLowerCase();
  return s.includes('dmd') || s.includes('lightning') || s.includes('turbo');
}

export const FLUX_PERF_META: Record<string, PerfModeMeta> = {
  Lightning: {
    id: 'Lightning',
    title: 'Hızlı · 4 adım (FLUX · Önerilen)',
    short: 'FLUX Schnell doğal ayarı (~50 sn) · Temiz anatomi & metin',
    secPerImg: 50,
    qualityNote: 'FLUX.1-schnell mimarisi doğrudan 4 adım (CFG 0) için eğitilmiştir; hızlı, keskin ve yüksek metin/anatomi doğruluğu verir.',
    impactNote: '✓ FLUX.1-schnell için canlı testle doğrulanan en iyi mod (Önerilen · 4 adım).',
    recommended: true,
    tone: 'optimal',
  },
  'Extreme Speed': {
    id: 'Extreme Speed',
    title: 'Yüksek Detay · 8 adım (FLUX)',
    short: 'Daha uzun örnekleme (~76 sn)',
    secPerImg: 76,
    qualityNote: 'Işık geçişleri ve arka plan dokularını daha fazla işler; süre yaklaşık %50 uzar (4 adım genelde daha keskin ve tutarlıdır).',
    impactNote: 'Süre uzar (~76 sn); çoğu sahnede 4 adım daha verimlidir.',
    tone: 'mild',
  },
};

export const FLUX_DEV_PERF_META: Record<string, PerfModeMeta> = {
  Lightning: {
    id: 'Lightning',
    title: 'Hızlı · 15 adım (FLUX Dev)',
    short: 'Daha hızlı Dev üretimi (~3 dk) · Yüksek detay',
    secPerImg: 185,
    qualityNote: 'FLUX.1-dev için hızlı 15 adımlı üretim; 20 adıma yakın doku kalitesi verir ve %25 daha kısa sürer.',
    impactNote: 'Hızlı Dev modu (~3 dk) · En temiz cilt ve LoRA uyumu için 20 adım önerilir.',
    tone: 'mild',
  },
  Speed: {
    id: 'Speed',
    title: 'En İyi Denge · 20 adım (FLUX Dev · Önerilen)',
    short: 'İdeal FLUX Dev kalitesi (~4 dk) · En yüksek LoRA uyumu',
    secPerImg: 245,
    qualityNote: 'FLUX.1-dev için en ideal kalite/süre noktasıdır (20 adım · Guidance 3.5 · 512 token). Çoğu FLUX LoRA’sı bu tabanla eğitildiği için çok zengin cilt ve ışık verir.',
    impactNote: '✓ FLUX.1-dev için önerilen ideal mod (20 adım · ~4 dk).',
    recommended: true,
    tone: 'optimal',
  },
  Quality: {
    id: 'Quality',
    title: 'Ultra Detay · 30 adım (FLUX Dev)',
    short: 'En ince mikro detaylar (~6 dk) · Vitrin kalite',
    secPerImg: 365,
    qualityNote: 'Karmaşık ışık, çoklu karakter ve çok ince kumaş/cilt dokuları için 30 adımlı azami FLUX.1-dev hassasiyeti.',
    impactNote: 'Süre uzar (~6 dk); özel vitrin kareleri için idealdir.',
    tone: 'mild',
  },
};

export const DMD_PERF_META: Record<string, PerfModeMeta> = {
  Lightning: {
    id: 'Lightning',
    title: 'Hızlı · 4 adım (DMD)',
    short: 'Çok hızlı (~12 sn) · Taslak kalite',
    secPerImg: 12,
    qualityNote: 'DMD modelinin en hızlı 4 adımlık üretimidir; hızlı deneme ve fikir taraması için idealdir.',
    impactNote: 'Çok hızlı (~12 sn) · Daha keskin detay ve pürüzsüz cilt için 8 adım önerilir.',
    tone: 'mild',
  },
  'Extreme Speed': {
    id: 'Extreme Speed',
    title: 'Kaliteli · 8 adım (DMD · Önerilen)',
    short: 'En iyi DMD kalitesi (~15 sn) · Az kusur',
    secPerImg: 15,
    qualityNote: 'DMD mimarisinin desteklediği en yüksek detay ve en temiz cilt/anatomi seviyesidir (8 adım · LCM Karras · CFG 1.2).',
    impactNote: '✓ DMD modeli için canlı testle doğrulanan en iyi mod (Önerilen · 8 adım).',
    recommended: true,
    tone: 'optimal',
  },
};

/** Canlı RTX 3060 Ti adım karşılaştırmasıyla belirlenen her modelin en verimli varsayılan adım modu */
export function getDefaultPerfForModel(checkpoint?: string): string {
  const s = (checkpoint || '').toLowerCase();
  if (isFluxDevModel(checkpoint)) return 'Speed'; // 20 adım (FLUX.1-dev ideal kalite/süre)
  if (isFluxModel(checkpoint)) return 'Lightning'; // 4 adım (FLUX Schnell doğal ayarı)
  if (isDmdModel(checkpoint)) return 'Extreme Speed'; // 8 adım (DMD en temiz sonuç)
  if (s.includes('dream art fusion') || s.includes('realisticstockphoto')) return 'Quality'; // 60 adım belirgin kalite sıçraması
  return 'Speed'; // Juggernaut: 30 adım en verimli kalite/hız
}

export function getModelPerfList(checkpoint: string, available?: string[]): PerfModeMeta[] {
  const avail = available?.length ? available : ['Lightning', 'Extreme Speed', 'Speed', 'Quality'];
  if (isFluxDevModel(checkpoint)) {
    return ['Lightning', 'Speed', 'Quality'].map((id) => FLUX_DEV_PERF_META[id]);
  }
  if (isFluxModel(checkpoint)) {
    return ['Lightning', 'Extreme Speed'].map((id) => FLUX_PERF_META[id]);
  }
  if (isDmdModel(checkpoint)) {
    return ['Lightning', 'Extreme Speed'].map((id) => DMD_PERF_META[id]);
  }
  const best = getDefaultPerfForModel(checkpoint);
  return ['Lightning', 'Extreme Speed', 'Speed', 'Quality']
    .filter((id) => avail.includes(id))
    .map((id) => ({
      ...PERF_META[id],
      recommended: id === best,
      tone: id === best ? 'optimal' : PERF_META[id].tone,
      impactNote: id === best ? `✓ Bu model için canlı testle seçilen en verimli mod (${PERF_META[id].title}).` : PERF_META[id].impactNote,
    }));
}

export function normalizePerfForModel(checkpoint: string, currentPerf: string): string {
  if (isFluxDevModel(checkpoint)) {
    return ['Lightning', 'Speed', 'Quality'].includes(currentPerf) ? currentPerf : 'Speed';
  }
  if (isFluxModel(checkpoint)) {
    return currentPerf === 'Extreme Speed' ? 'Extreme Speed' : 'Lightning';
  }
  if (isDmdModel(checkpoint)) {
    return currentPerf === 'Lightning' ? 'Lightning' : 'Extreme Speed';
  }
  return ['Lightning', 'Extreme Speed', 'Speed', 'Quality'].includes(currentPerf) ? currentPerf : getDefaultPerfForModel(checkpoint);
}

export function evaluateSettingsImpact(s: LocalGenSettings, status?: LocalStatus | null) {
  const fluxDev = isFluxDevModel(s.checkpoint);
  const flux = isFluxModel(s.checkpoint);
  const dmd = isDmdModel(s.checkpoint);
  const effPerf = normalizePerfForModel(s.checkpoint, s.performance);
  const bestForModel = getDefaultPerfForModel(s.checkpoint);
  const perfMeta = fluxDev
    ? (FLUX_DEV_PERF_META[effPerf] || FLUX_DEV_PERF_META.Speed)
    : flux
      ? (FLUX_PERF_META[effPerf] || FLUX_PERF_META.Lightning)
      : dmd
        ? (DMD_PERF_META[effPerf] || DMD_PERF_META['Extreme Speed'])
        : (PERF_META[effPerf] || PERF_META.Speed);
  const perf: SettingImpact = {
    isOptimal: effPerf === bestForModel,
    tone: effPerf === bestForModel ? 'optimal' : perfMeta.tone,
    text: effPerf === bestForModel ? `✓ Bu model için en verimli adım modu (${perfMeta.title}).` : perfMeta.impactNote,
  };

  if (flux) {
    const activeFluxLoras = (s.fluxLoras || []).filter((l) => l.enabled);
    const fluxStack = computeStackDistortion(activeFluxLoras, status?.fluxLoraProfiles);
    const estSecPerImg = perfMeta.secPerImg + activeFluxLoras.length * 2;
    const warnings: string[] = [];
    if (!perf.isOptimal) warnings.push(perf.text);
    if (fluxStack.level === 'danger' || fluxStack.level === 'warn') {
      warnings.push(`⚠ FLUX LoRA bozulma riski %${fluxStack.pct} — ${fluxStack.label}.`);
    }
    return {
      perf,
      cfg: { isOptimal: true, tone: 'optimal' as const, text: '✓ FLUX.1-schnell CFG 0 (otomatik) ile çalışır.' },
      sharp: { isOptimal: true, tone: 'optimal' as const, text: '✓ FLUX doğal keskinlik profili etkin.' },
      styles: { isOptimal: true, tone: 'optimal' as const, text: '✓ FLUX kendi T5-XXL metin anlayışını kullanır.' },
      loras: {
        isOptimal: true,
        tone: 'optimal' as const,
        text: activeFluxLoras.length
          ? `✓ ${activeFluxLoras.length} FLUX LoRA aktif (SDXL LoRA’ları otomatik kapalı).`
          : '✓ Yalnızca FLUX.1-schnell temel motoru (SDXL LoRA’ları otomatik kapalı).',
      },
      stackRisk: fluxStack,
      estSecPerImg,
      isOptimal: warnings.length === 0,
      warnings,
    };
  }

  let cfg: SettingImpact;
  if (s.cfgScale >= 4.0 && s.cfgScale <= 5.5) {
    cfg = { isOptimal: true, tone: 'optimal', text: '✓ En iyi aralık (4.0–5.5): doğal ışık ve gerçekçi cilt dokusu.' };
  } else if (s.cfgScale < 4.0) {
    cfg = { isOptimal: false, tone: 'warn', text: '⚠ CFG düşük: isteme uyum zayıflar, sahne soluk/bulanık çıkabilir.' };
  } else if (s.cfgScale <= 7.0) {
    cfg = { isOptimal: false, tone: 'mild', text: 'Kontrast ve isteme bağlılık artar; cilt biraz sertleşebilir.' };
  } else {
    cfg = { isOptimal: false, tone: 'danger', text: '⚠ CFG çok yüksek: renk yanması, aşırı kontrast ve bozulma oluşur.' };
  }

  let sharp: SettingImpact;
  if (s.sharpness >= 1.5 && s.sharpness <= 2.5) {
    sharp = { isOptimal: true, tone: 'optimal', text: '✓ En iyi optik netlik (önerilen: 2.0).' };
  } else if (s.sharpness < 1.5) {
    sharp = { isOptimal: false, tone: 'mild', text: 'Yumuşak doku: ince mikro detaylar biraz geride kalır.' };
  } else if (s.sharpness <= 4.0) {
    sharp = { isOptimal: false, tone: 'mild', text: 'Yüksek keskinlik: kenarlar sertleşir.' };
  } else {
    sharp = { isOptimal: false, tone: 'warn', text: '⚠ Aşırı keskinlik: görselde kumlanma ve yapay kenar oluşur.' };
  }

  const coreStyles = ['Fooocus V2', 'Fooocus Enhance', 'Fooocus Sharp'];
  const hasCoreStyles = coreStyles.every((st) => s.styles.includes(st));
  const styles: SettingImpact = hasCoreStyles
    ? { isOptimal: true, tone: 'optimal', text: '✓ Önerilen kalite stilleri (Fooocus V2, Enhance, Sharp) açık.' }
    : { isOptimal: false, tone: 'warn', text: '⚠ Önerilen Fooocus kalite stilleri eksik — ışık ve detay kalitesi düşebilir.' };

  const stackRisk = computeStackDistortion(s.loras, status?.loraProfiles);
  const activeLoraCnt = s.loras.filter((l) => l.enabled).length;
  const loraSecExtra = Math.max(0, activeLoraCnt - 5) * 1.5;
  const loras: SettingImpact = stackRisk.level === 'optimal' && activeLoraCnt >= 3
    ? { isOptimal: true, tone: 'optimal', text: `✓ En iyi LoRA dengesi (${activeLoraCnt} aktif · bozulma %${stackRisk.pct}).` }
    : stackRisk.level === 'danger' || stackRisk.level === 'warn'
      ? { isOptimal: false, tone: stackRisk.level, text: `⚠ Bozulma riski %${stackRisk.pct} — ${stackRisk.label}.` }
      : { isOptimal: false, tone: 'mild', text: `${activeLoraCnt} aktif LoRA · Bozulma %${stackRisk.pct}.` };

  const hasNegEmb = (s.negativePrompt || '').includes('embedding:negativeXL_D') && (s.negativePrompt || '').includes('embedding:NEGATIVE_HANDS');
  const embeddings: SettingImpact = hasNegEmb
    ? { isOptimal: true, tone: 'optimal', text: '✓ Negatif kalite ve el koruma gömmeleri aktif.' }
    : { isOptimal: false, tone: 'warn', text: '⚠ El ve anatomi koruma gömmeleri (NEGATIVE_HANDS / negativeXL_D) eksik.' };

  const isOptimal = perf.isOptimal && cfg.isOptimal && sharp.isOptimal && styles.isOptimal && loras.isOptimal && embeddings.isOptimal;
  const warnings = [perf, cfg, sharp, styles, loras, embeddings].filter((x) => !x.isOptimal).map((x) => x.text);
  const estSecPerImg = Math.round(perfMeta.secPerImg + loraSecExtra);

  return { perf, cfg, sharp, styles, loras, embeddings, stackRisk, isOptimal, warnings, estSecPerImg };
}

export const DEFAULT_LOCAL_SETTINGS: LocalGenSettings = {
  checkpoint: '',
  loras: [],
  negativePrompt: 'embedding:negativeXL_D, embedding:NEGATIVE_HANDS, embedding:DeepNegative_xl_v1, lowres, blurry, plastic skin, airbrushed, waxy, jpeg artifacts, watermark, text, signature, deformed, bad anatomy, extra fingers, mutated hands',
  styles: ['Fooocus V2', 'Fooocus Enhance', 'Fooocus Sharp'],
  performance: 'Speed',
  genAspect: '1152*896', // Fooocus 2.5 resmî fabrika varsayılan çözünürlüğü (9:7 · 1.03 MP)
  useCustomSize: false,
  customWidth: 1152,
  customHeight: 896,
  askBeforeGen: true,
  qualityTier: '1K',
  cfgScale: 4.5,
  sharpness: 2.0,
  seed: -1,
  imageNumber: 1,
  inpaintMode: 'default',
  inpaintStrength: 1.0,
  invertMask: false,
  erodeDilate: 0,
  upscaleMode: 'Upscale (Fast 2x)',
  samModel: 'vit_b',
};

export interface LoraComboPreset {
  id: string;
  name: string;
  tag: string;
  desc: string;
  target: 'flux' | 'sdxl';
  aspect: string;
  loras: LocalLora[];
  samplePrompt: string;
}

export const FLUX_LORA_COMBOS: LoraComboPreset[] = [
  {
    id: 'flux_combo_hyper_skin',
    name: 'Hiper Gerçekçi Cilt ve Portre Dokusu',
    tag: 'Cilt · Portre · Doğal Işık',
    desc: 'Gözenekli doğal cilt, ince çiller, keskin gözler ve sıfır bulanıklık — portreler için en temiz FLUX ikilisi.',
    target: 'flux',
    aspect: '832*1024',
    loras: [
      { enabled: true, name: 'FLUX_Super_Realism.safetensors', weight: 0.55 },
      { enabled: true, name: 'FLUX_AntiBlur_Sharpness.safetensors', weight: 0.45 },
    ],
    samplePrompt: 'Super Realism, intimate editorial 85mm portrait of a copper-haired woman with vivid green eyes, natural skin pores, subtle freckles, fine eyelashes, soft directional golden window light, razor sharp focus, magazine photography',
  },
  {
    id: 'flux_combo_cinematic_atmo',
    name: 'Sinematik Atmosfer ve Gece Işığı',
    tag: 'Atmosfer · Gece · Sinema',
    desc: 'Yağmurlu şehir geceleri, neon/sokak lambası yansımaları ve derin sinema renk tonlaması.',
    target: 'flux',
    aspect: '1152*768',
    loras: [
      { enabled: true, name: 'FLUX_UltraRealism_v2.safetensors', weight: 0.55 },
      { enabled: true, name: 'FLUX_AntiBlur_Sharpness.safetensors', weight: 0.40 },
    ],
    samplePrompt: 'Ultra Realism, wide cinematic night scene of a stylish woman in a long crimson trench coat standing on a misty rain-slicked European street, warm amber streetlamp bokeh, deep atmospheric shadows, 35mm cinema photography',
  },
  {
    id: 'flux_combo_fantasy_atmosphere',
    name: 'Fantastik Atmosfer ve Masalsı Işık',
    tag: 'Fantastik · Konsept · Işık',
    desc: 'Büyülü orman, zırhlı kahraman, ateşböcekleri ve masalsı sinematik atmosfer.',
    target: 'flux',
    aspect: '1152*768',
    loras: [
      { enabled: true, name: 'FLUX_FrostingLane_Artistic.safetensors', weight: 0.60 },
      { enabled: true, name: 'FLUX_UltraRealism_v2.safetensors', weight: 0.35 },
    ],
    samplePrompt: 'frstngln, Ultra Realism, breathtaking fantasy cinema still of an armored frost warrior queen standing on a snowy cliff overlooking a glowing ancient citadel under aurora borealis, volumetric rim lighting, extraordinary detail',
  },
];

export const SDXL_LORA_COMBOS: LoraComboPreset[] = [
  {
    id: 'sdxl_combo_master',
    name: 'En Dengeli Cilt, Göz ve El Paketi (Önerilen)',
    tag: 'SDXL · Genel · Sıfır Bozulma',
    desc: '6 kalibre edilmiş SDXL LoRA ile doğal cilt gözenekleri, keskin gözler, düzgün eller ve sinematik ışık.',
    target: 'sdxl',
    aspect: '832*1216',
    loras: [
      { enabled: true, name: 'add-detail-xl.safetensors', weight: 0.55 },
      { enabled: true, name: 'JuggerCineXL2.safetensors', weight: 0.45 },
      { enabled: true, name: 'DetailedEyes_V3.safetensors', weight: 0.40 },
      { enabled: true, name: 'polyhedron_skin_hands_eyes_xl.safetensors', weight: 0.35 },
      { enabled: true, name: 'detailed_hands_xl.safetensors', weight: 0.35 },
      { enabled: true, name: 'great_lighting.safetensors', weight: 0.30 },
    ],
    samplePrompt: 'full body candid 85mm photograph of a stylish woman with copper red hair and emerald green eyes in a chic black mini dress and strappy heels on a European cobblestone street at dusk, natural skin pores, warm golden bokeh',
  },
  {
    id: 'sdxl_combo_closeup_skin',
    name: 'Ultra Doğal Cilt Dokusu ve Yakın Portre',
    tag: 'SDXL · Cilt · Yakın Plan',
    desc: 'Plastik görünümü sıfıra indirip gerçekçi gözenek, kirpik ve göz iris netliğine odaklanır.',
    target: 'sdxl',
    aspect: '896*1152',
    loras: [
      { enabled: true, name: 'polyhedron_skin_hands_eyes_xl.safetensors', weight: 0.45 },
      { enabled: true, name: 'DetailedEyes_V3.safetensors', weight: 0.45 },
      { enabled: true, name: 'detailed_hands_xl.safetensors', weight: 0.35 },
      { enabled: true, name: 'great_lighting.safetensors', weight: 0.35 },
    ],
    samplePrompt: 'intimate 85mm close-up portrait of a natural young woman with freckles and messy dark hair near a sunlit window, unretouched authentic skin pores, sharp expressive eyes, soft warm natural light',
  },
  {
    id: 'sdxl_combo_night_chiaroscuro',
    name: 'Sinematik Gece, Yağmur ve Derin Gölge',
    tag: 'SDXL · Gece · Chiaroscuro',
    desc: 'Dramatik kontrast, neon/sokak lambası parlaması ve derin sinema gölgeleri.',
    target: 'sdxl',
    aspect: '1344*768',
    loras: [
      { enabled: true, name: 'JuggerCineXL2.safetensors', weight: 0.55 },
      { enabled: true, name: 'dark_chiaroscuro_xl.safetensors', weight: 0.40 },
      { enabled: true, name: 'add-detail-xl.safetensors', weight: 0.45 },
      { enabled: true, name: 'great_lighting.safetensors', weight: 0.30 },
    ],
    samplePrompt: 'cinematic 35mm night photography of a mysterious woman in a dark wool coat holding an umbrella on a rain-slicked neon city boulevard, dramatic chiaroscuro rim lighting, atmospheric reflections, film grain',
  },
  {
    id: 'sdxl_combo_daylight_fashion',
    name: 'Doğal Gün Işığı Moda ve Boydan Çekim',
    tag: 'SDXL · Moda · Gün Işığı',
    desc: 'Temiz el/ayak anatomisi, doğal kumaş kıvrımları ve yumuşak açık hava güneş ışığı.',
    target: 'sdxl',
    aspect: '832*1216',
    loras: [
      { enabled: true, name: 'great_lighting.safetensors', weight: 0.45 },
      { enabled: true, name: 'polyhedron_skin_hands_eyes_xl.safetensors', weight: 0.35 },
      { enabled: true, name: 'detailed_hands_xl.safetensors', weight: 0.40 },
      { enabled: true, name: 'add-detail-xl.safetensors', weight: 0.40 },
    ],
    samplePrompt: 'full body editorial fashion photo of a stylish woman in a fitted summer dress and heeled sandals walking along a sunlit Mediterranean stone street, warm afternoon sunbeams, natural skin and crisp linen texture',
  },
  {
    id: 'sdxl_combo_epic_fantasy',
    name: 'Epik Fantastik, Zırh ve Büyülü Atmosfer',
    tag: 'SDXL · Fantastik · Zırh',
    desc: 'Zırh oyma detayları, büyülü parıltı ve epik sinematik fantastik derinlik.',
    target: 'sdxl',
    aspect: '832*1216',
    loras: [
      { enabled: true, name: 'SDXLFaeTastic2400.safetensors', weight: 0.55 },
      { enabled: true, name: 'dark_chiaroscuro_xl.safetensors', weight: 0.35 },
      { enabled: true, name: 'add-detail-xl.safetensors', weight: 0.50 },
      { enabled: true, name: 'JuggerCineXL2.safetensors', weight: 0.35 },
    ],
    samplePrompt: 'cinematic dark fantasy portrait of a frost-kissed Nordic warrior queen in intricately engraved silver armor and fur cloak, falling snow, dramatic icy rim lighting, piercing blue eyes, museum-grade detail',
  },
  {
    id: 'sdxl_combo_sharp_scifi',
    name: 'Süper Keskin Mimari ve Bilimkurgu',
    tag: 'SDXL · Bilimkurgu · Mimari',
    desc: 'Yüksek mikro detay, keskin kenarlar ve geniş sinematik perspektif.',
    target: 'sdxl',
    aspect: '1344*768',
    loras: [
      { enabled: true, name: 'add-detail-xl.safetensors', weight: 0.65 },
      { enabled: true, name: 'JuggerCineXL2.safetensors', weight: 0.50 },
      { enabled: true, name: 'great_lighting.safetensors', weight: 0.35 },
    ],
    samplePrompt: 'breathtaking photorealistic wide 16:9 science fiction scene of a weathered astronaut kneeling on the red rocky surface of Mars gazing down into a glowing terraced ancient city beneath the canyon, dramatic sunset shadows',
  },
  {
    id: 'sdxl_combo_pure_art',
    name: 'Saf Temel Model (LoRA Kapalı · Tablo / Doğa)',
    tag: 'SDXL · İllüstrasyon · Saf',
    desc: 'Suluboya, guaj, geleneksel doğa resmi ve illüstrasyonlarda fotoğraf LoRA’larının stil bozmasını önler.',
    target: 'sdxl',
    aspect: '1152*896',
    loras: [],
    samplePrompt: 'ethereal Chinese Shan Shui mountain landscape painting, three soaring misty limestone peaks crowned with ancient curved-roof monasteries connected by narrow wooden bridges over a turquoise sea of clouds, delicate watercolor brushwork',
  },
];

export const MODEL_SPECIFIC_COMBOS: Record<string, LoraComboPreset[]> = {
  flux: FLUX_LORA_COMBOS,
  dmd: [
    {
      id: 'dmd_raw_street',
      name: 'DMD Saf 35mm Ham Sokak Fotoğrafı (Önerilen)',
      tag: 'DMD · 8 adım · LoRA Kapalı',
      desc: 'DMD’nin damıtılmış ham gerçekçiliğini bozmadan sıfır yapaylıkta sokak fotoğrafı üretir.',
      target: 'sdxl',
      aspect: '832*1216',
      loras: [],
      samplePrompt: 'raw candid 35mm street photograph of a natural young woman with green eyes and messy dark hair standing on a city sidewalk at dusk, casual fitted jacket and jeans, unretouched natural skin pores, authentic lens grain',
    },
    {
      id: 'dmd_night_flash',
      name: 'DMD Gece Flaşlı Doğal Portre',
      tag: 'DMD · 8 adım · Gece Flaş',
      desc: 'Gece sokakta doğrudan flaş ışığıyla belgesel tarzı ultra gerçekçi portre (hafif göz/ışık desteği).',
      target: 'sdxl',
      aspect: '896*1152',
      loras: [
        { enabled: true, name: 'DetailedEyes_V3.safetensors', weight: 0.25 },
        { enabled: true, name: 'great_lighting.safetensors', weight: 0.20 },
      ],
      samplePrompt: 'raw candid 35mm night flash portrait of a stylish brunette woman leaning against a brick bar entrance at midnight, natural skin shine, subtle freckles, authentic documentary photography, sharp eyes',
    },
    {
      id: 'dmd_full_fashion',
      name: 'DMD Boydan Gece Sokak & Topuklu',
      tag: 'DMD · 8 adım · Boydan',
      desc: '8 adımda ~14 saniyede tepeden tırnağa pürüzsüz cilt, doğal sokak ışığı ve temiz topuklular.',
      target: 'sdxl',
      aspect: '832*1216',
      loras: [
        { enabled: true, name: 'detailed_hands_xl.safetensors', weight: 0.25 },
      ],
      samplePrompt: 'full body shot from head to toe including feet and heels, a stylish woman with copper red hair and green eyes wearing a chic black mini dress and strappy heels standing on a wet European cobblestone street at night, warm streetlamp glow, raw candid 85mm photo',
    },
    {
      id: 'dmd_window_portrait',
      name: 'DMD Altın Saat Pencere Portresi',
      tag: 'DMD · 8 adım · Yakın Plan',
      desc: 'Yumuşak gün batımı pencere ışığında rötuşsuz, gözenekli ve çok samimi yakın portre.',
      target: 'sdxl',
      aspect: '896*1152',
      loras: [
        { enabled: true, name: 'DetailedEyes_V3.safetensors', weight: 0.25 },
      ],
      samplePrompt: 'intimate raw 50mm portrait of a natural young woman near a sunlit apartment window during golden hour, messy hair catching warm sunlight, authentic skin texture and light freckles, natural expression, zero airbrushing',
    },
    {
      id: 'dmd_rain_neon',
      name: 'DMD Yağmurlu Neon Akşamı',
      tag: 'DMD · 8 adım · Atmosfer',
      desc: 'Yağmur damlaları, ıslak asfalt neon yansımaları ve sinematik gece derinliği.',
      target: 'sdxl',
      aspect: '1344*768',
      loras: [
        { enabled: true, name: 'JuggerCineXL2.safetensors', weight: 0.25 },
      ],
      samplePrompt: 'candid 35mm cinematic night shot of a woman in a dark trench coat holding an umbrella on a rain-slicked neon city street, glowing puddles, authentic misty night atmosphere, natural skin and wet hair strands',
    },
    {
      id: 'dmd_studio_raw',
      name: 'DMD Ham Stüdyo Editoryal',
      tag: 'DMD · 8 adım · Stüdyo',
      desc: 'Minimalist stüdyo ışığında gerçekçi kumaş ve ten dokusuyla hızlı editoryal çekim.',
      target: 'sdxl',
      aspect: '832*1216',
      loras: [
        { enabled: true, name: 'add-detail-xl.safetensors', weight: 0.25 },
        { enabled: true, name: 'detailed_hands_xl.safetensors', weight: 0.25 },
      ],
      samplePrompt: 'raw editorial studio photograph of a confident woman wearing a tailored charcoal blazer and black trousers against a textured concrete studio wall, directional softbox key light, crisp natural fabric and skin detail',
    },
  ],
  ragnarok: [
    {
      id: 'rag_master_portrait',
      name: 'Ragnarok Dengeli Portre & Boydan (Önerilen)',
      tag: 'Ragnarok · 30 adım · 6 LoRA',
      desc: 'Juggernaut XL Ragnarok için kalibre edilmiş 6’lı LoRA dengesi — gerçekçi cilt, göz ve eller.',
      target: 'sdxl',
      aspect: '832*1216',
      loras: [
        { enabled: true, name: 'add-detail-xl.safetensors', weight: 0.55 },
        { enabled: true, name: 'JuggerCineXL2.safetensors', weight: 0.45 },
        { enabled: true, name: 'DetailedEyes_V3.safetensors', weight: 0.40 },
        { enabled: true, name: 'polyhedron_skin_hands_eyes_xl.safetensors', weight: 0.35 },
        { enabled: true, name: 'detailed_hands_xl.safetensors', weight: 0.35 },
        { enabled: true, name: 'great_lighting.safetensors', weight: 0.30 },
      ],
      samplePrompt: 'full body candid 85mm photograph of a stylish woman with auburn hair and emerald green eyes in a chic fitted black dress and strappy heels on a European boulevard at twilight, warm golden bokeh, natural skin pores',
    },
    {
      id: 'rag_night_chiaroscuro',
      name: 'Ragnarok Sinematik Gece & Derin Gölge',
      tag: 'Ragnarok · 30 adım · Sinema',
      desc: 'JuggerCineXL2 + Chiaroscuro ile karanlık, dramatik ışık-gölge sinema kareleri.',
      target: 'sdxl',
      aspect: '1344*768',
      loras: [
        { enabled: true, name: 'JuggerCineXL2.safetensors', weight: 0.55 },
        { enabled: true, name: 'dark_chiaroscuro_xl.safetensors', weight: 0.40 },
        { enabled: true, name: 'add-detail-xl.safetensors', weight: 0.45 },
        { enabled: true, name: 'great_lighting.safetensors', weight: 0.30 },
      ],
      samplePrompt: 'cinematic 35mm night photography of a mysterious woman in a long wool coat under glowing rain-soaked streetlamps, dramatic chiaroscuro rim lighting, deep atmospheric shadows, rich film texture',
    },
    {
      id: 'rag_epic_fantasy',
      name: 'Ragnarok Epik Fantastik & Zırhlı Savaşçı',
      tag: 'Ragnarok · 30 adım · Fantastik',
      desc: 'FaeTastic + Chiaroscuro ile zırh oymaları, kar fırtınası ve sinematik fantastik derinlik.',
      target: 'sdxl',
      aspect: '832*1216',
      loras: [
        { enabled: true, name: 'SDXLFaeTastic2400.safetensors', weight: 0.55 },
        { enabled: true, name: 'dark_chiaroscuro_xl.safetensors', weight: 0.35 },
        { enabled: true, name: 'add-detail-xl.safetensors', weight: 0.50 },
        { enabled: true, name: 'JuggerCineXL2.safetensors', weight: 0.35 },
      ],
      samplePrompt: 'cinematic dark fantasy portrait of a frost-kissed Nordic warrior woman in intricately engraved silver armor and fur cloak, piercing cerulean eyes, falling snowflakes, dramatic icy rim lighting, extraordinary surface detail',
    },
    {
      id: 'rag_scifi_wide',
      name: 'Ragnarok Geniş Bilimkurgu & Mimari (16:9)',
      tag: 'Ragnarok · 30 adım · 16:9',
      desc: 'Geniş sinematik kompozisyonlarda maksimum mikro detay ve gerçekçi perspektif.',
      target: 'sdxl',
      aspect: '1344*768',
      loras: [
        { enabled: true, name: 'add-detail-xl.safetensors', weight: 0.65 },
        { enabled: true, name: 'JuggerCineXL2.safetensors', weight: 0.50 },
        { enabled: true, name: 'great_lighting.safetensors', weight: 0.35 },
      ],
      samplePrompt: 'breathtaking photorealistic wide 16:9 science fiction scene of a weathered astronaut kneeling beside a rocky canyon on Mars gazing down into an illuminated historic European city far below at night, dramatic sunset shadows on red rocks',
    },
    {
      id: 'rag_oil_concept',
      name: 'Ragnarok Sinematik Yağlıboya & Konsept',
      tag: 'Ragnarok · 30 adım · Sanatsal',
      desc: 'Zengin fırça dokusu, kızıl gün batımı ve sinematik konsept sanat estetiği.',
      target: 'sdxl',
      aspect: '1152*896',
      loras: [
        { enabled: true, name: 'SDXLFaeTastic2400.safetensors', weight: 0.45 },
        { enabled: true, name: 'dark_chiaroscuro_xl.safetensors', weight: 0.35 },
      ],
      samplePrompt: 'cinematic dry-brush oil painting of a solitary traveler standing on a rugged cliff beside a warm flickering campfire beneath an ancient twisted pine overlooking misty crimson mountains and a giant setting sun',
    },
    {
      id: 'rag_pure_art',
      name: 'Ragnarok Saf İllüstrasyon & Doğa (LoRA Kapalı)',
      tag: 'Ragnarok · 30 adım · LoRA Yok',
      desc: 'Suluboya, guaj, geleneksel doğa resmi ve afiş illüstrasyonlarında saf temel model.',
      target: 'sdxl',
      aspect: '1152*896',
      loras: [],
      samplePrompt: 'ethereal Chinese Shan Shui mountain landscape painting, three soaring misty limestone peaks crowned with ancient curved-roof monasteries connected by narrow wooden bridges over a turquoise sea of clouds, delicate watercolor brushwork',
    },
  ],
  dreamart: [
    {
      id: 'daf_night_gallery',
      name: 'Dream Art Gece Sokak Boydan Moda (60 Adım)',
      tag: 'Dream Art · 60 adım · Galeri',
      desc: '60 adımda ıslak kaldırım yansımaları, kadife elbise dokusu ve keskin topuklularla zirve kalite.',
      target: 'sdxl',
      aspect: '832*1216',
      loras: [
        { enabled: true, name: 'add-detail-xl.safetensors', weight: 0.50 },
        { enabled: true, name: 'DetailedEyes_V3.safetensors', weight: 0.40 },
        { enabled: true, name: 'detailed_hands_xl.safetensors', weight: 0.35 },
        { enabled: true, name: 'great_lighting.safetensors', weight: 0.35 },
      ],
      samplePrompt: 'full body shot from head to toe including feet and heels, a stunning red-haired woman with emerald green eyes wearing a chic emerald velvet mini dress and elegant strappy high heels on a wet glowing European cobblestone street at night, warm golden reflections, 85mm full frame photography',
    },
    {
      id: 'daf_golden_silk',
      name: 'Dream Art Altın Saat İpek Portre',
      tag: 'Dream Art · 60 adım · Işık',
      desc: 'Sıcak gün batımı arka ışığında ipek elbise ve zarif portre estetiği.',
      target: 'sdxl',
      aspect: '1344*768',
      loras: [
        { enabled: true, name: 'JuggerCineXL2.safetensors', weight: 0.40 },
        { enabled: true, name: 'DetailedEyes_V3.safetensors', weight: 0.40 },
        { enabled: true, name: 'great_lighting.safetensors', weight: 0.40 },
      ],
      samplePrompt: 'cinematic golden sunset portrait of an elegant woman wearing an intricately embroidered champagne silk dress in a historic courtyard, glowing rim light through hair strands, soft bokeh architecture, crisp skin texture',
    },
    {
      id: 'daf_fantasy_empress',
      name: 'Dream Art Büyülü Fantastik İmparatoriçe',
      tag: 'Dream Art · 60 adım · Fantastik',
      desc: 'Dream Art’ın zengin renk geçişleriyle masalsı fantastik sahneler ve mücevher detayları.',
      target: 'sdxl',
      aspect: '832*1216',
      loras: [
        { enabled: true, name: 'SDXLFaeTastic2400.safetensors', weight: 0.50 },
        { enabled: true, name: 'add-detail-xl.safetensors', weight: 0.45 },
        { enabled: true, name: 'DetailedEyes_V3.safetensors', weight: 0.35 },
      ],
      samplePrompt: 'ethereal fantasy portrait of a mystical empress wearing a gilded midnight-blue gown and delicate silver crown standing in a glowing bioluminescent garden at twilight, floating golden embers, rich painterly realism',
    },
    {
      id: 'daf_luxury_studio',
      name: 'Dream Art Lüks Stüdyo Kadife Abiye',
      tag: 'Dream Art · 60 adım · Stüdyo',
      desc: 'Rembrandt stüdyo aydınlatması ve ipeksi kontrastla dergi kapağı portresi.',
      target: 'sdxl',
      aspect: '896*1152',
      loras: [
        { enabled: true, name: 'polyhedron_skin_hands_eyes_xl.safetensors', weight: 0.40 },
        { enabled: true, name: 'DetailedEyes_V3.safetensors', weight: 0.40 },
        { enabled: true, name: 'JuggerCineXL2.safetensors', weight: 0.40 },
      ],
      samplePrompt: 'high fashion editorial studio portrait of a glamorous woman wearing a sculpted black velvet evening dress and subtle diamond earrings, soft Rembrandt key lighting, luminous skin and sharp expressive eyes',
    },
    {
      id: 'daf_moonlit_garden',
      name: 'Dream Art Ay Işığı ve Atmosferik Doğa',
      tag: 'Dream Art · 60 adım · Atmosfer',
      desc: 'Hafif sis, ay ışığı yansımaları ve sakin sinematik gece atmosferi.',
      target: 'sdxl',
      aspect: '1152*896',
      loras: [
        { enabled: true, name: 'SDXLFaeTastic2400.safetensors', weight: 0.40 },
        { enabled: true, name: 'great_lighting.safetensors', weight: 0.35 },
      ],
      samplePrompt: 'poetic midnight Japanese stone courtyard with a tranquil koi pond reflecting a bright full moon, warm glowing stone lantern, crimson maple leaves floating on misty water, atmospheric fine art photography',
    },
    {
      id: 'daf_dark_gothic',
      name: 'Dream Art Gotik Dramatik Portre',
      tag: 'Dream Art · 60 adım · Dramatik',
      desc: 'Koyu arka plan üzerinde yüksek kontrastlı ışık ve keskin detay.',
      target: 'sdxl',
      aspect: '832*1216',
      loras: [
        { enabled: true, name: 'dark_chiaroscuro_xl.safetensors', weight: 0.45 },
        { enabled: true, name: 'add-detail-xl.safetensors', weight: 0.45 },
        { enabled: true, name: 'DetailedEyes_V3.safetensors', weight: 0.35 },
      ],
      samplePrompt: 'ethereal gothic portrait of a pale dark-eyed woman in ornate black lace surrounded by delicate crimson butterflies emerging into a pitch black background, dramatic soft rim lighting, intricate ring details',
    },
  ],
  stockphoto: [
    {
      id: 'rsp_closeup_skin',
      name: 'Stock Photo Doğal Cilt & Yakın Portre (60 Adım)',
      tag: 'Stock Photo · 60 adım · Cilt',
      desc: '60 adımda en gerçekçi gözenek, kirpik ve doğal fotoğraf makinesi renk doğruluğu.',
      target: 'sdxl',
      aspect: '896*1152',
      loras: [
        { enabled: true, name: 'polyhedron_skin_hands_eyes_xl.safetensors', weight: 0.40 },
        { enabled: true, name: 'DetailedEyes_V3.safetensors', weight: 0.40 },
        { enabled: true, name: 'great_lighting.safetensors', weight: 0.35 },
      ],
      samplePrompt: 'authentic 85mm full frame natural daylight portrait of a smiling woman with natural freckles and warm hazel eyes in a sunlit café, unretouched realistic skin pores, subtle depth of field, commercial editorial quality',
    },
    {
      id: 'rsp_night_fullbody',
      name: 'Stock Photo Gece Sokak Boydan Siyah Elbise',
      tag: 'Stock Photo · 60 adım · Boydan',
      desc: 'Canlı testte 60 adımda en keskin siyah kumaş kıvrımları ve temiz bilek/topuklu veren ayar.',
      target: 'sdxl',
      aspect: '832*1216',
      loras: [
        { enabled: true, name: 'add-detail-xl.safetensors', weight: 0.45 },
        { enabled: true, name: 'DetailedEyes_V3.safetensors', weight: 0.35 },
        { enabled: true, name: 'detailed_hands_xl.safetensors', weight: 0.40 },
        { enabled: true, name: 'great_lighting.safetensors', weight: 0.30 },
      ],
      samplePrompt: 'full body commercial fashion photograph from head to toe including feet and heels, a stylish red-haired woman with green eyes wearing a fitted black mini dress and black strappy heels on a lit European street at dusk, sharp optical clarity',
    },
    {
      id: 'rsp_mediterranean',
      name: 'Stock Photo Akdeniz Gün Işığı Yaşam Tarzı',
      tag: 'Stock Photo · 60 adım · Gün Işığı',
      desc: 'Sıcak güneş ışığı, doğal tatil/moda çekimi ve tertemiz açık hava renkleri.',
      target: 'sdxl',
      aspect: '832*1216',
      loras: [
        { enabled: true, name: 'great_lighting.safetensors', weight: 0.40 },
        { enabled: true, name: 'detailed_hands_xl.safetensors', weight: 0.35 },
        { enabled: true, name: 'polyhedron_skin_hands_eyes_xl.safetensors', weight: 0.30 },
      ],
      samplePrompt: 'full body lifestyle editorial photograph of a woman in a breezy white linen sundress and leather sandals walking along sunlit Mediterranean coastal stone steps, sparkling blue sea in background, natural golden sunlight',
    },
    {
      id: 'rsp_corporate_studio',
      name: 'Stock Photo Profesyonel Stüdyo Portre',
      tag: 'Stock Photo · 60 adım · Stüdyo',
      desc: 'Dergi, profil veya ticari kullanım için tertemiz stüdyo ışığı ve doğal ifade.',
      target: 'sdxl',
      aspect: '896*1152',
      loras: [
        { enabled: true, name: 'DetailedEyes_V3.safetensors', weight: 0.35 },
        { enabled: true, name: 'great_lighting.safetensors', weight: 0.35 },
      ],
      samplePrompt: 'crisp professional studio portrait of a confident stylish woman in a tailored cream blazer against a clean neutral architectural backdrop, soft diffused key lighting, authentic natural skin and hair texture, 85mm prime lens',
    },
    {
      id: 'rsp_architecture',
      name: 'Stock Photo Mimari ve İç Mekân (16:9)',
      tag: 'Stock Photo · 60 adım · Mimari',
      desc: 'Düz hatlar, gerçekçi ahşap/taş dokuları ve gün ışığı iç mekân fotoğrafçılığı.',
      target: 'sdxl',
      aspect: '1344*768',
      loras: [
        { enabled: true, name: 'add-detail-xl.safetensors', weight: 0.50 },
        { enabled: true, name: 'great_lighting.safetensors', weight: 0.35 },
      ],
      samplePrompt: 'architectural digest photograph of a serene luxury minimalist living room with floor-to-ceiling windows overlooking misty pine mountains, warm oak wood textures, soft morning sunlight casting crisp shadows, 24mm tilt-shift lens',
    },
    {
      id: 'rsp_pure_stock',
      name: 'Stock Photo Saf Kamera (LoRA Kapalı)',
      tag: 'Stock Photo · 60 adım · Saf',
      desc: 'Hiçbir stil müdahalesi olmadan modelin kendi saf DSLR fotoğrafçılık karakteri.',
      target: 'sdxl',
      aspect: '1152*896',
      loras: [],
      samplePrompt: 'candid documentary photograph of an artisan coffee shop corner in autumn morning light, steam rising from a ceramic latte cup on a weathered wooden table beside a rain-beaded window, authentic 50mm lens color science',
    },
  ],
};

export function getModelKey(checkpoint?: string): string {
  const s = (checkpoint || '').toLowerCase();
  if (isFluxDevModel(checkpoint)) return 'flux_dev';
  if (isFluxModel(checkpoint)) return 'flux';
  if (isDmdModel(checkpoint)) return 'dmd';
  if (s.includes('dream art fusion')) return 'dreamart';
  if (s.includes('realisticstockphoto')) return 'stockphoto';
  return 'ragnarok';
}

export function getModelShortLabel(checkpoint?: string): string {
  const k = getModelKey(checkpoint);
  if (k === 'flux_dev') return 'FLUX.1 Dev';
  if (k === 'flux') return 'FLUX.1 Schnell';
  if (k === 'dmd') return 'DMD';
  if (k === 'dreamart') return 'Dream Art Fusion';
  if (k === 'stockphoto') return 'Realistic Stock Photo';
  if (checkpoint) return checkpoint.replace(/\.safetensors$/i, '');
  return 'Juggernaut Ragnarok';
}

export function getModelCombos(checkpoint?: string): LoraComboPreset[] {
  const k = getModelKey(checkpoint);
  if (k === 'flux_dev') return FLUX_LORA_COMBOS;
  return MODEL_SPECIFIC_COMBOS[k] || SDXL_LORA_COMBOS;
}

export interface SavedLoraPreset {
  id: string;
  name: string;
  target: 'flux' | 'sdxl';
  modelHint: string;
  loras: LocalLora[];
  createdAt: string;
}

export interface SavedPreset {
  id: string;
  name: string;
  tag: string;
  desc?: string;
  target: 'flux' | 'sdxl';
  checkpoint: string;
  performance: string;
  genAspect: string;
  useCustomSize: boolean;
  customWidth: number;
  customHeight: number;
  bgMode: 'white' | 'transparent';
  autoLayer: boolean;
  prompt: string;
  negativePrompt: string;
  promptLang: 'tr' | 'en';
  cfgScale: number;
  sharpness: number;
  styles: string[];
  loras: LocalLora[];
  fluxLoras: LocalLora[];
  createdAt: string;
}

export interface PromptTemplate {
  id: string;
  label: string;
  tag: string;
  aspect: string;
  loraPreset: 'realism' | 'fantasy' | 'art_light' | 'none';
  recommendedModel?: string;
  prompt: string;
}

export const PROMPT_TEMPLATES: PromptTemplate[] = [
  {
    id: 'portrait_full',
    label: 'Tam Boy Portre · Altın Saat (IG Post)',
    tag: 'Juggernaut XL · 896×1152',
    aspect: '896*1152',
    loraPreset: 'realism',
    recommendedModel: 'juggernautXL_v8Rundiffusion.safetensors',
    prompt: 'candid golden hour street photograph of an attractive young woman with green eyes and dark wavy hair tied in a bun, standing outdoors on a sunlit boulevard, wearing a relaxed white t-shirt and grey fitted yoga pants, warm smile, full body shot looking at viewer, sunlit hair rim light, natural skin texture, 50mm lens, shallow depth of field',
  },
  {
    id: 'candid_dmd',
    label: 'Doğal Ham Sokak Fotoğrafı',
    tag: 'Juggernaut XL · 896×1152',
    aspect: '896*1152',
    loraPreset: 'realism',
    recommendedModel: 'juggernautXL_v8Rundiffusion.safetensors',
    prompt: 'raw candid 35mm street photograph of a natural young woman with green eyes and messy dark bun standing on a city sidewalk, wearing a casual white t-shirt and heather grey athletic pants, natural unretouched skin pores, slight candid smile, authentic daylight, soft street bokeh',
  },
  {
    id: 'valhalla',
    label: 'Valhalla Savaşçı (Telefon / Story)',
    tag: 'Juggernaut XL · 768×1344',
    aspect: '768*1344',
    loraPreset: 'fantasy',
    recommendedModel: 'juggernautXL_v8Rundiffusion.safetensors',
    prompt: 'Frost-kissed Viking warrior woman medium close-up, piercing cerulean blue eyes, scar over one eye, confident smirk, dark blue tribal face tattoos, chaotic blonde braids with metal rings and frozen snow crystals, ornate embossed blue Nordic shoulder armor over dark leather tunic, silver pendant, falling snow, dramatic cold cinematic rim lighting, hyper-detailed',
  },
  {
    id: 'gothic_wlop',
    label: 'Gotik Diva · WLOP (IG Post)',
    tag: 'Juggernaut XL · 896×1152',
    aspect: '896*1152',
    loraPreset: 'fantasy',
    recommendedModel: 'juggernautXL_v8Rundiffusion.safetensors',
    prompt: 'Ethereal gothic portrait in the style of WLOP. A pale gothic diva in an ornate black lace corset gown with dark smoldering eyes makes a graceful commanding gesture with her hands. A swirling vortex of vibrant crimson butterflies erupts around her against a pitch-black background, dramatic soft rim lighting, painterly brushwork, mysterious atmosphere',
  },
  {
    id: 'scifi_world',
    label: 'Yeni Dünya Mars-Paris (16:9)',
    tag: 'Juggernaut XL · 1920×1080',
    aspect: '1920*1080',
    loraPreset: 'realism',
    recommendedModel: 'juggernautXL_v8Rundiffusion.safetensors',
    prompt: 'Wide 16:9 surreal cinematic science fiction photograph of a lone astronaut in a dusty white NASA spacesuit kneeling beside a huge deep eroded rocky sinkhole in the rust-red Martian desert, looking down over the cliff edge toward the glowing illuminated city of Paris and Eiffel Tower at night far below, warm Martian dusk and deep starry night below, drifting red dust, chiaroscuro lighting, epic scale',
  },
  {
    id: 'jp_gouache',
    label: 'Japon Suluboya Kedi (Story)',
    tag: 'Ragnarok · 768×1344 · Hafif LoRA',
    aspect: '768*1344',
    loraPreset: 'art_light',
    recommendedModel: 'juggernautXL_ragnarok.safetensors',
    prompt: 'One small fluffy tabby cat sitting on the mossy stone edge of a midnight pond, gently reaching one front paw toward the bright full moon reflection in the dark water. Impressionist Japanese gouache illustration with loose brushstrokes, textured watercolor paper grain, quiet traditional Japanese courtyard, glowing warm stone lantern, floating crimson maple leaves, cool indigo moonlight, poetic wabi-sabi tranquility',
  },
  {
    id: 'shanshui',
    label: 'Uzak Doğu Doğa · Shan Shui (16:9)',
    tag: 'Ragnarok · 1920×1080 · Hafif LoRA',
    aspect: '1920*1080',
    loraPreset: 'art_light',
    recommendedModel: 'juggernautXL_ragnarok.safetensors',
    prompt: 'Traditional Chinese Shan Shui landscape painting with fine Gongbi architectural detail. Three colossal weathered limestone pinnacles rising from a turquoise-white sea of clouds, crowned with ancient golden monasteries and pagodas linked by delicate suspended wooden bridges, cascading waterfalls, ancient gnarled pines, white cranes gliding in morning light, smoky teal and jade palette',
  },
  {
    id: 'game_riso',
    label: 'Oyun Kapağı · Risograph (Kare)',
    tag: 'Ragnarok · 1024×1024 · LoRA Kapalı',
    aspect: '1024*1024',
    loraPreset: 'none',
    recommendedModel: 'juggernautXL_ragnarok.safetensors',
    prompt: 'Vintage risograph illustration, bold graphic composition with geometric silhouettes and rough screenprinted paper grain. A lonely traveler standing before an abandoned railway station swallowed by vibrant red wildflowers, towering station clock against a giant ochre-red sun, limited ink palette of burnt sienna, muted turquoise, ochre yellow and deep plum, retro editorial artwork',
  },
  {
    id: 'oil_drybrush',
    label: 'Sinematik Yağlıboya (Fooocus 1152×896)',
    tag: 'Ragnarok · 1152×896 · Dramatik',
    aspect: '1152*896',
    loraPreset: 'fantasy',
    recommendedModel: 'juggernautXL_ragnarok.safetensors',
    prompt: 'Cinematic realistic dry-brush oil painting. A tiny solitary wanderer in a conical straw hat standing on a rocky cliff edge beside a flickering warm campfire beneath an ancient twisted pine tree, looking over sweeping dark mountain ranges and swirling crimson clouds against a massive low fiery orange sun, stark backlit silhouettes, deep crimson, glowing orange and dark plum palette',
  },
];

export const CANVAS_PRESETS: { label: string; w: number; h: number }[] = [
  { label: '1920×1080 · Yatay 16:9 (Varsayılan)', w: 1920, h: 1080 },
  { label: '1080×1920 · Instagram Hikaye / Reels (9:16)', w: 1080, h: 1920 },
  { label: '1080×1350 · Instagram Dikey Gönderi (4:5)', w: 1080, h: 1350 },
  { label: '1080×1080 · Instagram Kare (1:1)', w: 1080, h: 1080 },
  { label: '1440×1080 · Klasik Yatay (4:3)', w: 1440, h: 1080 },
  { label: '2560×1080 · Sinematik Geniş (21:9)', w: 2560, h: 1080 },
];

export const DEFAULT_FOOOCUS_ASPECTS: string[] = [
  '1920*1080', '1344*768', '1280*720', '1024*1024', '896*1152', '832*1216',
  '768*1344', '704*1408', '1152*896', '1216*832', '1408*704', '1536*640',
];

export function formatAspectLabel(a: string): string {
  const [w, h] = a.split('*').map(Number);
  if (!w || !h) return a;
  if (a === '1152*896') return '1152×896 (Fooocus Varsayılan · 9:7)';
  if (a === '1920*1080') return '1920×1080 (16:9 Geniş Ekran)';
  if (a === '768*1344' || a === '704*1344') return `${w}×${h} (Instagram Story / Telefon 9:16)`;
  if (a === '896*1152') return `${w}×${h} (Instagram Post 4:5)`;
  if (a === '1024*1024') return `${w}×${h} (Instagram Kare 1:1)`;
  if (a === '1344*768' || a === '1280*720') return `${w}×${h} (16:9 Yatay)`;
  if (a === '832*1216') return `${w}×${h} (2:3 Dikey Portre)`;
  if (a === '1216*832') return `${w}×${h} (3:2 Yatay)`;
  return `${w}×${h}`;
}

export interface UsageRecord {
  id: string; time: string; op: string; model: string; source: string; prompt: string; ok: boolean; error?: string;
  inputTokens?: number; outputTokens?: number; thoughtTokens?: number; totalTokens?: number; images?: number; cost?: number; ms: number;
}
export interface Usage {
  records: UsageRecord[]; budget: number;
  totals: { requests: number; success: number; failed: number; inputTokens: number; outputTokens: number; thoughtTokens: number; totalTokens: number; images: number; cost: number; avgMs: number };
}
export type AiOp = 'generate' | 'edit' | 'segment' | 'removeBg' | 'removeObject' | 'regenObject' | 'decompose' | 'expand' | 'upscale';
export interface AiResult {
  images: { mime: string; data: string }[];
  cutouts?: ({ mime: string; data: string } | null)[];
  layerSets?: ({ role: 'background' | 'shadow' | 'subject'; mime: string; data: string }[] | null)[];
  mask?: string | null;
  savedFiles?: string[];
  text: string;
  chroma: boolean;
  usage: { input: number; output: number; thought: number; total: number };
  cost: number;
  record: UsageRecord;
}

export interface AiPayload {
  engine?: EngineMode;
  workspaceId?: string;
  op: AiOp;
  prompt?: string;
  negativePrompt?: string;
  objectPrompt?: string;
  backgroundMode?: 'white' | 'transparent';
  autoLayer?: boolean;
  /** Görselden İstem: kaynağın kaba kompozisyonu üretime kılavuz olur (yalnızca SDXL) */
  compositionImage?: string;
  compositionStrength?: number;
  qualityTier?: '1K' | '2K' | '4K' | '8K';
  regenMode?: 'clothes' | 'replace';
  extractCutout?: boolean;
  image?: string;
  mask?: string;
  mime?: string;
  width?: number;
  height?: number;
  exactSize?: boolean;
  imageSize?: string;
  checkpoint?: string;
  loras?: LocalLora[];
  fluxLoras?: LocalLora[];
  styles?: string[];
  performance?: string;
  cfgScale?: number;
  sharpness?: number;
  seed?: number;
  imageNumber?: number;
  inpaintMode?: 'default' | 'detail' | 'modify';
  inpaintStrength?: number;
  invertMask?: boolean;
  erodeDilate?: number;
  upscaleMode?: string;
  samModel?: string;
}


// ---------- İstatistik / Rapor PDF'leri ----------
export interface ReportChartItem { label: string; value?: number; values?: (number | null)[]; note?: string; tone?: 'good' | 'bad'; pick?: number }
export interface ReportChart { type: 'bars' | 'grouped'; title: string; unit?: string; max?: number; min?: number; series?: string[]; footnote?: string; lowerIsBetter?: boolean; items: ReportChartItem[] }
export interface ReportTable { title: string; columns: string[]; rows: string[][] }
export interface ReportSummary {
  title: string; subtitle?: string; accent?: string; tags?: string[];
  kpis?: { label: string; value: string; hint?: string }[];
  charts?: ReportChart[]; table?: ReportTable; table2?: ReportTable; insights?: string[];
}
export interface ReportPage { n: number; file: string; thumb: string; w: number; h: number; landscape: boolean; heading: string; images: number }
export interface ReportItem { file: string; size: number; mtime: number; summary: ReportSummary | null; pages: ReportPage[]; pageCount: number; error?: string }
export interface ReportsData { dir: string; reports: ReportItem[] }

async function j<T>(r: Response): Promise<T> {
  const data = await r.json().catch(() => ({ error: 'Sunucuya ulaşılamadı. Arka uç çalışıyor mu? (npm run dev)' }));
  if (!r.ok) throw new Error((data as { error?: string }).error || 'İstek başarısız');
  return data as T;
}

export interface AppUpdateJob { state: 'idle' | 'downloading' | 'installing' | 'error'; pct: number; received: number; total: number; error: string; version: string }
export interface AppUpdateInfo {
  ok: boolean; error?: string; current: string; latest?: string; newer?: boolean; installed: boolean;
  name?: string; notes?: string; publishedAt?: string | null; url?: string;
  asset?: { name: string; size: number; url: string; sha256: string } | null; job: AppUpdateJob;
}
export const UPDATE_CHECK_KEY = 'pai.updateCheckOnStart';

export const api = {
  appUpdate: (force = false) => fetch('/api/app-update' + (force ? '?force=1' : '')).then((r) => j<AppUpdateInfo>(r)),
  appUpdateStatus: () => fetch('/api/app-update/status').then((r) => j<AppUpdateJob>(r)),
  appUpdateInstall: () => fetch('/api/app-update/install', { method: 'POST' }).then((r) => j<{ ok: boolean; job: AppUpdateJob }>(r)),
  config: () => fetch('/api/config').then((r) => j<Config>(r)),
  saveSettings: (body: Record<string, unknown>) =>
    fetch('/api/settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then((r) => j<Config>(r)),
  usage: () => fetch('/api/usage').then((r) => j<Usage>(r)),
  resetUsage: () => fetch('/api/usage', { method: 'DELETE' }).then((r) => j<Usage>(r)),
  ai: (body: AiPayload, signal?: AbortSignal) =>
    fetch('/api/ai', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal }).then((r) => j<AiResult>(r)),
  localStatus: () => fetch('/api/local/status').then((r) => j<LocalStatus>(r)),
  localStart: () => fetch('/api/local/start', { method: 'POST' }).then((r) => j<LocalStatus>(r)),
  localStop: () => fetch('/api/local/stop', { method: 'POST' }).then((r) => j<{ ok: boolean }>(r)),
  localInterrupt: () => fetch('/api/local/interrupt', { method: 'POST' }).then((r) => j<{ ok: boolean }>(r)),
  localSkip: () => fetch('/api/local/skip', { method: 'POST' }).then((r) => j<{ ok: boolean }>(r)),
  openOutput: () => fetch('/api/open-output', { method: 'POST' }).then((r) => j<{ ok: boolean; dir: string }>(r)),
  openFluxLoras: () => fetch('/api/open-flux-loras', { method: 'POST' }).then((r) => j<{ ok: boolean; dir: string }>(r)),
  listPresets: () => fetch('/api/presets').then((r) => j<{ presets: SavedPreset[] }>(r)),
  savePreset: (preset: Omit<SavedPreset, 'id' | 'createdAt'> & { id?: string }) =>
    fetch('/api/presets', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(preset) })
      .then((r) => j<{ ok: boolean; preset: SavedPreset; presets: SavedPreset[] }>(r)),
  deletePreset: (id: string) =>
    fetch(`/api/presets/${encodeURIComponent(id)}`, { method: 'DELETE' })
      .then((r) => j<{ ok: boolean; presets: SavedPreset[] }>(r)),
  listLoraPresets: () => fetch('/api/lora-presets').then((r) => j<{ presets: SavedLoraPreset[] }>(r)),
  saveLoraPreset: (preset: Omit<SavedLoraPreset, 'id' | 'createdAt'> & { id?: string }) =>
    fetch('/api/lora-presets', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(preset) })
      .then((r) => j<{ ok: boolean; preset: SavedLoraPreset; presets: SavedLoraPreset[] }>(r)),
  deleteLoraPreset: (id: string) =>
    fetch(`/api/lora-presets/${encodeURIComponent(id)}`, { method: 'DELETE' })
      .then((r) => j<{ ok: boolean; presets: SavedLoraPreset[] }>(r)),
  shutdown: () => fetch('/api/shutdown', { method: 'POST' }).then((r) => j<{ ok: boolean }>(r)),
  loadSession: () => fetch('/api/session').then((r) => j<{ session: StoredSession | null }>(r)),
  saveSession: (session: StoredSession) =>
    fetch('/api/session', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(session) }).then((r) => j<{ ok: boolean }>(r)),
  clientPing: (id: string) => fetch('/api/client/ping', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id }) })
    .then((r) => r.json() as Promise<{ ok: boolean; openFiles?: string[] }>)
    .catch(() => ({ ok: false, openFiles: [] as string[] })),
  // ---- Photo AI projeleri (.pai) ----
  projectDialog: (mode: 'save' | 'open', name?: string, kind: 'pai' | 'any' | 'image' = 'pai') =>
    fetch('/api/project/dialog', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode, name, kind }) })
      .then((r) => j<{ path: string | null }>(r)),
  // ---- FaceFusion: yüz bulma / değiştirme ----
  facesStatus: () => fetch('/api/faces/status').then((r) => j<{ installed: boolean; busy: boolean }>(r)),
  facesDetect: (image: string, score = 0.5) =>
    fetch('/api/faces/detect', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ image, score }) })
      .then((r) => j<{ faces: { index: number; box: [number, number, number, number]; score: number; gender?: string | null; age?: [number, number] | null; angle?: number }[] }>(r)),
  facesSwap: (body: { image: string; source: string; box: number[]; others: number[][]; enhance: boolean; model: string;
    pixelBoost: string; weight: number; maskTypes: string[]; maskBlur: number; enhancer: string; enhanceBlend: number;
    maskPadding: number; occluder: string; regions: string[] }) =>
    fetch('/api/faces/swap', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      .then((r) => j<{ patch: string; ms: number }>(r)),
  imageWrite: (path: string, data: string) =>
    fetch('/api/image/write', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path, data }) })
      .then((r) => j<{ ok: boolean; path: string; files: string[] }>(r)),
  projectSave: (body: { path: string; project: ProjectFile; layers: Record<string, string>; preview?: string }) =>
    fetch('/api/project/save', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      .then((r) => j<{ ok: boolean; path: string; size: number }>(r)),
  projectOpen: (path: string) =>
    fetch('/api/project/open', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path }) })
      .then((r) => j<{ path: string; project: ProjectFile; layers: Record<string, string> }>(r)),
  projectRecent: () => fetch('/api/project/recent').then((r) => j<{ recent: RecentProject[]; dir: string }>(r)),
  projectReveal: (path?: string | null) =>
    fetch('/api/project/reveal', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: path || '' }) })
      .then((r) => j<{ ok: boolean }>(r)),
  translate: (text: string, from: 'tr' | 'en' = 'tr', to: 'tr' | 'en' = 'en') =>
    fetch('/api/translate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text, from, to }) })
      .then((r) => j<{ translated: string; from: string; to: string; fallback?: boolean }>(r)),
  describeModels: (start = false) =>
    fetch('/api/describe-image/models', { method: start ? 'POST' : 'GET' })
      .then((r) => j<{ ready: boolean; downloading: boolean; percent: number; error: string }>(r)),
  vision: () => fetch('/api/vision').then((r) => j<VisionStatus>(r)),
  visionInstall: (variant: VisionVariant) =>
    fetch('/api/vision/install', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ variant }) }).then((r) => j<VisionStatus>(r)),
  visionCancel: () => fetch('/api/vision/cancel', { method: 'POST' }).then((r) => j<VisionStatus>(r)),
  describeImage: (body: { image: string; mode?: 'realistic' | 'blip' | 'wd14'; threshold?: number; vision?: VisionVariant | 'off' }) =>
    fetch('/api/describe-image', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      .then((r) => j<DescribeImageResult>(r)),
  gallery: () => fetch('/api/gallery').then((r) => j<GalleryData>(r)),
  reports: () => fetch('/api/reports').then((r) => j<ReportsData>(r)),
  reportOpen: (file: string) =>
    fetch('/api/reports/open', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ file }) })
      .then((r) => j<{ ok: boolean }>(r)),
  galleryCreateFolder: (parent: string, name: string) =>
    fetch('/api/gallery/folder', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ parent, name }) })
      .then((r) => j<{ ok: boolean; gallery: GalleryData }>(r)),
  galleryRenameFolder: (folderPath: string, newName: string) =>
    fetch('/api/gallery/folder/rename', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ folderPath, newName }) })
      .then((r) => j<{ ok: boolean; gallery: GalleryData }>(r)),
  galleryDeleteFolder: (folderPath: string) =>
    fetch('/api/gallery/folder', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ folderPath }) })
      .then((r) => j<{ ok: boolean; gallery: GalleryData }>(r)),
  galleryRename: (relPath: string, newName: string) =>
    fetch('/api/gallery/rename', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ relPath, newName }) })
      .then((r) => j<{ ok: boolean; newRelPath: string; gallery: GalleryData }>(r)),
  galleryMove: (relPaths: string[], targetFolder: string) =>
    fetch('/api/gallery/move', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ relPaths, targetFolder }) })
      .then((r) => j<{ ok: boolean; moved: number; gallery: GalleryData }>(r)),
  galleryDelete: (relPaths: string[]) =>
    fetch('/api/gallery/delete', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ relPaths }) })
      .then((r) => j<{ ok: boolean; deleted: number; gallery: GalleryData }>(r)),
  galleryOrganizeByModel: () =>
    fetch('/api/gallery/organize-by-model', { method: 'POST' })
      .then((r) => j<{ ok: boolean; moved: number; gallery: GalleryData }>(r)),
  galleryToggleFavorite: (relPath: string) =>
    fetch('/api/gallery/favorite', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ relPath }) })
      .then((r) => j<{ ok: boolean; favorite: boolean; gallery: GalleryData }>(r)),
  galleryImport: (name: string, data: string) =>
    fetch('/api/gallery/import', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, data }) })
      .then((r) => j<{ ok: boolean; gallery: GalleryData }>(r)),
  saveExport: (image: string, name?: string) =>
    fetch('/api/save-export', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ image, name }) }).then((r) => j<{ ok: boolean; files: string[] }>(r)),
  localMask: (body: { image: string; mode: 'subject' | 'object'; objectPrompt?: string; samModel?: string; erodeDilate?: number }) =>
    fetch('/api/local/mask', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      .then((r) => j<{ mask: string; detections: number; width: number; height: number }>(r)),
};

export const OP_LABEL: Record<string, string> = {
  generate: 'Oluştur', edit: 'Düzenle', segment: 'Nesneyi ayır', removeBg: 'Arka plan kaldır',
  removeObject: 'Objeyi kaldır', regenObject: 'Objeyi yeniden üret',
  decompose: 'Katmanlara ayır', expand: 'Katman genişlet', upscale: 'Kalite artır',
};

export const PERF_LABEL: Record<string, string> = {
  Speed: 'Hız (30 adım)',
  Quality: 'Kalite (60 adım)',
  'Extreme Speed': 'Çok Hızlı (8 adım)',
  Lightning: 'Yıldırım (4 adım)',
  'Hyper-SD': 'Hyper-SD (4 adım)',
};

export const fmtNum = (n: number) => n.toLocaleString('tr-TR');
export const fmtUsd = (n: number) => '$' + (n < 0.01 && n > 0 ? n.toFixed(4) : n.toFixed(n < 1 ? 3 : 2));

/** Olumsuz istemdeki `embedding:...` belirteçlerini bozmadan yalnızca düz metin kısmını çevirir. */
export async function translatePreservingEmbeddings(text: string, from: 'tr' | 'en', to: 'tr' | 'en'): Promise<string> {
  const parts = (text || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (!parts.length) return '';
  const embeds: string[] = [];
  const plain: string[] = [];
  for (const p of parts) {
    if (/^embedding:/i.test(p)) embeds.push(p);
    else plain.push(p);
  }
  if (!plain.length) return embeds.join(', ');
  try {
    const res = await api.translate(plain.join(', '), from, to);
    const tr = (res.translated || plain.join(', ')).trim();
    return [...embeds, tr].filter(Boolean).join(', ');
  } catch {
    return text;
  }
}

export interface StoredLayer {
  id: string;
  name: string;
  w: number;
  h: number;
  visible: boolean;
  opacity: number;
  blend: string;
  x: number;
  y: number;
  sx: number;
  sy: number;
  rot: number;
  flipX: boolean;
  flipY: boolean;
  adj: { exposure: number; brightness: number; contrast: number; saturation: number; temperature: number; tint: number };
  groupOf?: string;
  groupOpen?: boolean;
  groupId?: string;
  prevVisible?: boolean;
  data?: string;
}

export interface StoredWorkspace {
  id: string;
  name: string;
  doc: { w: number; h: number };
  bg: 'white' | 'transparent';
  selectedId: string | null;
  lastPrompt?: string;
  lastGenLayerIds?: string[];
  filePath?: string | null;
  dirty?: boolean;
  layers: StoredLayer[];
}

/** .pai içindeki project.json (katman pikselleri ayrı PNG dosyalarında) */
export type ProjectFile = Omit<StoredWorkspace, 'layers' | 'id'> & { id?: string; layers: Omit<StoredLayer, 'data'>[]; savedAt?: string; app?: string };
export interface RecentProject { path: string; name: string; time: number }

export interface StoredSession {
  activeId: string;
  workspaces: StoredWorkspace[];
}

export type VisionVariant = 'small' | 'large';
export interface VisionStatus {
  supported: boolean;
  hardware: { gpu: { name: string; totalMb: number } | null; cpu: string; threads: number; ramGb: number };
  recommended: { variant: VisionVariant | null; reason: string };
  variants: { id: VisionVariant; label: string; bytes: number; installed: boolean }[];
  runner: boolean;
  job: { variant: VisionVariant; percent: number } | null;
  error: string;
}
export interface DescribeImageResult {
  /** Gelişmiş betimleme modelinin çıktısı; model kurulu değilse null */
  vision?: Record<string, string> | null;
  visionError?: string;
  ok: boolean;
  mode: 'realistic' | 'blip' | 'wd14';
  blipCaption: string;
  wd14Tags: string[];
  positivePrompt: string;
  positivePromptTr?: string;
  negativePrompt: string;
  genreTr: string;
  whyTr: string;
  forensics: {
    width: number;
    height: number;
    aspectRatio: number;
    recommendedAspect: string;
    recommendedSize: string;
    orientationLabel: string;
    meanLuma: number;
    stdLuma: number;
    meanSat: number;
    warmth: number;
    sharpnessScore: number;
    bokehRatio: number;
    grainScore: number;
    lighting: string;
    lightingTr: string;
    toneTr: string;
    recommendedSharpness: number;
    visualSeed: number;
  };
  embeddedMetadata: {
    found: boolean;
    source?: string;
    prompt?: string;
    negativePrompt?: string;
    model?: string;
    steps?: number;
    cfgScale?: number;
    sharpness?: number;
    sampler?: string;
    scheduler?: string;
    seed?: number;
    size?: string;
    raw?: string;
  };
  metadata: {
    recommendedModel: string;
    recommendedModelLabel: string;
    recommendedPerf: string;
    steps: number;
    cfgScale: number;
    sampler: string;
    scheduler: string;
    sharpness: number;
    size: string;
    aspect: string;
    seed: number;
    recommendedLoras: LocalLora[];
    recommendedFluxLoras: LocalLora[];
    formattedMetadata: string;
  };
}

export interface GalleryItem {
  relPath: string;
  name: string;
  folder: string;
  modelCategory: string;
  isImported?: boolean;
  favorite?: boolean;
  sizeBytes: number;
  mtime: number;
  url: string;
}

export interface GalleryFolder {
  path: string;
  name: string;
  parent: string;
  count: number;
}

export interface GalleryData {
  rootDir: string;
  totalImages: number;
  favoritesCount?: number;
  importedCount?: number;
  folders: GalleryFolder[];
  modelCategories: { name: string; count: number }[];
  items: GalleryItem[];
}
