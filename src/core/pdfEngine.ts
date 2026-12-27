import * as mupdf from 'mupdf';
import {
  deserializeRichTextMetadata,
  isRichTextEmpty,
  layoutRichTextLines,
  richTextPlainText,
  serializeRichTextMetadata,
  type FontFamilyId,
  type RichTextDoc,
  type RichTextRun,
} from './richText';
import { clampCropRect, cropToSourcePixels } from './imageTransform';

export type RgbColor = [number, number, number];
export type RectTuple = [number, number, number, number];
export type PointTuple = [number, number];
export type QuadTuple = [number, number, number, number, number, number, number, number];

export type SupportedAnnotKind =
  | 'FreeText'
  | 'Square'
  | 'Line'
  | 'Arrow'
  | 'Stamp'
  | 'Ink'
  | 'Highlight'
  | 'Underline'
  | 'StrikeOut'
  | 'Note'
  | 'Other';

export type MarkupKind = 'Highlight' | 'Underline' | 'StrikeOut';

export interface AnnotationRecord {
  index: number;
  kind: SupportedAnnotKind;
  pdfType: string;
  bounds: RectTuple;
  color: RgbColor;
  borderWidth: number;
  opacity: number;
  contents?: string;
  fontSize?: number;
  richText?: RichTextDoc;
  isImageStamp?: boolean;
  lineStart?: PointTuple;
  lineEnd?: PointTuple;
  lineEndingEnd?: string;
  strokes?: PointTuple[][];
  quads?: QuadTuple[];
}

export interface PageMeta {
  index: number;
  width: number;
  height: number;
  rotation: 0 | 90 | 180 | 270;
  hasText: boolean;
}

export interface RenderedPage {
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
}

export interface ExtraFontBytes {
  bold?: Uint8Array;
  serif?: Uint8Array;
  mono?: Uint8Array;
}

export function normalizeRect(rect: RectTuple): RectTuple {
  const x0 = Math.min(rect[0], rect[2]);
  const y0 = Math.min(rect[1], rect[3]);
  const x1 = Math.max(rect[0], rect[2]);
  const y1 = Math.max(rect[1], rect[3]);
  return [x0, y0, Math.max(x1, x0 + 4), Math.max(y1, y0 + 4)];
}

