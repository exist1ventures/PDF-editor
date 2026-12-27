import { describe, expect, it } from 'vitest';
import * as mupdf from 'mupdf';
import { listFields, setField } from '../src/core/forms';

/**
 * Create a genuine AcroForm PDF with 3 widget types on page 0:
 *  - Text field ("applicant_name")
 *  - Checkbox ("agree_terms")
 *  - Choice / Dropdown ("department") with options ["Engineering", "Design", "Operations"]
 */
function createAcroFormFixturePdf(): Uint8Array {
  const doc = new mupdf.PDFDocument();
  const res = doc.newDictionary();
  const pageObj = doc.addPage([0, 0, 595, 842], 0, res, '');
  doc.insertPage(-1, pageObj);

  const pageRef = doc.findPage(0);
  const annots = doc.newArray();
  const fields = doc.newArray();

  // 1. Text widget
  const txDict = doc.newDictionary();
  txDict.put('Type', doc.newName('Annot'));
  txDict.put('Subtype', doc.newName('Widget'));
  txDict.put('FT', doc.newName('Tx'));
  txDict.put('T', doc.newString('applicant_name'));
  txDict.put('TU', doc.newString('Applicant Name'));
  txDict.put('V', doc.newString('Initial'));
  txDict.put('DA', doc.newString('/Helv 12 Tf 0 g'));
  const txRect = doc.newArray();
  for (const n of [72, 700, 280, 728]) txRect.push(doc.newReal(n));
  txDict.put('Rect', txRect);
  txDict.put('P', pageRef);
  const txRef = doc.addObject(txDict);
  annots.push(txRef);
  fields.push(txRef);

  // 2. Checkbox widget
  const cbDict = doc.newDictionary();
  cbDict.put('Type', doc.newName('Annot'));
  cbDict.put('Subtype', doc.newName('Widget'));
  cbDict.put('FT', doc.newName('Btn'));
  cbDict.put('T', doc.newString('agree_terms'));
  cbDict.put('TU', doc.newString('Agree to Terms'));
  cbDict.put('V', doc.newName('Off'));
  cbDict.put('AS', doc.newName('Off'));
  const cbRect = doc.newArray();
  for (const n of [72, 650, 92, 670]) cbRect.push(doc.newReal(n));
  cbDict.put('Rect', cbRect);
  cbDict.put('P', pageRef);
  // Provide /AP /N << /Yes ... /Off ... >> so MuPDF recognizes the On state cleanly
  const apDict = doc.newDictionary();
  const nDict = doc.newDictionary();
  const yesStream = doc.addStream('q 0 0 0 RG 2 w 3 10 m 8 4 l 17 16 l S Q', doc.newDictionary());
  yesStream.put('Type', doc.newName('XObject'));
  yesStream.put('Subtype', doc.newName('Form'));
  const bboxYes = doc.newArray();
  for (const n of [0, 0, 20, 20]) bboxYes.push(doc.newReal(n));
  yesStream.put('BBox', bboxYes);
  const offStream = doc.addStream('', doc.newDictionary());
  offStream.put('Type', doc.newName('XObject'));
  offStream.put('Subtype', doc.newName('Form'));
  const bboxOff = doc.newArray();
  for (const n of [0, 0, 20, 20]) bboxOff.push(doc.newReal(n));
  offStream.put('BBox', bboxOff);
  nDict.put('Yes', yesStream);
  nDict.put('Off', offStream);
  apDict.put('N', nDict);
  cbDict.put('AP', apDict);
  const cbRef = doc.addObject(cbDict);
  annots.push(cbRef);
  fields.push(cbRef);

  // 3. Choice (ComboBox) widget
  const chDict = doc.newDictionary();
  chDict.put('Type', doc.newName('Annot'));
  chDict.put('Subtype', doc.newName('Widget'));
  chDict.put('FT', doc.newName('Ch'));
  chDict.put('Ff', doc.newInteger(1 << 17)); // Combo flag
  chDict.put('T', doc.newString('department'));
  chDict.put('TU', doc.newString('Department'));
  const opts = doc.newArray();
  for (const label of ['Engineering', 'Design', 'Operations']) {
    opts.push(doc.newString(label));
  }
  chDict.put('Opt', opts);
  chDict.put('V', doc.newString('Engineering'));
  chDict.put('DA', doc.newString('/Helv 12 Tf 0 g'));
  const chRect = doc.newArray();
  for (const n of [72, 590, 260, 618]) chRect.push(doc.newReal(n));
  chDict.put('Rect', chRect);
  chDict.put('P', pageRef);
  const chRef = doc.addObject(chDict);
  annots.push(chRef);
  fields.push(chRef);

  pageRef.put('Annots', annots);

  // Register AcroForm in Catalog
  const acroForm = doc.newDictionary();
  acroForm.put('Fields', fields);
  acroForm.put('NeedAppearances', doc.newBoolean(true));
  const dr = doc.newDictionary();
  const drFont = doc.newDictionary();
  const helv = new mupdf.Font('Helvetica');
  drFont.put('Helv', doc.addSimpleFont(helv, 'Latin'));
  helv.destroy();
  dr.put('Font', drFont);
  acroForm.put('DR', dr);
  acroForm.put('DA', doc.newString('/Helv 12 Tf 0 g'));
  doc.getTrailer().get('Root').put('AcroForm', doc.addObject(acroForm));

  const bytes = doc.saveToBuffer('garbage=3,compress').asUint8Array().slice();
  doc.destroy();
  return bytes;
}

