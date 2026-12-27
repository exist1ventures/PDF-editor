import { describe, expect, it } from 'vitest';
import * as mupdf from 'mupdf';
import { createSampleFixturePdf, loadBundledFontBytes } from '../scripts/generate-test-pdf';
import { pageText } from '../src/core/search';
import { addPageNumbers, addWatermark } from '../src/core/stamp';

describe('T437 stamp: addPageNumbers & addWatermark', () => {
  const fontBytes = loadBundledFontBytes();
  const samplePdf = createSampleFixturePdf(fontBytes);

  it('adds Korean-formatted page numbers to every page without mutating original bytes', () => {
    const beforeCopy = samplePdf.slice();
    const out = addPageNumbers(samplePdf, {
      fontBytes,
      position: 'bottom-center',
      format: '{n} / {total} 쪽',
      startNumber: 1,
      fontSize: 11,
      color: [0.2, 0.2, 0.2],
    });

    // Original input buffer untouched
    expect(samplePdf).toEqual(beforeCopy);
    expect(out.length).toBeGreaterThan(0);

    const doc = mupdf.Document.openDocument(out, 'application/pdf');
    try {
      expect(doc.countPages()).toBe(4);
      expect(pageText(doc, 0)).toContain('1 / 4 쪽');
      expect(pageText(doc, 1)).toContain('2 / 4 쪽');
      expect(pageText(doc, 2)).toContain('3 / 4 쪽');
      expect(pageText(doc, 3)).toContain('4 / 4 쪽');
      // Original page text preserved
      expect(pageText(doc, 0)).toContain('원래 한글 제목입니다');
    } finally {
      doc.destroy();
    }
  });

  it('supports skipFirstPage and custom startNumber in addPageNumbers', () => {
    const out = addPageNumbers(samplePdf, {
      fontBytes,
      position: 'top-right',
      format: (n, total) => `P.${n}/${total}`,
      startNumber: 10,
      skipFirstPage: true,
    });

    const doc = mupdf.Document.openDocument(out, 'application/pdf');
    try {
      expect(pageText(doc, 0)).not.toContain('P.10');
      expect(pageText(doc, 1)).toContain('P.11/13');
      expect(pageText(doc, 3)).toContain('P.13/13');
    } finally {
      doc.destroy();
    }
  });

  it('adds a Korean diagonal translucent watermark that renders visibly and preserves text', () => {
    const out = addWatermark(samplePdf, '대외비 초안 CONFIDENTIAL', {
      fontBytes,
      fontSize: 40,
      opacity: 0.25,
      angle: -45,
      color: [0.8, 0.1, 0.1],
    });

    const doc = mupdf.Document.openDocument(out, 'application/pdf');
    try {
      expect(doc.countPages()).toBe(4);
      for (let i = 0; i < 4; i += 1) {
        const text = pageText(doc, i);
        expect(text).toContain('대외비 초안 CONFIDENTIAL');
      }

      // Verify watermark visually changes rendered pixels on page 1 (index 1)
      const origDoc = mupdf.Document.openDocument(samplePdf.slice(), 'application/pdf');
      try {
        const pOrig = origDoc.loadPage(1);
        const pNew = doc.loadPage(1);
        const pixOrig = pOrig.toPixmap(mupdf.Matrix.scale(1, 1), mupdf.ColorSpace.DeviceRGB, false, true);
        const pixNew = pNew.toPixmap(mupdf.Matrix.scale(1, 1), mupdf.ColorSpace.DeviceRGB, false, true);
        const a = pixOrig.getPixels();
        const b = pixNew.getPixels();
        let diffPixels = 0;
        for (let i = 0; i < Math.min(a.length, b.length); i += 3) {
          if (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2]) {
            diffPixels += 1;
          }
        }
        expect(diffPixels).toBeGreaterThan(200);
        pixOrig.destroy();
        pixNew.destroy();
        pOrig.destroy();
        pNew.destroy();
      } finally {
        origDoc.destroy();
      }
    } finally {
      doc.destroy();
    }
  });

  it('rejects empty watermark text or non-ASCII text without bundled fontBytes', () => {
    expect(() => addWatermark(samplePdf, '   ', { fontBytes })).toThrow();
    expect(() => addWatermark(samplePdf, '대외비', {})).toThrow();
  });
});
