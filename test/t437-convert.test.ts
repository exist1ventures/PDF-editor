import { describe, expect, it } from 'vitest';
import * as mupdf from 'mupdf';
import { createSampleFixturePdf, createTestPngBytes, loadBundledFontBytes } from '../scripts/generate-test-pdf';
import { imagesToPdf, pageToPng } from '../src/core/convert';

function createTwoTonePng(width: number, height: number): Uint8Array {
  const pix = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, width, height], false);
  const pixels = pix.getPixels();
  const half = Math.floor(height / 2);
  for (let y = 0; y < height; y += 1) {
    const isTop = y < half;
    for (let x = 0; x < width; x += 1) {
      const idx = (y * width + x) * 3;
      pixels[idx] = isTop ? 220 : 20;     // R: red on top
      pixels[idx + 1] = 30;               // G
      pixels[idx + 2] = isTop ? 30 : 220; // B: blue on bottom
    }
  }
  const png = pix.asPNG().slice();
  pix.destroy();
  return png;
}

describe('T437 convert: imagesToPdf & pageToPng', () => {
  const fontBytes = loadBundledFontBytes();
  const samplePdf = createSampleFixturePdf(fontBytes);

  it('converts multiple images into a multi-page PDF preserving dimensions and upright orientation', () => {
    const img1 = createTwoTonePng(200, 100);
    const img2 = createTestPngBytes(120, 180, [30, 180, 90]);
    const pdfBytes = imagesToPdf([img1, img2]);

    expect(pdfBytes.length).toBeGreaterThan(0);

    const doc = mupdf.Document.openDocument(pdfBytes, 'application/pdf');
    try {
      expect(doc.countPages()).toBe(2);

      const p0 = doc.loadPage(0);
      const b0 = p0.getBounds();
      expect(Math.round(b0[2] - b0[0])).toBe(200);
      expect(Math.round(b0[3] - b0[1])).toBe(100);

      // Render page 0 and verify top half is red and bottom half is blue (not inverted)
      const pix = p0.toPixmap(mupdf.Matrix.scale(1, 1), mupdf.ColorSpace.DeviceRGB, false, true);
      const px = pix.getPixels();
      const w = pix.getWidth();
      const topIdx = (10 * w + Math.floor(w / 2)) * 3;
      const botIdx = (90 * w + Math.floor(w / 2)) * 3;
      expect(px[topIdx]).toBeGreaterThan(180);     // Red top
      expect(px[topIdx + 2]).toBeLessThan(80);
      expect(px[botIdx + 2]).toBeGreaterThan(180); // Blue bottom
      expect(px[botIdx]).toBeLessThan(80);
      pix.destroy();
      p0.destroy();

      const p1 = doc.loadPage(1);
      const b1 = p1.getBounds();
      expect(Math.round(b1[2] - b1[0])).toBe(120);
      expect(Math.round(b1[3] - b1[1])).toBe(180);
      p1.destroy();
    } finally {
      doc.destroy();
    }
  });

  it('exports a PDF page to a valid PNG scaled according to DPI', () => {
    const doc = mupdf.Document.openDocument(samplePdf.slice(), 'application/pdf');
    try {
      const png72 = pageToPng(doc, 0, 72);
      const png144 = pageToPng(doc, 0, 144);

      // Valid PNG signature: 89 50 4E 47 0D 0A 1A 0A
      expect(Array.from(png72.subarray(0, 8))).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      expect(Array.from(png144.subarray(0, 8))).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

      // Decode PNG via MuPDF Image to verify exact DPI pixel scaling
      const img72 = new mupdf.Image(png72);
      const img144 = new mupdf.Image(png144);
      expect(img72.getWidth()).toBe(595);
      expect(img72.getHeight()).toBe(842);
      expect(img144.getWidth()).toBe(1190);
      expect(img144.getHeight()).toBe(1684);
      img72.destroy();
      img144.destroy();
    } finally {
      doc.destroy();
    }
  });

  it('rejects empty image array, invalid page index, and invalid DPI', () => {
    expect(() => imagesToPdf([])).toThrow();

    const doc = mupdf.Document.openDocument(samplePdf.slice(), 'application/pdf');
    try {
      expect(() => pageToPng(doc, -1, 150)).toThrow();
      expect(() => pageToPng(doc, 99, 150)).toThrow();
      expect(() => pageToPng(doc, 0, 0)).toThrow();
      expect(() => pageToPng(doc, 0, -72)).toThrow();
    } finally {
      doc.destroy();
    }
  });
});
