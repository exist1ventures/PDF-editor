import { describe, expect, it } from 'vitest';
import * as mupdf from 'mupdf';
import { createSampleFixturePdf, loadBundledFontBytes } from '../scripts/generate-test-pdf';
import { PdfEditorEngine, type RectTuple } from '../src/core/pdfEngine';
import { rotatePageBy90 } from '../src/core/pageOps';
import {
  clampCropRect,
  cropToSourcePixels,
  moveCropEdge,
  resizeFromCorner,
} from '../src/core/imageTransform';

/** 40x20 PNG: top-left red, top-right blue, bottom-left green, bottom-right black; last column transparent. */
function quadrantPng(): Uint8Array {
  const pix = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, 40, 20], true);
  const px = pix.getPixels();
  for (let y = 0; y < 20; y += 1) {
    for (let x = 0; x < 40; x += 1) {
      const o = (y * 40 + x) * 4;
      const c = y < 10 ? (x < 20 ? [255, 0, 0] : [0, 0, 255]) : x < 20 ? [0, 255, 0] : [0, 0, 0];
      px.set([...c, x === 39 ? 0 : 255], o);
    }
  }
  const png = pix.asPNG().slice();
  pix.destroy();
  return png;
}

function pixelAt(doc: mupdf.PDFDocument, x: number, y: number): number[] {
  const pix = doc.loadPage(0).toPixmap(mupdf.Matrix.identity, mupdf.ColorSpace.DeviceRGB, false, true);
  const o = (Math.round(y) * pix.getWidth() + Math.round(x)) * 3;
  const out = Array.from(pix.getPixels().slice(o, o + 3));
  pix.destroy();
  return out;
}

function stampImageSize(annot: mupdf.PDFAnnotation, doc: mupdf.PDFDocument): [number, number] {
  let size: [number, number] = [0, 0];
  annot
    .getObject()
    .get('AP')
    .get('N')
    .get('Resources')
    .get('XObject')
    .forEach((v) => {
      const img = doc.loadImage(v);
      size = [img.getWidth(), img.getHeight()];
      img.destroy();
    });
  return size;
}

describe('imageTransform geometry', () => {
  const rect: RectTuple = [100, 100, 200, 150]; // 2:1

  it('resizes from a corner with aspect lock, anchoring the opposite corner', () => {
    expect(resizeFromCorner(rect, 'se', [300, 160], true)).toEqual([100, 100, 300, 200]);
    expect(resizeFromCorner(rect, 'nw', [50, 140], true)).toEqual([50, 75, 200, 150]);
    const ne = resizeFromCorner(rect, 'ne', [220, 0], true); // y moved farther: height 150 -> width 300
    expect(ne).toEqual([100, 0, 400, 150]);
  });

  it('resizes freely without aspect lock and never flips past the anchor', () => {
    expect(resizeFromCorner(rect, 'se', [130, 200], false)).toEqual([100, 100, 130, 200]);
    expect(resizeFromCorner(rect, 'sw', [500, 90], false)).toEqual([192, 100, 200, 108]);
    const tiny = resizeFromCorner(rect, 'se', [0, 0], true);
    expect(tiny[3] - tiny[1]).toBeCloseTo(8);
    expect((tiny[2] - tiny[0]) / (tiny[3] - tiny[1])).toBeCloseTo(2);
  });

  it('clamps crop rects to the image and moves single edges', () => {
    expect(clampCropRect([90, 80, 260, 120], rect)).toEqual([100, 100, 200, 120]);
    expect(moveCropEdge(rect, 'w', [150, 0], rect)).toEqual([150, 100, 200, 150]);
    expect(moveCropEdge(rect, 'w', [500, 0], rect)).toEqual([192, 100, 200, 150]);
    expect(moveCropEdge(rect, 'n', [0, 20], rect)).toEqual([100, 100, 200, 150]);
    expect(moveCropEdge(rect, 's', [0, 130], rect)).toEqual([100, 100, 200, 130]);
  });

  it('maps a crop to source pixels', () => {
    expect(cropToSourcePixels([150, 100, 200, 125], rect, 40, 20)).toEqual({ x: 20, y: 0, width: 20, height: 10 });
    expect(cropToSourcePixels(rect, rect, 40, 20)).toEqual({ x: 0, y: 0, width: 40, height: 20 });
    expect(cropToSourcePixels([0, 0, 999, 999], rect, 40, 20)).toEqual({ x: 0, y: 0, width: 40, height: 20 });
  });
});

