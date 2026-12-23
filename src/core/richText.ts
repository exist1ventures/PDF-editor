import type { RgbColor } from './pdfEngine';

export type FontFamilyId = 'sans' | 'serif' | 'mono';
export type TextAlign = 'left' | 'center' | 'right';

export interface RichTextStyle {
  fontFamily: FontFamilyId;
  fontSize: number;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  color: RgbColor;
}

export interface RichTextRun extends RichTextStyle {
  text: string;
}

export interface RichTextDoc {
  align: TextAlign;
  runs: RichTextRun[];
}

export interface RichLayoutSegment {
  run: RichTextRun;
  text: string;
  width: number;
  x: number;
}

export interface RichLayoutLine {
  segments: RichLayoutSegment[];
  totalWidth: number;
  maxFontSize: number;
  lineHeight: number;
  offsetX: number;
}

export const FONT_FAMILY_LABELS: Record<FontFamilyId, string> = {
  sans: '고딕 (Noto Sans)',
  serif: '명조 (나눔명조)',
  mono: '고정폭 (나눔코딩)',
};

export const FONT_FAMILY_CSS: Record<FontFamilyId, string> = {
  sans: "'Noto Sans KR', -apple-system, BlinkMacSystemFont, sans-serif",
  serif: "'NanumMyeongjo', Georgia, serif",
  mono: "'NanumGothicCoding', ui-monospace, SFMono-Regular, monospace",
};

function sameColor(a: RgbColor, b: RgbColor): boolean {
  return (
    Math.abs(a[0] - b[0]) < 0.005 &&
    Math.abs(a[1] - b[1]) < 0.005 &&
    Math.abs(a[2] - b[2]) < 0.005
  );
}

function sameStyle(a: RichTextStyle, b: RichTextStyle): boolean {
  return (
    a.fontFamily === b.fontFamily &&
    Math.abs(a.fontSize - b.fontSize) < 0.05 &&
    Boolean(a.bold) === Boolean(b.bold) &&
    Boolean(a.italic) === Boolean(b.italic) &&
    Boolean(a.underline) === Boolean(b.underline) &&
    Boolean(a.strike) === Boolean(b.strike) &&
    sameColor(a.color, b.color)
  );
}

export function normalizeRichRuns(runs: RichTextRun[]): RichTextRun[] {
  const merged: RichTextRun[] = [];
  for (const run of runs) {
    if (!run.text) continue;
    const prev = merged[merged.length - 1];
    if (prev && sameStyle(prev, run)) {
      prev.text += run.text;
    } else {
      merged.push({
        text: run.text,
        fontFamily: run.fontFamily,
        fontSize: run.fontSize,
        bold: Boolean(run.bold),
        italic: Boolean(run.italic),
        underline: Boolean(run.underline),
        strike: Boolean(run.strike),
        color: [run.color[0], run.color[1], run.color[2]],
      });
    }
  }
  return merged;
}

export function createRichTextDoc(text: string, defaults: RichTextStyle, align: TextAlign = 'left'): RichTextDoc {
  return {
    align,
    runs: text ? [{ ...defaults, color: [...defaults.color], text }] : [],
  };
}

export function richTextPlainText(doc: RichTextDoc): string {
  return doc.runs.map((r) => r.text).join('');
}

export function isRichTextEmpty(doc: RichTextDoc): boolean {
  return richTextPlainText(doc).trim().length === 0;
}

