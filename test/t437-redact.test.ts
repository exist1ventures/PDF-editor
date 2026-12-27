import { describe, expect, it } from 'vitest';
import * as mupdf from 'mupdf';
import { loadBundledFontBytes } from '../scripts/generate-test-pdf';
import type { RectTuple } from '../src/core/pdfEngine';
import { pageText, searchDocument } from '../src/core/search';
import { redactAreas } from '../src/core/redact';

function createSecretFixturePdf(fontBytes: Uint8Array): { bytes: Uint8Array; krSecretHex: string } {
  // Build an uncompressed PDF with:
  // - Standard Type1 Helvetica simple font -> literal ASCII bytes appear verbatim in raw PDF bytes!
  // - Bundled NotoSansKR CID font -> Korean hex GIDs appear verbatim in raw PDF bytes!
  const doc = new mupdf.PDFDocument();
  const latinFont = new mupdf.Font('Helvetica');
  const krFont = new mupdf.Font('NotoSansKR', fontBytes);
  const fLatinRef = doc.addSimpleFont(latinFont, 'Latin');
  const fKrRef = doc.addFont(krFont);

  const encodeKr = (s: string) => {
    let hex = '';
    for (const ch of s) {
      hex += krFont.encodeCharacter(ch).toString(16).padStart(4, '0');
    }
    return hex;
  };
  const krPublicHex = encodeKr('공개 문구 유지됨');
  const krSecretHex = encodeKr('기밀주민번호990101');

  const res = doc.newDictionary();
  const fontDict = doc.newDictionary();
  fontDict.put('F1', fLatinRef);
  fontDict.put('F2', fKrRef);
  res.put('Font', fontDict);

  const content = [
    'BT',
    '/F1 14 Tf',
    '0 0 0 rg',
    '1 0 0 1 72 742 Tm (PUBLIC-KEEP-ALPHA) Tj',
    '1 0 0 1 72 682 Tm (SECRET-TOKEN-998877) Tj',
    '/F2 14 Tf',
    `1 0 0 1 72 622 Tm <${krPublicHex}> Tj`,
    `1 0 0 1 72 562 Tm <${krSecretHex}> Tj`,
    'ET',
    '',
  ].join('\n');

  const pageObj = doc.addPage([0, 0, 595, 842], 0, res, content);
  doc.insertPage(-1, pageObj);
  doc.subsetFonts();
  const bytes = doc.saveToBuffer('decompress').asUint8Array().slice();

  krFont.destroy();
  latinFont.destroy();
  doc.destroy();
  return { bytes, krSecretHex };
}

function quadToRect(q: number[], pad = 2): RectTuple {
  const xs = [q[0], q[2], q[4], q[6]];
  const ys = [q[1], q[3], q[5], q[7]];
  return [
    Math.min(...xs) - pad,
    Math.min(...ys) - pad,
    Math.max(...xs) + pad,
    Math.max(...ys) + pad,
  ];
}

function extractAllDecompressedStreamsText(pdfBytes: Uint8Array): string {
  const doc = new mupdf.PDFDocument(pdfBytes.slice());
  try {
    const decompressed = doc.saveToBuffer('decompress').asUint8Array().slice();
    return Buffer.from(decompressed).toString('latin1');
  } finally {
    doc.destroy();
  }
}

