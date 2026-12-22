import { useEffect, useRef, useState } from 'react';
import {
  rgbToHex,
  type AnnotationRecord,
  type PdfEditorEngine,
  type PointTuple,
  type RectTuple,
  type RgbColor,
} from '../core/pdfEngine';
import { findTextLineAtPoint, type TextLineInfo } from '../core/textEdit';

export type EditorTool =
  | 'select'
  | 'text'
  | 'square'
  | 'line'
  | 'arrow'
  | 'image'
  | 'ink'
  | 'highlight'
  | 'edit-text';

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
  onSelectAnnot: (index: number | null) => void;
  onAddFreeText: (rect: RectTuple, text: string) => void;
  onUpdateFreeText: (annotIndex: number, text: string) => void;
  onAddSquare: (rect: RectTuple) => void;
  onAddLine: (start: PointTuple, end: PointTuple, arrow: boolean) => void;
  onAddInk: (strokes: PointTuple[][]) => void;
  onAddHighlight: (start: PointTuple, end: PointTuple) => void;
  onMoveAnnot: (annotIndex: number, dx: number, dy: number) => void;
  onReplaceTextLine: (line: TextLineInfo, newText: string) => void;
}

type DragDraft =
  | { kind: 'square'; start: PointTuple; current: PointTuple }
  | { kind: 'line' | 'arrow'; start: PointTuple; current: PointTuple }
  | { kind: 'highlight'; start: PointTuple; current: PointTuple }
  | { kind: 'ink'; points: PointTuple[] }
  | { kind: 'move-annot'; annotIndex: number; start: PointTuple; dx: number; dy: number };

type PopoverState =
  | { kind: 'new-freetext'; rect: RectTuple; value: string }
  | { kind: 'edit-freetext'; annotIndex: number; rect: RectTuple; value: string }
  | { kind: 'edit-original'; line: TextLineInfo; value: string };

