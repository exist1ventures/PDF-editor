/**
 * Page shown as "current" for a vertical page column: the page under the viewport's
 * vertical center, or the last page once scrolled to the very bottom (a short last
 * page may never reach the center). pageTops are offsets inside the scroll content.
 */
export function pageIndexFromScroll(
  pageTops: number[],
  scrollTop: number,
  viewportHeight: number,
  scrollHeight: number,
): number {
  if (pageTops.length === 0) return 0;
  if (scrollTop > 0 && scrollTop + viewportHeight >= scrollHeight - 2) return pageTops.length - 1;
  const center = scrollTop + viewportHeight / 2;
  let idx = 0;
  for (let i = 0; i < pageTops.length; i += 1) {
    if (pageTops[i] <= center) idx = i;
  }
  return idx;
}
