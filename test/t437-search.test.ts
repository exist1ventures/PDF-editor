import { describe, expect, it } from 'vitest';
import * as mupdf from 'mupdf';
import { createSampleFixturePdf, loadBundledFontBytes } from '../scripts/generate-test-pdf';
import { pageText, searchDocument } from '../src/core/search';

describe('T437 search: searchDocument & pageText', () => {
  const fontBytes = loadBundledFontBytes();
  const samplePdf = createSampleFixturePdf(fontBytes);

  it('extracts Korean and English text from a page and returns empty string for scanned image-only page', () => {
    const doc = mupdf.Document.openDocument(samplePdf.slice(), 'application/pdf');
    try {
      const p0 = pageText(doc, 0);
      expect(p0).toContain('원래 한글 제목입니다');
      expect(p0).toContain('Second English line for editing');
      expect(p0).toContain('세 번째 한글 문장 2026');

      const p1 = pageText(doc, 1);
      expect(p1).toContain('두 번째 페이지 본문');
      expect(p1).toContain('Page Two Content');

      // Page 3 (index 2) is image-only
      expect(pageText(doc, 2).trim()).toBe('');

      // Invalid page index throws
      expect(() => pageText(doc, -1)).toThrow();
      expect(() => pageText(doc, 99)).toThrow();
    } finally {
      doc.destroy();
    }
  });

  it('searches English case-insensitively and returns pageIndex + valid 8-number quads', () => {
    const doc = mupdf.Document.openDocument(samplePdf.slice(), 'application/pdf');
    try {
      const hitsUpper = searchDocument(doc, 'SECOND ENGLISH');
      const hitsLower = searchDocument(doc, 'second english');
      expect(hitsUpper.length).toBe(1);
      expect(hitsUpper[0].pageIndex).toBe(0);
      expect(hitsUpper[0].quads.length).toBeGreaterThan(0);
      for (const quad of hitsUpper[0].quads) {
        expect(quad).toHaveLength(8);
        expect(quad.every((n) => Number.isFinite(n))).toBe(true);
      }
      expect(hitsLower).toEqual(hitsUpper);

      // Multi-page hit: "page" appears on page index 1 ("Page Two Content") and 3 ("Page Four End")
      const pageHits = searchDocument(doc, 'PAGE');
      expect(pageHits.map((h) => h.pageIndex)).toEqual([1, 3]);
    } finally {
      doc.destroy();
    }
  });

  it('searches Korean substrings across pages and handles empty/no-match queries cleanly', () => {
    const doc = mupdf.Document.openDocument(samplePdf.slice(), 'application/pdf');
    try {
      const krHits = searchDocument(doc, '페이지');
      expect(krHits.map((h) => h.pageIndex)).toEqual([1, 3]);
      expect(krHits[0].quads.length).toBeGreaterThan(0);

      const p0Kr = searchDocument(doc, '한글 제목');
      expect(p0Kr.length).toBe(1);
      expect(p0Kr[0].pageIndex).toBe(0);
      expect(p0Kr[0].quads.length).toBeGreaterThan(0);

      expect(searchDocument(doc, '')).toEqual([]);
      expect(searchDocument(doc, '   ')).toEqual([]);
      expect(searchDocument(doc, '존재하지않는문자열XYZ')).toEqual([]);
    } finally {
      doc.destroy();
    }
  });
});
