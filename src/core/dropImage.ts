import * as mupdf from 'mupdf';
import type { PointTuple } from './pdfEngine';

export const MAX_DROPPED_FILE_BYTES = 50 * 1024 * 1024; // 50 MiB
export const URL_ONLY_DROP_MESSAGE = '이미지를 저장한 뒤 끌어다 놓아 주세요.';
export const NO_DOCUMENT_IMAGE_DROP_MESSAGE = '먼저 PDF 파일을 연 뒤 그림을 끌어다 놓아 주세요.';

export type DropFileCategory = 'direct-image' | 'convert-image' | 'pdf' | 'unsupported';

export interface SurfaceRectLike {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface PageDropHit {
  inside: boolean;
  point: PointTuple;
}

export type DropValidationResult =
  | { ok: true; category: Exclude<DropFileCategory, 'unsupported'>; extension: string }
  | { ok: false; error: string };

export interface MinimalDropFile {
  name: string;
  size: number;
  type?: string;
}

export type HtmlDropClassification<T extends MinimalDropFile = MinimalDropFile> =
  | { kind: 'file'; file: T; category: Exclude<DropFileCategory, 'unsupported'>; extension: string }
  | { kind: 'url-only'; url: string; message: string }
  | { kind: 'ignore' }
  | { kind: 'error'; message: string };

const DIRECT_IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg']);
const CONVERT_IMAGE_EXTS = new Set(['heic', 'heif', 'tiff', 'tif', 'webp', 'gif', 'bmp']);

export function extensionFromFileName(fileName: string): string {
  const clean = fileName.trim();
  const dot = clean.lastIndexOf('.');
  if (dot < 0 || dot === clean.length - 1) return '';
  return clean.slice(dot + 1).toLowerCase();
}

export function classifyDroppedFileExtension(fileName: string, mimeType?: string): DropFileCategory {
  const ext = extensionFromFileName(fileName);
  if (DIRECT_IMAGE_EXTS.has(ext)) return 'direct-image';
  if (CONVERT_IMAGE_EXTS.has(ext)) return 'convert-image';
  if (ext === 'pdf') return 'pdf';

  const mime = (mimeType ?? '').toLowerCase();
  if (mime === 'image/png' || mime === 'image/jpeg') return 'direct-image';
  if (mime.startsWith('image/')) return 'convert-image';
  if (mime === 'application/pdf') return 'pdf';
  return 'unsupported';
}

export function validateDroppedFileMeta(
  fileName: string,
  byteSize: number,
  mimeType?: string,
  maxBytes = MAX_DROPPED_FILE_BYTES,
): DropValidationResult {
  if (!Number.isFinite(byteSize) || byteSize <= 0) {
    return { ok: false, error: '빈 파일은 끌어다 놓을 수 없습니다.' };
  }
  if (byteSize > maxBytes) {
    const mb = (byteSize / (1024 * 1024)).toFixed(1);
    return {
      ok: false,
      error: `50MB를 넘는 파일은 끌어다 놓을 수 없습니다(${mb}MB).`,
    };
  }
  const category = classifyDroppedFileExtension(fileName, mimeType);
  if (category === 'unsupported') {
    const ext = extensionFromFileName(fileName);
    return {
      ok: false,
      error: `지원하지 않는 파일 형식입니다(${ext ? `.${ext}` : '확장자 없음'}). PNG, JPG, HEIC, PDF 파일만 끌어다 놓을 수 있습니다.`,
    };
  }
  const ext =
    extensionFromFileName(fileName) ||
    (mimeType === 'image/png'
      ? 'png'
      : mimeType === 'image/jpeg'
        ? 'jpg'
        : mimeType === 'image/tiff'
          ? 'tiff'
          : mimeType === 'image/heic'
            ? 'heic'
            : category === 'pdf'
              ? 'pdf'
              : 'png');
  return { ok: true, category, extension: ext };
}

export function clientPointToPageDropPoint(
  clientX: number,
  clientY: number,
  surfaceRect: SurfaceRectLike | null,
  zoom: number,
  pageWidth: number,
  pageHeight: number,
): PageDropHit {
  const safeZoom = Math.max(0.1, zoom);
  if (!surfaceRect || surfaceRect.width <= 0 || surfaceRect.height <= 0) {
    return { inside: false, point: [pageWidth / 2, pageHeight / 2] };
  }
  const tol = 4;
  const inside =
    clientX >= surfaceRect.left - tol &&
    clientX <= surfaceRect.left + surfaceRect.width + tol &&
    clientY >= surfaceRect.top - tol &&
    clientY <= surfaceRect.top + surfaceRect.height + tol;

  const rawX = (clientX - surfaceRect.left) / safeZoom;
  const rawY = (clientY - surfaceRect.top) / safeZoom;
  const clampedX = Math.max(0, Math.min(pageWidth, Number.isFinite(rawX) ? rawX : pageWidth / 2));
  const clampedY = Math.max(0, Math.min(pageHeight, Number.isFinite(rawY) ? rawY : pageHeight / 2));
  return { inside, point: [clampedX, clampedY] };
}

export function extractRemoteUrlFromTransfer(
  types: readonly string[],
  getData: (type: string) => string,
): string | null {
  const typeSet = new Set(types.map((t) => t.toLowerCase()));

  if (typeSet.has('text/uri-list')) {
    const raw = getData('text/uri-list') || '';
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      if (/^https?:\/\//i.test(trimmed)) return trimmed;
    }
  }

  if (typeSet.has('text/html')) {
    const html = getData('text/html') || '';
    const imgMatch = html.match(/<img[^>]+src=["'](https?:\/\/[^"']+)["']/i);
    if (imgMatch?.[1]) return imgMatch[1];
  }

  if (typeSet.has('text/plain')) {
    const plain = (getData('text/plain') || '').trim();
    if (/^https?:\/\/\S+$/i.test(plain)) return plain;
  }

  return null;
}

export function classifyHtmlDropTransfer<T extends MinimalDropFile>(
  files: readonly T[],
  types: readonly string[],
  getData: (type: string) => string,
): HtmlDropClassification<T> {
  if (files.length > 0) {
    const first = files[0];
    const check = validateDroppedFileMeta(first.name, first.size, first.type);
    if (!check.ok) {
      return { kind: 'error', message: check.error };
    }
    return {
      kind: 'file',
      file: first,
      category: check.category,
      extension: check.extension,
    };
  }

  const remoteUrl = extractRemoteUrlFromTransfer(types, getData);
  if (remoteUrl) {
    return {
      kind: 'url-only',
      url: remoteUrl,
      message: URL_ONLY_DROP_MESSAGE,
    };
  }

  // Internal drag (e.g. ThumbnailSidebar text/plain index) -> ignore quietly
  return { kind: 'ignore' };
}

export function inspectAndRenderSinglePagePdf(
  pdfBytes: Uint8Array,
  scale = 2.0,
): { pageCount: number; firstPagePng: Uint8Array | null } {
  const doc = mupdf.Document.openDocument(pdfBytes.slice(), 'application/pdf');
  try {
    const pageCount = doc.countPages();
    if (pageCount !== 1) {
      return { pageCount, firstPagePng: null };
    }
    const page = doc.loadPage(0);
    const pixmap = page.toPixmap(
      mupdf.Matrix.scale(scale, scale),
      mupdf.ColorSpace.DeviceRGB,
      false,
      true,
    );
    try {
      const png = pixmap.asPNG();
      return { pageCount: 1, firstPagePng: new Uint8Array(png) };
    } finally {
      pixmap.destroy();
    }
  } finally {
    doc.destroy();
  }
}
