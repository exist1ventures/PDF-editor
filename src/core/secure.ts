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

/**
 * Optimize and compress a PDF (font subsetting + stream/image/font compression + garbage collection).
 * Avoids garbage=compact/deduplicate (MuPDF 1.28 #201 image-drop regression) by using garbage=3.
 */
export function compress(bytes: Uint8Array): Uint8Array {
  const doc = openPdfDocument(bytes);
  try {
    try {
      doc.subsetFonts();
    } catch {
      // Some legacy PDFs have non-subsettable fonts; continue with stream compression.
    }
    const buf = doc.saveToBuffer('garbage=3,compress,compress-images,compress-fonts,clean');
    const out = buf.asUint8Array().slice();
    buf.destroy();
    return out;
  } finally {
    doc.destroy();
  }
}
