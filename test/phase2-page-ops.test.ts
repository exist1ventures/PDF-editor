import { describe, expect, it } from 'vitest';
import * as mupdf from 'mupdf';
import { createMergeFixturePdf, createSampleFixturePdf, loadBundledFontBytes } from '../scripts/generate-test-pdf';
import { PdfEditorEngine } from '../src/core/pdfEngine';
import {
  deletePageAt,
  extractSelectedPages,
  insertBlankPageAfter,
  mergePdfAfter,
  reorderPage,
  rotatePageBy90,
} from '../src/core/pageOps';

const pageText = (doc: mupdf.PDFDocument, index: number): string =>
  doc.loadPage(index).toStructuredText('preserve-whitespace').asText().replace(/\u00a0/g, ' ');

describe('Phase 2: Page operations (reorder, rotate, delete, blank page, merge, split)', () => {
  const fontBytes = loadBundledFontBytes();
  const samplePdf = createSampleFixturePdf(fontBytes);
  const mergePdf = createMergeFixturePdf(fontBytes);

  it('reorders pages and persists new page sequence when re-opened in MuPDF', () => {
    const engine = PdfEditorEngine.open(samplePdf, fontBytes);
    // Move page 0 ("원래 한글 제목입니다") to index 3 (end)
    reorderPage(engine, 0, 3);
    const saved = engine.exportBytes();
    engine.destroy();

    const doc = new mupdf.PDFDocument(saved);
    expect(doc.countPages()).toBe(4);
    expect(pageText(doc, 0)).toContain('두 번째 페이지 본문');
    expect(pageText(doc, 3)).toContain('원래');
    doc.destroy();
  });

  it('rotates a page by 90 degrees repeatedly (0 -> 90 -> 180 -> 270 -> 0) and persists Rotate in PDF', () => {
    const engine = PdfEditorEngine.open(samplePdf, fontBytes);
    expect(rotatePageBy90(engine, 0)).toBe(90);
    const saved90 = engine.exportBytes();

    const doc90 = new mupdf.PDFDocument(saved90);
    const rotObj = doc90.loadPage(0).getObject().getInheritable('Rotate');
    expect(rotObj.asNumber()).toBe(90);
    doc90.destroy();

    expect(rotatePageBy90(engine, 0)).toBe(180);
    expect(rotatePageBy90(engine, 0)).toBe(270);
    expect(rotatePageBy90(engine, 0)).toBe(0);
    engine.destroy();
  });

  it('deletes a page and refuses to delete the last remaining page', () => {
    const engine = PdfEditorEngine.open(samplePdf, fontBytes);
    deletePageAt(engine, 1); // remove Page 2
    const saved = engine.exportBytes();
    engine.destroy();

    const doc = new mupdf.PDFDocument(saved);
    expect(doc.countPages()).toBe(3);
    // Page 2 ("두 번째 페이지 본문") should be gone
    const allText = [0, 1, 2].map((i) => pageText(doc, i)).join('\n');
    expect(allText).not.toContain('두 번째 페이지 본문');
    expect(allText).toContain('네 번째 페이지 끝');
    doc.destroy();

    // Verify cannot delete last page
    const single = extractSelectedPages(PdfEditorEngine.open(samplePdf, fontBytes), [0]);
    const singleEng = PdfEditorEngine.open(single, fontBytes);
    expect(() => deletePageAt(singleEng, 0)).toThrow(/마지막/);
    singleEng.destroy();
  });

  it('inserts a blank page matching reference dimensions and merges another PDF cleanly', () => {
    const engine = PdfEditorEngine.open(samplePdf, fontBytes);
    const blankIndex = insertBlankPageAfter(engine, 0);
    expect(blankIndex).toBe(1);
    expect(engine.getPageCount()).toBe(5);

    const addedCount = mergePdfAfter(engine, 4, mergePdf);
    expect(addedCount).toBe(2);
    expect(engine.getPageCount()).toBe(7);

    const saved = engine.exportBytes();
    engine.destroy();

    const doc = new mupdf.PDFDocument(saved);
    expect(doc.countPages()).toBe(7);
    expect(pageText(doc, 1).trim()).toBe('');
    expect(pageText(doc, 5)).toContain('합치기 추가 페이지 1');
    expect(pageText(doc, 6)).toContain('합치기 추가 페이지 2');
    doc.destroy();
  });

  it('splits (extracts) selected pages into a brand new standalone PDF', () => {
    const engine = PdfEditorEngine.open(samplePdf, fontBytes);
    const splitBytes = extractSelectedPages(engine, [3, 0]); // order normalized or preserved cleanly
    engine.destroy();

    const doc = new mupdf.PDFDocument(splitBytes);
    expect(doc.countPages()).toBe(2);
    const pageTexts = [0, 1].map((i) => pageText(doc, i));
    expect(pageTexts[0]).toContain('원래');
    expect(pageTexts[1]).toContain('네 번째 페이지 끝');
    doc.destroy();
  });
});
