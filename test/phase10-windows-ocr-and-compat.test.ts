import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import * as mupdf from 'mupdf';
import { loadBundledFontBytes } from '../scripts/generate-test-pdf';
import { applyOcrInvisibleTextLayer } from '../src/core/ocr';
import { PdfEditorEngine } from '../src/core/pdfEngine';
import { assertNotOriginalPath, defaultEditedFileName } from '../src/core/saveGuard';
import {
  buildBrowserOfflineOcrOptions,
  parsePngDimensions,
  parseTesseractBlocksToOcrLines,
  runOfflineTesseractOcr,
} from '../src/core/tesseractOcr';
import { isScannedPage } from '../src/core/textEdit';
import { getPlatformLabels, isMacPlatform } from '../src/platform/os';

function createSyntheticBilingualScanPdf(fontBytes: Uint8Array): Uint8Array {
  const font = new mupdf.Font('NotoSansKR', fontBytes);
  const pix = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, 1190, 1684], false);
  pix.clear(255);
  const draw = new mupdf.DrawDevice(mupdf.Matrix.identity, pix);
  const txt = new mupdf.Text();
  txt.showString(font, [54, 0, 0, -54, 110, 260], '오프라인 계약서 2026');
  txt.showString(font, [46, 0, 0, -46, 110, 400], 'Windows Offline OCR');
  draw.fillText(txt, mupdf.Matrix.identity, mupdf.ColorSpace.DeviceRGB, [0, 0, 0], 1);
  draw.close();
  const scanPng = pix.asPNG().slice();
  txt.destroy();
  draw.destroy();
  pix.destroy();
  font.destroy();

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

