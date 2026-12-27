import * as mupdf from 'mupdf';

export interface PasswordOptions {
  ownerPassword?: string;
}

function openPdfDocument(bytes: Uint8Array, existingPassword?: string): mupdf.PDFDocument {
  if (!bytes || bytes.length === 0) {
    throw new Error('빈 PDF 파일은 처리할 수 없습니다.');
  }
  const rawDoc = mupdf.Document.openDocument(bytes.slice(), 'application/pdf');
  if (rawDoc.needsPassword()) {
    if (!existingPassword || rawDoc.authenticatePassword(existingPassword) === 0) {
      rawDoc.destroy();
      throw new Error('암호가 걸린 PDF를 열 수 없습니다.');
    }
  }
  const pdfDoc = rawDoc.asPDF();
  if (!pdfDoc) {
    rawDoc.destroy();
    throw new Error('올바른 PDF 문서가 아닙니다.');
  }
  return pdfDoc;
}

/**
 * Re-save a PDF encrypted with AES-256 (PDF Standard V5 R6).
 * Never mutates the input buffer.
 */
export function saveWithPassword(
  bytes: Uint8Array,
  password: string,
  options: PasswordOptions = {},
): Uint8Array {
  if (!password || password.trim().length === 0) {
    throw new Error('PDF 암호는 비워 둘 수 없습니다.');
  }

  const doc = openPdfDocument(bytes);
  try {
    const ownerPassword =
      options.ownerPassword && options.ownerPassword.trim().length > 0
        ? options.ownerPassword
        : password;

    const buf = doc.saveToBuffer({
      encrypt: 'aes-256',
      'user-password': password,
      'owner-password': ownerPassword,
      garbage: 3,
      compress: true,
    });
    const out = buf.asUint8Array().slice();
    buf.destroy();
    return out;
  } finally {
    doc.destroy();
  }
}

/** Pixels on the long side that keep a full A4 page sharp in print (about 200 dpi). */
const MAX_IMAGE_SIDE = 2300;

/** Re-encodes plain colour and grey pictures as JPEG. Masks, CMYK and pictures that would not get smaller stay as they are. */
function shrinkImages(doc: mupdf.PDFDocument): void {
  const count = doc.countObjects();
  for (let i = 1; i < count; i += 1) {
    const ref = doc.newIndirect(i);
    if (!ref.isStream()) continue;
    const subtype = ref.get('Subtype');
    if (!subtype.isName() || subtype.asName() !== 'Image') continue;
    if (['SMask', 'Mask', 'ImageMask', 'Decode'].some((key) => !ref.get(key).isNull())) continue;
    const size = ref.readRawStream().getLength();
    if (size < 50_000) continue;
    const img = doc.loadImage(ref);
    const space = img.getColorSpace();
    if (img.getBitsPerComponent() === 8 && space && (space.isRGB() || space.isGray())) {
      const [w, h] = [img.getWidth(), img.getHeight()];
      const scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(w, h));
      const [nw, nh] = [Math.round(w * scale), Math.round(h * scale)];
      const pix = new mupdf.Pixmap(space.isGray() ? mupdf.ColorSpace.DeviceGray : mupdf.ColorSpace.DeviceRGB, [0, 0, nw, nh], false);
      pix.clear(255);
      const dev = new mupdf.DrawDevice(mupdf.Matrix.identity, pix);
      dev.fillImage(img, [nw, 0, 0, nh, 0, 0], 1);
      dev.close();
      const jpeg = pix.asJPEG(75, false).slice();
      if (jpeg.length < size * 0.8) {
        ref.writeRawStream(jpeg);
        ref.put('Filter', doc.newName('DCTDecode'));
        ref.put('ColorSpace', doc.newName(space.isGray() ? 'DeviceGray' : 'DeviceRGB'));
        ref.put('Width', nw);
        ref.put('Height', nh);
        ref.put('BitsPerComponent', 8);
        ref.delete('DecodeParms');
      }
      dev.destroy();
      pix.destroy();
    }
    img.destroy();
  }
}

/**
 * Optimize and compress a PDF (font subsetting + stream/image/font compression + garbage collection).
 * Big photos become JPEG at print resolution. Avoids garbage=compact/deduplicate (MuPDF 1.28 #201 image-drop regression) by using garbage=3.
 */
export function compress(bytes: Uint8Array): Uint8Array {
  const doc = openPdfDocument(bytes);
  try {
    try {
      doc.subsetFonts();
    } catch {
      // Some legacy PDFs have non-subsettable fonts; continue with stream compression.
    }
    shrinkImages(doc);
    const buf = doc.saveToBuffer('garbage=3,compress,compress-images,compress-fonts,clean');
    const out = buf.asUint8Array().slice();
    buf.destroy();
    return out;
  } finally {
    doc.destroy();
  }
}
