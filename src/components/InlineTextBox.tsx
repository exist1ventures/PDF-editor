import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getPlatformLabels } from '../platform/os';
import { hexToRgb, rgbToHex, type RectTuple, type RgbColor } from '../core/pdfEngine';
import {
  applyStyleToRange,
  extractRichTextFromElement,
  FONT_FAMILY_CSS,
  FONT_FAMILY_LABELS,
  getStyleAtOffset,
  isRichTextEmpty,
  richTextPlainText,
  richTextToHtml,
  toggleStyleInRange,
  type FontFamilyId,
  type RichTextDoc,
  type RichTextStyle,
  type TextAlign,
} from '../core/richText';

const FORMAT_SWATCHES = ['#111111', '#c62828', '#1d4ed8', '#15803d', '#eab308', '#6b7280'];
const FORMAT_SIZES = [10, 12, 14, 16, 18, 22, 28, 36];

interface InlineTextBoxProps {
  rect: RectTuple;
  zoom: number;
  pageWidth: number;
  pageHeight: number;
  initialDoc: RichTextDoc;
  defaultStyle: RichTextStyle;
  onCommit: (rect: RectTuple, doc: RichTextDoc) => void;
  onCancelOrDelete: () => void;
}

function getSelectionOffsets(root: HTMLElement): { start: number; end: number } | null {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return null;
  const range = sel.getRangeAt(0);
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) {
    return null;
  }

  let start = 0;
  let end = 0;
  let cursor = 0;
  let foundStart = false;
  let foundEnd = false;

  const walk = (node: Node) => {
    if (node === range.startContainer) {
      if (node.nodeType === 3) {
        start = cursor + range.startOffset;
        foundStart = true;
      } else {
        // Offset is child index
        const beforeChildren = Array.from(node.childNodes).slice(0, range.startOffset);
        let acc = cursor;
        for (const c of beforeChildren) acc += countNodeLen(c);
        start = acc;
        foundStart = true;
      }
    }
    if (node === range.endContainer) {
      if (node.nodeType === 3) {
        end = cursor + range.endOffset;
        foundEnd = true;
      } else {
        const beforeChildren = Array.from(node.childNodes).slice(0, range.endOffset);
        let acc = cursor;
        for (const c of beforeChildren) acc += countNodeLen(c);
        end = acc;
        foundEnd = true;
      }
    }

    if (node.nodeType === 3) {
      cursor += (node.textContent ?? '').length;
      return;
    }
    if (node.nodeType === 1 && (node as HTMLElement).tagName === 'BR') {
      cursor += 1;
      return;
    }
    for (const child of Array.from(node.childNodes)) {
      walk(child);
    }
  };

  walk(root);
  if (!foundStart || !foundEnd) return null;
  return start <= end ? { start, end } : { start: end, end: start };
}

function countNodeLen(node: Node): number {
  if (node.nodeType === 3) return (node.textContent ?? '').length;
  if (node.nodeType === 1 && (node as HTMLElement).tagName === 'BR') return 1;
  let total = 0;
  for (const c of Array.from(node.childNodes)) total += countNodeLen(c);
  return total;
}

function restoreSelectionOffsets(root: HTMLElement, start: number, end: number): void {
  const sel = window.getSelection();
  if (!sel) return;
  const range = document.createRange();

  let cursor = 0;
  let startSet = false;
  let endSet = false;

  const locate = (node: Node) => {
    if (startSet && endSet) return;
    if (node.nodeType === 3) {
      const len = (node.textContent ?? '').length;
      if (!startSet && start >= cursor && start <= cursor + len) {
        range.setStart(node, start - cursor);
        startSet = true;
      }
      if (!endSet && end >= cursor && end <= cursor + len) {
        range.setEnd(node, end - cursor);
        endSet = true;
      }
      cursor += len;
      return;
    }
    if (node.nodeType === 1 && (node as HTMLElement).tagName === 'BR') {
      const parent = node.parentNode;
      if (parent) {
        const idx = Array.from(parent.childNodes).indexOf(node as ChildNode);
        if (!startSet && start === cursor) {
          range.setStart(parent, idx);
          startSet = true;
        }
        if (!endSet && end === cursor) {
          range.setEnd(parent, idx);
          endSet = true;
        }
      }
      cursor += 1;
      return;
    }
    for (const child of Array.from(node.childNodes)) {
      locate(child);
    }
  };

  locate(root);
  if (!startSet) {
    range.selectNodeContents(root);
    range.collapse(false);
  } else if (!endSet) {
    range.collapse(true);
  }
  sel.removeAllRanges();
  sel.addRange(range);
}

