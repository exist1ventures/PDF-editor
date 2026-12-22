import * as mupdf from 'mupdf';
import type { PdfEditorEngine } from './pdfEngine';

export function reorderPage(engine: PdfEditorEngine, fromIndex: number, toIndex: number): number[] {
  const count = engine.getPageCount();
  if (fromIndex < 0 || fromIndex >= count || toIndex < 0 || toIndex >= count) {
    throw new Error(`페이지 순서 범위 오류: ${fromIndex} -> ${toIndex} (총 ${count}쪽)`);
  }
  const order = Array.from({ length: count }, (_, i) => i);
  if (fromIndex === toIndex) return order;
  const [moved] = order.splice(fromIndex, 1);
  order.splice(toIndex, 0, moved);
  engine.doc.rearrangePages(order);
  return order;
}

export function rotatePageBy90(engine: PdfEditorEngine, pageIndex: number, delta: 90 | -90 = 90): 0 | 90 | 180 | 270 {
  const page = engine.loadPage(pageIndex);
  const pageObj = page.getObject();
  const rotObj = pageObj.getInheritable('Rotate');
  const current = rotObj && !rotObj.isNull() ? Math.round(rotObj.asNumber()) : 0;
  const next = (((current + delta) % 360) + 360) % 360;
  const normalized: 0 | 90 | 180 | 270 =
    next === 90 || next === 180 || next === 270 ? next : 0;
  pageObj.put('Rotate', normalized);
  return normalized;
}

export function deletePageAt(engine: PdfEditorEngine, pageIndex: number): void {
  const count = engine.getPageCount();
  if (count <= 1) {
    throw new Error('마지막 남은 페이지는 삭제할 수 없습니다.');
  }
  if (pageIndex < 0 || pageIndex >= count) {
    throw new Error(`삭제할 페이지 번호가 잘못되었습니다: ${pageIndex + 1}`);
  }
  engine.doc.deletePage(pageIndex);
}

export function insertBlankPageAfter(engine: PdfEditorEngine, afterIndex: number): number {
  const count = engine.getPageCount();
  const clampedRef = Math.max(0, Math.min(count - 1, afterIndex));
  const refPage = engine.loadPage(clampedRef);
  const bounds = refPage.getBounds();
  const width = Math.max(100, bounds[2] - bounds[0]);
  const height = Math.max(100, bounds[3] - bounds[1]);
  const insertAt = Math.min(count, Math.max(0, afterIndex + 1));
  const blankObj = engine.doc.addPage([0, 0, width, height], 0, engine.doc.newDictionary(), '');
  engine.doc.insertPage(insertAt, blankObj);
  return insertAt;
}

export function mergePdfAfter(
  engine: PdfEditorEngine,
  afterIndex: number,
  otherPdfBytes: Uint8Array,
): number {
  if (!otherPdfBytes || otherPdfBytes.length === 0) {
    throw new Error('합칠 PDF 파일이 비어 있습니다.');
  }
  const raw = mupdf.Document.openDocument(otherPdfBytes.slice(), 'application/pdf');
  if (raw.needsPassword()) {
    raw.destroy();
    throw new Error('암호가 걸린 PDF는 합칠 수 없습니다.');
  }
  const srcDoc = raw.asPDF();
  if (!srcDoc) {
    raw.destroy();
    throw new Error('합칠 파일이 올바른 PDF 형식이 아닙니다.');
  }

  try {
    const srcCount = srcDoc.countPages();
    const graftMap = engine.doc.newGraftMap();
    const baseInsert = Math.min(engine.getPageCount(), Math.max(0, afterIndex + 1));
    try {
      for (let i = 0; i < srcCount; i += 1) {
        graftMap.graftPage(baseInsert + i, srcDoc, i);
      }
    } finally {
      graftMap.destroy();
    }
    return srcCount;
  } finally {
    srcDoc.destroy();
  }
}

export function extractSelectedPages(
  engine: PdfEditorEngine,
  selectedIndices: number[],
): Uint8Array {
  const count = engine.getPageCount();
  const uniqueSorted = Array.from(
    new Set(selectedIndices.filter((i) => Number.isInteger(i) && i >= 0 && i < count)),
  ).sort((a, b) => a - b);

  if (uniqueSorted.length === 0) {
    throw new Error('새 파일로 내보낼 페이지를 1개 이상 선택해 주세요.');
  }

  const outDoc = new mupdf.PDFDocument();
  const graftMap = outDoc.newGraftMap();
  try {
    for (let i = 0; i < uniqueSorted.length; i += 1) {
      graftMap.graftPage(i, engine.doc, uniqueSorted[i]);
    }
    const buf = outDoc.saveToBuffer('garbage=3,compress');
    const outBytes = buf.asUint8Array().slice();
    buf.destroy();
    return outBytes;
  } finally {
    graftMap.destroy();
    outDoc.destroy();
  }
}
