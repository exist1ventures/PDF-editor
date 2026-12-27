import * as mupdf from 'mupdf';
import { measureTextWidth, type RgbColor } from './pdfEngine';

export type PageNumberPosition =
  | 'bottom-center'
  | 'bottom-right'
  | 'bottom-left'
  | 'top-center'
  | 'top-right'
  | 'top-left';

export interface PageNumberOptions {
  fontBytes?: Uint8Array;
  position?: PageNumberPosition;
  startNumber?: number;
  format?: string | ((pageNumber: number, totalPages: number) => string);
  fontSize?: number;
  color?: RgbColor;
  margin?: number;
  skipFirstPage?: boolean;
  opacity?: number;
}

export interface WatermarkOptions {
  fontBytes?: Uint8Array;
  fontSize?: number;
  color?: RgbColor;
  opacity?: number;
  angle?: number;
  pageIndices?: number[];
}

let resourceSeq = 1;

function hasNonAscii(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) > 0x7e) return true;
  }
  return false;
}

function escapePdfLiteral(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}

function encodeFontText(font: mupdf.Font, text: string, isCidFont: boolean): string {
  if (!isCidFont) {
    return `(${escapePdfLiteral(text)}) Tj`;
  }
  let hex = '';
  for (const ch of text) {
    const gid = font.encodeCharacter(ch);
    hex += gid.toString(16).padStart(4, '0');
  }
  return `<${hex}> Tj`;
}

function openPdfDocument(bytes: Uint8Array): mupdf.PDFDocument {
  if (!bytes || bytes.length === 0) {
    throw new Error('빈 PDF 파일에는 스탬프를 적용할 수 없습니다.');
  }
  const rawDoc = mupdf.Document.openDocument(bytes.slice(), 'application/pdf');
  if (rawDoc.needsPassword()) {
    rawDoc.destroy();
    throw new Error('암호가 걸린 PDF에는 스탬프를 적용할 수 없습니다.');
  }
  const pdfDoc = rawDoc.asPDF();
  if (!pdfDoc) {
    rawDoc.destroy();
    throw new Error('올바른 PDF 문서가 아닙니다.');
  }
  return pdfDoc;
}

function ensureDict(doc: mupdf.PDFDocument, parent: mupdf.PDFObject, key: string): mupdf.PDFObject {
  let dict = parent.get(key);
  if (!dict || dict.isNull()) {
    dict = doc.newDictionary();
    parent.put(key, dict);
  }
  return dict;
}

function appendContentStream(doc: mupdf.PDFDocument, pageObj: mupdf.PDFObject, streamStr: string): void {
  const newStream = doc.addStream(streamStr, doc.newDictionary());
  const oldContents = pageObj.get('Contents');
  if (oldContents && !oldContents.isNull()) {
    const qOpen = doc.addStream('q\n', doc.newDictionary());
    const qClose = doc.addStream('\nQ\n', doc.newDictionary());
    const arr = doc.newArray();
    arr.push(qOpen);
    if (oldContents.isArray()) {
      for (let i = 0; i < oldContents.length; i += 1) {
        arr.push(oldContents.get(i));
      }
    } else {
      arr.push(oldContents);
    }
    arr.push(qClose);
    arr.push(newStream);
    pageObj.put('Contents', arr);
  } else {
    pageObj.put('Contents', newStream);
  }
}