export function applyStyleToRange(
  doc: RichTextDoc,
  startOffset: number,
  endOffset: number,
  patch: Partial<RichTextStyle>,
): RichTextDoc {
  const plain = richTextPlainText(doc);
  const totalLen = plain.length;
  const from = Math.max(0, Math.min(totalLen, Math.min(startOffset, endOffset)));
  const to = Math.max(0, Math.min(totalLen, Math.max(startOffset, endOffset)));

  if (from === to) {
    return {
      align: doc.align,
      runs: normalizeRichRuns(
        doc.runs.map((r) => ({
          ...r,
          ...patch,
          color: patch.color ? [...patch.color] : [...r.color],
        })),
      ),
    };
  }

  const nextRuns: RichTextRun[] = [];
  let cursor = 0;

  for (const run of doc.runs) {
    const runStart = cursor;
    const runEnd = cursor + run.text.length;
    cursor = runEnd;

    if (runEnd <= from || runStart >= to) {
      nextRuns.push({ ...run, color: [...run.color] });
      continue;
    }

    if (runStart < from) {
      nextRuns.push({
        ...run,
        color: [...run.color],
        text: run.text.slice(0, from - runStart),
      });
    }

    const selStart = Math.max(0, from - runStart);
    const selEnd = Math.min(run.text.length, to - runStart);
    nextRuns.push({
      ...run,
      ...patch,
      color: patch.color ? [...patch.color] : [...run.color],
      text: run.text.slice(selStart, selEnd),
    });

    if (runEnd > to) {
      nextRuns.push({
        ...run,
        color: [...run.color],
        text: run.text.slice(to - runStart),
      });
    }
  }

  return {
    align: doc.align,
    runs: normalizeRichRuns(nextRuns),
  };
}

export function toggleStyleInRange(
  doc: RichTextDoc,
  startOffset: number,
  endOffset: number,
  flag: 'bold' | 'italic' | 'underline' | 'strike',
): RichTextDoc {
  const plain = richTextPlainText(doc);
  const totalLen = plain.length;
  const from = Math.max(0, Math.min(totalLen, Math.min(startOffset, endOffset)));
  const to = Math.max(0, Math.min(totalLen, Math.max(startOffset, endOffset)));

  let allActive = true;
  let inspectedAny = false;
  let cursor = 0;

  for (const run of doc.runs) {
    const runStart = cursor;
    const runEnd = cursor + run.text.length;
    cursor = runEnd;

    const overlaps = from === to ? run.text.length > 0 : runEnd > from && runStart < to;
    if (!overlaps) continue;
    inspectedAny = true;
    if (!run[flag]) {
      allActive = false;
      break;
    }
  }

  const nextVal = inspectedAny ? !allActive : true;
  return applyStyleToRange(doc, from, to, { [flag]: nextVal });
}

export function getStyleAtOffset(
  doc: RichTextDoc,
  offset: number,
  fallback: RichTextStyle,
): RichTextStyle {
  if (doc.runs.length === 0) return fallback;
  let cursor = 0;
  for (const run of doc.runs) {
    const next = cursor + run.text.length;
    if (offset <= next) {
      return {
        fontFamily: run.fontFamily,
        fontSize: run.fontSize,
        bold: Boolean(run.bold),
        italic: Boolean(run.italic),
        underline: Boolean(run.underline),
        strike: Boolean(run.strike),
        color: [run.color[0], run.color[1], run.color[2]],
      };
    }
    cursor = next;
  }
  const last = doc.runs[doc.runs.length - 1];
  return {
    fontFamily: last.fontFamily,
    fontSize: last.fontSize,
    bold: Boolean(last.bold),
    italic: Boolean(last.italic),
    underline: Boolean(last.underline),
    strike: Boolean(last.strike),
    color: [last.color[0], last.color[1], last.color[2]],
  };
}

