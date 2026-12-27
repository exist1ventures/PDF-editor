import { expect, it } from 'vitest';
import { createSampleFixturePdf, loadBundledFontBytes } from '../scripts/generate-test-pdf';
import { PdfEditorEngine } from '../src/core/pdfEngine';
import { extractTextLines } from '../src/core/textEdit';

const FONT = loadBundledFontBytes();
const open = (bytes = createSampleFixturePdf(FONT)) => PdfEditorEngine.open(bytes, FONT);

it('selects text across lines, in reading order', () => {
  const engine = open();
  const [first, second] = extractTextLines(engine, 0);
  const picked = engine.selectText(0, [first.bbox[0] + 1, (first.bbox[1] + first.bbox[3]) / 2], [second.bbox[2] - 1, (second.bbox[1] + second.bbox[3]) / 2]);
  expect(picked.text.split('\n').map((l) => l.trim())).toEqual([first.text.trim(), second.text.trim()]);
  expect(picked.quads.length).toBe(2);
  expect(engine.selectText(0, [5, 5], [6, 6])).toEqual({ text: '', quads: [] });
});

it('keeps underline, strikeout and note after saving', () => {
  const engine = open();
  const [line] = extractTextLines(engine, 0);
  const [x0, y0, x1, y1] = line.bbox;
  const quads = engine.selectText(0, [x0 + 1, (y0 + y1) / 2], [x1 - 1, (y0 + y1) / 2]).quads;
  engine.addHighlight(0, { quads, color: [1, 0, 0], kind: 'Underline' });
  engine.addHighlight(0, { quads, color: [1, 0, 0], kind: 'StrikeOut' });
  engine.addNote(0, [300, 300], '확인할 것', [0.9, 0.7, 0]);
  engine.setNoteText(0, 2, '다시 확인\n두 줄');
  const saved = open(engine.exportBytes()).listAnnotations(0);
  expect(saved.map((a) => a.kind)).toEqual(['Underline', 'StrikeOut', 'Note']);
  expect(saved[2].contents).toBe('다시 확인\n두 줄');
  expect(() => engine.setNoteText(0, 0, 'x')).toThrow();
});
