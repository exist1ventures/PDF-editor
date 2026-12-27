import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  rgbToHex,
  type AnnotationRecord,
  type PdfEditorEngine,
  type PointTuple,
  type QuadTuple,
  type RectTuple,
  type RgbColor,
} from '../core/pdfEngine';
import { createRichTextDoc, type RichTextDoc, type RichTextStyle } from '../core/richText';
import { findTextLineAtPoint, type TextLineInfo } from '../core/textEdit';
import type { FormFieldInfo } from '../core/forms';
import type { PageLink } from '../core/outline';
import { FormLayer } from './FormLayer';
import { InlineTextBox } from './InlineTextBox';
import { QuadMarks } from './QuadMarks';
import { moveCropEdge, resizeFromCorner, type Corner, type Edge } from '../core/imageTransform';

export type EditorTool =
  | 'select'
  | 'text'
  | 'square'
  | 'line'
  | 'arrow'
  | 'image'
  | 'ink'
  | 'highlight'
  | 'note'
  | 'redact'
  | 'edit-text';

export interface TextSelection {
  text: string;
  quads: QuadTuple[];
}

export interface QuickTextSeed {
  id: number;
  initialChar: string;
  center: PointTuple;
}

export interface CropRequest {
  id: number;
  annotIndex: number;
}

/** Boxes of the search results on one page; `current` are those of the result in use. */
export interface SearchMarks {
  all: QuadTuple[];
  current: QuadTuple[];
}

interface PageCanvasProps {
  engine: PdfEditorEngine;
  pageIndex: number;
  revision: number;
  zoom: number;
  tool: EditorTool;
  activeColor: RgbColor;
  activeBorderWidth: number;
  activeFontSize: number;
  annotations: AnnotationRecord[];
  selectedAnnotIndex: number | null;
  textLines: TextLineInfo[];
  links: PageLink[];
  fields: FormFieldInfo[];
  textSelection: TextSelection | null;
  searchMarks: SearchMarks;
  quickTextSeed: QuickTextSeed | null;
  cropRequest: CropRequest | null;
  isDropHighlighted?: boolean;
  onQuickTextConsumed: () => void;
  onCropRequestConsumed: () => void;
  onHtmlDragOver?: (e: React.DragEvent<HTMLDivElement>) => void;
  onHtmlDragLeave?: (e: React.DragEvent<HTMLDivElement>) => void;
  onHtmlDrop?: (e: React.DragEvent<HTMLDivElement>) => void;
  onInlineEditingChange: (isEditing: boolean) => void;
  onSelectAnnot: (index: number | null) => void;
  onAddRichFreeText: (rect: RectTuple, rich: RichTextDoc) => void;
  onUpdateRichFreeText: (annotIndex: number, rect: RectTuple, rich: RichTextDoc) => void;
  onDeleteAnnot: (annotIndex: number) => void;
  onAddSquare: (rect: RectTuple) => void;
  onAddLine: (start: PointTuple, end: PointTuple, arrow: boolean) => void;
  onAddInk: (strokes: PointTuple[][]) => void;
  onAddHighlight: (start: PointTuple, end: PointTuple) => void;
  onMoveAnnot: (annotIndex: number, dx: number, dy: number) => void;
  onResizeAnnot: (annotIndex: number, rect: RectTuple) => void;
  onCropAnnot: (annotIndex: number, crop: RectTuple) => void;
  onReplaceTextLine: (line: TextLineInfo, newText: string) => void;
  onSelectText: (selection: TextSelection | null) => void;
  onFollowLink: (link: PageLink) => void;
  onAddNote: (at: PointTuple, text: string) => void;
  onSetNoteText: (annotIndex: number, text: string) => void;
  onRedact: (rect: RectTuple) => void;
  onSetField: (index: number, value: string | boolean) => void;
}

type DragDraft =
  | { kind: 'square'; start: PointTuple; current: PointTuple }
  | { kind: 'line' | 'arrow'; start: PointTuple; current: PointTuple }
  | { kind: 'highlight' | 'redact' | 'select-text'; start: PointTuple; current: PointTuple }
  | { kind: 'ink'; points: PointTuple[] }
  | { kind: 'move-annot'; annotIndex: number; start: PointTuple; dx: number; dy: number }
  | { kind: 'resize-annot'; annotIndex: number; corner: Corner; origin: RectTuple; rect: RectTuple }
  | { kind: 'crop-edge'; edge: Edge };

