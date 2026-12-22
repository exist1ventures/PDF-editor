import fs from 'node:fs';
import path from 'node:path';
import * as mupdf from 'mupdf';

export function loadBundledFontBytes(rootDir = process.cwd()): Uint8Array {
  const fontPath = path.join(rootDir, 'public', 'fonts', 'NotoSansKR.ttf');
  return new Uint8Array(fs.readFileSync(fontPath));
}

export function createTestPngBytes(width = 64, height = 48, rgb: [number, number, number] = [40, 120, 210]): Uint8Array {
  const pix = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, width, height], false);
  const pixels = pix.getPixels();
  for (let i = 0; i < pixels.length; i += 3) {
    pixels[i] = rgb[0];
    pixels[i + 1] = rgb[1];
    pixels[i + 2] = rgb[2];
  }
  const png = pix.asPNG().slice();
  pix.destroy();
  return png;
}

/**
 * Generates a deterministic 4-page fixture PDF (never touches ~/Downloads):
 * - Page 1: Korean + English text lines + vector border + raster image (tests annotations & text edit preserving image/lines)
 * - Page 2: Korean + English text ("두 번째 페이지 본문", "Page Two Content")
 * - Page 3: Raster image only (0 text characters — simulates scanned PDF page)
 * - Page 4: Korean + English text ("네 번째 페이지 끝", "Page Four End")
 */
export function createSampleFixturePdf(fontBytes: Uint8Array): Uint8Array {
  const font = new mupdf.Font('NotoSansKR', fontBytes);
  const buf = new mupdf.Buffer();
  const writer = new mupdf.DocumentWriter(buf, 'pdf', 'compress');

  // Page 1: Text + vector rect + image
  {
    const dev = writer.beginPage([0, 0, 595, 842]);
    const border = new mupdf.Path();
    border.rect(48, 48, 547, 794);
    dev.strokePath(
      border,
      new mupdf.StrokeState({ lineCap: 'Butt', lineJoin: 'Miter', lineWidth: 1.5, miterLimit: 10 }),
      mupdf.Matrix.identity,
      mupdf.ColorSpace.DeviceRGB,
      [0.2, 0.2, 0.2],
      1,
    );

    // Decorative vector rule right next to text line 1 (must survive text redaction)
    const rule = new mupdf.Path();
    rule.moveTo(72, 130);
    rule.lineTo(520, 130);
    dev.strokePath(
      rule,
      new mupdf.StrokeState({ lineCap: 'Butt', lineJoin: 'Miter', lineWidth: 2, miterLimit: 10 }),
      mupdf.Matrix.identity,
      mupdf.ColorSpace.DeviceRGB,
      [0.1, 0.1, 0.1],
      1,
    );

    // Embedded raster image on Page 1 (must survive text redaction)
    const img = new mupdf.Image(createTestPngBytes(80, 60, [20, 90, 160]));
    dev.fillImage(img, [120, 0, 0, 90, 72, 300], 1);

    const t1 = new mupdf.Text();
    t1.showString(font, [18, 0, 0, -18, 72, 112], '원래 한글 제목입니다');
    dev.fillText(t1, mupdf.Matrix.identity, mupdf.ColorSpace.DeviceRGB, [0.08, 0.08, 0.08], 1);

    const t2 = new mupdf.Text();
    t2.showString(font, [14, 0, 0, -14, 72, 170], 'Second English line for editing');
    dev.fillText(t2, mupdf.Matrix.identity, mupdf.ColorSpace.DeviceRGB, [0.1, 0.25, 0.65], 1);

    const t3 = new mupdf.Text();
    t3.showString(font, [13, 0, 0, -13, 72, 215], '세 번째 한글 문장 2026');
    dev.fillText(t3, mupdf.Matrix.identity, mupdf.ColorSpace.DeviceRGB, [0.2, 0.2, 0.2], 1);

    writer.endPage();
  }

  // Page 2: Korean + English text
  {
    const dev = writer.beginPage([0, 0, 595, 842]);
    const t = new mupdf.Text();
    t.showString(font, [16, 0, 0, -16, 72, 120], '두 번째 페이지 본문');
    t.showString(font, [13, 0, 0, -13, 72, 160], 'Page Two Content');
    dev.fillText(t, mupdf.Matrix.identity, mupdf.ColorSpace.DeviceRGB, [0, 0, 0], 1);
    writer.endPage();
  }

  // Page 3: Scanned-style image-only page (NO text)
  {
    const dev = writer.beginPage([0, 0, 595, 842]);
    const scanImg = new mupdf.Image(createTestPngBytes(120, 160, [220, 220, 215]));
    dev.fillImage(scanImg, [450, 0, 0, 620, 72, 100], 1);
    writer.endPage();
  }

  // Page 4: Korean + English text
  {
    const dev = writer.beginPage([0, 0, 595, 842]);
    const t = new mupdf.Text();
    t.showString(font, [16, 0, 0, -16, 72, 120], '네 번째 페이지 끝');
    t.showString(font, [13, 0, 0, -13, 72, 160], 'Page Four End');
    dev.fillText(t, mupdf.Matrix.identity, mupdf.ColorSpace.DeviceRGB, [0, 0, 0], 1);
    writer.endPage();
  }

  writer.close();
  const raw = buf.asUint8Array().slice();
  buf.destroy();

  const doc = new mupdf.PDFDocument(raw);
  doc.subsetFonts();
  const out = doc.saveToBuffer('garbage=3,compress').asUint8Array().slice();
  doc.destroy();
  font.destroy();
  return out;
}

export function createMergeFixturePdf(fontBytes: Uint8Array): Uint8Array {
  const font = new mupdf.Font('NotoSansKR', fontBytes);
  const buf = new mupdf.Buffer();
  const writer = new mupdf.DocumentWriter(buf, 'pdf', 'compress');

  for (const [label, en] of [
    ['합치기 추가 페이지 1', 'Merged Page One'],
    ['합치기 추가 페이지 2', 'Merged Page Two'],
  ]) {
    const dev = writer.beginPage([0, 0, 595, 842]);
    const t = new mupdf.Text();
    t.showString(font, [16, 0, 0, -16, 72, 120], label);
    t.showString(font, [13, 0, 0, -13, 72, 160], en);
    dev.fillText(t, mupdf.Matrix.identity, mupdf.ColorSpace.DeviceRGB, [0, 0, 0], 1);
    writer.endPage();
  }

  writer.close();
  const raw = buf.asUint8Array().slice();
  buf.destroy();
  const doc = new mupdf.PDFDocument(raw);
  doc.subsetFonts();
  const out = doc.saveToBuffer('garbage=3,compress').asUint8Array().slice();
  doc.destroy();
  font.destroy();
  return out;
}