describe('Phase 9: placed image resize + crop persist in saved PDF', () => {
  const fontBytes = loadBundledFontBytes();
  const samplePdf = createSampleFixturePdf(fontBytes);

  it('saves a resized image stamp at the new size', () => {
    const engine = PdfEditorEngine.open(samplePdf, fontBytes);
    const before = engine.listAnnotations(0).length;
    const created = engine.addImageStamp(0, { rect: [300, 600, 340, 620], imageBytes: quadrantPng() });
    const resized = resizeFromCorner(created.bounds, 'se', [420, 0], true);
    engine.updateAnnotationStyle(0, created.index, { rect: resized });
    const saved = engine.exportBytes();
    engine.destroy();

    const doc = new mupdf.PDFDocument(saved);
    const annot = doc.loadPage(0).getAnnotations()[before];
    expect(annot.getRect()).toEqual([300, 600, 420, 660]);
    expect(pixelAt(doc, 310, 610)).toEqual([255, 0, 0]);
    expect(pixelAt(doc, 400, 650)).toEqual([0, 0, 0]);
    doc.destroy();
  });

  it('crops to the source pixels of the chosen rect and drops the rest', () => {
    const engine = PdfEditorEngine.open(samplePdf, fontBytes);
    const before = engine.listAnnotations(0).length;
    const created = engine.addImageStamp(0, { rect: [300, 600, 380, 640], imageBytes: quadrantPng() });
    // keep the right half: blue on top, black below, transparent last column
    const result = engine.cropImageStamp(0, created.index, [340, 590, 400, 640]);
    expect(result.bounds).toEqual([340, 600, 380, 640]);
    expect(result.kind).toBe('Stamp');
    const saved = engine.exportBytes();
    engine.destroy();

    const doc = new mupdf.PDFDocument(saved);
    const annot = doc.loadPage(0).getAnnotations()[before];
    expect(annot.getRect()).toEqual([340, 600, 380, 640]);
    expect(stampImageSize(annot, doc)).toEqual([20, 20]);
    expect(pixelAt(doc, 350, 610)).toEqual([0, 0, 255]);
    expect(pixelAt(doc, 350, 630)).toEqual([0, 0, 0]);
    expect(pixelAt(doc, 379, 610)).toEqual([255, 255, 255]); // soft mask kept: transparent column shows page
    expect(pixelAt(doc, 320, 610)).toEqual([255, 255, 255]); // cropped-away red is gone
    doc.destroy();
  });

  it.each([90, 180, 270])('keeps the chosen visible pixels after a %d° page rotation and export', (rotation) => {
    const engine = PdfEditorEngine.open(samplePdf, fontBytes);
    const stamp = engine.addImageStamp(0, { rect: [300, 600, 380, 640], imageBytes: quadrantPng() });
    for (let angle = 0; angle < rotation; angle += 90) rotatePageBy90(engine, 0);
    const [left, top, right, bottom] = engine.listAnnotations(0)[stamp.index].bounds;
    const halfX = (left + right) / 2;
    const halfY = (top + bottom) / 2;
    const keep: RectTuple = rotation === 90 ? [halfX, halfY, right, bottom]
      : rotation === 180 ? [left, halfY, halfX, bottom] : [left, top, halfX, halfY];
    const x = (keep[0] + keep[2]) / 2;
    const y = (keep[1] + keep[3]) / 2;
    expect(pixelAt(engine.doc, x, y)).toEqual([0, 0, 255]);
    engine.cropImageStamp(0, stamp.index, keep);
    const saved = new mupdf.PDFDocument(engine.exportBytes());
    expect(saved.loadPage(0).getAnnotations()[stamp.index].getRect()).toEqual(keep);
    expect(pixelAt(saved, x, y)).toEqual([0, 0, 255]);
    saved.destroy();
    engine.destroy();
  });

  it('flags only image stamps as eligible for the image tools after reopening', () => {
    const engine = PdfEditorEngine.open(samplePdf, fontBytes);
    const image = engine.addImageStamp(0, { rect: [300, 600, 380, 640], imageBytes: quadrantPng() });
    const standard = engine.loadPage(0).createAnnotation('Stamp');
    standard.setRect([100, 100, 160, 130]);
    standard.update();
    const saved = PdfEditorEngine.open(engine.exportBytes(), fontBytes);
    expect(saved.listAnnotations(0)[image.index].isImageStamp).toBe(true);
    const genericStamp = saved.listAnnotations(0)[image.index + 1];
    expect(genericStamp.kind).toBe('Stamp');
    expect(genericStamp.isImageStamp).toBe(false);
    expect(() => saved.cropImageStamp(0, genericStamp.index, [100, 100, 125, 125])).toThrow();
    saved.destroy();
    engine.destroy();
  });

  it('rejects crop on non-image annotations', () => {
    const engine = PdfEditorEngine.open(samplePdf, fontBytes);
    const sq = engine.addSquare(0, { rect: [10, 10, 50, 50], color: [0, 0, 0], borderWidth: 1 });
    expect(() => engine.cropImageStamp(0, sq.index, [10, 10, 30, 30])).toThrow();
    engine.destroy();
  });
});
