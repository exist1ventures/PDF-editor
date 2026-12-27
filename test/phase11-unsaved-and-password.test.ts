import { describe, expect, it } from 'vitest';
import * as mupdf from 'mupdf';
import { createSampleFixturePdf, loadBundledFontBytes } from '../scripts/generate-test-pdf';
import { DocumentHistory } from '../src/core/history';
import { PdfEditorEngine } from '../src/core/pdfEngine';
import { defaultEditedFilePath } from '../src/core/saveGuard';
import { PasswordRequiredError, unlockPdf } from '../src/core/unlockPdf';

const bytes = (n: number) => new Uint8Array([n]);

describe('Unsaved work', () => {
  it('is unsaved after an edit and saved again after saving', () => {
    const history = new DocumentHistory(bytes(0));
    expect(history.isUnsaved()).toBe(false);
    history.push(bytes(1), '글자 추가');
    expect(history.isUnsaved()).toBe(true);
    history.markSaved();
    expect(history.isUnsaved()).toBe(false);
  });

  it('follows undo and redo around the saved state', () => {
    const history = new DocumentHistory(bytes(0));
    history.push(bytes(1), '글자 추가');
    history.undo();
    expect(history.isUnsaved()).toBe(false);
    history.redo();
    history.markSaved();
    history.undo();
    expect(history.isUnsaved()).toBe(true);
  });

  it('stays unsaved when the edit came while the file was being written', () => {
    const history = new DocumentHistory(bytes(0));
    history.push(bytes(1), 'a');
    const written = history.currentEntry();
    history.push(bytes(2), 'b');
    history.markSaved(written);
    expect(history.isUnsaved()).toBe(true);
    history.undo();
    expect(history.isUnsaved()).toBe(false);
  });

  it('stays unsaved when the saved state has dropped out of the history', () => {
    const history = new DocumentHistory(bytes(0), '원본 열기', 2);
    history.push(bytes(1), 'a');
    history.push(bytes(2), 'b');
    history.undo();
    expect(history.isUnsaved()).toBe(true);
  });

  it('does not count automatic OCR as the user’s work, but keeps earlier edits unsaved', () => {
    const history = new DocumentHistory(bytes(0));
    history.push(bytes(1), '자동 OCR', true);
    expect(history.isUnsaved()).toBe(false);
    history.push(bytes(2), '글자 추가');
    history.push(bytes(3), '자동 OCR', true);
    expect(history.isUnsaved()).toBe(true);
  });
});

describe('Password-protected PDF', () => {
  const font = loadBundledFontBytes();
  const plain = new mupdf.PDFDocument(createSampleFixturePdf(font));
  const locked = plain
    .saveToBuffer('encrypt=aes-256,user-password=비밀1,owner-password=owner')
    .asUint8Array()
    .slice();

  it('asks for a password, and says when the given one is wrong', () => {
    expect(() => unlockPdf(locked)).toThrow(PasswordRequiredError);
    expect(() => unlockPdf(locked, 'x')).toThrow('암호가 맞지 않습니다');
  });

  it('opens with the right password, and its edits reopen without one', () => {
    const engine = PdfEditorEngine.open(unlockPdf(locked, '비밀1'), font);
    engine.addSquare(0, { rect: [10, 10, 60, 60], color: [1, 0, 0], borderWidth: 2 });
    const reopened = PdfEditorEngine.open(engine.exportBytes(), font);
    expect(reopened.getPageCount()).toBe(plain.countPages());
    expect(reopened.listAnnotations(0).length).toBe(1);
  });

  it('returns a PDF without a password unchanged', () => {
    const bytes = createSampleFixturePdf(font);
    expect(unlockPdf(bytes)).toBe(bytes);
  });
});

describe('Suggested save path', () => {
  it('stays in the original folder with the separators the system gave', () => {
    expect(defaultEditedFilePath('C:\\문서\\계약서.pdf')).toBe('C:\\문서\\계약서-편집.pdf');
    expect(defaultEditedFilePath('/a/b/계약서.pdf')).toBe('/a/b/계약서-편집.pdf');
    expect(defaultEditedFilePath('계약서.pdf')).toBe('계약서-편집.pdf');
  });
});