export function layoutRichTextLines(
  doc: RichTextDoc,
  measureWidth: (run: RichTextRun, text: string) => number,
  maxWidth: number,
): RichLayoutLine[] {
  const limit = Math.max(24, maxWidth);
  const rawLines: Array<{ segments: Array<{ run: RichTextRun; text: string; width: number }> }> = [
    { segments: [] },
  ];

  const currentLineWidth = (segs: Array<{ width: number }>) =>
    segs.reduce((acc, s) => acc + s.width, 0);

  for (const run of doc.runs) {
    const normalized = run.text.replace(/\r\n/g, '\n');
    const parts = normalized.split('\n');
    for (let p = 0; p < parts.length; p += 1) {
      if (p > 0) {
        rawLines.push({ segments: [] });
      }
      const chunk = parts[p];
      if (!chunk) continue;

      let buf = '';
      for (const ch of chunk) {
        const line = rawLines[rawLines.length - 1];
        const lineW = currentLineWidth(line.segments);
        const cand = buf + ch;
        const candW = measureWidth(run, cand);
        if (lineW + candW > limit && (buf.length > 0 || line.segments.length > 0)) {
          if (buf.length > 0) {
            line.segments.push({ run, text: buf, width: measureWidth(run, buf) });
          }
          rawLines.push({ segments: [] });
          buf = ch;
        } else {
          buf = cand;
        }
      }
      if (buf.length > 0) {
        const line = rawLines[rawLines.length - 1];
        line.segments.push({ run, text: buf, width: measureWidth(run, buf) });
      }
    }
  }

  return rawLines.map((line) => {
    const totalWidth = line.segments.reduce((acc, s) => acc + s.width, 0);
    const maxFontSize = line.segments.reduce((acc, s) => Math.max(acc, s.run.fontSize), 12);
    const lineHeight = maxFontSize * 1.35;
    let offsetX = 0;
    if (doc.align === 'center') {
      offsetX = Math.max(0, (limit - totalWidth) / 2);
    } else if (doc.align === 'right') {
      offsetX = Math.max(0, limit - totalWidth);
    }

    let cursorX = offsetX;
    const positioned: RichLayoutSegment[] = line.segments.map((seg) => {
      const item: RichLayoutSegment = { ...seg, x: cursorX };
      cursorX += seg.width;
      return item;
    });

    return {
      segments: positioned,
      totalWidth,
      maxFontSize,
      lineHeight,
      offsetX,
    };
  });
}

export function serializeRichTextMetadata(doc: RichTextDoc): string {
  return JSON.stringify(doc);
}

export function deserializeRichTextMetadata(raw: string | null | undefined): RichTextDoc | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<RichTextDoc>;
    if (!parsed || !Array.isArray(parsed.runs)) return null;
    const align: TextAlign =
      parsed.align === 'center' || parsed.align === 'right' ? parsed.align : 'left';
    const runs: RichTextRun[] = parsed.runs
      .filter((r): r is RichTextRun => Boolean(r && typeof r.text === 'string'))
      .map((r) => ({
        text: r.text,
        fontFamily: r.fontFamily === 'serif' || r.fontFamily === 'mono' ? r.fontFamily : 'sans',
        fontSize: Number.isFinite(r.fontSize) && r.fontSize > 0 ? r.fontSize : 14,
        bold: Boolean(r.bold),
        italic: Boolean(r.italic),
        underline: Boolean(r.underline),
        strike: Boolean(r.strike),
        color:
          Array.isArray(r.color) && r.color.length === 3
            ? [Number(r.color[0]) || 0, Number(r.color[1]) || 0, Number(r.color[2]) || 0]
            : [0.07, 0.07, 0.07],
      }));
    return { align, runs: normalizeRichRuns(runs) };
  } catch {
    return null;
  }
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function rgbToCss(color: RgbColor): string {
  const r = Math.max(0, Math.min(255, Math.round(color[0] * 255)));
  const g = Math.max(0, Math.min(255, Math.round(color[1] * 255)));
  const b = Math.max(0, Math.min(255, Math.round(color[2] * 255)));
  return `rgb(${r}, ${g}, ${b})`;
}

export function richTextToHtml(doc: RichTextDoc, zoom = 1): string {
  if (doc.runs.length === 0) return '';
  return doc.runs
    .map((run) => {
      const decorations: string[] = [];
      if (run.underline) decorations.push('underline');
      if (run.strike) decorations.push('line-through');
      const scaledPx = Number((run.fontSize * zoom).toFixed(2));
      const styles = [
        `font-family:${FONT_FAMILY_CSS[run.fontFamily]}`,
        `font-size:${scaledPx}px`,
        `font-weight:${run.bold ? 700 : 400}`,
        `font-style:${run.italic ? 'italic' : 'normal'}`,
        `color:${rgbToCss(run.color)}`,
        decorations.length > 0 ? `text-decoration:${decorations.join(' ')}` : '',
      ]
        .filter(Boolean)
        .join(';');

      const htmlText = escapeHtml(run.text).replace(/\n/g, '<br>');
      return `<span data-ff="${run.fontFamily}" data-fs="${run.fontSize}" style="${styles}">${htmlText}</span>`;
    })
    .join('');
}