export function PageCanvas({
  engine,
  pageIndex,
  revision,
  zoom,
  tool,
  activeColor,
  activeBorderWidth,
  annotations,
  selectedAnnotIndex,
  textLines,
  onSelectAnnot,
  onAddFreeText,
  onUpdateFreeText,
  onAddSquare,
  onAddLine,
  onAddInk,
  onAddHighlight,
  onMoveAnnot,
  onReplaceTextLine,
}: PageCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const surfaceRef = useRef<HTMLDivElement | null>(null);
  const [pageSize, setPageSize] = useState<{ width: number; height: number }>({
    width: 595,
    height: 842,
  });
  const [draft, setDraft] = useState<DragDraft | null>(null);
  const [popover, setPopover] = useState<PopoverState | null>(null);
  const [hoveredLineId, setHoveredLineId] = useState<string | null>(null);

  // Render MuPDF pixmap onto HiDPI canvas
  useEffect(() => {
    const meta = engine.getPageMeta(pageIndex);
    setPageSize({ width: meta.width, height: meta.height });

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rendered = engine.renderPage(pageIndex, zoom * dpr);
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.width = rendered.width;
    canvas.height = rendered.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const imageData = new ImageData(
      new Uint8ClampedArray(rendered.rgba),
      rendered.width,
      rendered.height,
    );
    ctx.putImageData(imageData, 0, 0);
  }, [engine, pageIndex, revision, zoom]);

  // Clear inline popover when switching tool or page
  useEffect(() => {
    setPopover(null);
    setDraft(null);
  }, [pageIndex, tool]);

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

  const handlePointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (e.button !== 0) return;
    if (popover) return;
    const pt = clientToPdfPoint(e.clientX, e.clientY);

    if (tool === 'edit-text') {
      const hit = findTextLineAtPoint(textLines, pt[0], pt[1], 4);
      if (hit) {
        setPopover({ kind: 'edit-original', line: hit, value: hit.text });
      }
      return;
    }

    if (tool === 'text') {
      const rect: RectTuple = [
        pt[0],
        pt[1],
        Math.min(pageSize.width - 12, pt[0] + 220),
        Math.min(pageSize.height - 12, pt[1] + 40),
      ];
      setPopover({ kind: 'new-freetext', rect, value: '' });
      return;
    }

    if (tool === 'select') {
      const hitIdx = hitTestAnnot(pt);
      onSelectAnnot(hitIdx);
      if (hitIdx !== null) {
        e.currentTarget.setPointerCapture(e.pointerId);
        setDraft({ kind: 'move-annot', annotIndex: hitIdx, start: pt, dx: 0, dy: 0 });
      }
      return;
    }

    if (tool === 'square' || tool === 'line' || tool === 'arrow' || tool === 'highlight') {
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

    if (!draft) return;
    if (draft.kind === 'move-annot') {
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
    }
  };

  const handlePointerUp = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!draft) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }

    const finished = draft;
    setDraft(null);

    if (finished.kind === 'move-annot') {
      if (Math.hypot(finished.dx, finished.dy) >= 2) {
        onMoveAnnot(finished.annotIndex, finished.dx, finished.dy);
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
    if (tool !== 'select') return;
    const pt = clientToPdfPoint(e.clientX, e.clientY);
    const hitIdx = hitTestAnnot(pt);
    if (hitIdx === null) return;
    const target = annotations[hitIdx];
    if (target.kind === 'FreeText') {
      setPopover({
        kind: 'edit-freetext',
        annotIndex: hitIdx,
        rect: target.bounds,
        value: target.contents ?? '',
      });
    }
  };

  const commitPopover = () => {
    if (!popover) return;
    const trimmed = popover.value.trim();
    if (popover.kind === 'new-freetext') {
      if (trimmed) onAddFreeText(popover.rect, trimmed);
    } else if (popover.kind === 'edit-freetext') {
      if (trimmed) onUpdateFreeText(popover.annotIndex, trimmed);
    } else if (popover.kind === 'edit-original') {
      if (popover.value !== popover.line.text) {
        onReplaceTextLine(popover.line, popover.value);
      }
    }
    setPopover(null);
  };

  const strokeHex = rgbToHex(activeColor);
  const cursorForTool =
    tool === 'select'
      ? 'default'
      : tool === 'text' || tool === 'edit-text'
        ? 'text'
        : 'crosshair';

  const popoverPos = (() => {
    if (!popover) return null;
    const rect = popover.kind === 'edit-original' ? popover.line.bbox : popover.rect;
    const left = Math.max(8, Math.min(displayWidth - 280, rect[0] * zoom));
    const top = Math.max(8, Math.min(displayHeight - 120, rect[3] * zoom + 6));
    return { left, top };
  })();

  return (
    <div
      ref={surfaceRef}
      className="page-surface"
      style={{ width: displayWidth, height: displayHeight }}
    >
      <canvas
        ref={canvasRef}
        className="page-canvas"
        style={{ width: displayWidth, height: displayHeight }}
      />

      <svg
        className="page-overlay"
        viewBox={`0 0 ${pageSize.width} ${pageSize.height}`}
        style={{ cursor: cursorForTool }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onDoubleClick={handleDoubleClick}
      >
        {/* Text line targets when in edit-text mode */}
        {tool === 'edit-text' &&
          textLines.map((line) => {
            const isHovered = hoveredLineId === line.id;
            const isEditing =
              popover?.kind === 'edit-original' && popover.line.id === line.id;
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

        {/* Selected annotation frame */}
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
          const [x0, y0, x1, y1] = sel.bounds;
          return (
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
          );
        })()}

        {/* Live drawing drafts */}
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

      {popover && popoverPos && (
        <div
          className="inline-editor-popover"
          style={{ left: popoverPos.left, top: popoverPos.top }}
        >
          <div className="inline-editor-label">
            {popover.kind === 'edit-original'
              ? '원래 글자 고치기 (한 줄 · Enter 적용)'
              : popover.kind === 'edit-freetext'
                ? '글자 주석 수정 (Enter 적용)'
                : '새 글자 추가 (Enter 적용)'}
          </div>
          <input
            className="inline-editor-input"
            type="text"
            autoFocus
            value={popover.value}
            placeholder="내용을 입력하세요"
            onChange={(e) => setPopover({ ...popover, value: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                e.preventDefault();
                commitPopover();
              } else if (e.key === 'Escape') {
                e.preventDefault();
                setPopover(null);
              }
            }}
          />
          <div className="inline-editor-actions">
            <button
              type="button"
              className="tool-btn outline"
              onClick={() => setPopover(null)}
            >
              취소
            </button>
            <button
              type="button"
              className="tool-btn primary"
              onClick={commitPopover}
            >
              적용
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