describe('Phase 10 (T393): Windows offline Tesseract OCR, platform labels, and unknown-path overwrite guard', () => {
  const fontBytes = loadBundledFontBytes();

  it('builds strictly local same-origin tesseract.js browser options with zero CDN URLs', () => {
    const opts = buildBrowserOfflineOcrOptions('http://tauri.localhost');
    expect(opts.workerPath).toBe('http://tauri.localhost/ocr/worker.min.js');
    expect(opts.corePath).toBe('http://tauri.localhost/ocr/tesseract-core-lstm.wasm.js');
    expect(opts.langPath).toBe('http://tauri.localhost/ocr/lang');
    expect(opts.workerBlobURL).toBe(false);
    expect(opts.gzip).toBe(true);
    expect(opts.cacheMethod).toBe('none');
    expect(JSON.stringify(opts)).not.toContain('jsdelivr');
    expect(JSON.stringify(opts)).not.toContain('https://');
  });

  it('parses PNG IHDR dimensions and normalizes Tesseract blocks into OcrLine coordinates', () => {
    const engine = PdfEditorEngine.open(createSyntheticBilingualScanPdf(fontBytes), fontBytes);
    const png = engine.renderPagePng(0, 2.0);
    engine.destroy();

    const dims = parsePngDimensions(png);
    expect(dims.width).toBeGreaterThan(1000);
    expect(dims.height).toBeGreaterThan(1400);
    expect(() => parsePngDimensions(new Uint8Array([1, 2, 3, 4]))).toThrow();

    const lines = parseTesseractBlocksToOcrLines(
      [
        {
          paragraphs: [
            {
              lines: [
                { text: '  오프라인 계약서 \n', confidence: 92, bbox: { x0: 100, y0: 200, x1: 600, y1: 280 } },
                { text: '   ', confidence: 10, bbox: { x0: 0, y0: 0, x1: 10, y1: 10 } },
              ],
            },
          ],
        },
      ],
      1000,
      2000,
    );
    expect(lines).toEqual([
      {
        text: '오프라인 계약서',
        bbox: [0.1, 0.1, 0.6, 0.14],
        confidence: 0.92,
      },
    ]);
  });

  it('runs offline tesseract.js (kor+eng) with network blocked on a Korean+English scanned PDF and embeds searchable text', async () => {
    const ocrDir = path.join(process.cwd(), 'public', 'ocr');
    expect(fs.existsSync(path.join(ocrDir, 'worker.min.js'))).toBe(true);
    expect(fs.existsSync(path.join(ocrDir, 'tesseract-core-lstm.wasm.js'))).toBe(true);
    expect(fs.existsSync(path.join(ocrDir, 'lang', 'kor.traineddata.gz'))).toBe(true);
    expect(fs.existsSync(path.join(ocrDir, 'lang', 'eng.traineddata.gz'))).toBe(true);

    const scanPdf = createSyntheticBilingualScanPdf(fontBytes);
    const engine = PdfEditorEngine.open(scanPdf, fontBytes);
    expect(isScannedPage(engine, 0)).toBe(true);

    const pagePng = engine.renderPagePng(0, 2.0);
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      throw new Error(`Offline OCR must never perform network fetch: ${String(input)}`);
    }) as typeof fetch;

    try {
      const ocrLines = await runOfflineTesseractOcr(pagePng, {
        langPath: path.join(ocrDir, 'lang'),
        cacheMethod: 'none',
        gzip: true,
      });

      expect(ocrLines.length).toBeGreaterThanOrEqual(2);
      const joined = ocrLines.map((l) => l.text).join(' ');
      expect(joined).toMatch(/오프라인|계약서/);
      expect(joined).toMatch(/Windows|Offline|OCR/i);
      for (const line of ocrLines) {
        expect(line.bbox[0]).toBeGreaterThanOrEqual(0);
        expect(line.bbox[1]).toBeGreaterThanOrEqual(0);
        expect(line.bbox[2]).toBeLessThanOrEqual(1);
        expect(line.bbox[3]).toBeLessThanOrEqual(1);
        expect(line.bbox[2]).toBeGreaterThan(line.bbox[0]);
        expect(line.bbox[3]).toBeGreaterThan(line.bbox[1]);
      }

      const inserted = applyOcrInvisibleTextLayer(engine, 0, ocrLines);
      expect(inserted).toBe(ocrLines.length);
      expect(isScannedPage(engine, 0)).toBe(false);
    } finally {
      globalThis.fetch = originalFetch;
    }

    const saved = engine.exportBytes();
    engine.destroy();

    const doc = new mupdf.PDFDocument(saved);
    const extracted = doc
      .loadPage(0)
      .toStructuredText('preserve-whitespace')
      .asText()
      .replace(/\u00a0/g, ' ');
    expect(extracted).toMatch(/오프라인|계약서/);
    expect(extracted).toMatch(/Windows|Offline|OCR/i);
    doc.destroy();
  }, 30000);

  it('blocks overwriting an HTML-dropped PDF whose original directory is unknown when saving with the same filename', () => {
    expect(defaultEditedFileName('계약서.pdf')).toBe('계약서-편집.pdf');
    expect(() =>
      assertNotOriginalPath(null, 'C:\\Users\\tester\\Desktop\\계약서.pdf', '계약서.pdf'),
    ).toThrow(/원본 PDF/);
    expect(() =>
      assertNotOriginalPath('', '/Users/tester/Desktop/계약서.PDF', '계약서.pdf'),
    ).toThrow(/원본 PDF/);
    expect(() =>
      assertNotOriginalPath(null, 'C:\\Users\\tester\\Desktop\\계약서-편집.pdf', '계약서.pdf'),
    ).not.toThrow();
  });

  it('switches shortcut symbols and OS copy between macOS and Windows', () => {
    expect(isMacPlatform('MacIntel')).toBe(true);
    expect(isMacPlatform('Win32')).toBe(false);

    const mac = getPlatformLabels(true);
    expect(mac.openShortcut).toBe('⌘O');
    expect(mac.saveAsShortcut).toBe('⌘⇧S');
    expect(mac.pasteShortcut).toBe('⌘V');
    expect(mac.boldShortcut).toBe('⌘B');
    expect(mac.strikeShortcut).toBe('⌘⇧X');
    expect(mac.ocrEngineLabel).toContain('Vision');

    const win = getPlatformLabels(false);
    expect(win.openShortcut).toBe('Ctrl+O');
    expect(win.saveAsShortcut).toBe('Ctrl+Shift+S');
    expect(win.pasteShortcut).toBe('Ctrl+V');
    expect(win.boldShortcut).toBe('Ctrl+B');
    expect(win.strikeShortcut).toBe('Ctrl+Shift+X');
    expect(win.ocrEngineLabel).toContain('오프라인 OCR');
    expect(win.emptyDesc).not.toContain('맥 안에서');
    expect(win.helpSubtitle).not.toContain('맥 PDF');
  });
});
