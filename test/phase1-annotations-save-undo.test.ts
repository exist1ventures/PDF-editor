import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import * as mupdf from 'mupdf';
import { createSampleFixturePdf, createTestPngBytes, loadBundledFontBytes } from '../scripts/generate-test-pdf';
import { PdfEditorEngine } from '../src/core/pdfEngine';
import { DocumentHistory } from '../src/core/history';
import { assertNotOriginalPath, defaultEditedFileName, defaultEditedFilePath, isSamePath } from '../src/core/saveGuard';

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

describe('Phase 1: Open, Render, Annotations (6 types), Save As guard, Undo/Redo', () => {
  const fontBytes = loadBundledFontBytes();
  const samplePdf = createSampleFixturePdf(fontBytes);

  it('opens fixture PDF, renders page 1 to RGBA pixmap, and preserves original SHA-256 on disk', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdf-editor-p1-'));
    const origPath = path.join(tmpDir, '계약서 초안.pdf');
    fs.writeFileSync(origPath, samplePdf);
    const origSha = sha256(fs.readFileSync(origPath));

    const engine = PdfEditorEngine.open(new Uint8Array(fs.readFileSync(origPath)), fontBytes);
    expect(engine.getPageCount()).toBe(4);

    const rendered = engine.renderPage(0, 1.5);
    expect(rendered.width).toBeGreaterThan(800);
    expect(rendered.height).toBeGreaterThan(1200);
    expect(rendered.rgba.length).toBe(rendered.width * rendered.height * 4);

    // Save As path generation & overwrite guard
    expect(defaultEditedFileName(origPath)).toBe('계약서 초안-편집.pdf');
    const savePath = defaultEditedFilePath(origPath);
    expect(savePath).toBe(path.join(tmpDir, '계약서 초안-편집.pdf'));
    expect(isSamePath(origPath, origPath)).toBe(true);
    expect(() => assertNotOriginalPath(origPath, origPath)).toThrow(/원본/);

    const exported = engine.exportBytes();
    fs.writeFileSync(savePath, exported);
    expect(sha256(fs.readFileSync(origPath))).toBe(origSha);

    engine.destroy();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('creates all 6 annotation kinds (FreeText, Square, Line, Arrow, Stamp, Ink, Highlight), persists them, and verifies via MuPDF re-open', () => {
    const engine = PdfEditorEngine.open(samplePdf, fontBytes);

    engine.addFreeText(0, {
      rect: [72, 240, 300, 276],
      text: '추가한 한글 메모 Note',
      fontSize: 14,
      color: [0.85, 0.1, 0.1],
    });
    engine.addSquare(0, {
      rect: [320, 240, 440, 320],
      color: [0.1, 0.3, 0.9],
      borderWidth: 2.5,
    });
    engine.addLine(0, {
      start: [72, 420],
      end: [240, 450],
      color: [0.1, 0.1, 0.1],
      borderWidth: 2,
      arrow: false,
    });
    engine.addLine(0, {
      start: [260, 420],
      end: [430, 450],
      color: [0.9, 0.2, 0.1],
      borderWidth: 2.5,
      arrow: true,
    });
    engine.addImageStamp(0, {
      rect: [360, 500, 480, 590],
      imageBytes: createTestPngBytes(40, 30, [20, 150, 80]),
    });
    engine.addInk(0, {
      strokes: [
        [
          [80, 520],
          [130, 540],
          [180, 515],
        ],
      ],
      color: [0.1, 0.55, 0.2],
      borderWidth: 3,
    });
    engine.addHighlight(0, {
      quads: [[72, 156, 260, 156, 72, 174, 260, 174]],
      color: [1, 0.92, 0.2],
      opacity: 0.45,
    });

    const saved = engine.exportBytes();
    engine.destroy();

    // Independent MuPDF re-read verification
    const verifyDoc = new mupdf.PDFDocument(saved);
    const page = verifyDoc.loadPage(0);
    const annots = page.getAnnotations();
    expect(annots.length).toBe(7);

    const types = annots.map((a) => a.getType());
    expect(types).toEqual(['FreeText', 'Square', 'Line', 'Line', 'Stamp', 'Ink', 'Highlight']);
    expect(annots[0].getContents()).toBe('추가한 한글 메모 Note');
    expect(annots[2].getLineEndingStyles().end).toBe('None');
    expect(annots[3].getLineEndingStyles().end).toBe('ClosedArrow');
    expect(annots[5].getInkList()[0].length).toBe(3);
    expect(annots[6].getQuadPoints().length).toBe(1);

    verifyDoc.destroy();
  });

  it('supports selecting, moving, restyling (color/width/text), and deleting annotations', () => {
    const engine = PdfEditorEngine.open(samplePdf, fontBytes);
    engine.addSquare(0, { rect: [100, 100, 200, 180], color: [0, 0, 0], borderWidth: 1.5 });
    engine.addFreeText(0, { rect: [100, 200, 260, 236], text: '초기 문구', fontSize: 12, color: [0, 0, 0] });

    const before = engine.listAnnotations(0);
    expect(before.length).toBe(2);

    // Move square by (+40, +30) and change color/borderWidth
    engine.moveAnnotation(0, 0, 40, 30);
    engine.updateAnnotationStyle(0, 0, { color: [0.9, 0.1, 0.1], borderWidth: 4 });
    // Edit FreeText contents
    engine.updateAnnotationStyle(0, 1, { text: '수정한 문구', fontSize: 16, color: [0.1, 0.2, 0.8] });

    const afterEdit = engine.listAnnotations(0);
    expect(Math.round(afterEdit[0].bounds[0])).toBe(140);
    expect(Math.round(afterEdit[0].bounds[1])).toBe(130);
    expect(afterEdit[0].borderWidth).toBeCloseTo(4, 1);
    expect(afterEdit[0].color[0]).toBeCloseTo(0.9, 1);
    expect(afterEdit[1].contents).toBe('수정한 문구');

    // Delete square
    engine.deleteAnnotation(0, 0);
    const saved = engine.exportBytes();
    engine.destroy();

    const verifyDoc = new mupdf.PDFDocument(saved);
    const annots = verifyDoc.loadPage(0).getAnnotations();
    expect(annots.length).toBe(1);
    expect(annots[0].getType()).toBe('FreeText');
    expect(annots[0].getContents()).toBe('수정한 문구');
    verifyDoc.destroy();
  });

  it('snaps highlight quads to text lines when dragging over text and translates Line/Ink/Highlight/Stamp cleanly', () => {
    const engine = PdfEditorEngine.open(samplePdf, fontBytes);
    const quads = engine.computeHighlightQuadsFromDrag(0, [72, 165], [240, 168]);
    expect(quads.length).toBeGreaterThanOrEqual(1);
    engine.addHighlight(0, { quads, color: [1, 0.9, 0.2], opacity: 0.45 });
    engine.addLine(0, { start: [50, 300], end: [150, 320], color: [0, 0, 0], borderWidth: 2, arrow: true });
    engine.addInk(0, { strokes: [[[60, 400], [90, 410], [120, 405]]], color: [0, 0, 0], borderWidth: 2 });
    engine.addImageStamp(0, { rect: [200, 400, 280, 460], imageBytes: createTestPngBytes(20, 20) });

    engine.moveAnnotation(0, 0, 10, 5); // Highlight
    engine.moveAnnotation(0, 1, 20, 15); // Line/Arrow
    engine.moveAnnotation(0, 2, 15, 25); // Ink
    engine.moveAnnotation(0, 3, 30, 10); // Stamp

    const list = engine.listAnnotations(0);
    expect(Math.round(list[1].lineStart![0])).toBe(70);
    expect(Math.round(list[1].lineEnd![1])).toBe(335);
    expect(Math.round(list[2].strokes![0][0][0])).toBe(75);
    expect(Math.round(list[3].bounds[0])).toBe(230);
    expect(() => PdfEditorEngine.open(new Uint8Array(), fontBytes)).toThrow(/빈 PDF/);
    engine.destroy();
  });

  it('supports Undo (⌘Z) and Redo (⌘⇧Z) across document edits via DocumentHistory', () => {
    const history = new DocumentHistory(samplePdf);
    expect(history.canUndo()).toBe(false);
    expect(history.canRedo()).toBe(false);

    // Edit 1: add Square
    const eng1 = PdfEditorEngine.open(history.current(), fontBytes);
    eng1.addSquare(0, { rect: [60, 60, 140, 140], color: [0, 0, 0], borderWidth: 2 });
    history.push(eng1.exportBytes(), '사각형 추가');
    eng1.destroy();

    expect(history.canUndo()).toBe(true);
    expect(history.canRedo()).toBe(false);

    // Undo restores 0 annotations
    const undone = history.undo();
    expect(undone).not.toBeNull();
    const engUndo = PdfEditorEngine.open(undone!, fontBytes);
    expect(engUndo.listAnnotations(0).length).toBe(0);
    engUndo.destroy();
    expect(history.canRedo()).toBe(true);

    // Redo restores 1 annotation
    const redone = history.redo();
    expect(redone).not.toBeNull();
    const engRedo = PdfEditorEngine.open(redone!, fontBytes);
    expect(engRedo.listAnnotations(0).length).toBe(1);
    engRedo.destroy();
  });
});