describe('T437 redact: redactAreas removes text from both extracted text and raw PDF bytes', () => {
  const fontBytes = loadBundledFontBytes();
  const { bytes: secretPdf, krSecretHex } = createSecretFixturePdf(fontBytes);

  it('physically removes redacted ASCII and Korean text from extracted text, raw bytes, and decompressed streams', () => {
    // Sanity check: before redaction, both ASCII secret and Korean secret GIDs exist literally in raw PDF bytes
    const rawBefore = Buffer.from(secretPdf).toString('latin1');
    expect(rawBefore).toContain('SECRET-TOKEN-998877');
    expect(rawBefore).toContain('PUBLIC-KEEP-ALPHA');
    expect(rawBefore.toLowerCase()).toContain(krSecretHex.toLowerCase());

    // Locate the exact rects of both secrets via searchDocument
    const origDoc = mupdf.Document.openDocument(secretPdf.slice(), 'application/pdf');
    let rects: RectTuple[];
    try {
      const asciiHit = searchDocument(origDoc, 'SECRET-TOKEN-998877');
      const krHit = searchDocument(origDoc, '기밀주민번호990101');
      expect(asciiHit.length).toBe(1);
      expect(krHit.length).toBe(1);
      rects = [quadToRect(asciiHit[0].quads[0]), quadToRect(krHit[0].quads[0])];
    } finally {
      origDoc.destroy();
    }

    const beforeCopy = secretPdf.slice();
    const redacted = redactAreas(secretPdf, 0, rects);
    expect(secretPdf).toEqual(beforeCopy);

    // 1. Extracted text check: secrets GONE, public text SURVIVES
    const afterDoc = mupdf.Document.openDocument(redacted, 'application/pdf');
    try {
      const text = pageText(afterDoc, 0);
      expect(text).not.toContain('SECRET-TOKEN-998877');
      expect(text).not.toContain('998877');
      expect(text).not.toContain('기밀주민번호');
      expect(text).not.toContain('990101');
      expect(text).toContain('PUBLIC-KEEP-ALPHA');
      expect(text).toContain('공개 문구 유지됨');
      expect(searchDocument(afterDoc, 'SECRET-TOKEN-998877')).toEqual([]);
      expect(searchDocument(afterDoc, '기밀주민번호990101')).toEqual([]);
    } finally {
      afterDoc.destroy();
    }

    // 2. Raw saved PDF bytes check: secret bytes MUST NOT appear
    const rawAfter = Buffer.from(redacted).toString('latin1');
    expect(rawAfter).not.toContain('SECRET-TOKEN-998877');
    expect(rawAfter).not.toContain('998877');

    // 3. Decompressed PDF streams check: even after inflating all Flate streams, both ASCII and Korean secrets are physically gone
    const decompressedAfter = extractAllDecompressedStreamsText(redacted);
    expect(decompressedAfter).not.toContain('SECRET-TOKEN-998877');
    expect(decompressedAfter).not.toContain('998877');
    expect(decompressedAfter.toLowerCase()).not.toContain(krSecretHex.toLowerCase());
    expect(decompressedAfter).toContain('PUBLIC-KEEP-ALPHA');
  });

  it('draws black redaction boxes by default and validates pageIndex', () => {
    const origDoc = mupdf.Document.openDocument(secretPdf.slice(), 'application/pdf');
    let rect: RectTuple;
    try {
      const hit = searchDocument(origDoc, 'SECRET-TOKEN-998877');
      rect = quadToRect(hit[0].quads[0]);
    } finally {
      origDoc.destroy();
    }

    const redacted = redactAreas(secretPdf, 0, [rect]);
    const doc = mupdf.Document.openDocument(redacted, 'application/pdf');
    try {
      const page = doc.loadPage(0);
      const pix = page.toPixmap(mupdf.Matrix.scale(1, 1), mupdf.ColorSpace.DeviceRGB, false, true);
      const cx = Math.floor((rect[0] + rect[2]) / 2);
      const cy = Math.floor((rect[1] + rect[3]) / 2);
      const idx = (cy * pix.getWidth() + cx) * 3;
      const px = pix.getPixels();
      // Center of redacted box should be black (0, 0, 0)
      expect(px[idx]).toBeLessThan(15);
      expect(px[idx + 1]).toBeLessThan(15);
      expect(px[idx + 2]).toBeLessThan(15);
      pix.destroy();
      page.destroy();
    } finally {
      doc.destroy();
    }

    expect(() => redactAreas(secretPdf, -1, [rect])).toThrow();
    expect(() => redactAreas(secretPdf, 5, [rect])).toThrow();
  });
});