function parseCssColor(raw: string | null | undefined, fallback: RgbColor): RgbColor {
  if (!raw) return fallback;
  const rgbMatch = raw.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
  if (rgbMatch) {
    return [
      Number(rgbMatch[1]) / 255,
      Number(rgbMatch[2]) / 255,
      Number(rgbMatch[3]) / 255,
    ];
  }
  const hexMatch = raw.trim().match(/^#([0-9a-f]{6})$/i);
  if (hexMatch) {
    const h = hexMatch[1];
    return [
      parseInt(h.slice(0, 2), 16) / 255,
      parseInt(h.slice(2, 4), 16) / 255,
      parseInt(h.slice(4, 6), 16) / 255,
    ];
  }
  return fallback;
}

export function extractRichTextFromElement(
  root: HTMLElement,
  defaults: RichTextStyle,
  align: TextAlign,
): RichTextDoc {
  const runs: RichTextRun[] = [];

  const walk = (node: Node, inherited: RichTextStyle) => {
    if (node.nodeType === 3) {
      const text = (node.textContent ?? '').replace(/\u00a0/g, ' ');
      if (text.length > 0) {
        runs.push({ ...inherited, color: [...inherited.color], text });
      }
      return;
    }
    if (node.nodeType !== 1) return;
    const el = node as HTMLElement;
    const tag = el.tagName.toUpperCase();

    if (tag === 'BR') {
      runs.push({ ...inherited, color: [...inherited.color], text: '\n' });
      return;
    }

    const nextStyle: RichTextStyle = {
      ...inherited,
      color: [...inherited.color],
    };

    if (tag === 'B' || tag === 'STRONG') nextStyle.bold = true;
    if (tag === 'I' || tag === 'EM') nextStyle.italic = true;
    if (tag === 'U') nextStyle.underline = true;
    if (tag === 'S' || tag === 'STRIKE' || tag === 'DEL') nextStyle.strike = true;

    const dataFf = el.getAttribute('data-ff');
    if (dataFf === 'sans' || dataFf === 'serif' || dataFf === 'mono') {
      nextStyle.fontFamily = dataFf;
    } else if (el.style.fontFamily) {
      if (/myeongjo|serif/i.test(el.style.fontFamily) && !/sans/i.test(el.style.fontFamily)) {
        nextStyle.fontFamily = 'serif';
      } else if (/coding|mono/i.test(el.style.fontFamily)) {
        nextStyle.fontFamily = 'mono';
      }
    }

    const dataFs = el.getAttribute('data-fs');
    if (dataFs && Number(dataFs) > 0) {
      nextStyle.fontSize = Number(dataFs);
    } else if (el.style.fontSize) {
      const px = parseFloat(el.style.fontSize);
      if (Number.isFinite(px) && px > 0) nextStyle.fontSize = px;
    }

    if (el.style.fontWeight) {
      const w = el.style.fontWeight;
      nextStyle.bold = w === 'bold' || Number(w) >= 600;
    }
    if (el.style.fontStyle) {
      nextStyle.italic = el.style.fontStyle === 'italic' || el.style.fontStyle === 'oblique';
    }
    const deco = `${el.style.textDecoration || ''} ${el.style.textDecorationLine || ''}`;
    if (deco.includes('underline')) nextStyle.underline = true;
    if (deco.includes('line-through')) nextStyle.strike = true;
    if (el.style.color) {
      nextStyle.color = parseCssColor(el.style.color, nextStyle.color);
    }

    const isBlock = (tag === 'DIV' || tag === 'P') && el !== root;
    if (isBlock && runs.length > 0 && !runs[runs.length - 1].text.endsWith('\n')) {
      runs.push({ ...inherited, color: [...inherited.color], text: '\n' });
    }

    for (const child of Array.from(el.childNodes)) {
      walk(child, nextStyle);
    }
  };

  walk(root, defaults);

  // Strip a single trailing newline produced by browser trailing <br>
  const normalized = normalizeRichRuns(runs);
  if (normalized.length > 0 && normalized[normalized.length - 1].text.endsWith('\n')) {
    const last = normalized[normalized.length - 1];
    if (last.text === '\n' && normalized.length === 1) {
      normalized.pop();
    }
  }

  return { align, runs: normalized };
}
