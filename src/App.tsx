import { useCallback, useEffect, useRef, useState } from 'react';
import { DocumentHistory } from './core/history';
import { SCANNED_PAGE_GUIDE } from './core/limits';
import {
  deletePageAt,
  extractSelectedPages,
  insertBlankPageAfter,
  mergePdfAfter,
  reorderPage,
  rotatePageBy90,
} from './core/pageOps';
import {
  hexToRgb,
  PdfEditorEngine,
  rgbToHex,
  type AnnotationRecord,
  type PointTuple,
  type RectTuple,
  type RgbColor,
} from './core/pdfEngine';
import { defaultEditedFilePath } from './core/saveGuard';
import { extractTextLines, replaceTextLine, type TextLineInfo } from './core/textEdit';
import {
  loadBundledFontInBrowser,
  openPdfByPath,
  pickAndOpenPdf,
  pickImageFile,
  savePdfAsDialog,
  subscribeFileOpenEvent,
} from './platform/tauriBridge';
import {
  IconArrow,
  IconEditText,
  IconHelp,
  IconHighlight,
  IconImage,
  IconInk,
  IconLine,
  IconOpen,
  IconRedo,
  IconSave,
  IconSelect,
  IconSquare,
  IconText,
  IconUndo,
} from './components/Icons';
import { LimitsModal } from './components/LimitsModal';
import { PageCanvas, type EditorTool } from './components/PageCanvas';
import { ThumbnailSidebar, type ThumbnailEntry } from './components/ThumbnailSidebar';

const COLOR_SWATCHES = ['#111111', '#c62828', '#1d4ed8', '#15803d', '#eab308', '#6b7280'];
const BORDER_WIDTHS = [1, 2, 3, 5];
const FONT_SIZES = [11, 14, 18, 24, 32];

interface ToastState {
  message: string;
  tone: 'info' | 'warn' | 'error';
}

function uint8ToPngDataUrl(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return `data:image/png;base64,${btoa(binary)}`;
}