export function InlineTextBox({
  rect,
  zoom,
  pageWidth,
  pageHeight,
  initialDoc,
  defaultStyle,
  onCommit,
  onCancelOrDelete,
}: InlineTextBoxProps) {
  const platformLabels = useMemo(() => getPlatformLabels(), []);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const editorRef = useRef<HTMLDivElement | null>(null);
  const committedRef = useRef(false);

  const [align, setAlign] = useState<TextAlign>(initialDoc.align);
  const [hasText, setHasText] = useState<boolean>(() => !isRichTextEmpty(initialDoc));
  const [boxStyle, setBoxStyle] = useState<RichTextStyle>(() => {
    const first = initialDoc.runs[0];
    return first
      ? {
          fontFamily: first.fontFamily,
          fontSize: first.fontSize,
          bold: Boolean(first.bold),
          italic: Boolean(first.italic),
          underline: Boolean(first.underline),
          strike: Boolean(first.strike),
          color: [...first.color],
        }
      : { ...defaultStyle, color: [...defaultStyle.color] };
  });
  const [activeToolbarStyle, setActiveToolbarStyle] = useState<RichTextStyle>(boxStyle);
  const lastSelRef = useRef<{ start: number; end: number } | null>(null);

  // Initialize contentEditable HTML once on mount and place caret at end
  useEffect(() => {
    const el = editorRef.current;
    if (!el) return;
    el.innerHTML = richTextToHtml(initialDoc, zoom);
    el.focus();
    const len = richTextPlainText(initialDoc).length;
    restoreSelectionOffsets(el, len, len);
  }, [initialDoc, zoom]);

  const readCurrentDoc = useCallback((): RichTextDoc => {
    const el = editorRef.current;
    if (!el) return { align, runs: [] };
    return extractRichTextFromElement(el, boxStyle, align);
  }, [align, boxStyle]);

  const syncToolbarFromSelection = useCallback(() => {
    const el = editorRef.current;
    if (!el) return;
    const offsets = getSelectionOffsets(el);
    if (offsets) {
      lastSelRef.current = offsets;
      const doc = extractRichTextFromElement(el, boxStyle, align);
      const probeOffset = offsets.start < offsets.end ? offsets.start : Math.max(0, offsets.start - 1);
      setActiveToolbarStyle(getStyleAtOffset(doc, probeOffset, boxStyle));
    }
  }, [align, boxStyle]);

  const applyRangePatch = useCallback(
    (
      updater: (doc: RichTextDoc, start: number, end: number) => RichTextDoc,
      fallbackPatch?: Partial<RichTextStyle>,
    ) => {
      const el = editorRef.current;
      if (!el) return;
      const doc = extractRichTextFromElement(el, boxStyle, align);
      const sel = getSelectionOffsets(el) ?? lastSelRef.current ?? { start: 0, end: 0 };
      const nextDoc = updater(doc, sel.start, sel.end);

      el.innerHTML = richTextToHtml(nextDoc, zoom);
      el.focus();
      restoreSelectionOffsets(el, sel.start, sel.end);
      setHasText(!isRichTextEmpty(nextDoc));

      if (fallbackPatch && sel.start === sel.end) {
        setBoxStyle((prev) => ({
          ...prev,
          ...fallbackPatch,
          color: fallbackPatch.color ? [...fallbackPatch.color] : prev.color,
        }));
      }
      const probe = sel.start < sel.end ? sel.start : Math.max(0, sel.start - 1);
      setActiveToolbarStyle(getStyleAtOffset(nextDoc, probe, boxStyle));
    },
    [align, boxStyle],
  );

  const handleToggleFlag = useCallback(
    (flag: 'bold' | 'italic' | 'underline' | 'strike') => {
      applyRangePatch(
        (doc, start, end) => toggleStyleInRange(doc, start, end, flag),
        { [flag]: !activeToolbarStyle[flag] },
      );
    },
    [activeToolbarStyle, applyRangePatch],
  );

  const handlePatchStyle = useCallback(
    (patch: Partial<RichTextStyle>) => {
      applyRangePatch(
        (doc, start, end) => applyStyleToRange(doc, start, end, patch),
        patch,
      );
    },
    [applyRangePatch],
  );

  const finishEditing = useCallback(() => {
    if (committedRef.current) return;
    committedRef.current = true;
    const el = editorRef.current;
    const doc = readCurrentDoc();
    if (isRichTextEmpty(doc)) {
      onCancelOrDelete();
      return;
    }
    const measuredH = el ? Math.max(rect[3] - rect[1], el.scrollHeight / zoom + 6) : rect[3] - rect[1];
    const measuredW = el ? Math.max(rect[2] - rect[0], el.scrollWidth / zoom + 8) : rect[2] - rect[0];
    const finalRect: RectTuple = [
      rect[0],
      rect[1],
      Math.min(pageWidth - 8, rect[0] + measuredW),
      Math.min(pageHeight - 8, rect[1] + measuredH),
    ];
    onCommit(finalRect, doc);
  }, [onCancelOrDelete, onCommit, pageHeight, pageWidth, readCurrentDoc, rect, zoom]);

  const handleBlur = (e: React.FocusEvent<HTMLDivElement>) => {
    const nextFocused = e.relatedTarget as Node | null;
    if (nextFocused && wrapRef.current?.contains(nextFocused)) {
      return;
    }
    finishEditing();
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.nativeEvent.isComposing) return;
    const meta = e.metaKey || e.ctrlKey;
    const key = e.key.toLowerCase();

    if (meta && key === 'b') {
      e.preventDefault();
      e.stopPropagation();
      handleToggleFlag('bold');
    } else if (meta && key === 'i') {
      e.preventDefault();
      e.stopPropagation();
      handleToggleFlag('italic');
    } else if (meta && key === 'u') {
      e.preventDefault();
      e.stopPropagation();
      handleToggleFlag('underline');
    } else if (meta && e.shiftKey && key === 'x') {
      e.preventDefault();
      e.stopPropagation();
      handleToggleFlag('strike');
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      finishEditing();
    }
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLDivElement>) => {
    // Preserve clean plain-text paste inside text box; do not trigger page image paste
    e.preventDefault();
    e.stopPropagation();
    const plain = e.clipboardData.getData('text/plain');
    if (!plain) return;
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return;
    const range = sel.getRangeAt(0);
    range.deleteContents();
    const textNode = document.createTextNode(plain);
    range.insertNode(textNode);
    range.setStartAfter(textNode);
    range.collapse(true);
    sel.removeAllRanges();
    sel.addRange(range);
    const el = editorRef.current;
    if (el) {
      setHasText((el.textContent ?? '').trim().length > 0);
      syncToolbarFromSelection();
    }
  };

  const leftPx = Math.max(4, Math.round(rect[0] * zoom));
  const topPx = Math.max(4, Math.round(rect[1] * zoom));
  const widthPx = Math.max(120, Math.round((rect[2] - rect[0]) * zoom));
  const minHeightPx = Math.max(28, Math.round((rect[3] - rect[1]) * zoom));
  const showBarBelow = topPx < 52;
  const activeHex = rgbToHex(activeToolbarStyle.color);

  return (
    <div
      ref={wrapRef}
      className="inline-textbox-wrap"
      style={{ left: leftPx, top: topPx, minWidth: widthPx }}
      onBlur={handleBlur}
      onPointerDown={(e) => e.stopPropagation()}
    >
      {hasText && (
        <div
          className={`format-bar${showBarBelow ? ' below' : ''}`}
          role="toolbar"
          aria-label="글자 서식바"
          onMouseDown={(e) => {
            if ((e.target as HTMLElement).tagName !== 'SELECT') {
              e.preventDefault();
            }
          }}
        >
          <select
            className="format-select"
            aria-label="폰트"
            value={activeToolbarStyle.fontFamily}
            onChange={(e) => handlePatchStyle({ fontFamily: e.target.value as FontFamilyId })}
          >
            {(['sans', 'serif', 'mono'] as FontFamilyId[]).map((ff) => (
              <option key={ff} value={ff}>
                {FONT_FAMILY_LABELS[ff]}
              </option>
            ))}
          </select>

          <select
            className="format-select size"
            aria-label="글자 크기"
            value={Math.round(activeToolbarStyle.fontSize)}
            onChange={(e) => handlePatchStyle({ fontSize: Number(e.target.value) })}
          >
            {FORMAT_SIZES.map((sz) => (
              <option key={sz} value={sz}>
                {sz}pt
              </option>
            ))}
          </select>

          <div className="format-sep" />

          <button
            type="button"
            className={`format-btn${activeToolbarStyle.bold ? ' active' : ''}`}
            title={`굵게 (${platformLabels.boldShortcut})`}
            aria-pressed={Boolean(activeToolbarStyle.bold)}
            onClick={() => handleToggleFlag('bold')}
          >
            <strong>B</strong>
          </button>
          <button
            type="button"
            className={`format-btn${activeToolbarStyle.italic ? ' active' : ''}`}
            title={`기울임 (${platformLabels.italicShortcut})`}
            aria-pressed={Boolean(activeToolbarStyle.italic)}
            onClick={() => handleToggleFlag('italic')}
          >
            <em>I</em>
          </button>
          <button
            type="button"
            className={`format-btn${activeToolbarStyle.underline ? ' active' : ''}`}
            title={`밑줄 (${platformLabels.underlineShortcut})`}
            aria-pressed={Boolean(activeToolbarStyle.underline)}
            onClick={() => handleToggleFlag('underline')}
          >
            <span style={{ textDecoration: 'underline' }}>U</span>
          </button>
          <button
            type="button"
            className={`format-btn${activeToolbarStyle.strike ? ' active' : ''}`}
            title={`취소선 (${platformLabels.strikeShortcut})`}
            aria-pressed={Boolean(activeToolbarStyle.strike)}
            onClick={() => handleToggleFlag('strike')}
          >
            <span style={{ textDecoration: 'line-through' }}>S</span>
          </button>

          <div className="format-sep" />

          <div className="format-swatches">
            {FORMAT_SWATCHES.map((hex) => (
              <button
                key={hex}
                type="button"
                className={`swatch-btn compact${activeHex.toLowerCase() === hex.toLowerCase() ? ' selected' : ''}`}
                style={{ background: hex }}
                aria-label={`글자 색 ${hex}`}
                onClick={() => handlePatchStyle({ color: hexToRgb(hex) as RgbColor })}
              />
            ))}
          </div>

          <div className="format-sep" />

          <button
            type="button"
            className={`format-btn${align === 'left' ? ' active' : ''}`}
            title="왼쪽 정렬"
            onClick={() => setAlign('left')}
          >
            좌
          </button>
          <button
            type="button"
            className={`format-btn${align === 'center' ? ' active' : ''}`}
            title="가운데 정렬"
            onClick={() => setAlign('center')}
          >
            중
          </button>
          <button
            type="button"
            className={`format-btn${align === 'right' ? ' active' : ''}`}
            title="오른쪽 정렬"
            onClick={() => setAlign('right')}
          >
            우
          </button>
        </div>
      )}

      <div
        ref={editorRef}
        className="inline-textbox-editor"
        contentEditable
        suppressContentEditableWarning
        role="textbox"
        aria-multiline="true"
        aria-label="글자 상자 입력"
        style={{
          minHeight: minHeightPx,
          textAlign: align,
          fontFamily: FONT_FAMILY_CSS[boxStyle.fontFamily],
          fontSize: `${boxStyle.fontSize * zoom}px`,
          color: rgbToHex(boxStyle.color),
          lineHeight: 1.35,
        }}
        onInput={(e) => {
          const text = (e.currentTarget.textContent ?? '').trim();
          setHasText(text.length > 0);
          syncToolbarFromSelection();
        }}
        onKeyUp={syncToolbarFromSelection}
        onMouseUp={syncToolbarFromSelection}
        onKeyDown={handleKeyDown}
        onPaste={handlePaste}
      />
    </div>
  );
}
