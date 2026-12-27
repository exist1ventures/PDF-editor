import * as mupdf from 'mupdf';
import { normalizeRect, type RectTuple } from './pdfEngine';

export interface RedactOptions {
  /** Paint solid black boxes over redacted regions (default: true). */
  blackBoxes?: boolean;
  /** Scrub image pixels intersecting redacted regions (default: true). */
  redactImages?: boolean;
  /** Remove vector line art touching redacted regions (default: true). */
  redactLineArt?: boolean;
}

/**
 * Permanently redact rectangular regions on a PDF page.
 * Underlying text (and optionally intersecting image pixels / line art) is physically removed
 * from the PDF content streams via MuPDF's applyRedactions, not merely covered visually.
 * Never mutates the input bytes.
 */
export function redactAreas(
  bytes: Uint8Array,
  pageIndex: number,
  rects: ReadonlyArray<RectTuple>,
  options: RedactOptions = {},
): Uint8Array {
  if (!bytes || bytes.length === 0) {
    throw new Error('빈 PDF 파일에는 가리기를 적용할 수 없습니다.');
  }

  const rawDoc = mupdf.Document.openDocument(bytes.slice(), 'application/pdf');
  if (rawDoc.needsPassword()) {
    rawDoc.destroy();
    throw new Error('암호가 걸린 PDF에는 가리기를 적용할 수 없습니다.');
  }
  const pdfDoc = rawDoc.asPDF();
  if (!pdfDoc) {
    rawDoc.destroy();
    throw new Error('올바른 PDF 문서가 아닙니다.');
  }
  const doc: mupdf.PDFDocument = pdfDoc;

  try {
    const pageCount = doc.countPages();
    if (!Number.isInteger(pageIndex) || pageIndex < 0 || pageIndex >= pageCount) {
      throw new Error(`유효하지 않은 페이지 번호입니다: ${pageIndex + 1} / ${pageCount}`);
    }

    if (!rects || rects.length === 0) {
      return bytes.slice();
    }

    const blackBoxes = options.blackBoxes ?? true;
    const imageMethod =
      options.redactImages === false
        ? mupdf.PDFPage.REDACT_IMAGE_NONE
        : mupdf.PDFPage.REDACT_IMAGE_PIXELS;
    const lineArtMethod =
      options.redactLineArt === false
        ? mupdf.PDFPage.REDACT_LINE_ART_NONE
        : mupdf.PDFPage.REDACT_LINE_ART_REMOVE_IF_TOUCHED;

    const page = doc.loadPage(pageIndex);
    try {
      const areas = rects.map(normalizeRect);
      // applyRedactions leaves form values in the file, so a field under an area goes with its value.
      for (const widget of page.getWidgets()) {
        const [x0, y0, x1, y1] = widget.getBounds();
        if (!areas.some((a) => x0 < a[2] && x1 > a[0] && y0 < a[3] && y1 > a[1])) continue;
        for (let field = widget.getObject(); !field.isNull(); field = field.get('Parent')) {
          for (const key of ['V', 'DV', 'RV']) field.delete(key);
        }
        widget.getObject().delete('AP');
        doc.getTrailer().get('Root', 'AcroForm').delete('XFA');
        page.deleteAnnotation(widget);
      }
      for (const rect of areas) {
        const annot = page.createAnnotation('Redact');
        annot.setRect(rect);
        annot.update();
      }

      page.applyRedactions(
        blackBoxes,
        imageMethod,
        lineArtMethod,
        mupdf.PDFPage.REDACT_TEXT_REMOVE,
      );
    } finally {
      page.destroy();
    }

    const buf = doc.saveToBuffer('garbage=3,compress');
    const out = buf.asUint8Array().slice();
    buf.destroy();
    return out;
  } finally {
    doc.destroy();
  }
}
