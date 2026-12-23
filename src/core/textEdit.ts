import * as mupdf from 'mupdf';
import {
  measureTextWidth,
  type PdfEditorEngine,
  type PointTuple,
  type RectTuple,
  type RgbColor,
} from './pdfEngine';

export interface TextLineInfo {
  id: string;
  text: string;
  bbox: RectTuple;
  origin: PointTuple;
  fontSize: number;
  color: RgbColor;
}

export interface TextEditResult {
  appliedFontSize: number;
  originalFontSize: number;
  shrunk: boolean;
  overflowed: boolean;
  warning: string | null;
}

function normalizeColor(raw: mupdf.Color | undefined): RgbColor {
  if (!raw) return [0, 0, 0];
  if (raw.length === 1) return [raw[0], raw[0], raw[0]];
  if (raw.length === 3) return [raw[0], raw[1], raw[2]];
  const [c, m, y, k] = raw;
  return [(1 - c) * (1 - k), (1 - m) * (1 - k), (1 - y) * (1 - k)];
}

export function extractTextLines(engine: PdfEditorEngine, pageIndex: number): TextLineInfo[] {
  const page = engine.loadPage(pageIndex);
  const stext = page.toStructuredText('preserve-whitespace');
  const rawLines: Array<{
    bbox: RectTuple;
    chars: Array<{ c: string; origin: PointTuple; size: number; color: RgbColor }>;
  }> = [];

  try {
    stext.walk({
      beginLine(bbox) {
        rawLines.push({
          bbox: [bbox[0], bbox[1], bbox[2], bbox[3]],
          chars: [],
        });
      },
      onChar(c, origin, _font, size, _quad, color) {
        const current = rawLines[rawLines.length - 1];
        if (!current) return;
        const normalizedChar = c === '\u00a0' ? ' ' : c;
        current.chars.push({
          c: normalizedChar,
          origin: [origin[0], origin[1]],
          size: Number.isFinite(size) && size > 0 ? size : 12,
          color: normalizeColor(color),
        });
      },
    });
  } finally {
    stext.destroy();
  }

  const lines: TextLineInfo[] = [];
  for (let i = 0; i < rawLines.length; i += 1) {
    const raw = rawLines[i];
    const text = raw.chars.map((ch) => ch.c).join('').trim();
    if (!text) continue;
    const firstVisible = raw.chars.find((ch) => ch.c.trim().length > 0) ?? raw.chars[0];
    const fontSize = Math.max(6, Math.min(120, firstVisible ? firstVisible.size : 12));
    const origin: PointTuple = firstVisible
      ? [firstVisible.origin[0], firstVisible.origin[1]]
      : [raw.bbox[0], raw.bbox[3] - fontSize * 0.2];
    const color: RgbColor = firstVisible ? firstVisible.color : [0, 0, 0];

    lines.push({
      id: `line-${lines.length}`,
      text,
      bbox: raw.bbox,
      origin,
      fontSize,
      color,
    });
  }

  return lines;
}

export function isScannedPage(engine: PdfEditorEngine, pageIndex: number): boolean {
  return extractTextLines(engine, pageIndex).length === 0;
}

export function findTextLineAtPoint(
  lines: TextLineInfo[],
  x: number,
  y: number,
  padding = 3,
): TextLineInfo | null {
  for (const line of lines) {
    const [x0, y0, x1, y1] = line.bbox;
    if (x >= x0 - padding && x <= x1 + padding && y >= y0 - padding && y <= y1 + padding) {
      return line;
    }
  }
  return null;
}

let fontResourceSeq = 1;

