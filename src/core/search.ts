import type * as mupdf from 'mupdf';
import type { QuadTuple } from './pdfEngine';

export interface SearchHit {
  pageIndex: number;
  quads: QuadTuple[];
}

function assertValidPageIndex(doc: mupdf.Document, pageIndex: number): number {
  const count = doc.countPages();
  if (!Number.isInteger(pageIndex) || pageIndex < 0 || pageIndex >= count) {
    throw new Error(`유효하지 않은 페이지 번호입니다: ${pageIndex + 1} / ${count}`);
  }
  return count;
}

/**
 * Extract plain text from a single page of an already-opened MuPDF document.
 */
export function pageText(doc: mupdf.Document, pageIndex: number): string {
  assertValidPageIndex(doc, pageIndex);
  const page = doc.loadPage(pageIndex);
  const stext = page.toStructuredText('');
  try {
    return stext.asText().replace(/\u00a0/g, ' ');
  } finally {
    stext.destroy();
    page.destroy();
  }
}

/**
 * Search the pages of an opened MuPDF document, all of them unless a range is given.
 * Case-insensitive (MuPDF default) and supports Unicode including Korean.
 * Returns one SearchHit per match with its pageIndex and highlight quads.
 */
export function searchDocument(doc: mupdf.Document, query: string, from = 0, to = doc.countPages()): SearchHit[] {
  const needle = query.trim();
  if (needle.length === 0) return [];

  const hits: SearchHit[] = [];

  for (let pageIndex = from; pageIndex < Math.min(to, doc.countPages()); pageIndex += 1) {
    const page = doc.loadPage(pageIndex);
    try {
      const rawMatches = page.search(needle, 'ignore-case');
      for (const matchQuads of rawMatches) {
        if (!matchQuads || matchQuads.length === 0) continue;
        const quads: QuadTuple[] = matchQuads.map((q) => [
          q[0],
          q[1],
          q[2],
          q[3],
          q[4],
          q[5],
          q[6],
          q[7],
        ]);
        hits.push({ pageIndex, quads });
      }
    } finally {
      page.destroy();
    }
  }

  return hits;
}
