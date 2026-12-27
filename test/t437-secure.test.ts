import { describe, expect, it } from 'vitest';
import * as mupdf from 'mupdf';
import { createSampleFixturePdf, loadBundledFontBytes } from '../scripts/generate-test-pdf';
import { pageText } from '../src/core/search';
import { compress, saveWithPassword } from '../src/core/secure';

function createBloatedUncompressedPdf(fontBytes: Uint8Array): Uint8Array {
  const font = new mupdf.Font('NotoSansKR', fontBytes);
  const buf = new mupdf.Buffer();
  // Uncompressed PDF with full unsubsetted NotoSansKR + repeated stream
  const writer = new mupdf.DocumentWriter(buf, 'pdf', 'decompress');
  const dev = writer.beginPage([0, 0, 595, 842]);
  const t = new mupdf.Text();
  for (let i = 0; i < 40; i += 1) {
    t.showString(font, [12, 0, 0, -12, 72, 80 + i * 16], `압축 테스트 라인 ${i} Compress Test Line ${i}`);
  }
  dev.fillText(t, mupdf.Matrix.identity, mupdf.ColorSpace.DeviceRGB, [0, 0, 0], 1);
  writer.endPage();
  writer.close();
  const raw = buf.asUint8Array().slice();
  buf.destroy();
  font.destroy();
  return raw;
}

describe('T437 secure: saveWithPassword (AES-256) & compress', () => {
  const fontBytes = loadBundledFontBytes();
  const samplePdf = createSampleFixturePdf(fontBytes);

  it('encrypts PDF with AES-256 password: requires password, rejects wrong password, unlocks with right password', () => {
    const beforeCopy = samplePdf.slice();
    const encrypted = saveWithPassword(samplePdf, 'Secret!2026');

    expect(samplePdf).toEqual(beforeCopy);
    expect(encrypted.length).toBeGreaterThan(0);

    const doc = mupdf.Document.openDocument(encrypted, 'application/pdf');
    try {
      expect(doc.needsPassword()).toBe(true);
      expect(doc.authenticatePassword('wrong-pass')).toBe(0);
      expect(doc.authenticatePassword('Secret!2026')).toBeGreaterThan(0);

      const encMeta = doc.getMetaData(mupdf.Document.META_ENCRYPTION) ?? '';
      expect(encMeta.toUpperCase()).toContain('AES');
      expect(encMeta).toContain('256');

      expect(doc.countPages()).toBe(4);
      expect(pageText(doc, 0)).toContain('원래 한글 제목입니다');
    } finally {
      doc.destroy();
    }
  });

  it('rejects empty password and handles special characters like commas in password safely', () => {
    expect(() => saveWithPassword(samplePdf, '')).toThrow();
    expect(() => saveWithPassword(samplePdf, '   ')).toThrow();

    const encrypted = saveWithPassword(samplePdf, 'p@ss,word=123');
    const doc = mupdf.Document.openDocument(encrypted, 'application/pdf');
    try {
      expect(doc.needsPassword()).toBe(true);
      expect(doc.authenticatePassword('p@ss,word=123')).toBeGreaterThan(0);
    } finally {
      doc.destroy();
    }
  });

  it('compresses a bloated PDF significantly while preserving text and embedded images', () => {
    const bloated = createBloatedUncompressedPdf(fontBytes);
    const compressed = compress(bloated);

    expect(compressed.length).toBeLessThan(bloated.length);

    const doc = mupdf.Document.openDocument(compressed, 'application/pdf');
    try {
      expect(doc.countPages()).toBe(1);
      const text = pageText(doc, 0);
      expect(text).toContain('압축 테스트 라인 0');
      expect(text).toContain('Compress Test Line 39');
    } finally {
      doc.destroy();
    }

    // Also verify samplePdf with embedded images compresses cleanly without dropping images (MuPDF #201 guard)
    const compressedSample = compress(samplePdf);
    const sampleDoc = mupdf.Document.openDocument(compressedSample, 'application/pdf');
    try {
      expect(sampleDoc.countPages()).toBe(4);
      expect(pageText(sampleDoc, 0)).toContain('원래 한글 제목입니다');
      // Page 3 (index 2) is an image-only page; render it and confirm non-white pixels remain!
      const p2 = sampleDoc.loadPage(2);
      const pix = p2.toPixmap(mupdf.Matrix.scale(0.5, 0.5), mupdf.ColorSpace.DeviceRGB, false, true);
      const pixels = pix.getPixels();
      let nonWhite = 0;
      for (let i = 0; i < pixels.length; i += 3) {
        if (pixels[i] < 245 || pixels[i + 1] < 245 || pixels[i + 2] < 245) nonWhite += 1;
      }
      expect(nonWhite).toBeGreaterThan(1000);
      pix.destroy();
      p2.destroy();
    } finally {
      sampleDoc.destroy();
    }
  });
});
