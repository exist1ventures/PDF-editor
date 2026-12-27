import * as mupdf from 'mupdf';

const MIN_DPI = 18;
const MAX_DPI = 600;
/** The long side of A4 in points. */
const MAX_PAGE_SIDE = 842;

/**
 * Combine one or more raster images (PNG, JPEG, etc.) into a multi-page PDF.
 * A page has its picture's shape: 1 px = 1 pt, with the long side at most that of A4 so photos make paper-sized pages.
 */
export function imagesToPdf(images: ReadonlyArray<Uint8Array>): Uint8Array {
  if (!images || images.length === 0) {
    throw new Error('PDF로 변환할 이미지가 없습니다.');
  }

  const buf = new mupdf.Buffer();
  const writer = new mupdf.DocumentWriter(buf, 'pdf', 'compress');
  let closed = false;

  try {
    for (let i = 0; i < images.length; i += 1) {
      const raw = images[i];
      if (!raw || raw.length === 0) {
        throw new Error(`${i + 1}번째 이미지 데이터가 비어 있습니다.`);
      }
      const img = new mupdf.Image(raw.slice());
      try {
        const width = img.getWidth();
        const height = img.getHeight();
        if (width <= 0 || height <= 0) {
          throw new Error(`${i + 1}번째 이미지 크기가 올바르지 않습니다.`);
        }
        const scale = Math.min(1, MAX_PAGE_SIDE / Math.max(width, height));
        const [w, h] = [width * scale, height * scale];
        const dev = writer.beginPage([0, 0, w, h]);
        dev.fillImage(img, [w, 0, 0, h, 0, 0], 1);
        writer.endPage();
      } finally {
        img.destroy();
      }
    }

    writer.close();
    closed = true;
    return buf.asUint8Array().slice();
  } finally {
    if (!closed) {
      try {
        writer.close();
      } catch {
        // Ignore secondary close errors on failure path
      }
    }
    writer.destroy();
    buf.destroy();
  }
}

/**
 * Render a single page of an opened MuPDF document to PNG bytes at the requested DPI.
 */
export function pageToPng(doc: mupdf.Document, pageIndex: number, dpi = 150): Uint8Array {
  const pageCount = doc.countPages();
  if (!Number.isInteger(pageIndex) || pageIndex < 0 || pageIndex >= pageCount) {
    throw new Error(`유효하지 않은 페이지 번호입니다: ${pageIndex + 1} / ${pageCount}`);
  }
  if (!Number.isFinite(dpi) || dpi <= 0) {
    throw new Error(`유효하지 않은 DPI 값입니다: ${dpi}`);
  }
  const clampedDpi = Math.max(MIN_DPI, Math.min(MAX_DPI, dpi));
  const scale = clampedDpi / 72;

  const page = doc.loadPage(pageIndex);
  try {
    const pix = page.toPixmap(
      mupdf.Matrix.scale(scale, scale),
      mupdf.ColorSpace.DeviceRGB,
      false,
      true,
    );
    try {
      return pix.asPNG().slice();
    } finally {
      pix.destroy();
    }
  } finally {
    page.destroy();
  }
}
