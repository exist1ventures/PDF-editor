import * as mupdf from 'mupdf';

export class PasswordRequiredError extends Error {}

/**
 * Undo, export and font subsetting all reopen the bytes, so a protected PDF is
 * turned into an unlocked copy in memory once. The file on disk is not touched.
 */
export function unlockPdf(bytes: Uint8Array, password?: string): Uint8Array {
  const doc = mupdf.Document.openDocument(bytes.slice(), 'application/pdf');
  try {
    if (!doc.needsPassword()) return bytes;
    if (password === undefined) throw new PasswordRequiredError('암호가 걸린 PDF입니다.');
    if (doc.authenticatePassword(password) === 0) {
      throw new PasswordRequiredError('암호가 맞지 않습니다. 다시 입력해 주세요.');
    }
    const pdf = doc.asPDF();
    if (!pdf) throw new Error('올바른 PDF 문서가 아닙니다.');
    return pdf.saveToBuffer('encrypt=none').asUint8Array().slice();
  } finally {
    doc.destroy();
  }
}
