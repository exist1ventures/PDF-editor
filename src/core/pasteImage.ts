import * as mupdf from 'mupdf';
import type { AnnotationRecord, PdfEditorEngine, PointTuple, RectTuple } from './pdfEngine';

export function computeCenteredImageRect(
  pageWidth: number,
  pageHeight: number,
  imgWidth: number,
  imgHeight: number,
  visibleCenter?: PointTuple,
): RectTuple {
  const safeImgW = Math.max(1, imgWidth);
  const safeImgH = Math.max(1, imgHeight);
  const maxW = Math.max(80, pageWidth * 0.55);
  const maxH = Math.max(80, pageHeight * 0.45);
  const scale = Math.min(1, maxW / safeImgW, maxH / safeImgH);
  const targetW = Math.max(32, safeImgW * scale);
  const targetH = Math.max(32, safeImgH * scale);

  const cx = visibleCenter ? visibleCenter[0] : pageWidth / 2;
  const cy = visibleCenter ? visibleCenter[1] : pageHeight / 2;
  const margin = 16;

  let x0 = cx - targetW / 2;
  let y0 = cy - targetH / 2;
  x0 = Math.max(margin, Math.min(pageWidth - margin - targetW, x0));
  y0 = Math.max(margin, Math.min(pageHeight - margin - targetH, y0));

  return [x0, y0, x0 + targetW, y0 + targetH];
}

export function insertPastedImage(
  engine: PdfEditorEngine,
  pageIndex: number,
  imageBytes: Uint8Array,
  visibleCenter?: PointTuple,
): AnnotationRecord {
  if (!imageBytes || imageBytes.length === 0) {
    throw new Error('붙여넣을 이미지 데이터가 비어 있습니다.');
  }
  const probe = new mupdf.Image(imageBytes.slice());
  let imgW = 240;
  let imgH = 160;
  try {
    imgW = probe.getWidth();
    imgH = probe.getHeight();
  } finally {
    probe.destroy();
  }

  const meta = engine.getPageMeta(pageIndex);
  const rect = computeCenteredImageRect(meta.width, meta.height, imgW, imgH, visibleCenter);
  return engine.addImageStamp(pageIndex, { rect, imageBytes });
}
