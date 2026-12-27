import type * as mupdf from 'mupdf';
import type { RectTuple } from './pdfEngine';

export interface OutlineEntry {
  title: string;
  pageIndex: number;
  level: number;
}

export type PageLink =
  | { rect: RectTuple; pageIndex: number }
  | { rect: RectTuple; url: string };

interface RawOutlineNode {
  title?: string;
  uri?: string;
  page?: number;
  down?: RawOutlineNode[];
}

function resolveOutlinePageIndex(
  doc: mupdf.Document,
  item: RawOutlineNode,
  pageCount: number,
): number {
  if (typeof item.page === 'number' && Number.isInteger(item.page) && item.page >= 0 && item.page < pageCount) {
    return item.page;
  }
  if (item.uri) {
    try {
      const resolved = doc.resolveLink(item.uri);
      if (Number.isInteger(resolved) && resolved >= 0 && resolved < pageCount) {
        return resolved;
      }
    } catch {
      // Unresolvable destination falls back to -1
    }
  }
  return -1;
}

/**
 * Flatten the PDF's bookmark/outline tree into an ordered list with nesting levels.
 */
export function readOutline(doc: mupdf.Document): OutlineEntry[] {
  let raw: RawOutlineNode[] | null;
  try {
    raw = doc.loadOutline() as RawOutlineNode[] | null;
  } catch {
    return []; // a broken outline, such as one that loops, must not keep the document from opening
  }
  if (!raw || raw.length === 0) return [];

  const pageCount = doc.countPages();
  const result: OutlineEntry[] = [];

  const walk = (nodes: RawOutlineNode[], level: number) => {
    for (const node of nodes) {
      const title = (node.title ?? '').trim();
      const pageIndex = resolveOutlinePageIndex(doc, node, pageCount);
      result.push({ title, pageIndex, level });
      if (node.down && node.down.length > 0) {
        walk(node.down, level + 1);
      }
    }
  };

  walk(raw, 0);
  return result;
}

/**
 * Read all internal (page jump) and external (URI) links on a given page.
 */
export function pageLinks(doc: mupdf.Document, pageIndex: number): PageLink[] {
  const pageCount = doc.countPages();
  if (!Number.isInteger(pageIndex) || pageIndex < 0 || pageIndex >= pageCount) {
    throw new Error(`유효하지 않은 페이지 번호입니다: ${pageIndex + 1} / ${pageCount}`);
  }

  const page = doc.loadPage(pageIndex);
  const links = page.getLinks();
  const result: PageLink[] = [];

  try {
    for (const link of links) {
      try {
        const b = link.getBounds();
        const rect: RectTuple = [b[0], b[1], b[2], b[3]];
        const uri = link.getURI();
        if (!uri) continue;

        if (link.isExternal()) {
          result.push({ rect, url: uri });
        } else {
          const targetPage = doc.resolveLink(link);
          if (Number.isInteger(targetPage) && targetPage >= 0 && targetPage < pageCount) {
            result.push({ rect, pageIndex: targetPage });
          }
        }
      } finally {
        link.destroy();
      }
    }
  } finally {
    page.destroy();
  }

  return result;
}
