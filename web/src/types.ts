export interface Adjust {
  exposure: number; // EV, -2..2
  brightness: number; // -100..100
  contrast: number; // -100..100
  saturation: number; // -100..100
  temperature: number; // -100..100 (soğuk..sıcak)
  tint: number; // -100..100 (yeşil..magenta)
}

export const DEFAULT_ADJUST: Adjust = { exposure: 0, brightness: 0, contrast: 0, saturation: 0, temperature: 0, tint: 0 };

export type Blend = 'source-over' | 'multiply' | 'screen' | 'overlay' | 'darken' | 'lighten' | 'soft-light' | 'difference' | 'color' | 'luminosity';

export interface Layer {
  id: string;
  name: string;
  src: HTMLCanvasElement; // orijinal pikseller (değişmez kabul edilir; fırça vuruşunda kopyalanır)
  rev: number; // piksel revizyonu (önbellek anahtarı)
  w: number;
  h: number;
  visible: boolean;
  opacity: number; // 0..1
  blend: Blend;
  x: number; // merkez (belge koordinatı)
  y: number;
  sx: number; // ölçek
  sy: number;
  rot: number; // radyan
  flipX: boolean;
  flipY: boolean;
  adj: Adjust;
  /** Birleştirme katmanı: içindeki parçaların grup kimliği (katmanlarda klasör olarak görünür) */
  groupOf?: string;
  /** Grup klasörü açık mı (katmanlar panelinde) */
  groupOpen?: boolean;
  /** Bir birleştirmenin içindeki parça: ait olduğu grup (parça gizli tutulur, çözünce geri gelir) */
  groupId?: string;
  /** Parçanın birleştirmeden önceki görünürlüğü */
  prevVisible?: boolean;
}

export interface Doc {
  w: number;
  h: number;
}

export type BgMode = 'white' | 'transparent';

export interface EditorState {
  doc: Doc;
  bg: BgMode;
  layers: Layer[]; // alttan üste
  selectedId: string | null;
}

export interface GeneratedVariant {
  id: string;
  thumb: string;
  layerIds: string[];
  prompt: string;
}

export type Tool = 'move' | 'lasso' | 'brush' | 'eraser' | 'mask' | 'hand';

export interface MaskState {
  layerId: string | null; // null = tüm tuval koordinatında
  canvas: HTMLCanvasElement; // alfa kanalı > 0 olan pikseller maskeli (kırmızı gösterilir)
  rev: number;
  /** "Ters seçim" ile bu katmanın dışı seçildiyse katmanın kimliği (ayarlarda bu katmana dokunulmaz) */
  invertOf?: string;
}

export interface Pt { x: number; y: number }
