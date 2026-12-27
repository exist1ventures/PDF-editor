import { useEffect, useState } from 'react';
import type { OutlineEntry } from '../core/outline';

export interface ThumbnailEntry {
  index: number;
  dataUrl: string;
  rotation: number;
  /** Page size in PDF points, used to lay out the scroll column */
  width: number;
  height: number;
}

interface ThumbnailSidebarProps {
  thumbnails: ThumbnailEntry[];
  outline: OutlineEntry[];
  currentPage: number;
  selectedPages: Set<number>;
  onSelectPage: (index: number) => void;
  onToggleChecked: (index: number) => void;
  onReorder: (fromIndex: number, toIndex: number) => void;
  onRotate90: (index: number) => void;
  onDeletePage: (index: number) => void;
  onInsertBlankAfter: (index: number) => void;
  onMergePdfAfter: (index: number) => void;
  onSplitSelected: () => void;
}

export function ThumbnailSidebar({
  thumbnails,
  outline,
  currentPage,
  selectedPages,
  onSelectPage,
  onToggleChecked,
  onReorder,
  onRotate90,
  onDeletePage,
  onInsertBlankAfter,
  onMergePdfAfter,
  onSplitSelected,
}: ThumbnailSidebarProps) {
  const [showOutline, setShowOutline] = useState(false);
  const [dragFrom, setDragFrom] = useState<number | null>(null);
  const [dragOver, setDragOver] = useState<number | null>(null);
  const [menu, setMenu] = useState<{ index: number; x: number; y: number } | null>(null);

  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenu(null);
    };
    window.addEventListener('click', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [menu]);

  return (
    <aside className="thumb-rail" aria-label="페이지 썸네일">
      <div className="thumb-header">
        {outline.length > 0 ? (
          <div className="rail-switch">
            <button type="button" aria-pressed={!showOutline} onClick={() => setShowOutline(false)}>
              페이지
            </button>
            <button type="button" aria-pressed={showOutline} onClick={() => setShowOutline(true)}>
              목차
            </button>
          </div>
        ) : (
          <>
            <span>페이지 ({thumbnails.length})</span>
            <span style={{ fontSize: 11, color: 'var(--ink-muted)' }}>우클릭 · 끌기</span>
          </>
        )}
      </div>

      {selectedPages.size > 0 && (
        <div className="thumb-split-bar">
          <button type="button" className="thumb-split-btn" onClick={onSplitSelected}>
            선택한 {selectedPages.size}쪽을 새 파일로
          </button>
        </div>
      )}

      {showOutline && outline.length > 0 && (
        <nav className="outline-list" aria-label="목차">
          {outline.map((entry, i) => (
            <button
              key={i}
              type="button"
              style={{ paddingLeft: 12 + entry.level * 12 }}
              disabled={entry.pageIndex < 0}
              title={entry.title}
              onClick={() => onSelectPage(entry.pageIndex)}
            >
              <span>{entry.title || '제목 없음'}</span>
              {entry.pageIndex >= 0 && <span>{entry.pageIndex + 1}</span>}
            </button>
          ))}
        </nav>
      )}

      <div className="thumb-list" hidden={showOutline && outline.length > 0}>
        {thumbnails.map((thumb) => {
          const isCurrent = thumb.index === currentPage;
          const isChecked = selectedPages.has(thumb.index);
          return (
            <div
              key={`${thumb.index}-${thumb.rotation}`}
              className={`thumb-item${isCurrent ? ' active' : ''}${dragOver === thumb.index && dragFrom !== thumb.index ? ' drag-over' : ''}`}
              draggable
              onClick={() => onSelectPage(thumb.index)}
              onContextMenu={(e) => {
                e.preventDefault();
                onSelectPage(thumb.index);
                const x = Math.min(e.clientX, window.innerWidth - 210);
                const y = Math.min(e.clientY, window.innerHeight - 190);
                setMenu({ index: thumb.index, x, y });
              }}
              onDragStart={(e) => {
                setDragFrom(thumb.index);
                e.dataTransfer.effectAllowed = 'move';
                e.dataTransfer.setData('text/plain', String(thumb.index));
              }}
              onDragOver={(e) => {
                e.preventDefault();
                e.dataTransfer.dropEffect = 'move';
                if (dragOver !== thumb.index) setDragOver(thumb.index);
              }}
              onDragLeave={() => {
                if (dragOver === thumb.index) setDragOver(null);
              }}
              onDrop={(e) => {
                e.preventDefault();
                const from = dragFrom ?? Number(e.dataTransfer.getData('text/plain'));
                setDragFrom(null);
                setDragOver(null);
                if (Number.isInteger(from) && from !== thumb.index) {
                  onReorder(from, thumb.index);
                }
              }}
              onDragEnd={() => {
                setDragFrom(null);
                setDragOver(null);
              }}
            >
              <div className="thumb-frame">
                <img src={thumb.dataUrl} alt={`${thumb.index + 1}쪽`} draggable={false} />
              </div>
              <div className="thumb-meta">
                <label
                  className="thumb-check-label"
                  onClick={(e) => e.stopPropagation()}
                >
                  <input
                    type="checkbox"
                    checked={isChecked}
                    onChange={() => onToggleChecked(thumb.index)}
                    aria-label={`${thumb.index + 1}쪽 선택`}
                  />
                  <span>{thumb.index + 1}</span>
                </label>
                {thumb.rotation !== 0 && <span>{thumb.rotation}°</span>}
              </div>
            </div>
          );
        })}
      </div>

      {menu && (
        <div
          className="context-menu"
          style={{ left: menu.x, top: menu.y }}
          role="menu"
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            className="context-menu-btn"
            role="menuitem"
            onClick={() => {
              const idx = menu.index;
              setMenu(null);
              onRotate90(idx);
            }}
          >
            90° 회전
          </button>
          <button
            type="button"
            className="context-menu-btn"
            role="menuitem"
            onClick={() => {
              const idx = menu.index;
              setMenu(null);
              onInsertBlankAfter(idx);
            }}
          >
            뒤에 빈 페이지 넣기
          </button>
          <button
            type="button"
            className="context-menu-btn"
            role="menuitem"
            onClick={() => {
              const idx = menu.index;
              setMenu(null);
              onMergePdfAfter(idx);
            }}
          >
            다른 PDF 넣기 (합치기)
          </button>
          <div className="context-menu-sep" />
          <button
            type="button"
            className="context-menu-btn danger"
            role="menuitem"
            disabled={thumbnails.length <= 1}
            onClick={() => {
              const idx = menu.index;
              setMenu(null);
              onDeletePage(idx);
            }}
          >
            이 페이지 빼기
          </button>
        </div>
      )}
    </aside>
  );
}
