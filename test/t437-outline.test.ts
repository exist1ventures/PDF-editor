import { describe, expect, it } from 'vitest';
import * as mupdf from 'mupdf';
import { createSampleFixturePdf, loadBundledFontBytes } from '../scripts/generate-test-pdf';
import { pageLinks, readOutline } from '../src/core/outline';

function createPdfWithOutlineAndLinks(baseBytes: Uint8Array): Uint8Array {
  const doc = new mupdf.PDFDocument(baseBytes.slice());
  try {
    // Build nested outline:
    //   0: "1장 소개" -> page 0
    //     1: "1.1 세부 내용" -> page 1
    //   0: "2장 결론" -> page 3
    const iter = doc.outlineIterator();
    iter.insert({ title: '1장 소개', uri: '#page=1', open: true });
    iter.prev();
    iter.down();
    iter.insert({ title: '1.1 세부 내용', uri: '#page=2', open: true });
    iter.up();
    iter.next();
    iter.insert({ title: '2장 결론', uri: '#page=4', open: true });
    iter.destroy();

    // Add both internal and external links on page 0
    const page0 = doc.loadPage(0);
    page0.createLink([72, 100, 220, 125], '#page=4');
    page0.createLink([72, 140, 260, 165], 'https://example.org/docs');
    page0.destroy();

    const out = doc.saveToBuffer('garbage=3,compress').asUint8Array().slice();
    return out;
  } finally {
    doc.destroy();
  }
}

describe('T437 outline: readOutline & pageLinks', () => {
  const fontBytes = loadBundledFontBytes();
  const samplePdf = createSampleFixturePdf(fontBytes);

  it('returns empty arrays when a PDF has no outline or links', () => {
    const doc = mupdf.Document.openDocument(samplePdf.slice(), 'application/pdf');
    try {
      expect(readOutline(doc)).toEqual([]);
      expect(pageLinks(doc, 0)).toEqual([]);
      expect(() => pageLinks(doc, -1)).toThrow();
      expect(() => pageLinks(doc, 10)).toThrow();
    } finally {
      doc.destroy();
    }
  });

  it('reads nested Korean outline items with accurate pageIndex and nesting level', () => {
    const bytes = createPdfWithOutlineAndLinks(samplePdf);
    const doc = mupdf.Document.openDocument(bytes, 'application/pdf');
    try {
      const outline = readOutline(doc);
      expect(outline).toEqual([
        { title: '1장 소개', pageIndex: 0, level: 0 },
        { title: '1.1 세부 내용', pageIndex: 1, level: 1 },
        { title: '2장 결론', pageIndex: 3, level: 0 },
      ]);
    } finally {
      doc.destroy();
    }
  });

  it('reads internal page links and external URL links with valid rects', () => {
    const bytes = createPdfWithOutlineAndLinks(samplePdf);
    const doc = mupdf.Document.openDocument(bytes, 'application/pdf');
    try {
      const links = pageLinks(doc, 0);
      expect(links.length).toBe(2);

      const internal = links.find((l) => 'pageIndex' in l);
      const external = links.find((l) => 'url' in l);

      expect(internal).toBeDefined();
      expect(external).toBeDefined();

      if (internal && 'pageIndex' in internal) {
        expect(internal.pageIndex).toBe(3);
        expect(internal.rect).toHaveLength(4);
        expect(internal.rect[2]).toBeGreaterThan(internal.rect[0]);
        expect(internal.rect[3]).toBeGreaterThan(internal.rect[1]);
      }
      if (external && 'url' in external) {
        expect(external.url).toBe('https://example.org/docs');
        expect(external.rect).toHaveLength(4);
        expect(external.rect[2]).toBeGreaterThan(external.rect[0]);
        expect(external.rect[3]).toBeGreaterThan(external.rect[1]);
      }

      // Page 1 has no links
      expect(pageLinks(doc, 1)).toEqual([]);
    } finally {
      doc.destroy();
    }
  });
});

it('an outline that loops does not keep the document from opening', () => {
  const doc = new mupdf.PDFDocument();
  doc.insertPage(-1, doc.addPage([0, 0, 100, 100], 0, doc.newDictionary(), ''));
  const outlines = doc.addObject(doc.newDictionary());
  const item = doc.addObject(doc.newDictionary());
  item.put('Title', doc.newString('장'));
  item.put('Parent', outlines);
  item.put('Next', item);
  outlines.put('First', item);
  outlines.put('Last', item);
  doc.getTrailer().get('Root').put('Outlines', outlines);
  expect(readOutline(doc)).toEqual([]);
});