describe('T437 forms: listFields & setField (text, checkbox, choice)', () => {
  const formPdf = createAcroFormFixturePdf();

  it('lists text, checkbox, and choice fields with names, kinds, rects, values, and options', () => {
    const doc = mupdf.Document.openDocument(formPdf.slice(), 'application/pdf');
    try {
      const fields = listFields(doc, 0);
      expect(fields).toHaveLength(3);

      const tx = fields.find((f) => f.name === 'applicant_name');
      const cb = fields.find((f) => f.name === 'agree_terms');
      const ch = fields.find((f) => f.name === 'department');

      expect(tx).toBeDefined();
      expect(tx?.kind).toBe('text');
      expect(tx?.value).toBe('Initial');
      expect(tx?.rect).toHaveLength(4);

      expect(cb).toBeDefined();
      expect(cb?.kind).toBe('checkbox');
      expect(cb?.checked).toBe(false);

      expect(ch).toBeDefined();
      expect(ch?.kind).toBe('choice');
      expect(ch?.value).toBe('Engineering');
      expect(ch?.options).toEqual(['Engineering', 'Design', 'Operations']);
    } finally {
      doc.destroy();
    }
  });

  it('updates text, checkbox, and choice fields and persists values after save & re-open', () => {
    const doc = new mupdf.PDFDocument(formPdf.slice());
    let saved: Uint8Array;
    try {
      const updatedTx = setField(doc, 0, 'applicant_name', 'Hong Gil-dong');
      expect(updatedTx.value).toBe('Hong Gil-dong');

      const updatedCbOn = setField(doc, 0, 'agree_terms', true);
      expect(updatedCbOn.checked).toBe(true);
      // Idempotent set to true stays checked
      const updatedCbStillOn = setField(doc, 0, 'agree_terms', true);
      expect(updatedCbStillOn.checked).toBe(true);

      const updatedCh = setField(doc, 0, 'department', 'Design');
      expect(updatedCh.value).toBe('Design');

      const buf = doc.saveToBuffer('garbage=3,compress');
      saved = buf.asUint8Array().slice();
      buf.destroy();
    } finally {
      doc.destroy();
    }

    // Re-open independently and verify all 3 persisted
    const verifyDoc = mupdf.Document.openDocument(saved, 'application/pdf');
    try {
      const fields = listFields(verifyDoc, 0);
      expect(fields.find((f) => f.name === 'applicant_name')?.value).toBe('Hong Gil-dong');
      expect(fields.find((f) => f.name === 'agree_terms')?.checked).toBe(true);
      expect(fields.find((f) => f.name === 'department')?.value).toBe('Design');

      // Also verify unchecking checkbox back to false
      const unchecked = setField(verifyDoc, 0, 'agree_terms', false);
      expect(unchecked.checked).toBe(false);
    } finally {
      verifyDoc.destroy();
    }
  });

  it('throws clear errors on invalid page index, unknown field name, or invalid choice option', () => {
    const doc = mupdf.Document.openDocument(formPdf.slice(), 'application/pdf');
    try {
      expect(() => listFields(doc, -1)).toThrow();
      expect(() => listFields(doc, 5)).toThrow();
      expect(() => setField(doc, 0, 'non_existent_field', 'abc')).toThrow();
      expect(() => setField(doc, 0, 'department', 'NotAnOption')).toThrow();
    } finally {
      doc.destroy();
    }
  });
});