export function replaceTextLine(
  engine: PdfEditorEngine,
  pageIndex: number,
  line: TextLineInfo,
  newText: string,
): TextEditResult {
  const page = engine.loadPage(pageIndex);
  const pageBounds = page.getBounds();
  const pageWidth = Math.max(100, pageBounds[2] - pageBounds[0]);

  const originalBoxWidth = Math.max(20, line.bbox[2] - line.bbox[0]);
  const maxRightRoom = Math.max(originalBoxWidth, pageWidth - line.bbox[0] - 24);
  const targetWidth = Math.min(maxRightRoom, originalBoxWidth * 1.12 + 8);

  const originalFontSize = line.fontSize;
  let appliedFontSize = originalFontSize;
  let shrunk = false;
  let overflowed = false;
  let warning: string | null = null;

  const cleanText = newText.replace(/\r?\n/g, ' ').trim();
  if (cleanText.length > 0) {
    const naturalWidth = measureTextWidth(engine.font, cleanText, originalFontSize);
    if (naturalWidth > targetWidth) {
      const fitted = originalFontSize * (targetWidth / naturalWidth);
      const minReadable = Math.max(6, originalFontSize * 0.55);
      shrunk = true;
      if (fitted >= minReadable) {
        appliedFontSize = Number(fitted.toFixed(2));
      } else {
        appliedFontSize = Number(minReadable.toFixed(2));
        overflowed = true;
        warning =
          '새 글자가 원래 칸보다 길어 글자를 줄였지만 칸을 넘칩니다. 문장을 줄이거나 \'글자\' 도구로 새로 배치해 주세요.';
      }
    }
  }

  // Step 1: Text-only redaction (preserves images and vector line art)
  const redact = page.createAnnotation('Redact');
  redact.setRect(line.bbox);
  redact.update();
  page.applyRedactions(
    false,
    mupdf.PDFPage.REDACT_IMAGE_NONE,
    mupdf.PDFPage.REDACT_LINE_ART_NONE,
    mupdf.PDFPage.REDACT_TEXT_REMOVE,
  );

  // Step 2: Insert replacement text using bundled Noto Sans KR in PDF content stream
  if (cleanText.length > 0) {
    const fontRef = engine.doc.addFont(engine.font);
    const pageObj = page.getObject();

    let resources = pageObj.get('Resources');
    if (!resources || resources.isNull()) {
      resources = engine.doc.newDictionary();
      pageObj.put('Resources', resources);
    }
    let fontsDict = resources.get('Font');
    if (!fontsDict || fontsDict.isNull()) {
      fontsDict = engine.doc.newDictionary();
      resources.put('Font', fontsDict);
    }

    const fontKey = `F_NotoEdit_${fontResourceSeq++}`;
    fontsDict.put(fontKey, fontRef);

    let hex = '';
    for (const ch of cleanText) {
      const gid = engine.font.encodeCharacter(ch);
      hex += gid.toString(16).padStart(4, '0');
    }

    // Map display-space baseline origin and axes back to PDF content stream user space
    const inv = mupdf.Matrix.invert(page.getTransform());
    const [ox, oy] = line.origin;
    const tx = inv[0] * ox + inv[2] * oy + inv[4];
    const ty = inv[1] * ox + inv[3] * oy + inv[5];
    const a = inv[0];
    const b = inv[1];
    const c = -inv[2];
    const d = -inv[3];
    const [r, g, bl] = line.color;

    const streamStr = [
      'q',
      'BT',
      `/${fontKey} ${appliedFontSize.toFixed(2)} Tf`,
      `${r.toFixed(4)} ${g.toFixed(4)} ${bl.toFixed(4)} rg`,
      `${a.toFixed(4)} ${b.toFixed(4)} ${c.toFixed(4)} ${d.toFixed(4)} ${tx.toFixed(2)} ${ty.toFixed(2)} Tm`,
      `<${hex}> Tj`,
      'ET',
      'Q',
      '',
    ].join('\n');

    const newStream = engine.doc.addStream(streamStr, engine.doc.newDictionary());
    const oldContents = pageObj.get('Contents');
    if (oldContents && !oldContents.isNull()) {
      const qOpen = engine.doc.addStream('q\n', engine.doc.newDictionary());
      const qClose = engine.doc.addStream('\nQ\n', engine.doc.newDictionary());
      const arr = engine.doc.newArray();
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

  return {
    appliedFontSize,
    originalFontSize,
    shrunk,
    overflowed,
    warning,
  };
}
