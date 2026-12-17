// Minimal çizgi ikonlar
const P = (d: string) => (props: { size?: number }) => (
  <svg width={props.size ?? 16} height={props.size ?? 16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round">
    <path d={d} />
  </svg>
);

export const IMove = P('M12 3v18M3 12h18M12 3l-3 3M12 3l3 3M12 21l-3-3M12 21l3-3M3 12l3-3M3 12l3 3M21 12l-3-3M21 12l-3 3');
export const ILasso = P('M7 15c-3-1-4-3-4-5 0-4 4-6 9-6s9 2 9 6-4 6-9 6c-1 0-2 0-3-.2M7 15c0 2 1 3 2 4M7 15c1 0 2 .5 2 1.8');
export const IBrush = P('M14 4l6 6-8 8H6v-6l8-8zM4 20h4');
export const IEraser = P('M8 20h12M5 15l9-9 5 5-9 9H8l-3-3a1 1 0 010-2z');
export const IHand = P('M8 12V6a1.5 1.5 0 013 0v5M11 11V4.5a1.5 1.5 0 013 0V11M14 11V6a1.5 1.5 0 013 0v7c0 4-2.5 7-6 7-2.5 0-4-1-5.5-3L4 13.5a1.4 1.4 0 012.2-1.7L8 14');
export const IEye = P('M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12zM12 15a3 3 0 100-6 3 3 0 000 6z');
export const IEyeOff = P('M3 3l18 18M10.6 5.1A10 10 0 0112 5c6.5 0 10 7 10 7a17 17 0 01-3 3.8M6.6 6.6C3.8 8.3 2 12 2 12s3.5 7 10 7c1.8 0 3.3-.5 4.6-1.2M9.9 9.9a3 3 0 004.2 4.2');
export const IPlus = P('M12 5v14M5 12h14');
export const ITrash = P('M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3');
export const ICopy = P('M8 8h12v12H8zM4 16V4h12');
export const IUp = P('M12 19V5M6 11l6-6 6 6');
export const IDown = P('M12 5v14M6 13l6 6 6-6');
export const IUndo = P('M9 14L4 9l5-5M4 9h11a5 5 0 010 10h-3');
export const IRedo = P('M15 14l5-5-5-5M20 9H9a5 5 0 000 10h3');
export const IImage = P('M4 5h16v14H4zM4 15l4-4 5 5M13 13l2-2 5 5M15 9.5a1.5 1.5 0 100-.01');
export const IDownload = P('M12 4v11M7 10l5 5 5-5M5 20h14');
export const IChart = P('M4 20V10M10 20V4M16 20v-7M22 20H2');
export const IGear = P('M12 15a3 3 0 100-6 3 3 0 000 6zM19.4 15a1.6 1.6 0 00.3 1.8l.1.1a2 2 0 11-2.8 2.8l-.1-.1a1.6 1.6 0 00-2.7 1.1V21a2 2 0 01-4 0v-.1a1.6 1.6 0 00-2.7-1.1l-.1.1a2 2 0 11-2.8-2.8l.1-.1A1.6 1.6 0 003 15H3a2 2 0 010-4h.1A1.6 1.6 0 004.6 8.3l-.1-.1a2 2 0 112.8-2.8l.1.1A1.6 1.6 0 0010 4.4V3a2 2 0 014 0v.1a1.6 1.6 0 002.7 1.1l.1-.1a2 2 0 112.8 2.8l-.1.1a1.6 1.6 0 001.1 2.7H21a2 2 0 010 4h-.1a1.6 1.6 0 00-1.5 1.3z');
export const ISpark = P('M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8zM19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8z');
export const IFit = P('M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5M12 9.5v5M9.5 12h5');
export const IReset = P('M4 12a8 8 0 108-8 8 8 0 00-6 2.7M4 4v4h4');
export const IClose = P('M6 6l12 12M18 6L6 18');
export const IExpand = P('M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7');
export const IUpscale = P('M12 19V5M5 12l7-7 7 7M5 21h14');
export const IMask = P('M4 6a2 2 0 012-2h12a2 2 0 012 2v12a2 2 0 01-2 2H6a2 2 0 01-2-2V6zM12 8a4 4 0 100 8 4 4 0 000-8z');
export const ISliders = P('M4 6h16M4 12h16M4 18h16M9 4v4M15 10v4M11 16v4');
export const IStop = P('M6 6h12v12H6z');
export const IFolder = P('M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2V7z');
export const IRefresh = P('M21 12a9 9 0 11-2.6-6.4M21 4v5h-5');
export const IPower = P('M12 3v9M18.4 6.6a9 9 0 11-12.8 0');
export const IRegenObj = P('M12 3l1.4 3.6L17 8l-3.6 1.4L12 13l-1.4-3.6L7 8l3.6-1.4zM20 14a6 6 0 01-10.4 4M18 11l2 3-3 1');
export const IRemoveObj = P('M16 4l4 4-9 9H7v-4l9-9zM4 20h16M15 7l2 2');
export const IRemoveBg = P('M4 4h6v6H4zM14 14h6v6h-6zM12 8a3 3 0 110 6 3 3 0 010-6zM6 20c0-3 2.7-5 6-5');
export const ILayersSplit = P('M12 3l9 4.5-9 4.5-9-4.5L12 3zM3 12l9 4.5 9-4.5M3 16.5L12 21l9-4.5');
