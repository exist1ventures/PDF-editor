import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import * as mupdf from 'mupdf';
import {
  createSampleFixturePdf,
  createTestPngBytes,
  loadBundledFontBytes,
} from '../scripts/generate-test-pdf';
import {
  classifyHtmlDropTransfer,
  clientPointToPageDropPoint,
  inspectAndRenderSinglePagePdf,
  MAX_DROPPED_FILE_BYTES,
  URL_ONLY_DROP_MESSAGE,
  validateDroppedFileMeta,
} from '../src/core/dropImage';
import { insertPastedImage } from '../src/core/pasteImage';
import { PdfEditorEngine } from '../src/core/pdfEngine';

describe('Phase 7 (v3): Image Drag & Drop (coords, guards, HEIC, URL-only, 1-page PDF, save/reopen)', () => {
  const fontBytes = loadBundledFontBytes();
  const samplePdf = createSampleFixturePdf(fontBytes);

  it('converts client drop coordinates to exact PDF page coordinates across zoom levels and detects inside vs outside', () => {
    const surfaceRect = { left: 240, top: 100, width: 684, height: 968 }; // 595x842 @ 1.15x
    const hit = clientPointToPageDropPoint(240 + 115, 100 + 230, surfaceRect, 1.15, 595, 842);
    expect(hit.inside).toBe(true);
    expect(hit.point[0]).toBeCloseTo(100, 1);
    expect(hit.point[1]).toBeCloseTo(200, 1);

    // Outside page surface -> inside=false
    const miss = clientPointToPageDropPoint(50, 50, surfaceRect, 1.15, 595, 842);
    expect(miss.inside).toBe(false);

    // Zoom 2.0x accuracy
    const hit2x = clientPointToPageDropPoint(240 + 400, 100 + 600, { left: 240, top: 100, width: 1190, height: 1684 }, 2.0, 595, 842);
    expect(hit2x.inside).toBe(true);
    expect(hit2x.point).toEqual([200, 300]);
  });

  it('validates allowed extensions and rejects disallowed extensions, empty files, and >50MB files', () => {
    expect(validateDroppedFileMeta('screenshot.png', 1024).ok).toBe(true);
    expect(validateDroppedFileMeta('photo.JPG', 2048).ok).toBe(true);
    const heic = validateDroppedFileMeta('IMG_1234.heic', 4096);
    expect(heic.ok).toBe(true);
    if (heic.ok) expect(heic.category).toBe('convert-image');

    const pdf = validateDroppedFileMeta('sheet.pdf', 10000);
    expect(pdf.ok).toBe(true);
    if (pdf.ok) expect(pdf.category).toBe('pdf');

    // Rejected extensions
    for (const bad of ['virus.exe', 'script.sh', 'notes.txt', 'installer.dmg', 'noext']) {
      const res = validateDroppedFileMeta(bad, 1024);
      expect(res.ok, `${bad} must be rejected`).toBe(false);
    }

    // Rejected empty & >50MB
    expect(validateDroppedFileMeta('empty.png', 0).ok).toBe(false);
    const huge = validateDroppedFileMeta('huge.png', MAX_DROPPED_FILE_BYTES + 1);
    expect(huge.ok).toBe(false);
    if (!huge.ok) expect(huge.error).toContain('50MB');
  });

  it('shows save-first offline guidance when browser drag contains only a URL and ignores internal thumbnail reorder drags', () => {
    const uriDrop = classifyHtmlDropTransfer(
      [],
      ['text/uri-list'],
      (t) => (t === 'text/uri-list' ? 'https://example.com/photo.png' : ''),
    );
    expect(uriDrop.kind).toBe('url-only');
    if (uriDrop.kind === 'url-only') {
      expect(uriDrop.message).toBe(URL_ONLY_DROP_MESSAGE);
    }

    const htmlImgDrop = classifyHtmlDropTransfer(
      [],
      ['text/html'],
      (t) => (t === 'text/html' ? '<img src="https://cdn.example.com/a.jpg" />' : ''),
    );
    expect(htmlImgDrop.kind).toBe('url-only');
    if (htmlImgDrop.kind === 'url-only') {
      expect(htmlImgDrop.message).toBe(URL_ONLY_DROP_MESSAGE);
    }

    // Internal ThumbnailSidebar page index drag must be ignored
    const internal = classifyHtmlDropTransfer(
      [],
      ['text/plain'],
      (t) => (t === 'text/plain' ? '2' : ''),
    );
    expect(internal.kind).toBe('ignore');
  });

  it('converts a real macOS HEIC file offline to PNG, inserts at exact drop coordinate, saves PDF, and verifies Stamp persists after reopen', () => {
    const png = createTestPngBytes(160, 120, [20, 90, 210]);
    let insertBytes = png;

    if (process.platform === 'darwin') {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdf-editor-v3-heic-'));
      try {
        const srcPng = path.join(tmpDir, 'src.png');
        const heicPath = path.join(tmpDir, 'photo.heic');
        const outPng = path.join(tmpDir, 'out.png');
        fs.writeFileSync(srcPng, png);
        execFileSync('/usr/bin/sips', ['-s', 'format', 'heic', srcPng, '--out', heicPath], {
          stdio: 'pipe',
        });
        execFileSync('/usr/bin/sips', ['-s', 'format', 'png', heicPath, '--out', outPng], {
          stdio: 'pipe',
        });
        insertBytes = new Uint8Array(fs.readFileSync(outPng));
        expect(insertBytes[0]).toBe(0x89);
        expect(insertBytes[1]).toBe(0x50); // 'P'
        expect(insertBytes[2]).toBe(0x4e); // 'N'
        expect(insertBytes[3]).toBe(0x47); // 'G'
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    }

    const engine = PdfEditorEngine.open(samplePdf, fontBytes);
    // Drop near bottom-right (420, 620) instead of center
    const surfaceRect = { left: 100, top: 50, width: 595, height: 842 };
    const hit = clientPointToPageDropPoint(100 + 420, 50 + 620, surfaceRect, 1.0, 595, 842);
    expect(hit.inside).toBe(true);

    const created = insertPastedImage(engine, 0, insertBytes, hit.point);
    expect(created.kind).toBe('Stamp');
    const cx = (created.bounds[0] + created.bounds[2]) / 2;
    const cy = (created.bounds[1] + created.bounds[3]) / 2;
    expect(cx).toBeCloseTo(420, 0);
    expect(cy).toBeCloseTo(620, 0);

    const saved = engine.exportBytes();
    engine.destroy();

    // Reopen saved PDF independently with MuPDF and verify Stamp + dropped position persist
    const reopened = new mupdf.PDFDocument(saved);
    const annots = reopened.loadPage(0).getAnnotations();
    expect(annots.length).toBe(1);
    expect(annots[0].getType()).toBe('Stamp');
    const b = annots[0].getBounds();
    expect((b[0] + b[2]) / 2).toBeCloseTo(420, 0);
    expect((b[1] + b[3]) / 2).toBeCloseTo(620, 0);
    reopened.destroy();
  });

  it('renders a 1-page dropped PDF as PNG for image insertion while identifying multi-page PDFs for page merge', () => {
    // samplePdf is multi-page (3 pages)
    const multi = inspectAndRenderSinglePagePdf(samplePdf, 1.5);
    expect(multi.pageCount).toBeGreaterThan(1);
    expect(multi.firstPagePng).toBeNull();

    // Create a 1-page PDF and verify it renders cleanly to PNG
    const buf = new mupdf.Buffer();
    const writer = new mupdf.DocumentWriter(buf, 'pdf', 'compress');
    const dev = writer.beginPage([0, 0, 200, 120]);
    const pathObj = new mupdf.Path();
    pathObj.rect(10, 10, 190, 110);
    dev.fillPath(pathObj, false, mupdf.Matrix.identity, mupdf.ColorSpace.DeviceRGB, [0.2, 0.4, 0.8], 1);
    writer.endPage();
    writer.close();
    const singlePdf = buf.asUint8Array().slice();
    pathObj.destroy();
    buf.destroy();

    const single = inspectAndRenderSinglePagePdf(singlePdf, 1.5);
    expect(single.pageCount).toBe(1);
    expect(single.firstPagePng).not.toBeNull();
    expect(single.firstPagePng![0]).toBe(0x89);
    expect(single.firstPagePng![1]).toBe(0x50);
  });

  it('does NOT add tauri-plugin-fs global permission to capabilities or Cargo.toml', () => {
    const root = process.cwd();
    const caps = fs.readFileSync(
      path.join(root, 'src-tauri', 'capabilities', 'default.json'),
      'utf8',
    );
    expect(caps).not.toContain('fs:');
    const cargo = fs.readFileSync(path.join(root, 'src-tauri', 'Cargo.toml'), 'utf8');
    expect(cargo).not.toContain('tauri-plugin-fs');
  });
});
