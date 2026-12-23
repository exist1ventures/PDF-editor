import * as mupdf from 'mupdf';
import { measureTextWidth, type PdfEditorEngine, type RectTuple } from './pdfEngine';

export interface OcrLine {
  text: string;
  /** Normalized top-left coordinates [x0, y0, x1, y1] in [0..1] */
  bbox: [number, number, number, number];
  confidence: number;
}

let ocrFontSeq = 1;

/**
 * Embeds OCR-recognized lines as an invisible searchable/selectable PDF text layer
 * using PDF Text Rendering Mode 3 (`3 Tr`) with bundled Noto Sans KR.
 */
export function applyOcrInvisibleTextLayer(
  engine: PdfEditorEngine,
  pageIndex: number,
  ocrLines: OcrLine[],
): number {
  const valid = ocrLines.filter((l) => l.text && l.text.trim().length > 0);
  if (valid.length === 0) return 0;

  const page = engine.loadPage(pageIndex);
  const bounds = page.getBounds();
  const pageX0 = bounds[0];
  const pageY0 = bounds[1];
  const pageW = Math.max(1, bounds[2] - bounds[0]);
  const pageH = Math.max(1, bounds[3] - bounds[1]);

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

  const fontKey = `F_NotoOcr_${ocrFontSeq++}`;
  fontsDict.put(fontKey, fontRef);

  const inv = mupdf.Matrix.invert(page.getTransform());
  const a = inv[0];
  const b = inv[1];
  const c = -inv[2];
  const d = -inv[3];

  const ops: string[] = ['q'];
  let inserted = 0;

  for (const line of valid) {
    const clean = line.text.replace(/\r?\n/g, ' ').trim();
    if (!clean) continue;

    const x0 = pageX0 + line.bbox[0] * pageW;
    const y0 = pageY0 + line.bbox[1] * pageH;
    const x1 = pageX0 + line.bbox[2] * pageW;
    const y1 = pageY0 + line.bbox[3] * pageH;

    const boxW = Math.max(8, x1 - x0);
    const boxH = Math.max(6, y1 - y0);
    const fontSize = Math.max(6, Math.min(96, boxH * 0.84));
    const naturalW = Math.max(1, measureTextWidth(engine.font, clean, fontSize));
    const hScalePct = Math.max(40, Math.min(180, (boxW / naturalW) * 100));

    // Place baseline near bottom of recognized line box
    const ox = x0;
    const oy = y1 - boxH * 0.14;
    const tx = inv[0] * ox + inv[2] * oy + inv[4];
    const ty = inv[1] * ox + inv[3] * oy + inv[5];

    let hex = '';
    for (const ch of clean) {
      const gid = engine.font.encodeCharacter(ch);
      hex += gid.toString(16).padStart(4, '0');
    }

    ops.push(
      'BT',
      '3 Tr',
      `/${fontKey} ${fontSize.toFixed(2)} Tf`,
      `${hScalePct.toFixed(1)} Tz`,
      `${a.toFixed(4)} ${b.toFixed(4)} ${c.toFixed(4)} ${d.toFixed(4)} ${tx.toFixed(2)} ${ty.toFixed(2)} Tm`,
      `<${hex}> Tj`,
      'ET',
    );
    inserted += 1;
  }

  ops.push('Q', '');
  if (inserted === 0) return 0;

  const newStream = engine.doc.addStream(ops.join('\n'), engine.doc.newDictionary());
  const oldContents = pageObj.get('Contents');
  if (oldContents && !oldContents.isNull()) {
    // Isolate existing page graphics state (e.g. unclosed `cm` transforms in scanned PDFs)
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

  return inserted;
}

/**
 * Optional conversion: creates editable FreeText annotations at each OCR line position.
 */
export function applyOcrAsEditableBoxes(
  engine: PdfEditorEngine,
  pageIndex: number,
  ocrLines: OcrLine[],
): number {
  const meta = engine.getPageMeta(pageIndex);
  let count = 0;
  for (const line of ocrLines) {
    const clean = line.text.trim();
    if (!clean) continue;
    const rect: RectTuple = [
      line.bbox[0] * meta.width,
      line.bbox[1] * meta.height,
      Math.max(line.bbox[0] * meta.width + 48, line.bbox[2] * meta.width),
      Math.max(line.bbox[1] * meta.height + 18, line.bbox[3] * meta.height),
    ];
    const fontSize = Math.max(9, Math.min(32, (rect[3] - rect[1]) * 0.72));
    engine.addRichFreeText(pageIndex, {
      rect,
      rich: {
        align: 'left',
        runs: [
          {
            text: clean,
            fontFamily: 'sans',
            fontSize: Math.round(fontSize),
            color: [0.07, 0.07, 0.07],
          },
        ],
      },
    });
    count += 1;
  }
  return count;
}