export function hexToRgb(hex: string): RgbColor {
  const clean = hex.replace(/^#/, '');
  if (clean.length !== 6) return [0.07, 0.07, 0.07];
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  return [Number.isFinite(r) ? r : 0, Number.isFinite(g) ? g : 0, Number.isFinite(b) ? b : 0];
}

export function rgbToHex(rgb: RgbColor): string {
  const toByte = (v: number) => Math.max(0, Math.min(255, Math.round(v * 255)));
  return (
    '#' +
    [toByte(rgb[0]), toByte(rgb[1]), toByte(rgb[2])]
      .map((n) => n.toString(16).padStart(2, '0'))
      .join('')
  );
}

function toRgbColor(color: mupdf.AnnotColor | undefined): RgbColor {
  if (!color || color.length === 0) return [0.07, 0.07, 0.07];
  if (color.length === 1) return [color[0], color[0], color[0]];
  if (color.length === 3) return [color[0], color[1], color[2]];
  const [c, m, y, k] = color;
  return [(1 - c) * (1 - k), (1 - m) * (1 - k), (1 - y) * (1 - k)];
}

// MuPDF uses the I resource for image stamps created by addImageStamp.
function stampImageRef(annot: mupdf.PDFAnnotation): mupdf.PDFObject | null {
  const ref = annot.getObject().get('AP', 'N', 'Resources', 'XObject', 'I');
  return !ref.isNull() && ref.get('Subtype').asName() === 'Image' ? ref : null;
}

function normalizeRotation(raw: number): 0 | 90 | 180 | 270 {
  const norm = ((Math.round(raw) % 360) + 360) % 360;
  if (norm === 90 || norm === 180 || norm === 270) return norm;
  return 0;
}

export function measureTextWidth(font: mupdf.Font, text: string, fontSize: number): number {
  let width = 0;
  for (const ch of text) {
    const gid = font.encodeCharacter(ch);
    width += font.advanceGlyph(gid, 0) * fontSize;
  }
  return width;
}

export function wrapTextToWidth(font: mupdf.Font, text: string, fontSize: number, maxWidth: number): string[] {
  const paragraphs = text.replace(/\r\n/g, '\n').split('\n');
  const lines: string[] = [];
  const limit = Math.max(fontSize, maxWidth);

  for (const para of paragraphs) {
    if (!para) {
      lines.push('');
      continue;
    }
    let current = '';
    for (const ch of para) {
      const candidate = current + ch;
      if (current.length > 0 && measureTextWidth(font, candidate, fontSize) > limit) {
        lines.push(current);
        current = ch;
      } else {
        current = candidate;
      }
    }
    if (current.length > 0) lines.push(current);
  }
  return lines.length > 0 ? lines : [''];
}

/** Copy a pixel window out of a pixmap; alpha-only (soft mask) pixmaps become DeviceGray. Frees `src`. */
function cropPixmap(
  src: mupdf.Pixmap,
  r: { x: number; y: number; width: number; height: number },
): mupdf.Pixmap {
  const cs = src.getColorSpace();
  const n = src.getStride() / src.getWidth();
  const out = new mupdf.Pixmap(cs ?? mupdf.ColorSpace.DeviceGray, [0, 0, r.width, r.height], cs ? Boolean(src.getAlpha()) : false);
  const from = src.getPixels();
  const to = out.getPixels();
  const stride = src.getStride();
  for (let row = 0; row < r.height; row += 1) {
    const start = (r.y + row) * stride + r.x * n;
    to.set(from.subarray(start, start + r.width * n), row * r.width * n);
  }
  src.destroy();
  return out;
}

export class PdfEditorEngine {
  readonly doc: mupdf.PDFDocument;
  readonly font: mupdf.Font;
  private readonly boldFont: mupdf.Font | null;
  private readonly serifFont: mupdf.Font | null;
  private readonly monoFont: mupdf.Font | null;
  private readonly fontBytes: Uint8Array;
  private destroyed = false;

  private constructor(
    doc: mupdf.PDFDocument,
    fontBytes: Uint8Array,
    extraFonts?: ExtraFontBytes,
  ) {
    this.doc = doc;
    this.fontBytes = fontBytes.slice();
    this.font = new mupdf.Font('NotoSansKR', this.fontBytes);
    this.boldFont = extraFonts?.bold
      ? new mupdf.Font('IBMPlexSansKR-Bold', extraFonts.bold.slice())
      : null;
    this.serifFont = extraFonts?.serif
      ? new mupdf.Font('NanumMyeongjo-Regular', extraFonts.serif.slice())
      : null;
    this.monoFont = extraFonts?.mono
      ? new mupdf.Font('NanumGothicCoding-Regular', extraFonts.mono.slice())
      : null;
  }

  static open(
    bytes: Uint8Array,
    fontBytes: Uint8Array,
    extraFonts?: ExtraFontBytes,
  ): PdfEditorEngine {
    if (!bytes || bytes.length === 0) {
      throw new Error('빈 PDF 파일은 열 수 없습니다.');
    }
    const rawDoc = mupdf.Document.openDocument(bytes.slice(), 'application/pdf');
    if (rawDoc.needsPassword()) {
      rawDoc.destroy();
      throw new Error('암호가 걸린 PDF는 편집할 수 없습니다.');
    }
    const pdfDoc = rawDoc.asPDF();
    if (!pdfDoc) {
      rawDoc.destroy();
      throw new Error('올바른 PDF 문서가 아닙니다.');
    }
    return new PdfEditorEngine(pdfDoc, fontBytes, extraFonts);
  }

  getFontBytes(): Uint8Array {
    return this.fontBytes;
  }

  private resolveRunFont(family: FontFamilyId, bold: boolean): { font: mupdf.Font; syntheticBold: boolean } {
    if (family === 'serif' && this.serifFont) {
      return { font: this.serifFont, syntheticBold: bold };
    }
    if (family === 'mono' && this.monoFont) {
      return { font: this.monoFont, syntheticBold: bold };
    }
    if (bold && this.boldFont) {
      return { font: this.boldFont, syntheticBold: false };
    }
    return { font: this.font, syntheticBold: bold };
  }

  getPageCount(): number {
    return this.doc.countPages();
  }

  loadPage(pageIndex: number): mupdf.PDFPage {
    const count = this.getPageCount();
    if (pageIndex < 0 || pageIndex >= count) {
      throw new Error(`유효하지 않은 페이지 번호입니다: ${pageIndex + 1} / ${count}`);
    }
    return this.doc.loadPage(pageIndex);
  }

  getPageMeta(pageIndex: number): PageMeta {
    const page = this.loadPage(pageIndex);
    const bounds = page.getBounds();
    const pageObj = page.getObject();
    const rotObj = pageObj.getInheritable('Rotate');
    const rotation = rotObj && !rotObj.isNull() ? normalizeRotation(rotObj.asNumber()) : 0;
    const stext = page.toStructuredText('preserve-whitespace');
    const hasText = stext.asText().trim().length > 0;
    stext.destroy();
    return {
      index: pageIndex,
      width: Math.max(1, bounds[2] - bounds[0]),
      height: Math.max(1, bounds[3] - bounds[1]),
      rotation,
      hasText,
    };
  }

  renderPage(pageIndex: number, scale = 1.5): RenderedPage {
    const page = this.loadPage(pageIndex);
    const matrix = mupdf.Matrix.scale(scale, scale);
    const pix = page.toPixmap(matrix, mupdf.ColorSpace.DeviceRGB, true, true);
    const width = pix.getWidth();
    const height = pix.getHeight();
    const rgba = new Uint8ClampedArray(pix.getPixels());
    pix.destroy();
    return { width, height, rgba };
  }

  renderPagePng(pageIndex: number, scale = 0.35): Uint8Array {
    const page = this.loadPage(pageIndex);
    const matrix = mupdf.Matrix.scale(scale, scale);
    const pix = page.toPixmap(matrix, mupdf.ColorSpace.DeviceRGB, false, true);
    const png = pix.asPNG().slice();
    pix.destroy();
    return png;
  }

  /** One page for printing at 200 dpi. Landscape pages are turned so they fill portrait paper. */
  renderPrintJpeg(pageIndex: number): Uint8Array {
    const page = this.loadPage(pageIndex);
    const [x0, y0, x1, y1] = page.getBounds();
    const scale = mupdf.Matrix.scale(200 / 72, 200 / 72);
    const matrix =
      x1 - x0 > y1 - y0 ? mupdf.Matrix.concat(scale, mupdf.Matrix.rotate(90)) : scale;
    const pix = page.toPixmap(matrix, mupdf.ColorSpace.DeviceRGB, false, true);
    const jpeg = pix.asJPEG(90, false).slice();
    pix.destroy();
    return jpeg;
  }

  private renderFreeTextAppearance(
    annot: mupdf.PDFAnnotation,
    rect: RectTuple,
    text: string,
    fontSize: number,
    color: RgbColor,
  ): void {
    const rich: RichTextDoc = {
      align: 'left',
      runs: [{ text, fontFamily: 'sans', fontSize, color }],
    };
    this.renderRichFreeTextAppearance(annot, rect, rich);
  }

  private renderRichFreeTextAppearance(
    annot: mupdf.PDFAnnotation,
    rect: RectTuple,
    rich: RichTextDoc,
  ): RectTuple {
    const padX = 4;
    const padY = 4;
    const boxW = Math.max(32, rect[2] - rect[0]);
    const innerW = Math.max(16, boxW - padX * 2);

    const measureRun = (run: RichTextRun, text: string) => {
      const { font } = this.resolveRunFont(run.fontFamily, Boolean(run.bold));
      return measureTextWidth(font, text, run.fontSize);
    };

    const lines = layoutRichTextLines(rich, measureRun, innerW);
    const neededHeight =
      padY * 2 + lines.reduce((acc, l) => acc + l.lineHeight, 0) + 4;
    const finalH = Math.max(rect[3] - rect[1], neededHeight);
    const finalRect: RectTuple = [rect[0], rect[1], rect[0] + boxW, rect[1] + finalH];
    if (finalH > rect[3] - rect[1] + 1) {
      annot.setRect(finalRect);
      annot.update();
    }

    const dl = new mupdf.DisplayList([0, 0, boxW, finalH]);
    const dev = new mupdf.DisplayListDevice(dl);

    let cursorY = padY;
    for (const line of lines) {
      const baselineY = cursorY + line.maxFontSize * 0.92;
      for (const seg of line.segments) {
        const { run, text, width, x } = seg;
        const drawX = padX + x;
        const size = Math.max(8, Math.min(72, run.fontSize));
        const { font, syntheticBold } = this.resolveRunFont(run.fontFamily, Boolean(run.bold));
        // Oblique shear matrix for italic (tan(12deg) ≈ 0.2125)
        const shear = run.italic ? size * 0.2125 : 0;
        const trm: mupdf.Matrix = [size, 0, shear, -size, drawX, baselineY];

        const txt = new mupdf.Text();
        txt.showString(font, trm, text);
        dev.fillText(txt, mupdf.Matrix.identity, mupdf.ColorSpace.DeviceRGB, run.color, 1);
        if (syntheticBold) {
          const stroke = new mupdf.StrokeState({
            lineCap: 'Round',
            lineJoin: 'Round',
            lineWidth: Math.max(0.35, size * 0.035),
            miterLimit: 4,
          });
          dev.strokeText(
            txt,
            stroke,
            mupdf.Matrix.identity,
            mupdf.ColorSpace.DeviceRGB,
            run.color,
            1,
          );
          stroke.destroy();
        }
        txt.destroy();

        const decoWidth = Math.max(0.75, size * 0.065);
        if (run.underline && width > 0) {
          const uY = baselineY + size * 0.14;
          const p = new mupdf.Path();
          p.moveTo(drawX, uY);
          p.lineTo(drawX + width, uY);
          const stroke = new mupdf.StrokeState({
            lineCap: 'Butt',
            lineJoin: 'Miter',
            lineWidth: decoWidth,
            miterLimit: 4,
          });
          dev.strokePath(p, stroke, mupdf.Matrix.identity, mupdf.ColorSpace.DeviceRGB, run.color, 1);
          stroke.destroy();
          p.destroy();
        }

        if (run.strike && width > 0) {
          const sY = baselineY - size * 0.34;
          const p = new mupdf.Path();
          p.moveTo(drawX, sY);
          p.lineTo(drawX + width, sY);
          const stroke = new mupdf.StrokeState({
            lineCap: 'Butt',
            lineJoin: 'Miter',
            lineWidth: decoWidth,
            miterLimit: 4,
          });
          dev.strokePath(p, stroke, mupdf.Matrix.identity, mupdf.ColorSpace.DeviceRGB, run.color, 1);
          stroke.destroy();
          p.destroy();
        }
      }
      cursorY += line.lineHeight;
    }

    dev.close();
    annot.setAppearanceFromDisplayList(null, null, mupdf.Matrix.identity, dl);
    dev.destroy();
    dl.destroy();
    return finalRect;
  }

  private readRichTextFromAnnot(annot: mupdf.PDFAnnotation): RichTextDoc | undefined {
    try {
      const obj = annot.getObject();
      const raw = obj.get('E1RichText');
      if (raw && !raw.isNull() && raw.isString()) {
        const parsed = deserializeRichTextMetadata(raw.asString());
        if (parsed) return parsed;
      }
    } catch {
      // fall through
    }
    return undefined;
  }

  private writeRichTextToAnnot(annot: mupdf.PDFAnnotation, rich: RichTextDoc): void {
    const obj = annot.getObject();
    obj.put('E1RichText', this.doc.newString(serializeRichTextMetadata(rich)));
  }

  private serializeAnnotation(annot: mupdf.PDFAnnotation, index: number): AnnotationRecord {
    const pdfType = annot.getType();
    const bounds = (annot.hasRect() ? annot.getRect() : annot.getBounds()) as RectTuple;
    let kind: SupportedAnnotKind = 'Other';
    let color = toRgbColor(annot.getColor());
    let borderWidth = 1.5;
    let opacity = 1;
    let contents: string | undefined;
    let fontSize: number | undefined;
    let richText: RichTextDoc | undefined;
    let lineStart: PointTuple | undefined;
    let lineEnd: PointTuple | undefined;
    let lineEndingEnd: string | undefined;
    let strokes: PointTuple[][] | undefined;
    let quads: QuadTuple[] | undefined;

    try {
      opacity = annot.getOpacity();
      if (!Number.isFinite(opacity) || opacity < 0) opacity = 1;
    } catch {
      opacity = 1;
    }

    if (annot.hasBorder()) {
      try {
        borderWidth = annot.getBorderWidth();
      } catch {
        borderWidth = 1.5;
      }
    }

    if (pdfType === 'FreeText') {
      kind = 'FreeText';
      contents = annot.getContents();
      richText = this.readRichTextFromAnnot(annot);
      try {
        const da = annot.getDefaultAppearance();
        fontSize = da.size > 0 ? da.size : 14;
        if (da.color && da.color.length > 0) {
          color = toRgbColor(da.color);
        }
      } catch {
        fontSize = 14;
      }
      if (!richText && contents) {
        richText = {
          align: 'left',
          runs: [{ text: contents, fontFamily: 'sans', fontSize: fontSize ?? 14, color }],
        };
      }
    } else if (pdfType === 'Square') {
      kind = 'Square';
    } else if (pdfType === 'Line') {
      const endings = annot.getLineEndingStyles();
      lineEndingEnd = endings.end;
      kind = endings.end !== 'None' ? 'Arrow' : 'Line';
      const pts = annot.getLine();
      if (pts.length >= 2) {
        lineStart = [pts[0][0], pts[0][1]];
        lineEnd = [pts[1][0], pts[1][1]];
      }
    } else if (pdfType === 'Stamp') {
      kind = 'Stamp';
    } else if (pdfType === 'Ink') {
      kind = 'Ink';
      strokes = annot.getInkList().map((s) => s.map((p) => [p[0], p[1]] as PointTuple));
    } else if (pdfType === 'Text') {
      kind = 'Note';
      contents = annot.getContents();
    } else if (pdfType === 'Highlight' || pdfType === 'Underline' || pdfType === 'StrikeOut') {
      kind = pdfType;
      quads = annot.getQuadPoints().map((q) => [...q] as QuadTuple);
    }

    return {
      index,
      kind,
      pdfType,
      bounds: [bounds[0], bounds[1], bounds[2], bounds[3]],
      color,
      borderWidth,
      opacity,
      contents,
      fontSize,
      richText,
      isImageStamp: kind === 'Stamp' && stampImageRef(annot) !== null,
      lineStart,
      lineEnd,
      lineEndingEnd,
      strokes,
      quads,
    };
  }

  listAnnotations(pageIndex: number): AnnotationRecord[] {
    const page = this.loadPage(pageIndex);
    const annots = page.getAnnotations();
    return annots.map((annot, idx) => this.serializeAnnotation(annot, idx));
  }

  addFreeText(
    pageIndex: number,
    opts: { rect: RectTuple; text: string; fontSize: number; color: RgbColor },
  ): AnnotationRecord {
    const rich: RichTextDoc = {
      align: 'left',
      runs: [
        {
          text: opts.text,
          fontFamily: 'sans',
          fontSize: Math.max(8, Math.min(72, opts.fontSize || 14)),
          color: opts.color,
        },
      ],
    };
    const created = this.addRichFreeText(pageIndex, { rect: opts.rect, rich });
    if (!created) {
      throw new Error('빈 글자 주석은 추가할 수 없습니다.');
    }
    return created;
  }

  addRichFreeText(
    pageIndex: number,
    opts: { rect: RectTuple; rich: RichTextDoc },
  ): AnnotationRecord | null {
    if (isRichTextEmpty(opts.rich)) {
      return null;
    }
    const page = this.loadPage(pageIndex);
    const rect = normalizeRect(opts.rect);
    const first = opts.rich.runs[0];
    const fontSize = Math.max(8, Math.min(72, first?.fontSize || 14));
    const color = first?.color ?? [0.07, 0.07, 0.07];
    const plain = richTextPlainText(opts.rich);

    const annot = page.createAnnotation('FreeText');
    annot.setRect(rect);
    annot.setContents(plain);
    annot.setDefaultAppearance('Helv', fontSize, color);
    annot.setColor([]);
    annot.setBorderWidth(0);
    this.writeRichTextToAnnot(annot, opts.rich);
    annot.update();
    this.renderRichFreeTextAppearance(annot, rect, opts.rich);
    const list = this.listAnnotations(pageIndex);
    return list[list.length - 1];
  }

  updateRichFreeText(
    pageIndex: number,
    annotIndex: number,
    opts: { rect?: RectTuple; rich: RichTextDoc },
  ): AnnotationRecord | null {
    if (isRichTextEmpty(opts.rich)) {
      this.deleteAnnotation(pageIndex, annotIndex);
      return null;
    }
    const page = this.loadPage(pageIndex);
    const annots = page.getAnnotations();
    const annot = annots[annotIndex];
    if (!annot) {
      throw new Error(`주석을 찾을 수 없습니다 (index=${annotIndex}).`);
    }
    const rect = opts.rect ? normalizeRect(opts.rect) : (annot.getRect() as RectTuple);
    const first = opts.rich.runs[0];
    const fontSize = Math.max(8, Math.min(72, first?.fontSize || 14));
    const color = first?.color ?? [0.07, 0.07, 0.07];
    const plain = richTextPlainText(opts.rich);

    annot.setRect(rect);
    annot.setContents(plain);
    annot.setDefaultAppearance('Helv', fontSize, color);
    annot.setColor([]);
    this.writeRichTextToAnnot(annot, opts.rich);
    annot.update();
    this.renderRichFreeTextAppearance(annot, rect, opts.rich);
    return this.serializeAnnotation(annot, annotIndex);
  }

  addSquare(
    pageIndex: number,
    opts: { rect: RectTuple; color: RgbColor; borderWidth: number; fillColor?: RgbColor | null },
  ): AnnotationRecord {
    const page = this.loadPage(pageIndex);
    const rect = normalizeRect(opts.rect);
    const annot = page.createAnnotation('Square');
    annot.setRect(rect);
    annot.setColor(opts.color);
    if (opts.fillColor) {
      annot.setInteriorColor(opts.fillColor);
    }
    annot.setBorderWidth(Math.max(0.5, opts.borderWidth));
    annot.update();
    const list = this.listAnnotations(pageIndex);
    return list[list.length - 1];
  }

  addLine(
    pageIndex: number,
    opts: {
      start: PointTuple;
      end: PointTuple;
      color: RgbColor;
      borderWidth: number;
      arrow?: boolean;
    },
  ): AnnotationRecord {
    const page = this.loadPage(pageIndex);
    const annot = page.createAnnotation('Line');
    annot.setLine(opts.start, opts.end);
    annot.setColor(opts.color);
    annot.setBorderWidth(Math.max(0.5, opts.borderWidth));
    if (opts.arrow) {
      annot.setLineEndingStyles('None', 'ClosedArrow');
      annot.setInteriorColor(opts.color);
      annot.setIntent('LineArrow');
    } else {
      annot.setLineEndingStyles('None', 'None');
    }
    annot.update();
    const list = this.listAnnotations(pageIndex);
    return list[list.length - 1];
  }

  addImageStamp(
    pageIndex: number,
    opts: { rect: RectTuple; imageBytes: Uint8Array },
  ): AnnotationRecord {
    const page = this.loadPage(pageIndex);
    const rect = normalizeRect(opts.rect);
    const img = new mupdf.Image(opts.imageBytes.slice());
    const annot = page.createAnnotation('Stamp');
    annot.setRect(rect);
    annot.setStampImage(img);
    annot.update();
    img.destroy();
    const list = this.listAnnotations(pageIndex);
    return list[list.length - 1];
  }

  /** Crop a placed image: keeps only the source pixels under `crop` (page points) and shrinks the stamp to it. */
  cropImageStamp(pageIndex: number, annotIndex: number, crop: RectTuple): AnnotationRecord {
    const annot = this.loadPage(pageIndex).getAnnotations()[annotIndex];
    if (!annot || annot.getType() !== 'Stamp') {
      throw new Error(`자를 그림을 찾을 수 없습니다 (index=${annotIndex}).`);
    }
    const imageRef = stampImageRef(annot);
    if (!imageRef) throw new Error('이 도장에는 자를 수 있는 그림이 없습니다.');
    const bounds = annot.getRect() as RectTuple;
    const rect = clampCropRect(crop, bounds);
    const src = this.doc.loadImage(imageRef);
    const rotation = this.getPageMeta(pageIndex).rotation;
    const px = cropToSourcePixels(rect, bounds, src.getWidth(), src.getHeight(), rotation);
    const srcMask = src.getMask();
    const maskPix = srcMask ? cropPixmap(srcMask.toPixmap(), px) : null;
    const mask = maskPix ? new mupdf.Image(maskPix) : undefined;
    const basePix = cropPixmap(src.toPixmap(), px);
    const img = new mupdf.Image(basePix, mask);
    annot.setRect(rect);
    annot.setStampImage(img);
    annot.update();
    for (const d of [img, basePix, mask, maskPix, srcMask, src]) d?.destroy();
    return this.serializeAnnotation(annot, annotIndex);
  }

  addInk(
    pageIndex: number,
    opts: { strokes: PointTuple[][]; color: RgbColor; borderWidth: number },
  ): AnnotationRecord {
    const filtered = opts.strokes.filter((s) => s.length >= 2);
    if (filtered.length === 0) {
      throw new Error('펜 획에 최소 2개 이상의 좌표가 필요합니다.');
    }
    const page = this.loadPage(pageIndex);
    const annot = page.createAnnotation('Ink');
    annot.setColor(opts.color);
    annot.setBorderWidth(Math.max(0.5, opts.borderWidth));
    annot.setInkList(filtered);
    annot.update();
    const list = this.listAnnotations(pageIndex);
    return list[list.length - 1];
  }

  addHighlight(
    pageIndex: number,
    opts: { quads: QuadTuple[]; color: RgbColor; opacity?: number; kind?: MarkupKind },
  ): AnnotationRecord {
    if (opts.quads.length === 0) {
      throw new Error('형광펜 영역이 비어 있습니다.');
    }
    const page = this.loadPage(pageIndex);
    const kind = opts.kind ?? 'Highlight';
    const annot = page.createAnnotation(kind);
    annot.setColor(opts.color);
    annot.setOpacity(opts.opacity ?? (kind === 'Highlight' ? 0.45 : 1));
    annot.setQuadPoints(opts.quads);
    annot.update();
    const list = this.listAnnotations(pageIndex);
    return list[list.length - 1];
  }

  addNote(pageIndex: number, at: PointTuple, text: string, color: RgbColor): AnnotationRecord {
    const page = this.loadPage(pageIndex);
    const annot = page.createAnnotation('Text');
    annot.setRect([at[0], at[1], at[0] + 20, at[1] + 20]);
    annot.setColor(color);
    annot.setContents(text);
    annot.update();
    const list = this.listAnnotations(pageIndex);
    return list[list.length - 1];
  }

  setNoteText(pageIndex: number, annotIndex: number, text: string): void {
    const annot = this.loadPage(pageIndex).getAnnotations()[annotIndex];
    if (annot?.getType() !== 'Text') throw new Error('메모를 찾을 수 없습니다.');
    annot.setContents(text);
    annot.update();
  }

  /** The text between two points in reading order, with the boxes it covers. */
  selectText(pageIndex: number, start: PointTuple, end: PointTuple): { text: string; quads: QuadTuple[] } {
    const stext = this.loadPage(pageIndex).toStructuredText('preserve-whitespace');
    try {
      const quads = stext.highlight(start, end, 2000).map((q) => [...q] as QuadTuple);
      return { text: quads.length > 0 ? stext.copy(start, end).replace(/\u00a0/g, ' ') : '', quads };
    } finally {
      stext.destroy();
    }
  }

  computeHighlightQuadsFromDrag(
    pageIndex: number,
    startPt: PointTuple,
    endPt: PointTuple,
  ): QuadTuple[] {
    const page = this.loadPage(pageIndex);
    const stext = page.toStructuredText('preserve-whitespace');
    let quads: QuadTuple[] = [];
    try {
      const snapped = stext.highlight(startPt, endPt, 64);
      quads = snapped.map((q) => [...q] as QuadTuple);
    } catch {
      quads = [];
    } finally {
      stext.destroy();
    }
    if (quads.length > 0) return quads;
    const x0 = Math.min(startPt[0], endPt[0]);
    const y0 = Math.min(startPt[1], endPt[1]);
    const x1 = Math.max(startPt[0], endPt[0]);
    const y1 = Math.max(startPt[1], endPt[1]);
    if (x1 - x0 < 3 || y1 - y0 < 3) return [];
    return [[x0, y0, x1, y0, x0, y1, x1, y1]];
  }

  moveAnnotation(pageIndex: number, annotIndex: number, dx: number, dy: number): AnnotationRecord {
    const page = this.loadPage(pageIndex);
    const annots = page.getAnnotations();
    const annot = annots[annotIndex];
    if (!annot) {
      throw new Error(`주석을 찾을 수 없습니다 (index=${annotIndex}).`);
    }
    const pdfType = annot.getType();

    if (pdfType === 'Line') {
      const [a, b] = annot.getLine();
      annot.setLine([a[0] + dx, a[1] + dy], [b[0] + dx, b[1] + dy]);
      annot.update();
    } else if (pdfType === 'Ink') {
      const strokes = annot.getInkList().map((s) => s.map((p) => [p[0] + dx, p[1] + dy] as PointTuple));
      annot.setInkList(strokes);
      annot.update();
    } else if (pdfType === 'Highlight' || pdfType === 'Underline' || pdfType === 'StrikeOut') {
      const quads = annot.getQuadPoints().map(
        (q) =>
          [
            q[0] + dx,
            q[1] + dy,
            q[2] + dx,
            q[3] + dy,
            q[4] + dx,
            q[5] + dy,
            q[6] + dx,
            q[7] + dy,
          ] as QuadTuple,
      );
      annot.setQuadPoints(quads);
      annot.update();
    } else if (pdfType === 'FreeText') {
      const oldRect = annot.getRect() as RectTuple;
      const newRect: RectTuple = [
        oldRect[0] + dx,
        oldRect[1] + dy,
        oldRect[2] + dx,
        oldRect[3] + dy,
      ];
      const existingRich = this.readRichTextFromAnnot(annot);
      annot.setRect(newRect);
      annot.update();
      if (existingRich) {
        this.renderRichFreeTextAppearance(annot, newRect, existingRich);
      } else {
        const text = annot.getContents();
        const da = annot.getDefaultAppearance();
        const fontSize = da.size > 0 ? da.size : 14;
        const color = toRgbColor(da.color);
        this.renderFreeTextAppearance(annot, newRect, text, fontSize, color);
      }
    } else if (annot.hasRect()) {
      const oldRect = annot.getRect() as RectTuple;
      const newRect: RectTuple = [
        oldRect[0] + dx,
        oldRect[1] + dy,
        oldRect[2] + dx,
        oldRect[3] + dy,
      ];
      annot.setRect(newRect);
      if (pdfType !== 'Stamp') {
        annot.update();
      }
    }

    return this.serializeAnnotation(annot, annotIndex);
  }

  updateAnnotationStyle(
    pageIndex: number,
    annotIndex: number,
    patch: {
      color?: RgbColor;
      borderWidth?: number;
      fontSize?: number;
      text?: string;
      rect?: RectTuple;
      opacity?: number;
    },
  ): AnnotationRecord {
    const page = this.loadPage(pageIndex);
    const annots = page.getAnnotations();
    const annot = annots[annotIndex];
    if (!annot) {
      throw new Error(`주석을 찾을 수 없습니다 (index=${annotIndex}).`);
    }
    const pdfType = annot.getType();

    if (pdfType === 'FreeText') {
      const rect = patch.rect ? normalizeRect(patch.rect) : (annot.getRect() as RectTuple);
      const da = annot.getDefaultAppearance();
      const existingRich = this.readRichTextFromAnnot(annot);
      const nextText = patch.text !== undefined ? patch.text : annot.getContents();
      const nextSize =
        patch.fontSize !== undefined
          ? Math.max(8, Math.min(72, patch.fontSize))
          : da.size > 0
            ? da.size
            : 14;
      const nextColor = patch.color !== undefined ? patch.color : toRgbColor(da.color);

      const nextRich: RichTextDoc =
        existingRich && patch.text === undefined
          ? {
              align: existingRich.align,
              runs: existingRich.runs.map((r) => ({
                ...r,
                fontSize: patch.fontSize !== undefined ? nextSize : r.fontSize,
                color: patch.color !== undefined ? nextColor : r.color,
              })),
            }
          : {
              align: existingRich?.align ?? 'left',
              runs: [{ text: nextText, fontFamily: 'sans', fontSize: nextSize, color: nextColor }],
            };

      annot.setRect(rect);
      annot.setContents(richTextPlainText(nextRich));
      annot.setDefaultAppearance('Helv', nextSize, nextColor);
      annot.setColor([]);
      this.writeRichTextToAnnot(annot, nextRich);
      annot.update();
      this.renderRichFreeTextAppearance(annot, rect, nextRich);
    } else {
      if (patch.rect && annot.hasRect()) {
        annot.setRect(normalizeRect(patch.rect));
      }
      if (patch.color !== undefined && pdfType !== 'Stamp') {
        annot.setColor(patch.color);
        if (pdfType === 'Line' && annot.getLineEndingStyles().end !== 'None') {
          annot.setInteriorColor(patch.color);
        }
      }
      if (patch.borderWidth !== undefined && annot.hasBorder()) {
        annot.setBorderWidth(Math.max(0.5, patch.borderWidth));
      }
      if (patch.opacity !== undefined) {
        annot.setOpacity(Math.max(0.1, Math.min(1, patch.opacity)));
      }
      if (pdfType !== 'Stamp') {
        annot.update();
      }
    }

    return this.serializeAnnotation(annot, annotIndex);
  }

  deleteAnnotation(pageIndex: number, annotIndex: number): void {
    const page = this.loadPage(pageIndex);
    const annots = page.getAnnotations();
    const annot = annots[annotIndex];
    if (!annot) {
      throw new Error(`삭제할 주석을 찾을 수 없습니다 (index=${annotIndex}).`);
    }
    page.deleteAnnotation(annot);
    page.update();
  }

  exportBytes(): Uint8Array {
    // No garbage collection on the open document: it renumbers objects, and fonts added later would point to wrong ones.
    const rawBuf = this.doc.saveToBuffer('compress');
    const raw = rawBuf.asUint8Array().slice();
    rawBuf.destroy();

    const tempDoc = new mupdf.PDFDocument(raw);
    try {
      tempDoc.subsetFonts();
      const finalBuf = tempDoc.saveToBuffer('garbage=3,compress');
      const out = finalBuf.asUint8Array().slice();
      finalBuf.destroy();
      return out;
    } finally {
      tempDoc.destroy();
    }
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    for (const f of [this.font, this.boldFont, this.serifFont, this.monoFont]) {
      try {
        f?.destroy();
      } catch {
        // ignore
      }
    }
    try {
      this.doc.destroy();
    } catch {
      // ignore
    }
  }
}