function drawTextOnPage(
  doc: mupdf.PDFDocument,
  page: mupdf.PDFPage,
  font: mupdf.Font,
  fontRef: mupdf.PDFObject,
  isCidFont: boolean,
  params: {
    text: string;
    displayX: number;
    displayY: number;
    fontSize: number;
    color: RgbColor;
    opacity: number;
    angleDeg: number;
  },
): void {
  const pageObj = page.getObject();
  const resources = ensureDict(doc, pageObj, 'Resources');
  const fontsDict = ensureDict(doc, resources, 'Font');
  const seq = resourceSeq++;
  const fontKey = `F_Stamp_${seq}`;
  fontsDict.put(fontKey, fontRef);

  const clampedOpacity = Math.max(0.02, Math.min(1, params.opacity));
  let gsCmd = '';
  if (clampedOpacity < 0.999) {
    const gsDict = ensureDict(doc, resources, 'ExtGState');
    const gsKey = `GS_Stamp_${seq}`;
    const gsObj = doc.newDictionary();
    gsObj.put('Type', doc.newName('ExtGState'));
    gsObj.put('ca', doc.newReal(clampedOpacity));
    gsObj.put('CA', doc.newReal(clampedOpacity));
    gsDict.put(gsKey, doc.addObject(gsObj));
    gsCmd = `/${gsKey} gs`;
  }

  const inv = mupdf.Matrix.invert(page.getTransform());
  const rad = (params.angleDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);

  const tx = inv[0] * params.displayX + inv[2] * params.displayY + inv[4];
  const ty = inv[1] * params.displayX + inv[3] * params.displayY + inv[5];
  const a = inv[0] * cos + inv[2] * sin;
  const b = inv[1] * cos + inv[3] * sin;
  const c = inv[0] * sin - inv[2] * cos;
  const d = inv[1] * sin - inv[3] * cos;
  const [r, g, bl] = params.color;

  const lines = [
    'q',
    ...(gsCmd ? [gsCmd] : []),
    'BT',
    `/${fontKey} ${params.fontSize.toFixed(2)} Tf`,
    `${r.toFixed(4)} ${g.toFixed(4)} ${bl.toFixed(4)} rg`,
    `${a.toFixed(5)} ${b.toFixed(5)} ${c.toFixed(5)} ${d.toFixed(5)} ${tx.toFixed(2)} ${ty.toFixed(2)} Tm`,
    encodeFontText(font, params.text, isCidFont),
    'ET',
    'Q',
    '',
  ];
  appendContentStream(doc, pageObj, lines.join('\n'));
}

function formatPageLabel(
  format: PageNumberOptions['format'],
  pageNumber: number,
  totalPages: number,
): string {
  if (typeof format === 'function') {
    return format(pageNumber, totalPages);
  }
  const tpl = format ?? '{n} / {total}';
  return tpl.replace(/\{n\}/g, String(pageNumber)).replace(/\{total\}/g, String(totalPages));
}

/**
 * Add page numbers to a PDF and return new PDF bytes without mutating the input.
 */
export function addPageNumbers(bytes: Uint8Array, options: PageNumberOptions = {}): Uint8Array {
  const doc = openPdfDocument(bytes);
  const pageCount = doc.countPages();
  const startNumber = options.startNumber ?? 1;
  const totalLabel = startNumber + pageCount - 1;
  const position = options.position ?? 'bottom-center';
  const fontSize = Math.max(6, Math.min(72, options.fontSize ?? 10));
  const color: RgbColor = options.color ?? [0.25, 0.25, 0.25];
  const margin = Math.max(8, options.margin ?? 28);
  const opacity = options.opacity ?? 1;
  const skipFirst = Boolean(options.skipFirstPage);

  const labels: Array<{ pageIndex: number; text: string }> = [];
  for (let i = 0; i < pageCount; i += 1) {
    if (skipFirst && i === 0) continue;
    const text = formatPageLabel(options.format, startNumber + i, totalLabel);
    if (text.length > 0) {
      labels.push({ pageIndex: i, text });
    }
  }

  const needsKorean = labels.some((l) => hasNonAscii(l.text));
  if (needsKorean && (!options.fontBytes || options.fontBytes.length === 0)) {
    doc.destroy();
    throw new Error('한글/유니코드 쪽번호를 넣으려면 내장 한글 글꼴(fontBytes)이 필요합니다.');
  }

  const isCidFont = Boolean(options.fontBytes && options.fontBytes.length > 0);
  const font = isCidFont
    ? new mupdf.Font('NotoSansKR', options.fontBytes!.slice())
    : new mupdf.Font('Helvetica');

  try {
    const fontRef = isCidFont ? doc.addFont(font) : doc.addSimpleFont(font, 'Latin');
    for (const { pageIndex, text } of labels) {
      const page = doc.loadPage(pageIndex);
      try {
        const bounds = page.getBounds();
        const width = bounds[2] - bounds[0];
        const textWidth = measureTextWidth(font, text, fontSize);

        let displayX: number;
        if (position.endsWith('-left')) {
          displayX = bounds[0] + margin;
        } else if (position.endsWith('-right')) {
          displayX = bounds[2] - margin - textWidth;
        } else {
          displayX = bounds[0] + (width - textWidth) / 2;
        }

        const displayY = position.startsWith('top-')
          ? bounds[1] + margin + fontSize * 0.85
          : bounds[3] - margin;

        drawTextOnPage(doc, page, font, fontRef, isCidFont, {
          text,
          displayX,
          displayY,
          fontSize,
          color,
          opacity,
          angleDeg: 0,
        });
      } finally {
        page.destroy();
      }
    }

    if (isCidFont) {
      doc.subsetFonts();
    }
    const buf = doc.saveToBuffer('garbage=3,compress');
    const out = buf.asUint8Array().slice();
    buf.destroy();
    return out;
  } finally {
    font.destroy();
    doc.destroy();
  }
}

