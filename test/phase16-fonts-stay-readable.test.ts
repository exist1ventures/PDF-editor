import * as mupdf from 'mupdf';
import { describe, expect, it } from 'vitest';
import { createSampleFixturePdf, loadBundledFontBytes } from '../scripts/generate-test-pdf';
import { PdfEditorEngine } from '../src/core/pdfEngine';
import { compress } from '../src/core/secure';
import { addPageNumbers, addWatermark } from '../src/core/stamp';
import { extractTextLines, replaceTextLine } from '../src/core/textEdit';

const FONT = loadBundledFontBytes();
const mark = (bytes: Uint8Array, text: string) => addWatermark(bytes, text, { fontBytes: FONT, fontSize: 20 });

/** Pixels in a box around the first match: text extraction can be right while the drawn glyphs are wrong. */
function ink(bytes: Uint8Array, text: string): Uint8Array {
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
