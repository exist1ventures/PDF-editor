import { describe, expect, it } from 'vitest';
import { pageIndexFromScroll } from '../src/core/pageScroll';

describe('Phase 8: continuous scroll current page', () => {
  // 3 pages of 968px with a 20px gap, starting at 28px top padding
  const tops = [28, 1016, 2004];
  const viewport = 700;
  const scrollHeight = 2004 + 968 + 48;

  it('picks the page under the viewport center while scrolling down and up', () => {
    expect(pageIndexFromScroll(tops, 0, viewport, scrollHeight)).toBe(0);
    expect(pageIndexFromScroll(tops, 600, viewport, scrollHeight)).toBe(0); // center 950
    expect(pageIndexFromScroll(tops, 700, viewport, scrollHeight)).toBe(1); // center 1050
    expect(pageIndexFromScroll(tops, 1700, viewport, scrollHeight)).toBe(2); // center 2050
    expect(pageIndexFromScroll(tops, 1000, viewport, scrollHeight)).toBe(1); // back up
    expect(pageIndexFromScroll(tops, 100, viewport, scrollHeight)).toBe(0);
  });

  it('reports the last page at the bottom even if it never reaches the center', () => {
    const shortLast = [28, 1016, 2004];
    const height = 2004 + 200 + 48; // short last page
    expect(pageIndexFromScroll(shortLast, height - viewport, viewport, height)).toBe(2);
  });

  it('stays on the first page when the whole document fits without scrolling', () => {
    // scrollTop 0 at the bottom must not jump to the last page
    expect(pageIndexFromScroll([28, 500], 0, 900, 900)).toBe(0);
  });

  it('handles empty and single-page documents', () => {
    expect(pageIndexFromScroll([], 0, 700, 700)).toBe(0);
    expect(pageIndexFromScroll([28], 500, 700, 1200)).toBe(0);
  });
});