export function App() {
  const fontBytesRef = useRef<Uint8Array | null>(null);
  const engineRef = useRef<PdfEditorEngine | null>(null);
  const historyRef = useRef<DocumentHistory | null>(null);

  const [sourcePath, setSourcePath] = useState<string | null>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const [pageCount, setPageCount] = useState(0);
  const [currentPage, setCurrentPage] = useState(0);
  const [selectedPages, setSelectedPages] = useState<Set<number>>(new Set());
  const [thumbnails, setThumbnails] = useState<ThumbnailEntry[]>([]);
  const [annotations, setAnnotations] = useState<AnnotationRecord[]>([]);
  const [textLines, setTextLines] = useState<TextLineInfo[]>([]);
  const [isCurrentScanned, setIsCurrentScanned] = useState(false);

  const [tool, setTool] = useState<EditorTool>('select');
  const [activeHex, setActiveHex] = useState('#111111');
  const [activeBorderWidth, setActiveBorderWidth] = useState(2);
  const [activeFontSize, setActiveFontSize] = useState(14);
  const [selectedAnnotIndex, setSelectedAnnotIndex] = useState<number | null>(null);
  const [zoom, setZoom] = useState(1.15);
  const [revision, setRevision] = useState(0);

  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);

  const [hasSeenTextEditNotice, setHasSeenTextEditNotice] = useState(false);
  const [modalMode, setModalMode] = useState<'first-use' | 'help' | null>(null);
  const [toast, setToast] = useState<ToastState | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const showToast = useCallback((message: string, tone: ToastState['tone'] = 'info') => {
    setToast({ message, tone });
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), tone === 'info' ? 2800 : 4800);
  }, []);

  const ensureFontLoaded = useCallback(async (): Promise<Uint8Array> => {
    if (fontBytesRef.current) return fontBytesRef.current;
    const loaded = await loadBundledFontInBrowser();
    fontBytesRef.current = loaded;
    return loaded;
  }, []);

  const syncPageView = useCallback((eng: PdfEditorEngine, pageIdx: number) => {
    const count = eng.getPageCount();
    const safeIdx = Math.max(0, Math.min(count - 1, pageIdx));
    setPageCount(count);
    setCurrentPage(safeIdx);
    setAnnotations(eng.listAnnotations(safeIdx));
    const lines = extractTextLines(eng, safeIdx);
    setTextLines(lines);
    setIsCurrentScanned(lines.length === 0);
    setSelectedAnnotIndex(null);
    setRevision((r) => r + 1);
  }, []);

  const rebuildThumbnails = useCallback((eng: PdfEditorEngine) => {
    const count = eng.getPageCount();
    const list: ThumbnailEntry[] = [];
    for (let i = 0; i < count; i += 1) {
      const meta = eng.getPageMeta(i);
      const png = eng.renderPagePng(i, 0.24);
      list.push({
        index: i,
        dataUrl: uint8ToPngDataUrl(png),
        rotation: meta.rotation,
      });
    }
    setThumbnails(list);
  }, []);

  const syncHistoryFlags = useCallback(() => {
    const hist = historyRef.current;
    setCanUndo(Boolean(hist?.canUndo()));
    setCanRedo(Boolean(hist?.canRedo()));
  }, []);

  const loadDocumentBytes = useCallback(
    async (bytes: Uint8Array, path: string, name: string) => {
      try {
        const fontBytes = await ensureFontLoaded();
        const nextEng = PdfEditorEngine.open(bytes, fontBytes);
        engineRef.current?.destroy();
        engineRef.current = nextEng;
        historyRef.current = new DocumentHistory(bytes, '원본 열기');
        setSourcePath(path);
        setFileName(name);
        setSelectedPages(new Set());
        rebuildThumbnails(nextEng);
        syncPageView(nextEng, 0);
        syncHistoryFlags();
        showToast(`열림: ${name} (${nextEng.getPageCount()}쪽)`);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'PDF를 열지 못했습니다.';
        showToast(msg, 'error');
      }
    },
    [ensureFontLoaded, rebuildThumbnails, showToast, syncHistoryFlags, syncPageView],
  );

  const commitChange = useCallback(
    (label: string, targetPage = currentPage, refreshThumbs = false) => {
      const eng = engineRef.current;
      const hist = historyRef.current;
      if (!eng || !hist) return;
      const snapshot = eng.exportBytes();
      hist.push(snapshot, label);
      if (refreshThumbs) {
        rebuildThumbnails(eng);
      } else {
        // Refresh only the modified page thumbnail cleanly
        const png = eng.renderPagePng(targetPage, 0.24);
        const meta = eng.getPageMeta(targetPage);
        setThumbnails((prev) =>
          prev.map((t) =>
            t.index === targetPage
              ? { index: targetPage, dataUrl: uint8ToPngDataUrl(png), rotation: meta.rotation }
              : t,
          ),
        );
      }
      syncPageView(eng, targetPage);
      syncHistoryFlags();
    },
    [currentPage, rebuildThumbnails, syncHistoryFlags, syncPageView],
  );

  const handleOpen = useCallback(async () => {
    try {
      const opened = await pickAndOpenPdf('PDF 파일 열기');
      if (!opened) return;
      await loadDocumentBytes(opened.bytes, opened.path, opened.name);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '파일을 열지 못했습니다.', 'error');
    }
  }, [loadDocumentBytes, showToast]);

  const handleSaveAs = useCallback(async () => {
    const eng = engineRef.current;
    if (!eng) return;
    try {
      const bytes = eng.exportBytes();
      const savedPath = await savePdfAsDialog(bytes, sourcePath);
      if (!savedPath) return;
      showToast(`저장 완료: ${savedPath.split('/').pop()}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '저장에 실패했습니다.', 'error');
    }
  }, [showToast, sourcePath]);

  const handleUndo = useCallback(async () => {
    const hist = historyRef.current;
    if (!hist || !hist.canUndo()) return;
    const prevBytes = hist.undo();
    if (!prevBytes) return;
    try {
      const fontBytes = await ensureFontLoaded();
      const restored = PdfEditorEngine.open(prevBytes, fontBytes);
      engineRef.current?.destroy();
      engineRef.current = restored;
      const nextPage = Math.min(currentPage, restored.getPageCount() - 1);
      rebuildThumbnails(restored);
      syncPageView(restored, nextPage);
      syncHistoryFlags();
    } catch (err) {
      showToast(err instanceof Error ? err.message : '실행 취소에 실패했습니다.', 'error');
    }
  }, [currentPage, ensureFontLoaded, rebuildThumbnails, showToast, syncHistoryFlags, syncPageView]);

  const handleRedo = useCallback(async () => {
    const hist = historyRef.current;
    if (!hist || !hist.canRedo()) return;
    const nextBytes = hist.redo();
    if (!nextBytes) return;
    try {
      const fontBytes = await ensureFontLoaded();
      const restored = PdfEditorEngine.open(nextBytes, fontBytes);
      engineRef.current?.destroy();
      engineRef.current = restored;
      const nextPage = Math.min(currentPage, restored.getPageCount() - 1);
      rebuildThumbnails(restored);
      syncPageView(restored, nextPage);
      syncHistoryFlags();
    } catch (err) {
      showToast(err instanceof Error ? err.message : '다시 실행에 실패했습니다.', 'error');
    }
  }, [currentPage, ensureFontLoaded, rebuildThumbnails, showToast, syncHistoryFlags, syncPageView]);

  const handleDeleteSelectedAnnot = useCallback(() => {
    const eng = engineRef.current;
    if (!eng || selectedAnnotIndex === null) return;
    try {
      eng.deleteAnnotation(currentPage, selectedAnnotIndex);
      commitChange('주석 삭제', currentPage, false);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '주석 삭제에 실패했습니다.', 'error');
    }
  }, [commitChange, currentPage, selectedAnnotIndex, showToast]);

  // Listen for macOS Finder "Open with" / double-click file events
  useEffect(() => {
    let cleanup: (() => void) | undefined;
    subscribeFileOpenEvent(async (filePath) => {
      try {
        const opened = await openPdfByPath(filePath);
        await loadDocumentBytes(opened.bytes, opened.path, opened.name);
      } catch (err) {
        showToast(err instanceof Error ? err.message : '파일 열기 실패', 'error');
      }
    }).then((fn) => {
      cleanup = fn;
    });
    return () => cleanup?.();
  }, [loadDocumentBytes, showToast]);

  // Global keyboard shortcuts (instant, no animations per emil-design-eng)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isTyping =
        target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);

      const meta = e.metaKey || e.ctrlKey;
      if (meta && e.key.toLowerCase() === 'o') {
        e.preventDefault();
        handleOpen();
        return;
      }
      if (meta && e.shiftKey && e.key.toLowerCase() === 's') {
        e.preventDefault();
        handleSaveAs();
        return;
      }
      if (meta && e.key.toLowerCase() === 's' && !e.shiftKey) {
        // Default ⌘S also routes to Save As (never overwrites original)
        e.preventDefault();
        handleSaveAs();
        return;
      }
      if (isTyping) return;

      if (meta && e.shiftKey && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        handleRedo();
      } else if (meta && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        handleUndo();
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && selectedAnnotIndex !== null) {
        e.preventDefault();
        handleDeleteSelectedAnnot();
      } else if (e.key === 'Escape') {
        setSelectedAnnotIndex(null);
        setModalMode(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleDeleteSelectedAnnot, handleOpen, handleRedo, handleSaveAs, handleUndo, selectedAnnotIndex]);

  const handleSelectTool = async (next: EditorTool) => {
    if (next === 'image') {
      const eng = engineRef.current;
      if (!eng) return;
      try {
        const picked = await pickImageFile();
        if (!picked) return;
        const meta = eng.getPageMeta(currentPage);
        const w = Math.min(200, meta.width * 0.4);
        const h = Math.min(150, meta.height * 0.3);
        const x0 = (meta.width - w) / 2;
        const y0 = (meta.height - h) / 2;
        eng.addImageStamp(currentPage, { rect: [x0, y0, x0 + w, y0 + h], imageBytes: picked.bytes });
        commitChange('그림 추가', currentPage, false);
        setTool('select');
        showToast('그림을 페이지 가운데에 넣었습니다. 끌어서 옮길 수 있어요.');
      } catch (err) {
        showToast(err instanceof Error ? err.message : '그림을 넣지 못했습니다.', 'error');
      }
      return;
    }

    if (next === 'highlight') {
      setActiveHex('#eab308');
    } else if (tool === 'highlight' && activeHex === '#eab308') {
      setActiveHex('#111111');
    }

    if (next === 'edit-text' && !hasSeenTextEditNotice) {
      setHasSeenTextEditNotice(true);
      setModalMode('first-use');
    }
    setTool(next);
  };

  const activeColor: RgbColor = hexToRgb(activeHex);
  const selectedAnnot = selectedAnnotIndex !== null ? annotations[selectedAnnotIndex] ?? null : null;

  const handleColorPick = (hex: string) => {
    setActiveHex(hex);
    if (selectedAnnotIndex !== null && engineRef.current) {
      engineRef.current.updateAnnotationStyle(currentPage, selectedAnnotIndex, {
        color: hexToRgb(hex),
      });
      commitChange('주석 색 변경', currentPage, false);
    }
  };

  const handleBorderWidthChange = (width: number) => {
    setActiveBorderWidth(width);
    if (selectedAnnotIndex !== null && engineRef.current) {
      engineRef.current.updateAnnotationStyle(currentPage, selectedAnnotIndex, {
        borderWidth: width,
      });
      commitChange('주석 굵기 변경', currentPage, false);
    }
  };

  const handleFontSizeChange = (size: number) => {
    setActiveFontSize(size);
    if (selectedAnnotIndex !== null && selectedAnnot?.kind === 'FreeText' && engineRef.current) {
      engineRef.current.updateAnnotationStyle(currentPage, selectedAnnotIndex, {
        fontSize: size,
      });
      commitChange('글자 크기 변경', currentPage, false);
    }
  };

  const showPropertyBar =
    engineRef.current !== null &&
    (selectedAnnot !== null ||
      tool === 'text' ||
      tool === 'square' ||
      tool === 'line' ||
      tool === 'arrow' ||
      tool === 'ink' ||
      tool === 'highlight');

  const eng = engineRef.current;

  return (
    <div className="app-shell">
      <header className="toolbar">
        <div className="toolbar-group">
          <button type="button" className="tool-btn outline" onClick={handleOpen} title="열기 (⌘O)">
            <IconOpen />
            <span>열기</span>
          </button>
          <button
            type="button"
            className="tool-btn primary"
            onClick={handleSaveAs}
            disabled={!eng}
            title="다른 이름으로 저장 (⌘⇧S)"
          >
            <IconSave />
            <span>다른 이름으로 저장</span>
          </button>

          <div className="toolbar-sep" />

          <button
            type="button"
            className={`tool-btn${tool === 'select' ? ' active' : ''}`}
            disabled={!eng}
            onClick={() => handleSelectTool('select')}
            title="선택·이동·삭제"
          >
            <IconSelect />
            <span>선택</span>
          </button>
          <button
            type="button"
            className={`tool-btn${tool === 'text' ? ' active' : ''}`}
            disabled={!eng}
            onClick={() => handleSelectTool('text')}
            title="글자 추가"
          >
            <IconText />
            <span>글자</span>
          </button>
          <button
            type="button"
            className={`tool-btn${tool === 'square' ? ' active' : ''}`}
            disabled={!eng}
            onClick={() => handleSelectTool('square')}
            title="사각형 추가"
          >
            <IconSquare />
            <span>사각형</span>
          </button>
          <button
            type="button"
            className={`tool-btn${tool === 'line' ? ' active' : ''}`}
            disabled={!eng}
            onClick={() => handleSelectTool('line')}
            title="선 추가"
          >
            <IconLine />
            <span>선</span>
          </button>
          <button
            type="button"
            className={`tool-btn${tool === 'arrow' ? ' active' : ''}`}
            disabled={!eng}
            onClick={() => handleSelectTool('arrow')}
            title="화살표 추가"
          >
            <IconArrow />
            <span>화살표</span>
          </button>
          <button
            type="button"
            className="tool-btn"
            disabled={!eng}
            onClick={() => handleSelectTool('image')}
            title="PNG/JPG 그림 넣기"
          >
            <IconImage />
            <span>그림</span>
          </button>
          <button
            type="button"
            className={`tool-btn${tool === 'ink' ? ' active' : ''}`}
            disabled={!eng}
            onClick={() => handleSelectTool('ink')}
            title="펜 그리기"
          >
            <IconInk />
            <span>펜</span>
          </button>
          <button
            type="button"
            className={`tool-btn${tool === 'highlight' ? ' active' : ''}`}
            disabled={!eng}
            onClick={() => handleSelectTool('highlight')}
            title="글자 위 드래그 형광펜"
          >
            <IconHighlight />
            <span>형광펜</span>
          </button>

          <div className="toolbar-sep" />

          <button
            type="button"
            className={`tool-btn${tool === 'edit-text' ? ' active' : ''}`}
            disabled={!eng}
            onClick={() => handleSelectTool('edit-text')}
            title="원래 글자 고치기"
          >
            <IconEditText />
            <span>글자 고치기</span>
          </button>
        </div>

        <div className="toolbar-group">
          <button
            type="button"
            className="tool-btn icon-only"
            disabled={!canUndo}
            onClick={handleUndo}
            title="실행 취소 (⌘Z)"
            aria-label="실행 취소"
          >
            <IconUndo />
          </button>
          <button
            type="button"
            className="tool-btn icon-only"
            disabled={!canRedo}
            onClick={handleRedo}
            title="다시 실행 (⌘⇧Z)"
            aria-label="다시 실행"
          >
            <IconRedo />
          </button>

          <div className="toolbar-sep" />

          <button
            type="button"
            className="tool-btn icon-only"
            disabled={!eng}
            onClick={() => setZoom((z) => Math.max(0.5, Number((z - 0.15).toFixed(2))))}
            title="축소"
            aria-label="축소"
          >
            −
          </button>
          <span className="zoom-label">{Math.round(zoom * 100)}%</span>
          <button
            type="button"
            className="tool-btn icon-only"
            disabled={!eng}
            onClick={() => setZoom((z) => Math.min(2.5, Number((z + 0.15).toFixed(2))))}
            title="확대"
            aria-label="확대"
          >
            +
          </button>

          <div className="toolbar-sep" />

          <button
            type="button"
            className="tool-btn icon-only"
            onClick={() => setModalMode('help')}
            title="도움말 및 글자 고치기 한계"
            aria-label="도움말"
          >
            <IconHelp />
          </button>
        </div>
      </header>

      {showPropertyBar && (
        <div className="property-bar">
          <div className="prop-group">
            <span>색</span>
            <div className="swatch-row">
              {COLOR_SWATCHES.map((hex) => {
                const currentHex = selectedAnnot ? rgbToHex(selectedAnnot.color) : activeHex;
                return (
                  <button
                    key={hex}
                    type="button"
                    className={`swatch-btn${currentHex.toLowerCase() === hex.toLowerCase() ? ' selected' : ''}`}
                    style={{ background: hex }}
                    onClick={() => handleColorPick(hex)}
                    aria-label={`색상 ${hex}`}
                  />
                );
              })}
            </div>
          </div>

          {(tool === 'square' ||
            tool === 'line' ||
            tool === 'arrow' ||
            tool === 'ink' ||
            (selectedAnnot && ['Square', 'Line', 'Arrow', 'Ink'].includes(selectedAnnot.kind))) && (
            <div className="prop-group">
              <span>굵기</span>
              <select
                className="prop-select"
                value={selectedAnnot ? Math.round(selectedAnnot.borderWidth) : activeBorderWidth}
                onChange={(e) => handleBorderWidthChange(Number(e.target.value))}
              >
                {BORDER_WIDTHS.map((w) => (
                  <option key={w} value={w}>
                    {w}px
                  </option>
                ))}
              </select>
            </div>
          )}

          {(tool === 'text' || selectedAnnot?.kind === 'FreeText') && (
            <div className="prop-group">
              <span>크기</span>
              <select
                className="prop-select"
                value={selectedAnnot?.fontSize ? Math.round(selectedAnnot.fontSize) : activeFontSize}
                onChange={(e) => handleFontSizeChange(Number(e.target.value))}
              >
                {FONT_SIZES.map((s) => (
                  <option key={s} value={s}>
                    {s}pt
                  </option>
                ))}
              </select>
            </div>
          )}

          {selectedAnnotIndex !== null && (
            <button
              type="button"
              className="tool-btn danger"
              onClick={handleDeleteSelectedAnnot}
            >
              선택 주석 삭제
            </button>
          )}

          {fileName && (
            <span className="doc-badge">
              {fileName} · {currentPage + 1}/{pageCount}쪽
            </span>
          )}
        </div>
      )}

      {!eng ? (
        <main className="empty-state">
          <div className="empty-card">
            <h1 className="empty-title">PDF 편집</h1>
            <p className="empty-desc">
              PDF를 열어 주석을 달고, 페이지를 정리하고, 원래 글자를 고칠 수 있습니다.
              모든 작업은 맥 안에서 오프라인으로 처리되며 원본 파일은 덮어쓰지 않습니다.
            </p>
            <div className="empty-actions">
              <button type="button" className="tool-btn primary" onClick={handleOpen}>
                <IconOpen />
                <span>PDF 파일 열기 (⌘O)</span>
              </button>
              <button
                type="button"
                className="tool-btn outline"
                onClick={() => setModalMode('help')}
              >
                안내 보기
              </button>
            </div>
            <div className="empty-meta">
              인터넷 연결 없음 · 기본 저장 이름 {'<원본>-편집.pdf'} · Noto Sans KR 내장
            </div>
          </div>
        </main>
      ) : (
        <div className="workspace">
          <ThumbnailSidebar
            thumbnails={thumbnails}
            currentPage={currentPage}
            selectedPages={selectedPages}
            onSelectPage={(idx) => syncPageView(eng, idx)}
            onToggleChecked={(idx) => {
              setSelectedPages((prev) => {
                const next = new Set(prev);
                if (next.has(idx)) next.delete(idx);
                else next.add(idx);
                return next;
              });
            }}
            onReorder={(fromIdx, toIdx) => {
              reorderPage(eng, fromIdx, toIdx);
              setSelectedPages(new Set());
              commitChange('페이지 순서 변경', toIdx, true);
            }}
            onRotate90={(idx) => {
              rotatePageBy90(eng, idx, 90);
              commitChange('페이지 90° 회전', idx, false);
            }}
            onDeletePage={(idx) => {
              try {
                deletePageAt(eng, idx);
                setSelectedPages(new Set());
                commitChange('페이지 빼기', Math.max(0, idx - 1), true);
              } catch (err) {
                showToast(err instanceof Error ? err.message : '페이지 삭제 실패', 'error');
              }
            }}
            onInsertBlankAfter={(idx) => {
              const inserted = insertBlankPageAfter(eng, idx);
              setSelectedPages(new Set());
              commitChange('빈 페이지 넣기', inserted, true);
            }}
            onMergePdfAfter={async (idx) => {
              try {
                const other = await pickAndOpenPdf('합칠 PDF 선택');
                if (!other) return;
                const added = mergePdfAfter(eng, idx, other.bytes);
                setSelectedPages(new Set());
                commitChange(`PDF 합치기 (+${added}쪽)`, idx + 1, true);
                showToast(`${other.name} (${added}쪽)을 합쳤습니다.`);
              } catch (err) {
                showToast(err instanceof Error ? err.message : 'PDF 합치기 실패', 'error');
              }
            }}
            onSplitSelected={async () => {
              try {
                const indices = Array.from(selectedPages).sort((a, b) => a - b);
                const splitBytes = extractSelectedPages(eng, indices);
                const suggested = sourcePath
                  ? defaultEditedFilePath(sourcePath).replace(/-편집\.pdf$/i, '-분리.pdf')
                  : '선택페이지-분리.pdf';
                const saved = await savePdfAsDialog(
                  splitBytes,
                  sourcePath,
                  suggested,
                  '선택한 페이지를 새 파일로 저장',
                );
                if (saved) {
                  showToast(`${indices.length}쪽을 새 파일로 저장했습니다.`);
                }
              } catch (err) {
                showToast(err instanceof Error ? err.message : '페이지 나누기 실패', 'error');
              }
            }}
          />

          <main className="stage-wrap">
            {tool === 'edit-text' && isCurrentScanned && (
              <div className="scan-banner" role="status">
                <span>{SCANNED_PAGE_GUIDE}</span>
                <button
                  type="button"
                  className="tool-btn primary"
                  onClick={() => setTool('text')}
                >
                  글자 도구로 전환
                </button>
              </div>
            )}

            <div className="stage-scroll">
              <PageCanvas
                engine={eng}
                pageIndex={currentPage}
                revision={revision}
                zoom={zoom}
                tool={tool}
                activeColor={activeColor}
                activeBorderWidth={activeBorderWidth}
                activeFontSize={activeFontSize}
                annotations={annotations}
                selectedAnnotIndex={selectedAnnotIndex}
                textLines={textLines}
                onSelectAnnot={setSelectedAnnotIndex}
                onAddFreeText={(rect: RectTuple, text: string) => {
                  eng.addFreeText(currentPage, {
                    rect,
                    text,
                    fontSize: activeFontSize,
                    color: activeColor,
                  });
                  commitChange('글자 추가', currentPage, false);
                }}
                onUpdateFreeText={(annotIndex, text) => {
                  eng.updateAnnotationStyle(currentPage, annotIndex, { text });
                  commitChange('글자 주석 수정', currentPage, false);
                }}
                onAddSquare={(rect) => {
                  eng.addSquare(currentPage, {
                    rect,
                    color: activeColor,
                    borderWidth: activeBorderWidth,
                  });
                  commitChange('사각형 추가', currentPage, false);
                }}
                onAddLine={(start: PointTuple, end: PointTuple, arrow: boolean) => {
                  eng.addLine(currentPage, {
                    start,
                    end,
                    color: activeColor,
                    borderWidth: activeBorderWidth,
                    arrow,
                  });
                  commitChange(arrow ? '화살표 추가' : '선 추가', currentPage, false);
                }}
                onAddInk={(strokes) => {
                  eng.addInk(currentPage, {
                    strokes,
                    color: activeColor,
                    borderWidth: activeBorderWidth,
                  });
                  commitChange('펜 추가', currentPage, false);
                }}
                onAddHighlight={(start, end) => {
                  const quads = eng.computeHighlightQuadsFromDrag(currentPage, start, end);
                  if (quads.length === 0) return;
                  eng.addHighlight(currentPage, {
                    quads,
                    color: activeColor,
                    opacity: 0.45,
                  });
                  commitChange('형광펜 추가', currentPage, false);
                }}
                onMoveAnnot={(annotIndex, dx, dy) => {
                  eng.moveAnnotation(currentPage, annotIndex, dx, dy);
                  commitChange('주석 이동', currentPage, false);
                }}
                onReplaceTextLine={(line, newText) => {
                  try {
                    const result = replaceTextLine(eng, currentPage, line, newText);
                    commitChange('원래 글자 고치기', currentPage, false);
                    if (result.overflowed && result.warning) {
                      showToast(result.warning, 'warn');
                    } else if (result.shrunk) {
                      showToast(
                        `칸에 맞춰 글자 크기를 ${result.originalFontSize.toFixed(0)}pt → ${result.appliedFontSize.toFixed(1)}pt로 줄였습니다.`,
                      );
                    }
                  } catch (err) {
                    showToast(err instanceof Error ? err.message : '글자 고치기에 실패했습니다.', 'error');
                  }
                }}
              />
            </div>
          </main>
        </div>
      )}

      {modalMode && (
        <LimitsModal mode={modalMode} onClose={() => setModalMode(null)} />
      )}

      {toast && (
        <div className={`toast ${toast.tone}`} role="status" aria-live="polite">
          {toast.message}
        </div>
      )}
    </div>
  );
}
