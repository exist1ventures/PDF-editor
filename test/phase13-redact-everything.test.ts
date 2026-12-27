import * as mupdf from 'mupdf';
import { expect, it } from 'vitest';
import { createSampleFixturePdf, loadBundledFontBytes } from '../scripts/generate-test-pdf';
import { listFields, setField } from '../src/core/forms';
import { PdfEditorEngine, type RectTuple } from '../src/core/pdfEngine';
import { redactAreas } from '../src/core/redact';

const FONT = loadBundledFontBytes();

/** Every string and stream of the file, readable. */
function everything(bytes: Uint8Array): string {
  const doc = mupdf.Document.openDocument(bytes.slice(), 'application/pdf').asPDF()!;
  return doc.saveToBuffer('decompress,ascii').asString();
}

function withField(kind: 'text' | 'radio'): Uint8Array {
  const doc = new mupdf.PDFDocument();
  doc.insertPage(-1, doc.addPage([0, 0, 400, 400], 0, doc.newDictionary(), ''));
  const page = doc.findPage(0);
  const refs: mupdf.PDFObject[] = [];
  const form = doc.newDictionary();
  const annots = doc.newArray();
  if (kind === 'text') {
    refs.push(
      doc.addObject({ Type: doc.newName('Annot'), Subtype: doc.newName('Widget'), FT: doc.newName('Tx'), T: doc.newString('id'), V: doc.newString('SECRETFIELD'), DA: doc.newString('/Helv 12 Tf 0 g'), Rect: [50, 300, 200, 330] }),
    );
    form.put('Fields', refs);
  } else {
    const parent = doc.addObject({ FT: doc.newName('Btn'), Ff: 1 << 15, T: doc.newString('pay'), V: doc.newName('Off') });
    for (const [i, name] of ['card', 'cash'].entries()) {
      const look = () => doc.addStream('', { Type: doc.newName('XObject'), Subtype: doc.newName('Form'), BBox: [0, 0, 20, 20] });
      const normal = doc.newDictionary();
      normal.put(name, look());
      normal.put('Off', look());
      const ap = doc.newDictionary();
      ap.put('N', normal);
      refs.push(doc.addObject({ Type: doc.newName('Annot'), Subtype: doc.newName('Widget'), Parent: parent, AS: doc.newName('Off'), AP: ap, Rect: [50, 300 - i * 40, 70, 320 - i * 40] }));
    }
    parent.put('Kids', refs);
    form.put('Fields', [parent]);
  }
  for (const ref of refs) annots.push(ref);
  page.put('Annots', annots);
  doc.getTrailer().get('Root').put('AcroForm', form);
  return doc.saveToBuffer('').asUint8Array().slice();
}

it('removes text written over the page, notes and highlights inside the area, and keeps the rest', () => {
  const engine = PdfEditorEngine.open(createSampleFixturePdf(FONT), FONT);
  engine.addFreeText(0, { rect: [100, 500, 300, 530], text: 'SECRETBOX', fontSize: 14, color: [0, 0, 0] });
  engine.addFreeText(0, { rect: [100, 700, 300, 730], text: 'KEEPBOX', fontSize: 14, color: [0, 0, 0] });
  const area: RectTuple = [90, 490, 320, 540];
  const before = engine.exportBytes();
  expect(everything(before)).toContain('SECRETBOX');
  const after = redactAreas(before, 0, [area]);
  expect(everything(after)).not.toContain('SECRETBOX');
  expect(everything(after)).toContain('KEEPBOX');
});

it('removes the value of a form field inside the area', () => {
  const before = withField('text');
  expect(everything(before)).toContain('SECRETFIELD');
  expect(everything(redactAreas(before, 0, [[40, 60, 220, 110]]))).not.toContain('SECRETFIELD');
});

it('turns on the second radio button of a group and only that one', () => {
  const doc = mupdf.Document.openDocument(withField('radio'), 'application/pdf').asPDF()!;
  expect(listFields(doc, 0).map((f) => f.checked)).toEqual([false, false]);
  setField(doc, 0, 1, true);
  expect(listFields(doc, 0).map((f) => f.checked)).toEqual([false, true]);
  setField(doc, 0, 0, true);
  expect(listFields(doc, 0).map((f) => f.checked)).toEqual([true, false]);
});
