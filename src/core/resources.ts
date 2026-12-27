import type * as mupdf from 'mupdf';

/**
 * Give the page a font or graphics state and return the name to use for it in the content stream.
 * The name is one the page does not have yet: a file saved by this app already holds our earlier names,
 * and taking one again would draw the text written before with the wrong font.
 */
export function addPageResource(
  doc: mupdf.PDFDocument,
  pageObj: mupdf.PDFObject,
  kind: 'Font' | 'ExtGState',
  value: mupdf.PDFObject,
): string {
  // Many files keep one Resources for all pages in the page tree. A new one on the page would hide it.
  let resources = pageObj.getInheritable('Resources');
  if (resources.isNull()) {
    resources = doc.newDictionary();
    pageObj.put('Resources', resources);
  }
  let dict = resources.get(kind);
  if (dict.isNull()) {
    dict = doc.newDictionary();
    resources.put(kind, dict);
  }
  let n = 1;
  while (!dict.get(`PE${n}`).isNull()) n += 1;
  dict.put(`PE${n}`, value);
  return `PE${n}`;
}
