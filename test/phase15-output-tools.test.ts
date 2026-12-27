import * as mupdf from 'mupdf';
import { expect, it } from 'vitest';
import { createSampleFixturePdf, loadBundledFontBytes } from '../scripts/generate-test-pdf';
import { imagesToPdf } from '../src/core/convert';
import { DocumentHistory } from '../src/core/history';
import { PdfEditorEngine } from '../src/core/pdfEngine';
import { compress } from '../src/core/secure';
import { addWatermark } from '../src/core/stamp';

const FONT = loadBundledFontBytes();

/** Noisy like a photo, so PNG cannot shrink it but JPEG can. */
function photo(width: number, height: number): Uint8Array {
  const pix = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, width, height], false);
  const px = pix.getPixels();
  let seed = 7;
  for (let i = 0; i < px.length; i += 1) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    px[i] = (((i / 3 / width) | 0) % 200) + (seed >> 16) % 24;
  }
  return pix.asPNG().slice();
}

const openDoc = (bytes: Uint8Array) => mupdf.Document.openDocument(bytes.slice(), 'application/pdf').asPDF()!;

/** Mean change of the first page per colour value, out of 255. */
function difference(before: Uint8Array, after: Uint8Array): number {
  const [a, b] = [before, after].map((bytes) =>
    openDoc(bytes).loadPage(0).toPixmap(mupdf.Matrix.scale(0.2, 0.2), mupdf.ColorSpace.DeviceRGB, false).getPixels().slice(),
  );
  expect(a.length).toBe(b.length);
  return a.reduce((sum, value, i) => sum + Math.abs(value - b[i]), 0) / a.length;
}

it('keeps a page made from a big photo at paper size', () => {
  const [x0, y0, x1, y1] = openDoc(imagesToPdf([photo(1684, 1000)])).loadPage(0).getBounds();
  expect(Math.round(x1 - x0)).toBe(842);
  expect(Math.round(y1 - y0)).toBe(500);
});

it('shrinks big photos when making the file smaller, and the page looks the same', () => {
  const before = imagesToPdf([photo(3000, 2000)]);
  const after = compress(before);
  expect(after.length).toBeLessThan(before.length / 3);
  expect(difference(before, after)).toBeLessThan(6);
});

it('leaves an image with transparency alone', () => {
  const engine = PdfEditorEngine.open(createSampleFixturePdf(FONT), FONT);
  const pix = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, 300, 300], true);
  pix.getPixels().fill(128);
  engine.addImageStamp(0, { rect: [100, 100, 200, 200], imageBytes: pix.asPNG().slice() });
  const before = engine.exportBytes();
  const after = compress(before);
  expect(difference(before, after)).toBeLessThan(0.5);
  expect(openDoc(after).saveToBuffer('decompress').asString()).toContain('/SMask');
});

it('keeps a long watermark inside the page', () => {
  const text = '대외비 문서 복사 금지 외부 유출 금지 검토용 초안 배포하지 마세요';
  const page = openDoc(addWatermark(createSampleFixturePdf(FONT), text, { fontBytes: FONT })).loadPage(0);
  const [x0, y0, x1, y1] = page.getBounds();
  const hits = page.search(text, 'ignore-case');
  expect(hits.length).toBe(1);
  for (const q of hits[0]) {
    for (let i = 0; i < 8; i += 2) {
      expect(q[i]).toBeGreaterThan(x0);
      expect(q[i]).toBeLessThan(x1);
      expect(q[i + 1]).toBeGreaterThan(y0);
      expect(q[i + 1]).toBeLessThan(y1);
    }
  }
});

it('counts a document made in the app as unsaved until it is saved', () => {
  const history = new DocumentHistory(new Uint8Array([1]));
  history.markUnsaved();
  expect(history.isUnsaved()).toBe(true);
  expect(history.canUndo()).toBe(false);
  history.markSaved();
  expect(history.isUnsaved()).toBe(false);
});

it('moves an underline', () => {
  const engine = PdfEditorEngine.open(createSampleFixturePdf(FONT), FONT);
  engine.addHighlight(0, { quads: [[50, 50, 90, 50, 50, 60, 90, 60]], color: [1, 0, 0], kind: 'Underline' });
  expect(engine.moveAnnotation(0, 0, 10, 20).quads![0].slice(0, 2)).toEqual([60, 70]);
});
