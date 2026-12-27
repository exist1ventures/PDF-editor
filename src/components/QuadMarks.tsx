import type { QuadTuple } from '../core/pdfEngine';

interface QuadMarksProps {
  quads: QuadTuple[];
  className: string;
}

/** Text boxes in page points, for an SVG whose viewBox is the page. */
export function QuadMarks({ quads, className }: QuadMarksProps) {
  return quads.map(([ax, ay, bx, by, cx, cy, dx, dy], i) => (
    <polygon key={i} className={className} points={`${ax},${ay} ${bx},${by} ${dx},${dy} ${cx},${cy}`} />
  ));
}
