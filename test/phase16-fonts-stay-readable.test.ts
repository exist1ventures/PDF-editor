import * as mupdf from 'mupdf';
import { describe, expect, it, vi } from 'vitest';
import { createSampleFixturePdf, loadBundledFontBytes } from '../scripts/generate-test-pdf';
import { PdfEditorEngine } from '../src/core/pdfEngine';
import { compress } from '../src/core/secure';
import { addPageNumbers, addWatermark } from '../src/core/stamp';
import { extractTextLines, replaceTextLine } from '../src/core/textEdit';

const FONT = loadBundledFontBytes();
const mark = (bytes: Uint8Array, text: string) => addWatermark(bytes, text, { fontBytes: FONT, fontSize: 20 });

/** Pixels in a box around the first match: text extraction can be right while the drawn glyphs are wrong. */
function ink(bytes: Uint8Array, text: string): Uint8ClampedArray {
  const page = mupdf.Document.openDocument(bytes.slice(), 'application/pdf').loadPage(0);
  const [q] = page.search(text, 'ignore-case')[0];
  const [x0, y0, x1, y1] = [q[0] - 2, q[1] - 2, q[6] + 2, q[7] + 2];
  const pix = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, Math.round((x1 - x0) * 3), Math.round((y1 - y0) * 3)], false);
  pix.clear(255);
  const dev = new mupdf.DrawDevice(mupdf.Matrix.identity, pix);
  page.run(dev, [3, 0, 0, 3, -x0 * 3, -y0 * 3]);
  dev.close();
  return pix.getPixels().slice();
}

const base = () => {
  const engine = PdfEditorEngine.open(createSampleFixturePdf(FONT), FONT);
  const line = extractTextLines(engine, 0)[2];
  replaceTextLine(engine, 0, line, '고친 문장');
  return engine.exportBytes();
};

describe('Korean text added earlier stays readable', () => {
  const steps: Array<[string, (b: Uint8Array) => Uint8Array]> = [
    ['a second watermark', (b) => mark(b, '초안')],
    ['page numbers', (b) => addPageNumbers(b, { fontBytes: FONT, format: '{n}쪽' })],
    ['making the file smaller', compress],
    ['smaller, then a watermark', (b) => mark(compress(b), '초안')],
    ['a watermark, then smaller', (b) => compress(mark(b, '초안'))],
  ];
  for (const [name, step] of steps) {
    it(`after ${name}`, () => {
      const before = mark(base(), '대외비');
      const after = step(before);
      expect(ink(after, '고친 문장')).toEqual(ink(before, '고친 문장'));
      expect(ink(after, '원래 한글')).toEqual(ink(before, '원래 한글'));
    });
  }
});

/** Fresh copies of the modules, as after quitting and opening the app again. */
async function restarted() {
  vi.resetModules();
  const [stamp, textEdit, engine, ocr] = await Promise.all([
    import('../src/core/stamp'),
    import('../src/core/textEdit'),
    import('../src/core/pdfEngine'),
    import('../src/core/ocr'),
  ]);
  const open = (bytes: Uint8Array) => engine.PdfEditorEngine.open(bytes, FONT);
  return {
    mark: (b: Uint8Array, text: string) => stamp.addWatermark(b, text, { fontBytes: FONT, fontSize: 20, angle: 0 }),
    number: (b: Uint8Array) => stamp.addPageNumbers(b),
    edit: (b: Uint8Array, line: number, text: string) => {
      const e = open(b);
      textEdit.replaceTextLine(e, 0, textEdit.extractTextLines(e, 0)[line], text);
      return e.exportBytes();
    },
    scan: (b: Uint8Array, text: string) => {
      const e = open(b);
      ocr.applyOcrInvisibleTextLayer(e, 0, [{ text, confidence: 1, bbox: [0.1, 0.9, 0.4, 0.93] }]);
      return e.exportBytes();
    },
  };
}

describe('a file saved by this app, changed again after a restart', () => {
  it('keeps the first watermark when page numbers in another font follow', async () => {
    const before = (await restarted()).mark(createSampleFixturePdf(FONT), '대외비');
    const after = (await restarted()).number(before);
    expect(ink(after, '대외비')).toEqual(ink(before, '대외비'));
  });

  it('keeps the first edited line', async () => {
    const before = (await restarted()).edit(createSampleFixturePdf(FONT), 2, '고친 문장');
    const after = (await restarted()).edit(before, 0, '새 제목');
    expect(ink(after, '고친 문장')).toEqual(ink(before, '고친 문장'));
  });

  it('keeps the text found in a scan', async () => {
    const before = (await restarted()).scan(createSampleFixturePdf(FONT), '스캔 글자');
    const after = (await restarted()).scan(before, '다른 줄');
    const page = mupdf.Document.openDocument(after, 'application/pdf').loadPage(0);
    expect(page.search('스캔 글자', 'ignore-case')).toHaveLength(1);
  });
});

it('a page that takes its fonts from the page tree keeps them', () => {
  const doc = new mupdf.PDFDocument(createSampleFixturePdf(FONT));
  const page = doc.findPage(0);
  page.get('Parent').put('Resources', page.get('Resources'));
  page.delete('Resources');
  const before = doc.saveToBuffer('').asUint8Array().slice();
  expect(ink(mark(before, '초안'), '원래 한글')).toEqual(ink(before, '원래 한글'));
});

it('a line corrected after a text box was added stays readable', () => {
  const e = PdfEditorEngine.open(createSampleFixturePdf(FONT), FONT);
  e.addFreeText(0, { rect: [250, 540, 400, 570], text: '상자', fontSize: 14, color: [0, 0, 0] });
  e.exportBytes(); // every change is kept for undo this way
  replaceTextLine(e, 0, extractTextLines(e, 0)[0], '바뀐 제목');
  const page = mupdf.Document.openDocument(e.exportBytes(), 'application/pdf').loadPage(0);
  expect(page.search('바뀐 제목', 'ignore-case')).toHaveLength(1);
});
