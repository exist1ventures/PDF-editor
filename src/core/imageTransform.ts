import type { PointTuple, RectTuple } from './pdfEngine';

export type Corner = 'nw' | 'ne' | 'sw' | 'se';
export type Edge = 'n' | 's' | 'e' | 'w';

export const MIN_IMAGE_SIZE = 8;

/** Resize by dragging one corner; the opposite corner stays fixed. keepAspect keeps the original ratio. */
export function resizeFromCorner(
  rect: RectTuple,
  corner: Corner,
  pt: PointTuple,
  keepAspect: boolean,
  min = MIN_IMAGE_SIZE,
): RectTuple {
  const [x0, y0, x1, y1] = rect;
  const sx = corner.includes('w') ? -1 : 1;
  const sy = corner.includes('n') ? -1 : 1;
  const ax = sx < 0 ? x1 : x0;
  const ay = sy < 0 ? y1 : y0;
  const rawW = (pt[0] - ax) * sx;
  const rawH = (pt[1] - ay) * sy;
  let w: number;
  let h: number;
  if (keepAspect) {
    const w0 = Math.max(1e-6, x1 - x0);
    const h0 = Math.max(1e-6, y1 - y0);
    // Follow whichever axis the pointer moved farther, never below min on either side
    const s = Math.max(rawW / w0, rawH / h0, min / w0, min / h0);
    w = w0 * s;
    h = h0 * s;
  } else {
    w = Math.max(min, rawW);
    h = Math.max(min, rawH);
  }
  const nx = ax + sx * w;
  const ny = ay + sy * h;
  return [Math.min(ax, nx), Math.min(ay, ny), Math.max(ax, nx), Math.max(ay, ny)];
}

/** Clamp a crop rect inside the image bounds with at least `min` points per side. */
export function clampCropRect(crop: RectTuple, bounds: RectTuple, min = MIN_IMAGE_SIZE): RectTuple {
  const [bx0, by0, bx1, by1] = bounds;
  const m = Math.min(min, bx1 - bx0, by1 - by0);
  const x0 = Math.max(bx0, Math.min(bx1 - m, Math.min(crop[0], crop[2])));
  const y0 = Math.max(by0, Math.min(by1 - m, Math.min(crop[1], crop[3])));
  const x1 = Math.min(bx1, Math.max(x0 + m, Math.max(crop[0], crop[2])));
  const y1 = Math.min(by1, Math.max(y0 + m, Math.max(crop[1], crop[3])));
  return [x0, y0, x1, y1];
}

/** Move one crop edge to the pointer, staying inside the image and `min` away from the opposite edge. */
export function moveCropEdge(
  crop: RectTuple,
  edge: Edge,
  pt: PointTuple,
  bounds: RectTuple,
  min = MIN_IMAGE_SIZE,
): RectTuple {
  const next: RectTuple = [...crop];
  if (edge === 'w') next[0] = Math.min(pt[0], crop[2] - min);
  if (edge === 'e') next[2] = Math.max(pt[0], crop[0] + min);
  if (edge === 'n') next[1] = Math.min(pt[1], crop[3] - min);
  if (edge === 's') next[3] = Math.max(pt[1], crop[1] + min);
  return clampCropRect(next, bounds, min);
}

/** Map the displayed crop (page points, y down) back to unrotated source pixels. */
export function cropToSourcePixels(
  crop: RectTuple,
  bounds: RectTuple,
  imgWidth: number,
  imgHeight: number,
  rotation: 0 | 90 | 180 | 270 = 0,
): { x: number; y: number; width: number; height: number } {
  const [bx0, by0, bx1, by1] = bounds;
  const c = clampCropRect(crop, bounds, 0);
  const width = Math.max(1e-6, bx1 - bx0);
  const height = Math.max(1e-6, by1 - by0);
  let [left, top, right, bottom] = [
    (c[0] - bx0) / width, (c[1] - by0) / height,
    (c[2] - bx0) / width, (c[3] - by0) / height,
  ];
  if (rotation === 90) [left, top, right, bottom] = [top, 1 - right, bottom, 1 - left];
  if (rotation === 180) [left, top, right, bottom] = [1 - right, 1 - bottom, 1 - left, 1 - top];
  if (rotation === 270) [left, top, right, bottom] = [1 - bottom, left, 1 - top, right];
  const x = Math.max(0, Math.min(imgWidth - 1, Math.floor(left * imgWidth + 1e-6)));
  const y = Math.max(0, Math.min(imgHeight - 1, Math.floor(top * imgHeight + 1e-6)));
  const xEnd = Math.max(x + 1, Math.min(imgWidth, Math.ceil(right * imgWidth - 1e-6)));
  const yEnd = Math.max(y + 1, Math.min(imgHeight, Math.ceil(bottom * imgHeight - 1e-6)));
  return { x, y, width: xEnd - x, height: yEnd - y };
}
