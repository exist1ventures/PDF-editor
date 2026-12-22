import { describe, expect, it } from 'vitest';
import * as mupdf from 'mupdf';
import { createSampleFixturePdf, loadBundledFontBytes } from '../scripts/generate-test-pdf';
import { PdfEditorEngine } from '../src/core/pdfEngine';
import { extractTextLines, findTextLineAtPoint, isScannedPage, replaceTextLine } from '../src/core/textEdit';
import { TEXT_EDIT_LIMITATIONS } from '../src/core/limits';

const readPageText = (doc: mupdf.PDFDocument, index: number) =>
  doc.loadPage(index).toStructuredText('preserve-whitespace').asText().replace(/\u00a0/g, ' ');

describe('Phase 3: Original text editing (stext -> text-only redaction -> Noto Sans KR insert)', () => {
  const fontBytes = loadBundledFontBytes();
  const samplePdf = createSampleFixturePdf(fontBytes);

  it('exposes the 4 required text-edit limitations for first-use and help modals', () => {
    expect(TEXT_EDIT_LIMITATIONS.length).toBe(4);
    const joined = TEXT_EDIT_LIMITATIONS.map((item) => `${item.title} ${item.detail}`).join('\n');
    expect(joined).toContain('Noto Sans KR');
    expect(joined).toContain('줄 단위');
    expect(joined).toContain('스캔');
    expect(joined).toContain('암호');
  });

  it('extracts clickable text lines with text, bbox, fontSize, and RGB color, and detects scanned pages', () => {
    const engine = PdfEditorEngine.open(samplePdf, fontBytes);
    const p1Lines = extractTextLines(engine, 0);
    expect(p1Lines.length).toBe(3);
    expect(p1Lines[0].text).toBe('원래 한글 제목입니다');
    expect(p1Lines[0].fontSize).toBeCloseTo(18, 0);
    expect(p1Lines[1].text).toBe('Second English line for editing');
    expect(p1Lines[1].color[2]).toBeGreaterThan(0.5); // blue-ish [0.1, 0.25, 0.65]

    // Hit-test middle of line 0
    const cx = (p1Lines[0].bbox[0] + p1Lines[0].bbox[2]) / 2;
    const cy = (p1Lines[0].bbox[1] + p1Lines[0].bbox[3]) / 2;
    const hit = findTextLineAtPoint(p1Lines, cx, cy);
    expect(hit?.text).toBe('원래 한글 제목입니다');

    // Page 1 is NOT scanned; Page 3 (index 2) IS scanned (image only, 0 text)
    expect(isScannedPage(engine, 0)).toBe(false);
    expect(isScannedPage(engine, 2)).toBe(true);
    expect(extractTextLines(engine, 2).length).toBe(0);

    engine.destroy();
  });

  it('redacts ONLY original text (keeping images and vector lines) and inserts replacement Korean text verified in re-opened stext', () => {
    const engine = PdfEditorEngine.open(samplePdf, fontBytes);
    const lines = extractTextLines(engine, 0);
    const target = lines[0]; // "원래 한글 제목입니다"

    const res = replaceTextLine(engine, 0, target, '수정한 새 한글 제목');
    expect(res.overflowed).toBe(false);
    expect(res.appliedFontSize).toBeCloseTo(target.fontSize, 0);

    const saved = engine.exportBytes();
    engine.destroy();

    const doc = new mupdf.PDFDocument(saved);
    const p1Text = readPageText(doc, 0);
    expect(p1Text).toContain('수정한 새 한글 제목');
    expect(p1Text).not.toContain('원래 한글 제목입니다');
    // Other lines on page 1 remain untouched
    expect(p1Text).toContain('Second English line for editing');
    expect(p1Text).toContain('세 번째 한글 문장 2026');

    // Verify image and vector strokes on page 1 survived redaction!
    let imageCount = 0;
    let strokeCount = 0;
    const dev = new mupdf.Device({
      fillImage() {
        imageCount += 1;
      },
      strokePath() {
        strokeCount += 1;
      },
    });
    doc.loadPage(0).run(dev, mupdf.Matrix.identity);
    dev.close();
    dev.destroy();
    expect(imageCount).toBeGreaterThanOrEqual(1);
    expect(strokeCount).toBeGreaterThanOrEqual(2);

    doc.destroy();
  });

  it('auto-shrinks font size when replacement text is longer and returns overflow warning when still exceeding box', () => {
    const engine = PdfEditorEngine.open(samplePdf, fontBytes);
    const lines = extractTextLines(engine, 0);
    const target = lines[0];

    // Moderately longer -> shrinks without overflow warning
    const shrinkRes = replaceTextLine(
      engine,
      0,
      target,
      '원래 제목보다 조금 더 길어진 한글 제목 문장입니다',
    );
    expect(shrinkRes.shrunk).toBe(true);
    expect(shrinkRes.appliedFontSize).toBeLessThan(target.fontSize);

    // Extremely long -> hits minimum size floor and emits overflow warning
    const linesAfter = extractTextLines(engine, 0);
    const overflowRes = replaceTextLine(
      engine,
      0,
      linesAfter[0],
      '매우 길게 입력해서 원래 줄 너비를 훨씬 초과하고 최소 글자 크기로 줄여도 칸을 넘어가게 만드는 아주 긴 테스트 문장입니다 1234567890',
    );
    expect(overflowRes.shrunk).toBe(true);
    expect(overflowRes.overflowed).toBe(true);
    expect(overflowRes.warning).toBeTruthy();

    engine.destroy();
  });

  it('replaces original text accurately on a 90-degree rotated page and supports Undo back to original text', async () => {
    const { rotatePageBy90 } = await import('../src/core/pageOps');
    const { DocumentHistory } = await import('../src/core/history');

    const eng = PdfEditorEngine.open(samplePdf, fontBytes);
    rotatePageBy90(eng, 0, 90);
    const rotatedBytes = eng.exportBytes();
    eng.destroy();

    const history = new DocumentHistory(rotatedBytes, '회전 상태');
    const engRot = PdfEditorEngine.open(history.current(), fontBytes);
    const lines = extractTextLines(engRot, 0);
    const target = lines.find((l) => l.text.includes('원래 한글'))!;
    expect(target).toBeTruthy();

    replaceTextLine(engRot, 0, target, '회전 페이지 수정 완료');
    const editedBytes = engRot.exportBytes();
    history.push(editedBytes, '글자 고치기');
    engRot.destroy();

    const docAfter = new mupdf.PDFDocument(editedBytes);
    const afterText = readPageText(docAfter, 0);
    expect(afterText).toContain('회전 페이지 수정 완료');
    expect(afterText).not.toContain('원래 한글 제목입니다');
    docAfter.destroy();

    // Undo restores exact original text before redaction
    const restoredBytes = history.undo()!;
    const docUndo = new mupdf.PDFDocument(restoredBytes);
    expect(readPageText(docUndo, 0)).toContain('원래 한글 제목입니다');
    docUndo.destroy();
  });
});
