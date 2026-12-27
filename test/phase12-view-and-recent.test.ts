import { describe, expect, it } from 'vitest';
import { addRecentFile, parseRecentFiles } from '../src/core/recentFiles';
import { clampZoom, fitZoom, parsePageNumber } from '../src/core/viewZoom';

describe('Fit and page number', () => {
  it('fits the page width, or the whole page, inside the window', () => {
    expect(fitZoom('width', 1190, 500, 595, 842)).toBeCloseTo(2);
    expect(fitZoom('page', 1190, 421, 595, 842)).toBeCloseTo(0.5);
    expect(fitZoom('page', 595, 9999, 595, 842)).toBeCloseTo(1);
  });

  it('keeps zoom between 25% and 400%', () => {
    expect(clampZoom(0.01)).toBe(0.25);
    expect(clampZoom(9)).toBe(4);
    expect(fitZoom('width', 0, 0, 595, 842)).toBe(0.25);
  });

  it('turns a typed page number into a page, and rejects anything else', () => {
    expect(parsePageNumber(' 3 ', 5)).toBe(2);
    for (const bad of ['0', '6', '', '2.5', 'abc', '-1']) expect(parsePageNumber(bad, 5)).toBeNull();
  });
});

describe('Recent files', () => {
  it('moves a reopened file to the top once and keeps eight', () => {
    let list = parseRecentFiles(null);
    for (let i = 0; i < 9; i += 1) list = addRecentFile(list, `/a/${i}.pdf`);
    list = addRecentFile(list, '/A/5.PDF');
    expect(list).toEqual(['/A/5.PDF', ...[8, 7, 6, 4, 3, 2, 1].map((i) => `/a/${i}.pdf`)]);
  });

  it('starts empty when the stored list is damaged', () => {
    expect(parseRecentFiles('{oops')).toEqual([]);
    expect(parseRecentFiles('{"a":1}')).toEqual([]);
    expect(parseRecentFiles('["/a.pdf",3]')).toEqual(['/a.pdf']);
  });
});
