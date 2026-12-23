import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import * as mupdf from 'mupdf';
import { createSampleFixturePdf, loadBundledFontBytes } from '../scripts/generate-test-pdf';
import { PdfEditorEngine } from '../src/core/pdfEngine';
import {
  applyStyleToRange,
  isRichTextEmpty,
  richTextPlainText,
  toggleStyleInRange,
  type RichTextDoc,
} from '../src/core/richText';

function loadExtraFonts() {
  const root = process.cwd();
  return {
    bold: new Uint8Array(fs.readFileSync(path.join(root, 'public', 'fonts', 'IBMPlexSansKR-Bold.ttf'))),
    serif: new Uint8Array(fs.readFileSync(path.join(root, 'public', 'fonts', 'NanumMyeongjo-Regular.ttf'))),
    mono: new Uint8Array(fs.readFileSync(path.join(root, 'public', 'fonts', 'NanumGothicCoding-Regular.ttf'))),
  };
}

describe('Phase 5 (v2): Inline rich text box, auto-delete empty, partial formatting & PDF persistence', () => {
  const fontBytes = loadBundledFontBytes();
  const extraFonts = loadExtraFonts();
  const samplePdf = createSampleFixturePdf(fontBytes);

  it('applies partial formatting (Cmd+B/I/U, Cmd+Shift+X, color, size) ONLY to the selected substring', () => {
    let doc: RichTextDoc = {
      align: 'left',
      runs: [
        {
          text: '일반 굵게 기울임 밑줄 취소선 끝',
          fontFamily: 'sans',
          fontSize: 14,
          color: [0.07, 0.07, 0.07],
        },
      ],
    };

    // Bold "굵게" (index 3..5)
    doc = toggleStyleInRange(doc, 3, 5, 'bold');
    // Italic "기울임" (index 6..9)
    doc = toggleStyleInRange(doc, 6, 9, 'italic');
    // Underline "밑줄" (index 10..12)
    doc = toggleStyleInRange(doc, 10, 12, 'underline');
    // Strikethrough "취소선" (index 13..16)
    doc = toggleStyleInRange(doc, 13, 16, 'strike');
    // Red color on "굵게" (index 3..5)
    doc = applyStyleToRange(doc, 3, 5, { color: [0.85, 0.1, 0.1] });

    expect(richTextPlainText(doc)).toBe('일반 굵게 기울임 밑줄 취소선 끝');
    const boldRun = doc.runs.find((r) => r.text === '굵게');
    const italicRun = doc.runs.find((r) => r.text === '기울임');
    const underlineRun = doc.runs.find((r) => r.text === '밑줄');
    const strikeRun = doc.runs.find((r) => r.text === '취소선');
    const plainStart = doc.runs[0];

    expect(plainStart.text).toBe('일반 ');
    expect(plainStart.bold).toBeFalsy();
    expect(boldRun?.bold).toBe(true);
    expect(boldRun?.color[0]).toBeCloseTo(0.85, 2);
    expect(italicRun?.italic).toBe(true);
    expect(italicRun?.bold).toBeFalsy();
    expect(underlineRun?.underline).toBe(true);
    expect(strikeRun?.strike).toBe(true);

    // Toggling bold again on "굵게" turns bold off
    const unbolded = toggleStyleInRange(doc, 3, 5, 'bold');
    expect(unbolded.runs.find((r) => r.text === '굵게')?.bold).toBe(false);
  });

  it('auto-deletes empty text boxes on commit/update so no blank FreeText remains in the PDF', () => {
    const engine = PdfEditorEngine.open(samplePdf, fontBytes, extraFonts);

    const emptyDoc: RichTextDoc = {
      align: 'left',
      runs: [{ text: '   \n  ', fontFamily: 'sans', fontSize: 14, color: [0, 0, 0] }],
    };
    expect(isRichTextEmpty(emptyDoc)).toBe(true);
    expect(engine.addRichFreeText(0, { rect: [80, 260, 260, 300], rich: emptyDoc })).toBeNull();
    expect(engine.listAnnotations(0).length).toBe(0);

    // Create a non-empty box, then clear its text -> auto-deleted!
    const filled: RichTextDoc = {
      align: 'left',
      runs: [{ text: '임시 메모', fontFamily: 'sans', fontSize: 14, color: [0, 0, 0] }],
    };
    const created = engine.addRichFreeText(0, { rect: [80, 260, 260, 300], rich: filled });
    expect(created).not.toBeNull();
    expect(engine.listAnnotations(0).length).toBe(1);

    const cleared = engine.updateRichFreeText(0, 0, { rich: emptyDoc });
    expect(cleared).toBeNull();
    expect(engine.listAnnotations(0).length).toBe(0);

    engine.destroy();
  });

  it('saves partially formatted FreeText (Bold font, Italic shear, Underline & Strike lines, Center align) and verifies via MuPDF re-open', () => {
    const engine = PdfEditorEngine.open(samplePdf, fontBytes, extraFonts);

    const rich: RichTextDoc = {
      align: 'center',
      runs: [
        { text: '보통 ', fontFamily: 'sans', fontSize: 14, color: [0.07, 0.07, 0.07] },
        { text: '강조굵게', fontFamily: 'sans', fontSize: 16, bold: true, color: [0.85, 0.1, 0.1] },
        { text: ' 기울임', fontFamily: 'sans', fontSize: 14, italic: true, color: [0.1, 0.3, 0.85] },
        { text: ' 밑줄', fontFamily: 'sans', fontSize: 14, underline: true, color: [0.07, 0.07, 0.07] },
        { text: ' 취소선', fontFamily: 'sans', fontSize: 14, strike: true, color: [0.4, 0.4, 0.4] },
      ],
    };

    engine.addRichFreeText(0, { rect: [72, 260, 440, 310], rich });
    const saved = engine.exportBytes();
    engine.destroy();

    // Re-open with MuPDF and inspect the persisted annotation appearance + metadata
    const verifyDoc = new mupdf.PDFDocument(saved);
    const page = verifyDoc.loadPage(0);
    const annots = page.getAnnotations();
    expect(annots.length).toBe(1);
    expect(annots[0].getType()).toBe('FreeText');
    expect(annots[0].getContents()).toBe('보통 강조굵게 기울임 밑줄 취소선');

    // Walk the annotation's rendered appearance stream via MuPDF Device
    const seenFonts: Array<{ name: string; bold: boolean }> = [];
    let strokeLineCount = 0;
    let shearedGlyphs = 0;
    const dev = new mupdf.Device({
      fillText(text) {
        text.walk({
          beginSpan(font, trm) {
            seenFonts.push({ name: font.getName(), bold: font.isBold() });
            // Italic uses non-zero shear in trm[2]
            if (Math.abs(trm[2]) > 0.5) {
              shearedGlyphs += 1;
            }
          },
        });
      },
      strokePath() {
        strokeLineCount += 1;
      },
    });
    annots[0].run(dev, mupdf.Matrix.identity);
    dev.close();
    dev.destroy();

    // Bold span used distinct Bold font (IBMPlexSansKR-Bold)
    expect(seenFonts.some((f) => f.bold || /Bold/i.test(f.name))).toBe(true);
    // Regular span used NotoSansKR
    expect(seenFonts.some((f) => !f.bold)).toBe(true);
    // Italic span used oblique shear transform
    expect(shearedGlyphs).toBeGreaterThanOrEqual(1);
    // Underline + Strikethrough each drew a vector line path (at least 2 strokes)
    expect(strokeLineCount).toBeGreaterThanOrEqual(2);

    // Re-opening in PdfEditorEngine restores the rich span structure intact
    const reopen = PdfEditorEngine.open(saved, fontBytes, extraFonts);
    const restored = reopen.listAnnotations(0)[0];
    expect(restored.richText?.align).toBe('center');
    expect(restored.richText?.runs.find((r) => r.text === '강조굵게')?.bold).toBe(true);
    expect(restored.richText?.runs.find((r) => r.text === ' 밑줄')?.underline).toBe(true);
    reopen.destroy();

    verifyDoc.destroy();
  });
});