interface NoteSession {
  annotIndex: number | null;
  at: PointTuple;
  value: string;
}

interface CropSession {
  annotIndex: number;
  bounds: RectTuple;
  crop: RectTuple;
}

const CORNERS: Corner[] = ['nw', 'ne', 'sw', 'se'];
const EDGES: Edge[] = ['n', 's', 'e', 'w'];

type InlineBoxSession =
  | { mode: 'new'; key: number; rect: RectTuple; initialDoc: RichTextDoc }
  | { mode: 'edit'; key: number; annotIndex: number; rect: RectTuple; initialDoc: RichTextDoc };

function drawPageToCanvas(canvas: HTMLCanvasElement, engine: PdfEditorEngine, pageIndex: number, zoom: number) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const rendered = engine.renderPage(pageIndex, zoom * dpr);
  canvas.width = rendered.width;
  canvas.height = rendered.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.putImageData(new ImageData(new Uint8ClampedArray(rendered.rgba), rendered.width, rendered.height), 0, 0);
}

interface PagePreviewProps {
  engine: PdfEditorEngine;
  pageIndex: number;
  revision: number;
  zoom: number;
  width: number;
  height: number;
  searchMarks: SearchMarks;
}

/** Read-only page in the scroll column; renders only near the viewport and frees its bitmap when far away. */
export function PagePreview({ engine, pageIndex, revision, zoom, width, height, searchMarks }: PagePreviewProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [isNear, setIsNear] = useState(false);

  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const io = new IntersectionObserver(([entry]) => setIsNear(entry.isIntersecting), {
      rootMargin: '100% 0px',
    });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    if (!isNear) {
      canvas.width = 0;
      canvas.height = 0;
      return;
    }
    drawPageToCanvas(canvas, engine, pageIndex, zoom);
  }, [engine, isNear, pageIndex, revision, zoom]);

  return (
    <div className="page-surface" style={{ width, height }}>
      <canvas ref={canvasRef} className="page-canvas" style={{ width, height }} />
      {searchMarks.all.length > 0 && (
        <svg className="page-overlay" viewBox={`0 0 ${width / zoom} ${height / zoom}`} aria-hidden="true">
          <QuadMarks quads={searchMarks.all} className="mark-search" />
          <QuadMarks quads={searchMarks.current} className="mark-search current" />
        </svg>
      )}
    </div>
  );
}

