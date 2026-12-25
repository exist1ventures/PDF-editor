import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import * as mupdf from 'mupdf';
import {
  createSampleFixturePdf,
  createTestPngBytes,
  loadBundledFontBytes,
} from '../scripts/generate-test-pdf';
import { PdfEditorEngine } from '../src/core/pdfEngine';
import { isScannedPage } from '../src/core/textEdit';
import { computeCenteredImageRect, insertPastedImage } from '../src/core/pasteImage';
import { applyOcrInvisibleTextLayer, type OcrLine } from '../src/core/ocr';

function createSyntheticKoreanScanPdf(fontBytes: Uint8Array): Uint8Array {
  const font = new mupdf.Font('NotoSansKR', fontBytes);
  // Render Korean + English text into a pure raster PNG (NO text objects in resulting PDF)
  const pix = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, 1190, 1684], false);
  pix.clear(255);
  const draw = new mupdf.DrawDevice(mupdf.Matrix.identity, pix);
  const txt = new mupdf.Text();
  txt.showString(font, [46, 0, 0, -46, 110, 260], '오프라인 스캔 계약서 2026');
  txt.showString(font, [38, 0, 0, -38, 110, 380], 'Offline Vision OCR Check');
  draw.fillText(txt, mupdf.Matrix.identity, mupdf.ColorSpace.DeviceRGB, [0, 0, 0], 1);
  draw.close();
  const scanPng = pix.asPNG().slice();
  txt.destroy();
  draw.destroy();
  pix.destroy();
  font.destroy();

  // Embed ONLY the raster PNG onto a blank PDF page
  const buf = new mupdf.Buffer();
  const writer = new mupdf.DocumentWriter(buf, 'pdf', 'compress');
  const pageDev = writer.beginPage([0, 0, 595, 842]);
  const img = new mupdf.Image(scanPng);
  pageDev.fillImage(img, [595, 0, 0, 842, 0, 0], 1);
  writer.endPage();
  writer.close();
  img.destroy();

  const out = buf.asUint8Array().slice();
  buf.destroy();
  return out;
}

describe('Phase 6 (v2): Clipboard image paste & offline macOS Vision OCR', () => {
  const fontBytes = loadBundledFontBytes();
  const samplePdf = createSampleFixturePdf(fontBytes);

  it('pastes a clipboard PNG screenshot centered with aspect ratio preserved and persists as Stamp in saved PDF', () => {
    const rect = computeCenteredImageRect(595, 842, 1600, 800);
    const w = rect[2] - rect[0];
    const h = rect[3] - rect[1];
    expect(w / h).toBeCloseTo(2, 1);
    expect(w).toBeLessThanOrEqual(595 * 0.6);

    const engine = PdfEditorEngine.open(samplePdf, fontBytes);
    const png = createTestPngBytes(320, 160, [30, 140, 220]);
    const stamp = insertPastedImage(engine, 0, png);
    expect(stamp.kind).toBe('Stamp');

    const saved = engine.exportBytes();
    engine.destroy();

    const doc = new mupdf.PDFDocument(saved);
    const annots = doc.loadPage(0).getAnnotations();
    expect(annots.length).toBe(1);
    expect(annots[0].getType()).toBe('Stamp');
    doc.destroy();
  });

  it.skipIf(process.platform !== 'darwin')(
    'runs offline macOS Vision OCR on a synthetic Korean+English scanned PDF and embeds an invisible searchable text layer',
    () => {
    const scanPdf = createSyntheticKoreanScanPdf(fontBytes);
    const engine = PdfEditorEngine.open(scanPdf, fontBytes);

    // Before OCR: scanned page has zero text
    expect(isScannedPage(engine, 0)).toBe(true);

    // Render scanned page to PNG and invoke native offline macOS Vision helper
    const pagePng = engine.renderPagePng(0, 2.0);
    const helperPath = path.join(process.cwd(), 'src-tauri', 'resources', 'vision-ocr');
    const stdout = execFileSync(helperPath, { input: Buffer.from(pagePng) });
    const ocrLines = JSON.parse(stdout.toString('utf8')) as OcrLine[];

    expect(ocrLines.length).toBeGreaterThanOrEqual(2);
    const joinedOcr = ocrLines.map((l) => l.text).join(' ');
    expect(joinedOcr).toContain('오프라인');
    expect(joinedOcr).toContain('계약서');
    expect(joinedOcr).toMatch(/Offline|Vision|OCR/i);

    // Embed invisible text layer (3 Tr) into PDF and verify after save + MuPDF re-open
    const insertedCount = applyOcrInvisibleTextLayer(engine, 0, ocrLines);
    expect(insertedCount).toBe(ocrLines.length);
    expect(isScannedPage(engine, 0)).toBe(false);

    const saved = engine.exportBytes();
    engine.destroy();

    const doc = new mupdf.PDFDocument(saved);
    const extracted = doc
      .loadPage(0)
      .toStructuredText('preserve-whitespace')
      .asText()
      .replace(/\u00a0/g, ' ');
    expect(extracted).toContain('오프라인');
    expect(extracted).toContain('계약서');
    expect(extracted).toMatch(/Offline|Vision|OCR/i);

    // Verify original scanned raster image is still preserved
    let imageCount = 0;
    const dev = new mupdf.Device({
      fillImage() {
        imageCount += 1;
      },
    });
    doc.loadPage(0).run(dev, mupdf.Matrix.identity);
    dev.close();
    dev.destroy();
    expect(imageCount).toBeGreaterThanOrEqual(1);

    doc.destroy();
  });
});