/**
 * Add a translucent text watermark (supports Korean via bundled fontBytes) across PDF pages.
 */
export function addWatermark(
  bytes: Uint8Array,
  text: string,
  options: WatermarkOptions = {},
): Uint8Array {
  const cleanText = text.trim();
  if (cleanText.length === 0) {
    throw new Error('워터마크 문구가 비어 있습니다.');
  }
  if (hasNonAscii(cleanText) && (!options.fontBytes || options.fontBytes.length === 0)) {
    throw new Error('한글/유니코드 워터마크를 넣으려면 내장 한글 글꼴(fontBytes)이 필요합니다.');
  }

  const doc = openPdfDocument(bytes);
  const pageCount = doc.countPages();
  const color: RgbColor = options.color ?? [0.55, 0.55, 0.55];
  const opacity = options.opacity ?? 0.25;
  const angleDeg = options.angle ?? -45;
  const targets = options.pageIndices
    ? options.pageIndices.filter((idx) => Number.isInteger(idx) && idx >= 0 && idx < pageCount)
    : Array.from({ length: pageCount }, (_, i) => i);

  const isCidFont = Boolean(options.fontBytes && options.fontBytes.length > 0);
  const font = isCidFont
    ? new mupdf.Font('NotoSansKR', options.fontBytes!.slice())
    : new mupdf.Font('Helvetica');

  try {
    const fontRef = isCidFont ? doc.addFont(font) : doc.addSimpleFont(font, 'Latin');
    const unitWidth = measureTextWidth(font, cleanText, 1);
    const rad = (angleDeg * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);

    for (const pageIndex of targets) {
      const page = doc.loadPage(pageIndex);
      try {
        const bounds = page.getBounds();
        // Unless a size is asked for, a long text gets smaller so that its slanted box fits the page.
        const fit =
          0.9 *
          Math.min(
            (bounds[2] - bounds[0]) / (unitWidth * Math.abs(cos) + 1.2 * Math.abs(sin)),
            (bounds[3] - bounds[1]) / (unitWidth * Math.abs(sin) + 1.2 * Math.abs(cos)),
          );
        const fontSize = Math.max(8, Math.min(200, options.fontSize ?? Math.min(72, fit)));
        const textWidth = unitWidth * fontSize;
        const cx = (bounds[0] + bounds[2]) / 2;
        const cy = (bounds[1] + bounds[3]) / 2;
        const displayX = cx - (textWidth / 2) * cos - fontSize * 0.32 * sin;
        const displayY = cy - (textWidth / 2) * sin + fontSize * 0.32 * cos;

        drawTextOnPage(doc, page, font, fontRef, isCidFont, {
          text: cleanText,
          displayX,
          displayY,
          fontSize,
          color,
          opacity,
          angleDeg,
        });
      } finally {
        page.destroy();
      }
    }

    if (isCidFont) {
      doc.subsetFonts();
    }
    const buf = doc.saveToBuffer('garbage=3,compress');
    const out = buf.asUint8Array().slice();
    buf.destroy();
    return out;
  } finally {
    font.destroy();
    doc.destroy();
  }
}