export function PageCanvas({
  engine,
  pageIndex,
  revision,
  zoom,
  tool,
  activeColor,
  activeBorderWidth,
  activeFontSize,
  annotations,
  selectedAnnotIndex,
  textLines,
  links,
  fields,
  textSelection,
  searchMarks,
  quickTextSeed,
  cropRequest,
  isDropHighlighted = false,
  onQuickTextConsumed,
  onCropRequestConsumed,
  onHtmlDragOver,
  onHtmlDragLeave,
  onHtmlDrop,
  onInlineEditingChange,
  onSelectAnnot,
  onAddRichFreeText,
  onUpdateRichFreeText,
  onDeleteAnnot,
  onAddSquare,
  onAddLine,
  onAddInk,
  onAddHighlight,
  onMoveAnnot,
  onResizeAnnot,
  onCropAnnot,
  onReplaceTextLine,
  onSelectText,
  onFollowLink,
  onAddNote,
  onSetNoteText,
  onRedact,
  onSetField,
}: PageCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const surfaceRef = useRef<HTMLDivElement | null>(null);
  const sessionSeqRef = useRef(1);

  const [pageSize, setPageSize] = useState<{ width: number; height: number }>({
    width: 595,
    height: 842,
  });
  const [draft, setDraft] = useState<DragDraft | null>(null);
  const [inlineBox, setInlineBox] = useState<InlineBoxSession | null>(null);
  const [origEditPopover, setOrigEditPopover] = useState<{ line: TextLineInfo; value: string } | null>(
    null,
  );
  const [hoveredLineId, setHoveredLineId] = useState<string | null>(null);
  const [cropSession, setCropSession] = useState<CropSession | null>(null);
  const [noteSession, setNoteSession] = useState<NoteSession | null>(null);
  const [hoverCursor, setHoverCursor] = useState<'default' | 'text' | 'pointer'>('default');

  const defaultTextStyle: RichTextStyle = {
    fontFamily: 'sans',
    fontSize: activeFontSize,
    bold: false,
    italic: false,
    underline: false,
    strike: false,
    color: activeColor,
  };

  useEffect(() => {
    // Crop mode counts as inline editing: App then leaves keys, paste and page switching alone
    onInlineEditingChange(inlineBox !== null || origEditPopover !== null || cropSession !== null || noteSession !== null);
  }, [cropSession, inlineBox, noteSession, onInlineEditingChange, origEditPopover]);

  // Render MuPDF pixmap onto HiDPI canvas (layout effect: real page size before first paint, no jump in the scroll column)
  useLayoutEffect(() => {
    const meta = engine.getPageMeta(pageIndex);
    setPageSize({ width: meta.width, height: meta.height });
    if (canvasRef.current) drawPageToCanvas(canvasRef.current, engine, pageIndex, zoom);
  }, [engine, pageIndex, revision, zoom]);

  // Reset transient editing when switching pages
  useEffect(() => {
    setInlineBox(null);
    setOrigEditPopover(null);
    setNoteSession(null);
    setDraft(null);
  }, [pageIndex]);

  // Any document change (commit, undo) ends crop mode: the annotation index may no longer match
  useEffect(() => {
    setCropSession(null);
  }, [pageIndex, revision]);

  const startCrop = (annotIndex: number) => {
    const target = annotations[annotIndex];
    if (!target?.isImageStamp) return;
    setDraft(null);
    setCropSession({ annotIndex, bounds: target.bounds, crop: target.bounds });
  };

  // Toolbar '자르기' button request
  useEffect(() => {
    if (!cropRequest) return;
    startCrop(cropRequest.annotIndex);
    onCropRequestConsumed();
  }, [cropRequest]);

  // Crop mode keys: Enter confirms, Esc cancels
  useEffect(() => {
    if (!cropSession) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        const session = cropSession;
        setCropSession(null);
        if (session.crop.some((v, i) => Math.abs(v - session.bounds[i]) > 0.01)) {
          onCropAnnot(session.annotIndex, session.crop);
        }
      } else if (e.key === 'Escape') {
        e.preventDefault();
        setCropSession(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [cropSession, onCropAnnot]);

  // Handle "type anywhere when nothing is selected" quick box request
  useEffect(() => {
    if (!quickTextSeed) return;
    const boxW = Math.min(260, pageSize.width - 32);
    const boxH = 38;
    const x0 = Math.max(16, Math.min(pageSize.width - 16 - boxW, quickTextSeed.center[0] - boxW / 2));
    const y0 = Math.max(16, Math.min(pageSize.height - 16 - boxH, quickTextSeed.center[1] - boxH / 2));
    const rect: RectTuple = [x0, y0, x0 + boxW, y0 + boxH];
    setOrigEditPopover(null);
    setInlineBox({
      mode: 'new',
      key: sessionSeqRef.current++,
      rect,
      initialDoc: createRichTextDoc(quickTextSeed.initialChar, {
        fontFamily: 'sans',
        fontSize: activeFontSize,
        color: activeColor,
      }),
    });
    onQuickTextConsumed();
  }, [activeColor, activeFontSize, onQuickTextConsumed, pageSize.height, pageSize.width, quickTextSeed]);

  const displayWidth = Math.round(pageSize.width * zoom);
  const displayHeight = Math.round(pageSize.height * zoom);

  const clientToPdfPoint = (clientX: number, clientY: number): PointTuple => {
    const el = surfaceRef.current;
    if (!el) return [0, 0];
    const rect = el.getBoundingClientRect();
    const x = Math.max(0, Math.min(pageSize.width, (clientX - rect.left) / zoom));
    const y = Math.max(0, Math.min(pageSize.height, (clientY - rect.top) / zoom));
    return [x, y];
  };

  const hitTestAnnot = (pt: PointTuple): number | null => {
    const [x, y] = pt;
    for (let i = annotations.length - 1; i >= 0; i -= 1) {
      const [x0, y0, x1, y1] = annotations[i].bounds;
      if (x >= x0 - 6 && x <= x1 + 6 && y >= y0 - 6 && y <= y1 + 6) {
        return i;
      }
    }
    return null;
  };

  const linkAt = ([x, y]: PointTuple) =>
    links.find(({ rect: [x0, y0, x1, y1] }) => x >= x0 && x <= x1 && y >= y0 && y <= y1);

  /** Leaving the note keeps what was typed; an emptied note is removed. */
  const commitNote = () => {
    if (!noteSession) return;
    setNoteSession(null);
    const text = noteSession.value.trim();
    if (noteSession.annotIndex === null) {
      if (text) onAddNote(noteSession.at, text);
    } else if (!text) {
      onDeleteAnnot(noteSession.annotIndex);
    } else if (text !== (annotations[noteSession.annotIndex]?.contents ?? '').trim()) {
      onSetNoteText(noteSession.annotIndex, text);
    }
  };

  const handlePointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (e.button !== 0) return;
    if (origEditPopover) return;
    // If an inline text box is currently open, letting click bubble blurs & commits/deletes it cleanly
    if (inlineBox || noteSession) return;

    const pt = clientToPdfPoint(e.clientX, e.clientY);
    const handle = (e.target as Element).getAttribute('data-handle');

    if (cropSession) {
      // In crop mode only the edge handles react; Enter / Esc finish
      if (handle && (EDGES as string[]).includes(handle)) {
        e.currentTarget.setPointerCapture(e.pointerId);
        setDraft({ kind: 'crop-edge', edge: handle as Edge });
      }
      return;
    }

    if (tool === 'select' && handle && selectedAnnotIndex !== null && annotations[selectedAnnotIndex]) {
      const origin = annotations[selectedAnnotIndex].bounds;
      e.currentTarget.setPointerCapture(e.pointerId);
      setDraft({ kind: 'resize-annot', annotIndex: selectedAnnotIndex, corner: handle as Corner, origin, rect: origin });
      return;
    }

    if (tool === 'edit-text') {
      const hit = findTextLineAtPoint(textLines, pt[0], pt[1], 4);
      if (hit) {
        setOrigEditPopover({ line: hit, value: hit.text });
      }
      return;
    }

    if (tool === 'text') {
      e.preventDefault();
      const boxW = Math.min(240, Math.max(120, pageSize.width - pt[0] - 16));
      const rect: RectTuple = [
        pt[0],
        pt[1],
        Math.min(pageSize.width - 12, pt[0] + boxW),
        Math.min(pageSize.height - 12, pt[1] + 34),
      ];
      onSelectAnnot(null);
      setInlineBox({
        mode: 'new',
        key: sessionSeqRef.current++,
        rect,
        initialDoc: createRichTextDoc('', defaultTextStyle),
      });
      return;
    }

    if (tool === 'select') {
      const hitIdx = hitTestAnnot(pt);
      onSelectAnnot(hitIdx);
      onSelectText(null);
      e.currentTarget.setPointerCapture(e.pointerId);
      setDraft(
        hitIdx !== null
          ? { kind: 'move-annot', annotIndex: hitIdx, start: pt, dx: 0, dy: 0 }
          : { kind: 'select-text', start: pt, current: pt },
      );
      return;
    }

    if (tool === 'note') {
      e.preventDefault();
      onSelectAnnot(null);
      setNoteSession({ annotIndex: null, at: pt, value: '' });
      return;
    }

    if (tool === 'square' || tool === 'line' || tool === 'arrow' || tool === 'highlight' || tool === 'redact') {
      e.currentTarget.setPointerCapture(e.pointerId);
      setDraft({ kind: tool, start: pt, current: pt });
      return;
    }

    if (tool === 'ink') {
      e.currentTarget.setPointerCapture(e.pointerId);
      setDraft({ kind: 'ink', points: [pt] });
    }
  };

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const pt = clientToPdfPoint(e.clientX, e.clientY);
    if (tool === 'edit-text' && !draft) {
      const hit = findTextLineAtPoint(textLines, pt[0], pt[1], 4);
      setHoveredLineId(hit ? hit.id : null);
    }
    if (tool === 'select' && !draft) {
      setHoverCursor(
        hitTestAnnot(pt) !== null
          ? 'default'
          : linkAt(pt)
            ? 'pointer'
            : findTextLineAtPoint(textLines, pt[0], pt[1], 2)
              ? 'text'
              : 'default',
      );
    }

    if (!draft) return;
    if (draft.kind === 'resize-annot') {
      setDraft({ ...draft, rect: resizeFromCorner(draft.origin, draft.corner, pt, !e.shiftKey) });
    } else if (draft.kind === 'crop-edge') {
      if (cropSession) {
        setCropSession({ ...cropSession, crop: moveCropEdge(cropSession.crop, draft.edge, pt, cropSession.bounds) });
      }
    } else if (draft.kind === 'move-annot') {
      setDraft({
        ...draft,
        dx: pt[0] - draft.start[0],
        dy: pt[1] - draft.start[1],
      });
    } else if (draft.kind === 'ink') {
      const last = draft.points[draft.points.length - 1];
      const dist = Math.hypot(pt[0] - last[0], pt[1] - last[1]);
      if (dist >= 1.5) {
        setDraft({ kind: 'ink', points: [...draft.points, pt] });
      }
    } else {
      setDraft({ ...draft, current: pt });
      if (draft.kind === 'select-text' && Math.hypot(pt[0] - draft.start[0], pt[1] - draft.start[1]) >= 3) {
        const picked = engine.selectText(pageIndex, draft.start, pt);
        onSelectText(picked.text ? picked : null);
      }
    }
  };

  const handlePointerUp = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!draft) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }

    const finished = draft;
    setDraft(null);

    if (finished.kind === 'resize-annot') {
      if (finished.rect.some((v, i) => Math.abs(v - finished.origin[i]) > 0.5)) {
        onResizeAnnot(finished.annotIndex, finished.rect);
      }
    } else if (finished.kind === 'move-annot') {
      if (Math.hypot(finished.dx, finished.dy) >= 2) {
        onMoveAnnot(finished.annotIndex, finished.dx, finished.dy);
      } else if (annotations[finished.annotIndex]?.kind === 'Note') {
        const note = annotations[finished.annotIndex];
        setNoteSession({ annotIndex: finished.annotIndex, at: [note.bounds[0], note.bounds[1]], value: note.contents ?? '' });
      }
    } else if (finished.kind === 'select-text') {
      const link = Math.hypot(finished.current[0] - finished.start[0], finished.current[1] - finished.start[1]) < 3 && linkAt(finished.start);
      if (link) onFollowLink(link);
    } else if (finished.kind === 'redact') {
      const [[ax, ay], [bx, by]] = [finished.start, finished.current];
      if (Math.abs(bx - ax) >= 3 && Math.abs(by - ay) >= 3) {
        onRedact([Math.min(ax, bx), Math.min(ay, by), Math.max(ax, bx), Math.max(ay, by)]);
      }
    } else if (finished.kind === 'square') {
      const w = Math.abs(finished.current[0] - finished.start[0]);
      const h = Math.abs(finished.current[1] - finished.start[1]);
      if (w >= 6 && h >= 6) {
        onAddSquare([
          finished.start[0],
          finished.start[1],
          finished.current[0],
          finished.current[1],
        ]);
      }
    } else if (finished.kind === 'line' || finished.kind === 'arrow') {
      const dist = Math.hypot(
        finished.current[0] - finished.start[0],
        finished.current[1] - finished.start[1],
      );
      if (dist >= 6) {
        onAddLine(finished.start, finished.current, finished.kind === 'arrow');
      }
    } else if (finished.kind === 'ink') {
      if (finished.points.length >= 2) {
        onAddInk([finished.points]);
      }
    } else if (finished.kind === 'highlight') {
      const dist = Math.hypot(
        finished.current[0] - finished.start[0],
        finished.current[1] - finished.start[1],
      );
      if (dist >= 4) {
        onAddHighlight(finished.start, finished.current);
      }
    }
  };

  const handleDoubleClick = (e: React.MouseEvent<SVGSVGElement>) => {
    if (tool !== 'select' && tool !== 'text') return;
    const pt = clientToPdfPoint(e.clientX, e.clientY);
    const hitIdx = hitTestAnnot(pt);
    if (hitIdx === null) return;
    const target = annotations[hitIdx];
    if (target.isImageStamp && tool === 'select') {
      onSelectAnnot(hitIdx);
      startCrop(hitIdx);
      return;
    }
    if (target.kind === 'FreeText') {
      const restoredDoc: RichTextDoc =
        target.richText ??
        createRichTextDoc(target.contents ?? '', {
          fontFamily: 'sans',
          fontSize: target.fontSize ?? activeFontSize,
          color: target.color,
        });
      onSelectAnnot(null);
      setInlineBox({
        mode: 'edit',
        key: sessionSeqRef.current++,
        annotIndex: hitIdx,
        rect: target.bounds,
        initialDoc: restoredDoc,
      });
    }
  };

  const commitOrigEdit = () => {
    if (!origEditPopover) return;
    if (origEditPopover.value !== origEditPopover.line.text) {
      onReplaceTextLine(origEditPopover.line, origEditPopover.value);
    }
    setOrigEditPopover(null);
  };

  const strokeHex = rgbToHex(activeColor);
  const cursorForTool =
    tool === 'select'
      ? hoverCursor
      : tool === 'text' || tool === 'edit-text'
        ? 'text'
        : 'crosshair';

  const origPopoverPos = origEditPopover
    ? {
        left: Math.max(8, Math.min(displayWidth - 280, origEditPopover.line.bbox[0] * zoom)),
        top: Math.max(8, Math.min(displayHeight - 120, origEditPopover.line.bbox[3] * zoom + 6)),
      }
    : null;

  return (
    <div
      ref={surfaceRef}
      data-page-surface="true"
      className={`page-surface${isDropHighlighted ? ' drop-active' : ''}`}
      style={{ width: displayWidth, height: displayHeight }}
      onDragOver={onHtmlDragOver}
      onDragLeave={onHtmlDragLeave}
      onDrop={onHtmlDrop}
    >
      <canvas
        ref={canvasRef}
        className="page-canvas"
        style={{ width: displayWidth, height: displayHeight }}
      />

      {isDropHighlighted && (
        <div className="page-drop-overlay" aria-hidden="true">
          <span className="page-drop-badge">여기에 놓아 그림 넣기</span>
        </div>
      )}

      <svg
        className="page-overlay"
        viewBox={`0 0 ${pageSize.width} ${pageSize.height}`}
        style={{ cursor: cursorForTool }}
        onPointerDown={handlePointerDown}
        // The press would take the focus from the correction input it opens, which commits and closes it.
        onMouseDown={(e) => tool === 'edit-text' && e.preventDefault()}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onDoubleClick={handleDoubleClick}
      >
        <QuadMarks quads={searchMarks.all} className="mark-search" />
        <QuadMarks quads={searchMarks.current} className="mark-search current" />
        {textSelection && <QuadMarks quads={textSelection.quads} className="mark-selection" />}

        {tool === 'edit-text' &&
          textLines.map((line) => {
            const isHovered = hoveredLineId === line.id;
            const isEditing = origEditPopover?.line.id === line.id;
            const [x0, y0, x1, y1] = line.bbox;
            return (
              <rect
                key={line.id}
                x={x0 - 2}
                y={y0 - 1}
                width={Math.max(8, x1 - x0 + 4)}
                height={Math.max(8, y1 - y0 + 2)}
                fill={
                  isEditing
                    ? 'rgba(29, 78, 216, 0.14)'
                    : isHovered
                      ? 'rgba(29, 78, 216, 0.08)'
                      : 'transparent'
                }
                stroke={isEditing || isHovered ? '#1d4ed8' : 'rgba(29, 78, 216, 0.25)'}
                strokeWidth={isEditing ? 1.4 : 0.8}
                strokeDasharray={isEditing ? undefined : '2 2'}
              />
            );
          })}

        {selectedAnnotIndex !== null && annotations[selectedAnnotIndex] && (() => {
          const sel = annotations[selectedAnnotIndex];
          const dx =
            draft?.kind === 'move-annot' && draft.annotIndex === selectedAnnotIndex
              ? draft.dx
              : 0;
          const dy =
            draft?.kind === 'move-annot' && draft.annotIndex === selectedAnnotIndex
              ? draft.dy
              : 0;
          const resizing =
            draft?.kind === 'resize-annot' && draft.annotIndex === selectedAnnotIndex ? draft.rect : null;
          const [x0, y0, x1, y1] = resizing ?? sel.bounds;
          if (cropSession) return null;
          const hs = 8 / zoom;
          const showHandles = sel.isImageStamp && tool === 'select';
          return (
            <>
              <rect
                x={x0 + dx - 3}
                y={y0 + dy - 3}
                width={Math.max(12, x1 - x0 + 6)}
                height={Math.max(12, y1 - y0 + 6)}
                fill="rgba(17, 17, 17, 0.04)"
                stroke="#111111"
                strokeWidth={1.2}
                strokeDasharray="4 3"
              />
              {showHandles &&
                CORNERS.map((c) => (
                  <rect
                    key={c}
                    data-handle={c}
                    x={(c.includes('w') ? x0 : x1) + dx - hs / 2}
                    y={(c.includes('n') ? y0 : y1) + dy - hs / 2}
                    width={hs}
                    height={hs}
                    fill="#ffffff"
                    stroke="#111111"
                    strokeWidth={1 / zoom}
                    style={{ cursor: c === 'nw' || c === 'se' ? 'nwse-resize' : 'nesw-resize' }}
                  />
                ))}
            </>
          );
        })()}

        {cropSession && (() => {
          const [bx0, by0, bx1, by1] = cropSession.bounds;
          const [cx0, cy0, cx1, cy1] = cropSession.crop;
          const hs = 8 / zoom;
          const mid: Record<Edge, PointTuple> = {
            n: [(cx0 + cx1) / 2, cy0],
            s: [(cx0 + cx1) / 2, cy1],
            w: [cx0, (cy0 + cy1) / 2],
            e: [cx1, (cy0 + cy1) / 2],
          };
          return (
            <>
              <path
                d={`M${bx0},${by0}H${bx1}V${by1}H${bx0}Z M${cx0},${cy0}V${cy1}H${cx1}V${cy0}Z`}
                fill="rgba(17, 17, 17, 0.45)"
                fillRule="evenodd"
              />
              <rect x={cx0} y={cy0} width={cx1 - cx0} height={cy1 - cy0} fill="none" stroke="#111111" strokeWidth={1.2 / zoom} />
              {EDGES.map((edge) => (
                <rect
                  key={edge}
                  data-handle={edge}
                  x={mid[edge][0] - (edge === 'n' || edge === 's' ? hs : hs / 2)}
                  y={mid[edge][1] - (edge === 'n' || edge === 's' ? hs / 2 : hs)}
                  width={edge === 'n' || edge === 's' ? hs * 2 : hs}
                  height={edge === 'n' || edge === 's' ? hs : hs * 2}
                  fill="#ffffff"
                  stroke="#111111"
                  strokeWidth={1 / zoom}
                  style={{ cursor: edge === 'n' || edge === 's' ? 'ns-resize' : 'ew-resize' }}
                />
              ))}
            </>
          );
        })()}

        {draft?.kind === 'square' && (
          <rect
            x={Math.min(draft.start[0], draft.current[0])}
            y={Math.min(draft.start[1], draft.current[1])}
            width={Math.abs(draft.current[0] - draft.start[0])}
            height={Math.abs(draft.current[1] - draft.start[1])}
            fill="none"
            stroke={strokeHex}
            strokeWidth={activeBorderWidth}
          />
        )}

        {(draft?.kind === 'line' || draft?.kind === 'arrow') && (
          <line
            x1={draft.start[0]}
            y1={draft.start[1]}
            x2={draft.current[0]}
            y2={draft.current[1]}
            stroke={strokeHex}
            strokeWidth={activeBorderWidth}
          />
        )}

        {draft?.kind === 'redact' && (
          <rect
            x={Math.min(draft.start[0], draft.current[0])}
            y={Math.min(draft.start[1], draft.current[1])}
            width={Math.abs(draft.current[0] - draft.start[0])}
            height={Math.abs(draft.current[1] - draft.start[1])}
            fill="#111111"
            fillOpacity={0.55}
          />
        )}

        {draft?.kind === 'highlight' && (
          <rect
            x={Math.min(draft.start[0], draft.current[0])}
            y={Math.min(draft.start[1], draft.current[1])}
            width={Math.abs(draft.current[0] - draft.start[0])}
            height={Math.abs(draft.current[1] - draft.start[1])}
            fill={strokeHex}
            fillOpacity={0.35}
          />
        )}

        {draft?.kind === 'ink' && draft.points.length >= 2 && (
          <polyline
            points={draft.points.map((p) => `${p[0]},${p[1]}`).join(' ')}
            fill="none"
            stroke={strokeHex}
            strokeWidth={activeBorderWidth}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        )}
      </svg>

      {tool === 'select' && !cropSession && (
        <FormLayer fields={fields} zoom={zoom} onSetField={onSetField} onEditingChange={onInlineEditingChange} />
      )}

      {noteSession && (
        <div
          className="inline-editor-popover"
          style={{
            left: Math.max(8, Math.min(displayWidth - 280, noteSession.at[0] * zoom)),
            top: Math.max(8, Math.min(displayHeight - 190, noteSession.at[1] * zoom + 26)),
          }}
        >
          <label className="inline-editor-label" htmlFor="note-text">
            메모
          </label>
          <textarea
            id="note-text"
            className="inline-editor-input"
            rows={4}
            autoFocus
            value={noteSession.value}
            onChange={(e) => setNoteSession({ ...noteSession, value: e.target.value })}
            onBlur={commitNote}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && !e.nativeEvent.isComposing) {
                e.preventDefault();
                setNoteSession(null);
              }
            }}
          />
          {/* The buttons must not take the focus: leaving the text saves it. */}
          <div className="inline-editor-actions" onMouseDown={(e) => e.preventDefault()}>
            <button type="button" className="tool-btn outline" onClick={() => setNoteSession(null)}>
              취소
            </button>
            <button type="button" className="tool-btn primary" onClick={commitNote}>
              저장
            </button>
          </div>
        </div>
      )}

      {inlineBox && (
        <InlineTextBox
          key={inlineBox.key}
          rect={inlineBox.rect}
          zoom={zoom}
          pageWidth={pageSize.width}
          pageHeight={pageSize.height}
          initialDoc={inlineBox.initialDoc}
          defaultStyle={defaultTextStyle}
          onCommit={(finalRect, doc) => {
            const session = inlineBox;
            setInlineBox(null);
            if (session.mode === 'new') {
              onAddRichFreeText(finalRect, doc);
            } else {
              onUpdateRichFreeText(session.annotIndex, finalRect, doc);
            }
          }}
          onCancelOrDelete={() => {
            const session = inlineBox;
            setInlineBox(null);
            if (session.mode === 'edit') {
              onDeleteAnnot(session.annotIndex);
            }
          }}
        />
      )}

      {cropSession && (
        <div
          className="inline-editor-popover"
          style={{
            left: Math.max(8, Math.min(displayWidth - 280, cropSession.bounds[0] * zoom)),
            top: Math.max(8, Math.min(displayHeight - 40, cropSession.bounds[3] * zoom + 6)),
          }}
        >
          <div className="inline-editor-label">자르기: 가장자리를 끌어 조절 · Enter 적용 · Esc 취소</div>
        </div>
      )}

      {origEditPopover && origPopoverPos && (
        <div
          className="inline-editor-popover"
          style={{ left: origPopoverPos.left, top: origPopoverPos.top }}
        >
          <div className="inline-editor-label">원래 글자 고치기 (한 줄 · Enter 적용)</div>
          <input
            className="inline-editor-input"
            type="text"
            autoFocus
            value={origEditPopover.value}
            placeholder="내용을 입력하세요"
            onChange={(e) => setOrigEditPopover({ ...origEditPopover, value: e.target.value })}
            onBlur={commitOrigEdit}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                e.preventDefault();
                commitOrigEdit();
              } else if (e.key === 'Escape') {
                e.preventDefault();
                setOrigEditPopover(null);
              }
            }}
          />
          <div className="inline-editor-actions" onMouseDown={(e) => e.preventDefault()}>
            <button
              type="button"
              className="tool-btn outline"
              onClick={() => setOrigEditPopover(null)}
            >
              취소
            </button>
            <button type="button" className="tool-btn primary" onClick={commitOrigEdit}>
              적용
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
