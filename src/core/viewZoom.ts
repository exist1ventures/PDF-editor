export type FitMode = 'width' | 'page';

export function clampZoom(zoom: number): number {
  return Math.min(4, Math.max(0.25, zoom));
}

export function fitZoom(mode: FitMode, viewW: number, viewH: number, pageW: number, pageH: number): number {
  const byWidth = viewW / pageW;
  return clampZoom(mode === 'width' ? byWidth : Math.min(byWidth, viewH / pageH));
}

export function parsePageNumber(text: string, pageCount: number): number | null {
  const n = /^\s*\d+\s*$/.test(text) ? Number(text) : 0;
  return n >= 1 && n <= pageCount ? n - 1 : null;
}
