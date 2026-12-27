import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  classifyHtmlDropTransfer,
  clientPointToPageDropPoint,
  inspectAndRenderSinglePagePdf,
  NO_DOCUMENT_IMAGE_DROP_MESSAGE,
  URL_ONLY_DROP_MESSAGE,
} from './core/dropImage';
import { imagesToPdf, pageToPng } from './core/convert';
import { listFields, setField, type FormFieldInfo } from './core/forms';
import { DocumentHistory } from './core/history';
import { SCANNED_PAGE_GUIDE } from './core/limits';
import { applyOcrAsEditableBoxes, applyOcrInvisibleTextLayer, type OcrLine } from './core/ocr';
import {
  deletePageAt,
  extractSelectedPages,
  insertBlankPageAfter,
  mergePdfAfter,
  reorderPage,
  rotatePageBy90,
} from './core/pageOps';
import { pageLinks, readOutline, type OutlineEntry, type PageLink } from './core/outline';
import { pageIndexFromScroll } from './core/pageScroll';
import { insertPastedImage } from './core/pasteImage';
import {
  hexToRgb,
  PdfEditorEngine,
  rgbToHex,
  type AnnotationRecord,
  type MarkupKind,
  type PointTuple,
  type RectTuple,
  type RgbColor,
} from './core/pdfEngine';
import type { RichTextDoc } from './core/richText';
import { defaultEditedFilePath } from './core/saveGuard';
import { redactAreas } from './core/redact';
import { searchDocument, type SearchHit } from './core/search';
import { compress, saveWithPassword } from './core/secure';
import { addPageNumbers, addWatermark } from './core/stamp';
import { addRecentFile, parseRecentFiles } from './core/recentFiles';
import { extractTextLines, replaceTextLine, type TextLineInfo } from './core/textEdit';
import { PasswordRequiredError, unlockPdf } from './core/unlockPdf';
import { clampZoom, fitZoom, parsePageNumber, type FitMode } from './core/viewZoom';
import {
  base64ToUint8,
  convertImageBytesToPngNative,
  isTauriRuntime,
  loadBundledFontSetInBrowser,
  openPdfByPath,
  pickAndOpenPdf,
  pickImageFile,
  pickImageFiles,
  readDroppedFile,
  reportUnsaved,
  runOfflineOcr,
  savePdfAsDialog,
  subscribeCloseRequest,
  subscribeFileOpenEvent,
  subscribeNativeDragState,
  subscribeNativeDropPayload,
  takePendingOpenPdf,
  type BundledFontSet,
  type NativeDragStatePayload,
  type NativeDropPayload,
} from './platform/tauriBridge';
import { getPlatformLabels, isMacPlatform } from './platform/os';
import { AskDialog, type AskRequest } from './components/AskDialog';
import {
  IconArrow,
  IconEditText,
  IconHelp,
  IconHighlight,
  IconImage,
  IconInk,
  IconLine,
  IconOpen,
  IconPrint,
  IconRedo,
  IconSave,
  IconSearch,
  IconSelect,
  IconSquare,
  IconText,
  IconUndo,
} from './components/Icons';
import { LimitsModal } from './components/LimitsModal';
import { MoreMenu } from './components/MoreMenu';
import {
  PageCanvas,
  PagePreview,
  type CropRequest,
  type EditorTool,
  type QuickTextSeed,
  type SearchMarks,
  type TextSelection,
} from './components/PageCanvas';
import { PrintSheets } from './components/PrintSheets';
import { SearchBar } from './components/SearchBar';
import { ToolDialog, type ToolDialogKind } from './components/ToolDialog';
import { ThumbnailSidebar, type ThumbnailEntry } from './components/ThumbnailSidebar';

const COLOR_SWATCHES = ['#111111', '#c62828', '#1d4ed8', '#15803d', '#eab308', '#6b7280'];
const BORDER_WIDTHS = [1, 2, 3, 5];
const FONT_SIZES = [11, 14, 18, 24, 32];
const ZOOM_STEPS = [50, 75, 100, 125, 150, 200, 300];
const RECENT_KEY = 'recent-files';
const MARKUP: Record<MarkupKind, { label: string; hex: string }> = {
  Highlight: { label: '형광펜', hex: '#eab308' },
  Underline: { label: '밑줄', hex: '#c62828' },
  StrikeOut: { label: '취소선', hex: '#c62828' },
};
const MARKUP_KINDS = Object.keys(MARKUP) as MarkupKind[];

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

async function blobToSupportedImageBytes(blob: Blob): Promise<Uint8Array> {
  if (blob.type === 'image/png' || blob.type === 'image/jpeg') {
    return new Uint8Array(await blob.arrayBuffer());
  }
  // Convert webp / tiff / bmp clipboard images to PNG offline via canvas
  const bitmap = await createImageBitmap(blob);
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('이미지 변환 캔버스를 열지 못했습니다.');
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();
  const pngBlob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!pngBlob) throw new Error('클립보드 이미지를 PNG로 변환하지 못했습니다.');
  return new Uint8Array(await pngBlob.arrayBuffer());
}

/** Phone photos store which way is up beside the pixels, and a PDF ignores that. Drawing the photo applies it. */
async function uprightImage(bytes: Uint8Array): Promise<Uint8Array> {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return bytes;
  const bitmap = await createImageBitmap(new Blob([bytes.slice()], { type: 'image/jpeg' }));
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0);
  bitmap.close();
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.92));
  if (!blob) throw new Error('사진을 읽지 못했습니다.');
  return new Uint8Array(await blob.arrayBuffer());
}

function formatSize(bytes: number): string {
  return bytes < 1_000_000 ? `${Math.max(1, Math.round(bytes / 1000))}KB` : `${(bytes / 1_000_000).toFixed(1)}MB`;
}

export function App() {
  const fontSetRef = useRef<BundledFontSet | null>(null);
  const engineRef = useRef<PdfEditorEngine | null>(null);
  const printingRef = useRef(false);
  const searchedRef = useRef<string | null>(null);
  const followHitRef = useRef(false);
  const historyRef = useRef<DocumentHistory | null>(null);
  const stageScrollRef = useRef<HTMLDivElement | null>(null);
  const docSessionRef = useRef(0);
  const ocrAttemptedRef = useRef<Set<string>>(new Set());
  const quickSeedSeqRef = useRef(1);
  const lastPasteAtRef = useRef(0);

  const [sourcePath, setSourcePath] = useState<string | null>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const [pageCount, setPageCount] = useState(0);
  const [currentPage, setCurrentPage] = useState(0);
  const [selectedPages, setSelectedPages] = useState<Set<number>>(new Set());
  const [thumbnails, setThumbnails] = useState<ThumbnailEntry[]>([]);
  const [annotations, setAnnotations] = useState<AnnotationRecord[]>([]);
  const [textLines, setTextLines] = useState<TextLineInfo[]>([]);
  const [isCurrentScanned, setIsCurrentScanned] = useState(false);

  const [ocrBusy, setOcrBusy] = useState(false);
  const [lastOcrLines, setLastOcrLines] = useState<OcrLine[] | null>(null);

  const [tool, setTool] = useState<EditorTool>('select');
  const [activeHex, setActiveHex] = useState('#111111');
  const [activeBorderWidth, setActiveBorderWidth] = useState(2);
  const [activeFontSize, setActiveFontSize] = useState(14);
  const [selectedAnnotIndex, setSelectedAnnotIndex] = useState<number | null>(null);
  const [isInlineEditing, setIsInlineEditing] = useState(false);
  const [quickTextSeed, setQuickTextSeed] = useState<QuickTextSeed | null>(null);
  const [cropRequest, setCropRequest] = useState<CropRequest | null>(null);
  const [isPageDropActive, setIsPageDropActive] = useState(false);
  const [zoom, setZoom] = useState(1.15);
  const [revision, setRevision] = useState(0);

  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);
  const [hasUnsaved, setHasUnsaved] = useState(false);
  const [ask, setAsk] = useState<AskRequest | null>(null);
  const askRef = useRef<AskRequest | null>(null);
  const [printUrls, setPrintUrls] = useState<string[] | null>(null);
  const [pageInput, setPageInput] = useState<string | null>(null);
  const [recentFiles, setRecentFiles] = useState(() => parseRecentFiles(localStorage.getItem(RECENT_KEY)));

  const [hasSeenTextEditNotice, setHasSeenTextEditNotice] = useState(false);
  const [modalMode, setModalMode] = useState<'first-use' | 'help' | null>(null);
  const [links, setLinks] = useState<PageLink[]>([]);
  const [fields, setFields] = useState<FormFieldInfo[]>([]);
  const [outline, setOutline] = useState<OutlineEntry[]>([]);
  const [textSelection, setTextSelection] = useState<TextSelection | null>(null);
  const [markupKind, setMarkupKind] = useState<MarkupKind>('Highlight');
  const [toolDialog, setToolDialog] = useState<ToolDialogKind | null>(null);

  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchHits, setSearchHits] = useState<SearchHit[] | null>(null);
  const [searchIndex, setSearchIndex] = useState(0);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const [toast, setToast] = useState<ToastState | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const showToast = useCallback((message: string, tone: ToastState['tone'] = 'info') => {
    setToast({ message, tone });
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), tone === 'info' ? 3000 : 4800);
  }, []);

  /** Shows one question at a time; a newer question cancels the one on screen. */
  const askUser = useCallback(
    (
      question:
        | Omit<Extract<AskRequest, { kind: 'unsaved' }>, 'resolve'>
        | Omit<Extract<AskRequest, { kind: 'password' }>, 'resolve'>,
    ) =>
      new Promise<string | null>((resolve) => {
        askRef.current?.resolve(null);
        const next: AskRequest = {
          ...question,
          resolve: (answer) => {
            if (askRef.current === next) {
              askRef.current = null;
              setAsk(null);
            }
            resolve(answer);
          },
        };
        askRef.current = next;
        setAsk(next);
      }),
    [],
  );

  const unlockWithPrompt = useCallback(
    async (bytes: Uint8Array, name: string): Promise<Uint8Array | null> => {
      let password: string | undefined;
      for (;;) {
        try {
          return unlockPdf(bytes, password);
        } catch (err) {
          if (!(err instanceof PasswordRequiredError)) throw err;
          const typed = await askUser({ kind: 'password', name, message: err.message });
          if (typed === null) return null;
          password = typed;
        }
      }
    },
    [askUser],
  );

  const updateRecentFiles = useCallback((change: (list: string[]) => string[]) => {
    setRecentFiles((prev) => {
      const next = change(prev);
      localStorage.setItem(RECENT_KEY, JSON.stringify(next));
      return next;
    });
  }, []);

  const ensureFontsLoaded = useCallback(async (): Promise<BundledFontSet> => {
    if (fontSetRef.current) return fontSetRef.current;
    const loaded = await loadBundledFontSetInBrowser();
    fontSetRef.current = loaded;
    return loaded;
  }, []);

  const getVisiblePageCenter = useCallback(
    (eng: PdfEditorEngine, pageIdx: number): PointTuple => {
      const meta = eng.getPageMeta(pageIdx);
      const scroller = stageScrollRef.current;
      const surface = document.querySelector<HTMLElement>('[data-page-surface="true"]');
      if (!scroller || !surface) return [meta.width / 2, meta.height / 2];
      const viewRect = scroller.getBoundingClientRect();
      const pageRect = surface.getBoundingClientRect();
      const centerX = (viewRect.left + scroller.clientWidth / 2 - pageRect.left) / zoom;
      const centerY = (viewRect.top + scroller.clientHeight / 2 - pageRect.top) / zoom;
      return [
        Math.max(40, Math.min(meta.width - 40, Number.isFinite(centerX) ? centerX : meta.width / 2)),
        Math.max(40, Math.min(meta.height - 40, Number.isFinite(centerY) ? centerY : meta.height / 2)),
      ];
    },
    [zoom],
  );

  const syncPageView = useCallback((eng: PdfEditorEngine, pageIdx: number) => {
    const count = eng.getPageCount();
    const safeIdx = Math.max(0, Math.min(count - 1, pageIdx));
    setPageCount(count);
    setCurrentPage(safeIdx);
    setAnnotations(eng.listAnnotations(safeIdx));
    const lines = extractTextLines(eng, safeIdx);
    setTextLines(lines);
    setIsCurrentScanned(lines.length === 0);
    setLinks(pageLinks(eng.doc, safeIdx));
    setFields(listFields(eng.doc, safeIdx));
    setTextSelection(null);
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
        width: meta.width,
        height: meta.height,
      });
    }
    setThumbnails(list);
    setOutline(readOutline(eng.doc));
  }, []);

  const syncHistoryFlags = useCallback(() => {
    const hist = historyRef.current;
    setCanUndo(Boolean(hist?.canUndo()));
    setCanRedo(Boolean(hist?.canRedo()));
    setHasUnsaved(Boolean(hist?.isUnsaved()));
  }, []);

  const commitChange = useCallback(
    (
      label: string,
      targetPage = currentPage,
      refreshThumbs = false,
      selectIndex: number | null = null,
      automatic = false,
    ) => {
      const eng = engineRef.current;
      const hist = historyRef.current;
      if (!eng || !hist) return;
      const snapshot = eng.exportBytes();
      hist.push(snapshot, label, automatic);
      if (refreshThumbs) {
        rebuildThumbnails(eng);
      } else {
        const png = eng.renderPagePng(targetPage, 0.24);
        const meta = eng.getPageMeta(targetPage);
        setThumbnails((prev) =>
          prev.map((t) =>
            t.index === targetPage
              ? {
                  index: targetPage,
                  dataUrl: uint8ToPngDataUrl(png),
                  rotation: meta.rotation,
                  width: meta.width,
                  height: meta.height,
                }
              : t,
          ),
        );
      }
      syncPageView(eng, targetPage);
      if (selectIndex !== null) {
        setSelectedAnnotIndex(selectIndex);
      }
      syncHistoryFlags();
    },
    [currentPage, rebuildThumbnails, syncHistoryFlags, syncPageView],
  );

  const platformLabels = useMemo(() => getPlatformLabels(), []);

  const runPageOcr = useCallback(
    async (pageIdx: number, isAutomatic: boolean) => {
      const eng = engineRef.current;
      if (!eng || ocrBusy) return;

      const sessionKey = `${docSessionRef.current}:${pageIdx}`;
      ocrAttemptedRef.current.add(sessionKey);
      setOcrBusy(true);
      try {
        const png = eng.renderPagePng(pageIdx, 2.0);
        const pageRef = eng.doc.findPage(pageIdx).asIndirect();
        const ocrLines = await runOfflineOcr(png);
        // The page may have been undone, moved or closed while it was being read.
        if (
          engineRef.current !== eng ||
          pageIdx >= eng.getPageCount() ||
          eng.doc.findPage(pageIdx).asIndirect() !== pageRef
        ) {
          ocrAttemptedRef.current.delete(sessionKey);
          return;
        }
        if (ocrLines.length === 0) {
          if (!isAutomatic) {
            showToast('인식된 글자가 없습니다. 이미지 해상도를 확인해 주세요.', 'warn');
          }
          return;
        }
        const inserted = applyOcrInvisibleTextLayer(eng, pageIdx, ocrLines);
        if (inserted > 0) {
          const stillHere = currentPageRef.current === pageIdx;
          if (stillHere) setLastOcrLines(ocrLines);
          commitChange(`자동 OCR (${inserted}줄)`, currentPageRef.current, !stillHere, null, isAutomatic);
          showToast(`오프라인 OCR 완료: ${inserted}줄 인식 (검색·선택·글자 고치기 가능)`);
        }
      } catch (err) {
        if (!isAutomatic) {
          showToast(err instanceof Error ? err.message : '오프라인 OCR에 실패했습니다.', 'error');
        }
      } finally {
        setOcrBusy(false);
      }
    },
    [commitChange, ocrBusy, showToast],
  );

  // Automatic offline OCR when viewing a scanned (image-only) page
  useEffect(() => {
    if (!engineRef.current || !isCurrentScanned || ocrBusy) return;
    if (!isTauriRuntime()) return;
    const sessionKey = `${docSessionRef.current}:${currentPage}`;
    if (ocrAttemptedRef.current.has(sessionKey)) return;
    void runPageOcr(currentPage, true);
  }, [currentPage, isCurrentScanned, ocrBusy, runPageOcr]);

  const pageFromStageScroll = (scroller: HTMLDivElement): number => {
    const base = scroller.getBoundingClientRect().top - scroller.scrollTop;
    const tops = Array.from(
      scroller.querySelectorAll<HTMLElement>('[data-page-index]'),
      (el) => el.getBoundingClientRect().top - base,
    );
    return pageIndexFromScroll(tops, scroller.scrollTop, scroller.clientHeight, scroller.scrollHeight);
  };

  // Continuous scroll: the page under the viewport center becomes the current (editable) page
  const handleStageScroll = (e: React.UIEvent<HTMLDivElement>) => {
    const eng = engineRef.current;
    // Keep an open text box on its page; switching would unmount it mid-typing
    if (!eng || isInlineEditing) return;
    const idx = pageFromStageScroll(e.currentTarget);
    if (idx !== currentPage) {
      setLastOcrLines(null);
      syncPageView(eng, idx);
    }
  };

  // Page changed by thumbnail click / page ops / undo, or zoom changed: bring the current page into view
  useEffect(() => {
    const scroller = stageScrollRef.current;
    if (!scroller || pageFromStageScroll(scroller) === currentPage) return;
    scroller.querySelector(`[data-page-index="${currentPage}"]`)?.scrollIntoView({ block: 'start' });
  }, [currentPage, zoom]);

  /** `other` saves a changed copy, such as one with a password, in place of the document as it is. */
  const saveDocument = useCallback(async (other?: { bytes: Uint8Array; suffix: string; title: string; done: string }): Promise<boolean> => {
    // Leaving the open text box puts its text into the document before it is written.
    (document.activeElement as HTMLElement | null)?.blur();
    const eng = engineRef.current;
    const hist = historyRef.current;
    if (!eng || !hist) return false;
    const entry = hist.currentEntry();
    try {
      const suggested =
        other && defaultEditedFilePath(sourcePath ?? fileName ?? '문서.pdf').replace(/-편집\.pdf$/i, `${other.suffix}.pdf`);
      const savedPath = await savePdfAsDialog(
        other?.bytes ?? eng.exportBytes(),
        sourcePath,
        suggested,
        other?.title ?? '다른 이름으로 저장',
        fileName,
      );
      if (!savedPath) return false;
      hist.markSaved(entry);
      syncHistoryFlags();
      showToast(other?.done ?? `저장 완료: ${savedPath.replace(/\\/g, '/').split('/').pop()}`);
      return true;
    } catch (err) {
      showToast(err instanceof Error ? err.message : '저장에 실패했습니다.', 'error');
      return false;
    }
  }, [fileName, showToast, sourcePath, syncHistoryFlags]);

  /** True when the current document may be replaced or closed. */
  const settleUnsaved = useCallback(async (): Promise<boolean> => {
    (document.activeElement as HTMLElement | null)?.blur();
    if (!historyRef.current?.isUnsaved()) return true;
    const answer = await askUser({ kind: 'unsaved', name: fileName ?? '문서' });
    return answer === 'save' ? saveDocument() : answer === 'discard';
  }, [askUser, fileName, saveDocument]);

  const closeSearch = useCallback(() => {
    setSearchOpen(false);
    searchedRef.current = null;
    setSearchHits(null);
  }, []);

  const loadDocumentBytes = useCallback(
    async (lockedBytes: Uint8Array, path: string | null, name: string, isNew = false) => {
      try {
        const bytes = await unlockWithPrompt(lockedBytes, name);
        if (!bytes) return;
        const fonts = await ensureFontsLoaded();
        const nextEng = PdfEditorEngine.open(bytes, fonts.regular, fonts.extra);
        if (!(await settleUnsaved())) {
          nextEng.destroy();
          return;
        }
        engineRef.current?.destroy();
        engineRef.current = nextEng;
        historyRef.current = new DocumentHistory(bytes, '원본 열기');
        if (isNew) historyRef.current.markUnsaved();
        closeSearch();
        docSessionRef.current += 1;
        ocrAttemptedRef.current.clear();
        setLastOcrLines(null);
        setSourcePath(path && path.trim() ? path : null);
        setFileName(name);
        setPrintUrls(null);
        if (path && isTauriRuntime()) updateRecentFiles((list) => addRecentFile(list, path));
        setSelectedPages(new Set());
        stageScrollRef.current?.scrollTo(0, 0);
        rebuildThumbnails(nextEng);
        syncPageView(nextEng, 0);
        syncHistoryFlags();
        showToast(
          bytes === lockedBytes
            ? `열림: ${name} (${nextEng.getPageCount()}쪽)`
            : `열림: ${name}. 저장하는 새 파일에는 암호가 없습니다.`,
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'PDF를 열지 못했습니다.';
        showToast(msg, 'error');
      }
    },
    [
      closeSearch,
      ensureFontsLoaded,
      rebuildThumbnails,
      settleUnsaved,
      showToast,
      syncHistoryFlags,
      syncPageView,
      unlockWithPrompt,
      updateRecentFiles,
    ],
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

  const handleSaveAs = useCallback(() => void saveDocument(), [saveDocument]);

  const handleOpenRecent = async (path: string) => {
    try {
      const opened = await openPdfByPath(path);
      await loadDocumentBytes(opened.bytes, opened.path, opened.name);
    } catch {
      updateRecentFiles((list) => list.filter((p) => p !== path));
      showToast('파일이 옮겨졌거나 지워져 목록에서 뺐습니다.', 'warn');
    }
  };

  // shortcut: pages print as 200 dpi pictures held in memory, print from the PDF itself if long documents need it
  const handlePrint = useCallback(async () => {
    (document.activeElement as HTMLElement | null)?.blur();
    const eng = engineRef.current;
    if (!eng || printingRef.current) return;
    printingRef.current = true;
    const urls: string[] = [];
    let shown = false;
    try {
      for (let i = 0; i < eng.getPageCount(); i += 1) {
        showToast(`인쇄 준비 중 (${i + 1}/${eng.getPageCount()}쪽)`);
        await new Promise((resolve) => window.setTimeout(resolve));
        if (engineRef.current !== eng) return;
        urls.push(URL.createObjectURL(new Blob([eng.renderPrintJpeg(i).slice()], { type: 'image/jpeg' })));
      }
      setPrintUrls(urls);
      shown = true;
    } catch (err) {
      showToast(err instanceof Error ? err.message : '인쇄를 준비하지 못했습니다.', 'error');
    } finally {
      printingRef.current = false;
      if (!shown) urls.forEach((url) => URL.revokeObjectURL(url));
    }
  }, [showToast]);

  const handleFit = useCallback(
    (mode: FitMode) => {
      const eng = engineRef.current;
      const scroller = stageScrollRef.current;
      if (!eng || !scroller) return;
      const style = getComputedStyle(scroller);
      const padX = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
      const meta = eng.getPageMeta(currentPage);
      // 2px is the page border; a whole page keeps the top padding on both sides.
      setZoom(
        fitZoom(
          mode,
          scroller.clientWidth - padX - 2,
          scroller.clientHeight - 2 * parseFloat(style.paddingTop) - 2,
          meta.width,
          meta.height,
        ),
      );
    },
    [currentPage],
  );

  const goToPage = useCallback(
    (index: number) => {
      const eng = engineRef.current;
      if (!eng || index === currentPage || index < 0 || index >= eng.getPageCount()) return;
      setLastOcrLines(null);
      syncPageView(eng, index);
    },
    [currentPage, syncPageView],
  );

  const currentPageRef = useRef(currentPage);
  currentPageRef.current = currentPage;
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const goToPageRef = useRef(goToPage);
  goToPageRef.current = goToPage;

  useEffect(() => reportUnsaved(hasUnsaved || isInlineEditing), [hasUnsaved, isInlineEditing]);

  useEffect(() => {
    const subscription = subscribeCloseRequest(settleUnsaved);
    return () => void subscription.then((unlisten) => unlisten());
  }, [settleUnsaved]);

  /** Swaps the open document for these bytes, staying near the same page. */
  const showBytes = useCallback(
    async (bytes: Uint8Array) => {
      const fonts = await ensureFontsLoaded();
      const next = PdfEditorEngine.open(bytes, fonts.regular, fonts.extra);
      engineRef.current?.destroy();
      engineRef.current = next;
      rebuildThumbnails(next);
      syncPageView(next, Math.min(currentPage, next.getPageCount() - 1));
      syncHistoryFlags();
    },
    [currentPage, ensureFontsLoaded, rebuildThumbnails, syncHistoryFlags, syncPageView],
  );

  const handleUndo = useCallback(async () => {
    const prevBytes = historyRef.current?.undo();
    if (!prevBytes) return;
    try {
      await showBytes(prevBytes);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '실행 취소에 실패했습니다.', 'error');
    }
  }, [showBytes, showToast]);

  const handleRedo = useCallback(async () => {
    const nextBytes = historyRef.current?.redo();
    if (!nextBytes) return;
    try {
      await showBytes(nextBytes);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '다시 실행에 실패했습니다.', 'error');
    }
  }, [showBytes, showToast]);

  /** Runs a tool that turns the whole file into a new one, as one undoable step. */
  const rewriteDocument = async (label: string, done: string, rewrite: (bytes: Uint8Array) => Uint8Array) => {
    const eng = engineRef.current;
    if (!eng) return;
    try {
      const next = rewrite(eng.exportBytes());
      historyRef.current?.push(next, label);
      await showBytes(next);
      showToast(`${done} ${platformLabels.undoShortcut}로 되돌릴 수 있습니다.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : `${label}에 실패했습니다.`, 'error');
    }
  };

  const copyText = useCallback(
    async (text: string, done: string) => {
      try {
        await navigator.clipboard.writeText(text);
        showToast(done);
      } catch {
        showToast('복사하지 못했습니다.', 'error');
      }
    },
    [showToast],
  );

  const markSelection = (kind: MarkupKind) => {
    const eng = engineRef.current;
    if (!eng || !textSelection) return;
    eng.addHighlight(currentPage, { quads: textSelection.quads, color: hexToRgb(MARKUP[kind].hex), kind });
    commitChange(`${MARKUP[kind].label} 추가`, currentPage, false);
  };

  const handleMakeFromImages = async () => {
    try {
      const picked = await pickImageFiles();
      if (picked.length === 0) return;
      const upright = await Promise.all(picked.map(uprightImage));
      await loadDocumentBytes(imagesToPdf(upright), null, '그림.pdf', true);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '그림으로 PDF를 만들지 못했습니다.', 'error');
    }
  };

  const handleSavePageImage = async () => {
    const eng = engineRef.current;
    if (!eng) return;
    try {
      const saved = await savePdfAsDialog(
        pageToPng(eng.doc, currentPage, 200),
        sourcePath,
        defaultEditedFilePath(sourcePath ?? fileName ?? '문서.pdf').replace(/-편집\.pdf$/i, `-${currentPage + 1}쪽.png`),
        '이 쪽을 그림으로 저장',
        fileName,
        { name: 'PNG 그림', extension: 'png', mime: 'image/png' },
      );
      if (saved) showToast(`${currentPage + 1}쪽을 그림으로 저장했습니다.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '그림으로 저장하지 못했습니다.', 'error');
    }
  };

  const handleSaveSmaller = async () => {
    const eng = engineRef.current;
    if (!eng) return;
    showToast('용량을 줄이는 중입니다.');
    await new Promise((resolve) => window.setTimeout(resolve, 30));
    try {
      const before = eng.exportBytes();
      const after = compress(before);
      if (after.length >= before.length * 0.98) {
        showToast('이미 충분히 작아 더 줄일 것이 없습니다.');
        return;
      }
      await saveDocument({
        bytes: after,
        suffix: '-작게',
        title: '용량 줄여 저장',
        done: `${formatSize(before.length)}에서 ${formatSize(after.length)}로 줄여 저장했습니다.`,
      });
    } catch (err) {
      showToast(err instanceof Error ? err.message : '용량을 줄이지 못했습니다.', 'error');
    }
  };

  const handleProtect = async (password: string) => {
    const eng = engineRef.current;
    if (!eng) return;
    try {
      await saveDocument({
        bytes: saveWithPassword(eng.exportBytes(), password),
        suffix: '-암호',
        title: '암호 걸어 저장',
        done: '암호를 건 새 파일을 저장했습니다.',
      });
    } catch (err) {
      showToast(err instanceof Error ? err.message : '암호를 걸지 못했습니다.', 'error');
    }
  };

  const handleSignature = async (dataUrl: string) => {
    const eng = engineRef.current;
    if (!eng) return;
    try {
      const bytes = base64ToUint8(dataUrl.slice(dataUrl.indexOf(',') + 1));
      const size = await createImageBitmap(new Blob([bytes.slice()], { type: 'image/png' }));
      const scale = Math.min(150 / size.width, 80 / size.height);
      const [w, h] = [size.width * scale, size.height * scale];
      const [cx, cy] = getVisiblePageCenter(eng, currentPage);
      const created = eng.addImageStamp(currentPage, {
        rect: [cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2],
        imageBytes: bytes,
      });
      commitChange('서명 넣기', currentPage, false, created.index);
      setTool('select');
    } catch (err) {
      showToast(err instanceof Error ? err.message : '서명을 넣지 못했습니다.', 'error');
    }
  };

  // Search waits for a short pause in typing. Thumbnails change with every edit, so results follow the document.
  useEffect(() => {
    const eng = engineRef.current;
    if (!searchOpen || !eng) return;
    setSearchHits(null);
    let stale = false;
    const timer = window.setTimeout(async () => {
      const hits: SearchHit[] = [];
      for (let from = 0; from < eng.getPageCount(); from += 10) {
        hits.push(...searchDocument(eng.doc, searchQuery, from, from + 10));
        await new Promise((resolve) => window.setTimeout(resolve)); // lets typing through in long documents
        if (stale || engineRef.current !== eng) return;
      }
      // Only a new search or a step moves the view. An edit must not pull the user to a result.
      followHitRef.current = searchedRef.current !== searchQuery;
      searchedRef.current = searchQuery;
      setSearchHits(hits);
      setSearchIndex(Math.max(0, hits.findIndex((hit) => hit.pageIndex >= currentPageRef.current)));
    }, 200);
    return () => {
      stale = true;
      window.clearTimeout(timer);
    };
  }, [searchOpen, searchQuery, thumbnails]);

  const currentHit = searchHits?.[searchIndex] ?? null;

  useEffect(() => {
    if (currentHit && followHitRef.current) goToPageRef.current(currentHit.pageIndex);
  }, [currentHit]);

  // After the page is in view, bring the result itself to the middle.
  useEffect(() => {
    const scroller = stageScrollRef.current;
    const page = currentHit && scroller?.querySelector(`[data-page-index="${currentHit.pageIndex}"]`);
    if (!scroller || !page || !followHitRef.current) return;
    const y = page.getBoundingClientRect().top + currentHit.quads[0][1] * zoomRef.current;
    scroller.scrollBy(0, y - scroller.getBoundingClientRect().top - scroller.clientHeight / 2);
  }, [currentHit]);

  const stepSearch = useCallback(
    (delta: 1 | -1) => {
      const count = searchHits?.length ?? 0;
      followHitRef.current = true;
      if (count > 0) setSearchIndex((i) => (i + delta + count) % count);
    },
    [searchHits],
  );

  const searchMarksOf = (pageIndex: number): SearchMarks => ({
    all: (searchHits ?? []).filter((hit) => hit.pageIndex === pageIndex).flatMap((hit) => hit.quads),
    current: currentHit?.pageIndex === pageIndex ? currentHit.quads : [],
  });

  // The Edit menu's copy command reaches the page as these events, not as a key.
  useEffect(() => {
    if (!textSelection) return;
    const allow = (e: Event) => e.preventDefault();
    const onCopy = (e: ClipboardEvent) => {
      if ((e.target as HTMLElement | null)?.closest?.('input, textarea, [contenteditable]')) return;
      e.preventDefault();
      e.clipboardData?.setData('text/plain', textSelection.text);
      showToast('고른 글자를 복사했습니다.');
    };
    document.addEventListener('beforecopy', allow);
    document.addEventListener('copy', onCopy);
    return () => {
      document.removeEventListener('beforecopy', allow);
      document.removeEventListener('copy', onCopy);
    };
  }, [showToast, textSelection]);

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

  const handlePasteImageBytes = useCallback(
    (imageBytes: Uint8Array) => {
      const eng = engineRef.current;
      if (!eng) return;
      try {
        const center = getVisiblePageCenter(eng, currentPage);
        const created = insertPastedImage(eng, currentPage, imageBytes, center);
        commitChange('클립보드 그림 붙여넣기', currentPage, false, created.index);
        setTool('select');
        showToast('클립보드 그림을 붙여넣었습니다. 끌어서 옮길 수 있어요.');
      } catch (err) {
        showToast(err instanceof Error ? err.message : '그림 붙여넣기에 실패했습니다.', 'error');
      }
    },
    [commitChange, currentPage, getVisiblePageCenter, showToast],
  );

  const resolvePageDropHit = useCallback(
    (clientX: number, clientY: number) => {
      const eng = engineRef.current;
      if (!eng) return null;
      const meta = eng.getPageMeta(currentPage);
      const el = document.querySelector<HTMLElement>('[data-page-surface="true"]');
      const rect = el ? el.getBoundingClientRect() : null;
      return clientPointToPageDropPoint(clientX, clientY, rect, zoom, meta.width, meta.height);
    },
    [currentPage, zoom],
  );

  const insertImageAtDropPoint = useCallback(
    (imageBytes: Uint8Array, clientX: number, clientY: number, label = '그림 끌어다 놓기') => {
      const eng = engineRef.current;
      if (!eng) {
        showToast(NO_DOCUMENT_IMAGE_DROP_MESSAGE, 'warn');
        return;
      }
      const hit = resolvePageDropHit(clientX, clientY);
      const targetPoint = hit?.inside ? hit.point : getVisiblePageCenter(eng, currentPage);
      const created = insertPastedImage(eng, currentPage, imageBytes, targetPoint);
      commitChange(label, currentPage, false, created.index);
      setTool('select');
      showToast('그림을 놓은 위치에 넣었습니다. 끌어서 옮길 수 있어요.');
    },
    [commitChange, currentPage, getVisiblePageCenter, resolvePageDropHit, showToast],
  );

  const handleDroppedPdfBytes = useCallback(
    async (lockedBytes: Uint8Array, pdfName: string, pdfPath: string | null, clientX: number, clientY: number) => {
      if (!engineRef.current) {
        await loadDocumentBytes(lockedBytes, pdfPath, pdfName);
        return;
      }
      const pdfBytes = await unlockWithPrompt(lockedBytes, pdfName);
      const eng = engineRef.current;
      if (!pdfBytes || !eng) return;
      const inspected = inspectAndRenderSinglePagePdf(pdfBytes, 2.0);
      if (inspected.pageCount === 1 && inspected.firstPagePng) {
        insertImageAtDropPoint(inspected.firstPagePng, clientX, clientY, '1쪽 PDF 그림 삽입');
        showToast(`${pdfName} (1쪽)을 놓은 위치에 그림으로 넣었습니다.`);
      } else {
        const added = mergePdfAfter(eng, currentPage, pdfBytes);
        setSelectedPages(new Set());
        commitChange(`PDF 합치기 (+${added}쪽)`, currentPage + 1, true);
        showToast(`${pdfName} (${added}쪽)을 현재 페이지 뒤에 합쳤습니다.`);
      }
    },
    [commitChange, currentPage, insertImageAtDropPoint, loadDocumentBytes, showToast, unlockWithPrompt],
  );

  const handleNativeDragState = useCallback(
    (payload: NativeDragStatePayload) => {
      if (payload.phase !== 'over' || !engineRef.current) {
        setIsPageDropActive(false);
        return;
      }
      const hit = resolvePageDropHit(payload.x, payload.y);
      setIsPageDropActive(Boolean(hit?.inside));
    },
    [resolvePageDropHit],
  );

  const handleNativeDrop = useCallback(
    async (payload: NativeDropPayload) => {
      setIsPageDropActive(false);
      if (payload.kind === 'url-only') {
        showToast(payload.message || URL_ONLY_DROP_MESSAGE, 'warn');
        return;
      }
      if (payload.kind === 'error') {
        showToast(payload.message || '끌어다 놓은 파일을 처리하지 못했습니다.', 'error');
        return;
      }
      if (payload.kind === 'image-bytes' && payload.bytesBase64) {
        try {
          const bytes = base64ToUint8(payload.bytesBase64);
          insertImageAtDropPoint(bytes, payload.x, payload.y);
        } catch (err) {
          showToast(err instanceof Error ? err.message : '그림 삽입에 실패했습니다.', 'error');
        }
        return;
      }
      if (payload.kind === 'files' && payload.paths.length > 0) {
        const filePath = payload.paths[0];
        try {
          const dropped = await readDroppedFile(filePath);
          if (dropped.kind === 'pdf') {
            await handleDroppedPdfBytes(dropped.bytes, dropped.fileName, filePath, payload.x, payload.y);
          } else {
            insertImageAtDropPoint(dropped.bytes, payload.x, payload.y);
          }
        } catch (err) {
          showToast(err instanceof Error ? err.message : '끌어다 놓은 파일을 읽지 못했습니다.', 'error');
        }
      }
    },
    [handleDroppedPdfBytes, insertImageAtDropPoint, showToast],
  );

  const handleHtmlDragOver = useCallback((e: React.DragEvent<HTMLElement>) => {
    const dt = e.dataTransfer;
    if (!dt) return;
    const types = Array.from(dt.types);
    const hasExternalPayload =
      types.includes('Files') ||
      types.includes('text/uri-list') ||
      types.includes('text/html');
    if (!hasExternalPayload) return;
    e.preventDefault();
    dt.dropEffect = 'copy';
    setIsPageDropActive(true);
  }, []);

  const handleHtmlDragLeave = useCallback((e: React.DragEvent<HTMLElement>) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
      setIsPageDropActive(false);
    }
  }, []);

  const handleHtmlDrop = useCallback(
    async (e: React.DragEvent<HTMLElement>) => {
      setIsPageDropActive(false);
      const dt = e.dataTransfer;
      if (!dt) return;
      const files = Array.from(dt.files);
      const types = Array.from(dt.types);
      const classification = classifyHtmlDropTransfer(files, types, (t) => dt.getData(t));
      if (classification.kind === 'ignore') return;

      e.preventDefault();
      if (classification.kind === 'url-only') {
        showToast(classification.message, 'warn');
        return;
      }
      if (classification.kind === 'error') {
        showToast(classification.message, 'error');
        return;
      }

      try {
        const file = classification.file;
        const rawBytes = new Uint8Array(await file.arrayBuffer());
        if (classification.category === 'pdf') {
          // HTML5 drop provides only file.name without directory path: pass null sourcePath
          // so overwrite guard blocks saving under the same basename in any folder.
          await handleDroppedPdfBytes(rawBytes, file.name, null, e.clientX, e.clientY);
          return;
        }
        let imageBytes: Uint8Array = rawBytes;
        if (classification.category === 'convert-image') {
          if (isTauriRuntime() && isMacPlatform()) {
            imageBytes = await convertImageBytesToPngNative(rawBytes, classification.extension);
          } else {
            try {
              imageBytes = await blobToSupportedImageBytes(file);
            } catch {
              throw new Error(
                'HEIC 등 이 이미지 형식은 Windows에서 바로 넣을 수 없습니다. PNG 또는 JPG로 변환한 뒤 넣어 주세요.',
              );
            }
          }
        }
        insertImageAtDropPoint(imageBytes, e.clientX, e.clientY);
      } catch (err) {
        showToast(err instanceof Error ? err.message : '끌어다 놓은 그림을 넣지 못했습니다.', 'error');
      }
    },
    [handleDroppedPdfBytes, insertImageAtDropPoint, showToast],
  );

  // Subscribe to macOS native drag/drop events (Finder, Screenshot NSFilePromise, Browser pasteboard/URL)
  useEffect(() => {
    let unlistenDrag: (() => void) | undefined;
    let unlistenDrop: (() => void) | undefined;
    subscribeNativeDragState(handleNativeDragState).then((fn) => {
      unlistenDrag = fn;
    });
    subscribeNativeDropPayload((p) => {
      void handleNativeDrop(p);
    }).then((fn) => {
      unlistenDrop = fn;
    });
    return () => {
      unlistenDrag?.();
      unlistenDrop?.();
    };
  }, [handleNativeDragState, handleNativeDrop]);

  // Listen for OS file-open events (macOS Finder "Open with" & Windows args_os pending launch path)
  useEffect(() => {
    let cleanup: (() => void) | undefined;
    let cancelled = false;
    const openPath = async (filePath: string) => {
      try {
        const opened = await openPdfByPath(filePath);
        if (!cancelled) {
          await loadDocumentBytes(opened.bytes, opened.path, opened.name);
        }
      } catch (err) {
        if (!cancelled) {
          showToast(err instanceof Error ? err.message : '파일 열기 실패', 'error');
        }
      }
    };
    subscribeFileOpenEvent(openPath)
      .then((fn) => {
        if (cancelled) {
          fn();
          return;
        }
        cleanup = fn;
        return takePendingOpenPdf().then((pendingPath) => {
          if (pendingPath && !cancelled) {
            return openPath(pendingPath);
          }
        });
      })
      .catch((err) => {
        if (!cancelled) {
          showToast(err instanceof Error ? err.message : '파일 열기 리스너 초기화 실패', 'warn');
        }
      });
    return () => {
      cancelled = true;
      cleanup?.();
    };
  }, [loadDocumentBytes, showToast]);

  // Global clipboard paste handler (Cmd+V image -> Stamp; inside text box -> normal text paste)
  useEffect(() => {
    const onPaste = async (e: ClipboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isEditingText =
        isInlineEditing ||
        Boolean(
          target &&
            (target.tagName === 'INPUT' ||
              target.tagName === 'TEXTAREA' ||
              target.isContentEditable),
        );
      if (isEditingText || !engineRef.current || document.querySelector('dialog[open]')) return;

      const items = e.clipboardData?.items;
      if (!items) return;
      for (const item of Array.from(items)) {
        if (item.type.startsWith('image/')) {
          const blob = item.getAsFile();
          if (!blob) continue;
          e.preventDefault();
          lastPasteAtRef.current = Date.now();
          try {
            const bytes = await blobToSupportedImageBytes(blob);
            handlePasteImageBytes(bytes);
          } catch (err) {
            showToast(err instanceof Error ? err.message : '이미지 변환 실패', 'error');
          }
          return;
        }
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [handlePasteImageBytes, isInlineEditing, showToast]);

  // Global keyboard shortcuts + type-anywhere quick text box
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (askRef.current || toolDialog) return;
      const target = e.target as HTMLElement | null;
      const isTyping =
        isInlineEditing ||
        Boolean(
          target &&
            (target.tagName === 'INPUT' ||
              target.tagName === 'TEXTAREA' ||
              target.tagName === 'SELECT' ||
              target.isContentEditable),
        );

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
        e.preventDefault();
        handleSaveAs();
        return;
      }
      if (meta && !e.shiftKey && e.key.toLowerCase() === 'p') {
        e.preventDefault();
        void handlePrint();
        return;
      }
      if (meta && !e.shiftKey && e.key.toLowerCase() === 'f' && engineRef.current) {
        e.preventDefault();
        setSearchOpen(true);
        searchInputRef.current?.select();
        return;
      }
      if (meta && e.key.toLowerCase() === 'g' && searchOpen) {
        e.preventDefault();
        stepSearch(e.shiftKey ? -1 : 1);
        return;
      }
      if (meta && ['=', '+', '-', '0'].includes(e.key)) {
        e.preventDefault();
        if (isInlineEditing) return; // a new size would rebuild the box and drop what is being typed
        if (e.key === '0') handleFit('width');
        else setZoom((z) => clampZoom(z * (e.key === '-' ? 1 / 1.15 : 1.15)));
        return;
      }
      if (isTyping || modalMode !== null) return;

      if (e.key === 'PageDown' || e.key === 'PageUp') {
        e.preventDefault();
        goToPage(currentPage + (e.key === 'PageDown' ? 1 : -1));
        return;
      }

      if (meta && e.shiftKey && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        handleRedo();
        return;
      }
      if (meta && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        handleUndo();
        return;
      }
      if (meta && e.key.toLowerCase() === 'v') {
        // Fallback if WebKit does not dispatch native paste event on non-editable body
        window.setTimeout(async () => {
          if (Date.now() - lastPasteAtRef.current < 150) return;
          if (!navigator.clipboard?.read) return;
          try {
            const clipItems = await navigator.clipboard.read();
            for (const clipItem of clipItems) {
              const imgType = clipItem.types.find((t) => t.startsWith('image/'));
              if (!imgType) continue;
              const blob = await clipItem.getType(imgType);
              const bytes = await blobToSupportedImageBytes(blob);
              handlePasteImageBytes(bytes);
              return;
            }
          } catch {
            // Clipboard permission or non-image clipboard — ignore quietly
          }
        }, 30);
        return;
      }
      if ((e.key === 'Delete' || e.key === 'Backspace') && selectedAnnotIndex !== null) {
        e.preventDefault();
        handleDeleteSelectedAnnot();
        return;
      }
      if (meta && e.key.toLowerCase() === 'c' && textSelection) {
        void copyText(textSelection.text, '고른 글자를 복사했습니다.');
        return;
      }
      if (e.key === 'Escape') {
        setSelectedAnnotIndex(null);
        setTextSelection(null);
        closeSearch();
        setModalMode(null);
        return;
      }

      // Type-anywhere quick text box: when nothing is selected and user presses a character or Korean IME key
      const eng = engineRef.current;
      if (
        eng &&
        selectedAnnotIndex === null &&
        !meta &&
        !e.altKey &&
        tool !== 'edit-text' &&
        ((e.key.length === 1 && e.key !== ' ') || e.key === 'Process')
      ) {
        if (e.key !== 'Process') {
          e.preventDefault();
        }
        const center = getVisiblePageCenter(eng, currentPage);
        setQuickTextSeed({
          id: quickSeedSeqRef.current++,
          initialChar: e.key === 'Process' ? '' : e.key,
          center,
        });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    closeSearch,
    copyText,
    currentPage,
    getVisiblePageCenter,
    goToPage,
    handleDeleteSelectedAnnot,
    handleFit,
    handleOpen,
    handlePrint,
    handleRedo,
    handleSaveAs,
    handleUndo,
    isInlineEditing,
    modalMode,
    searchOpen,
    selectedAnnotIndex,
    stepSearch,
    textSelection,
    tool,
    toolDialog,
  ]);

  const handleSelectTool = async (next: EditorTool) => {
    if (next === 'image') {
      const eng = engineRef.current;
      if (!eng) return;
      try {
        const picked = await pickImageFile();
        if (!picked) return;
        const center = getVisiblePageCenter(eng, currentPage);
        const created = insertPastedImage(eng, currentPage, picked.bytes, center);
        commitChange('그림 추가', currentPage, false, created.index);
        setTool('select');
        showToast('그림을 페이지에 넣었습니다. 끌어서 옮길 수 있어요.');
      } catch (err) {
        showToast(err instanceof Error ? err.message : '그림을 넣지 못했습니다.', 'error');
      }
      return;
    }

    if (next === 'highlight') {
      setActiveHex(MARKUP[markupKind].hex);
    } else if (tool === 'highlight' && activeHex === MARKUP[markupKind].hex) {
      setActiveHex('#111111');
    }

    if (next === 'edit-text' && !hasSeenTextEditNotice) {
      setHasSeenTextEditNotice(true);
      setModalMode('first-use');
    }
    setTextSelection(null);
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
      commitChange('주석 색 변경', currentPage, false, selectedAnnotIndex);
    }
  };

  const handleBorderWidthChange = (width: number) => {
    setActiveBorderWidth(width);
    if (selectedAnnotIndex !== null && engineRef.current) {
      engineRef.current.updateAnnotationStyle(currentPage, selectedAnnotIndex, {
        borderWidth: width,
      });
      commitChange('주석 굵기 변경', currentPage, false, selectedAnnotIndex);
    }
  };

  const handleFontSizeChange = (size: number) => {
    setActiveFontSize(size);
    if (selectedAnnotIndex !== null && selectedAnnot?.kind === 'FreeText' && engineRef.current) {
      engineRef.current.updateAnnotationStyle(currentPage, selectedAnnotIndex, {
        fontSize: size,
      });
      commitChange('글자 크기 변경', currentPage, false, selectedAnnotIndex);
    }
  };

  // The bar itself always stays: if it came and went, the page would jump under the pointer in the middle of a drag.
  const barInUse = !isInlineEditing;
  const showColors =
    barInUse && !textSelection && ((selectedAnnot !== null && !selectedAnnot.isImageStamp) || ['square', 'line', 'arrow', 'ink', 'highlight'].includes(tool));

  const eng = engineRef.current;

  return (
    <div className="app-shell">
      <header className="toolbar">
        <div className="toolbar-group">
          <button
            type="button"
            className="tool-btn outline"
            onClick={handleOpen}
            title={`열기 (${platformLabels.openShortcut})`}
          >
            <IconOpen />
            <span>열기</span>
          </button>
          <button
            type="button"
            className="tool-btn primary"
            onClick={handleSaveAs}
            disabled={!eng}
            title={`다른 이름으로 저장 (${platformLabels.saveAsShortcut})`}
          >
            <IconSave />
            <span>저장</span>
          </button>
          <button
            type="button"
            className="tool-btn icon-only"
            onClick={() => void handlePrint()}
            disabled={!eng}
            title={`인쇄 (${platformLabels.isMac ? '⌘P' : 'Ctrl+P'})`}
            aria-label="인쇄"
          >
            <IconPrint />
          </button>

          <div className="toolbar-sep" />

          <button
            type="button"
            className={`tool-btn${tool === 'select' ? ' active' : ''}`}
            disabled={!eng}
            onClick={() => handleSelectTool('select')}
            title="선택·이동·삭제 (더블클릭으로 글자 편집)"
          >
            <IconSelect />
            <span>선택</span>
          </button>
          <button
            type="button"
            className={`tool-btn${tool === 'text' ? ' active' : ''}`}
            disabled={!eng}
            onClick={() => handleSelectTool('text')}
            title="클릭한 자리에 바로 글자 입력 (팝업 없음)"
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
            title={`PNG/JPG 그림 넣기 (또는 페이지로 끌어다 놓기 · ${platformLabels.pasteShortcut} 붙여넣기)`}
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
            title="글자 위를 끌어 형광펜·밑줄·취소선"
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
          <MoreMenu
            activeLabel={tool === 'note' ? '메모' : tool === 'redact' ? '가리기' : null}
            items={[
              { label: '메모', disabled: !eng, onPick: () => void handleSelectTool('note') },
              { label: '서명…', disabled: !eng, onPick: () => setToolDialog('signature') },
              { label: '쪽 번호…', disabled: !eng, startsGroup: true, onPick: () => setToolDialog('numbers') },
              { label: '워터마크…', disabled: !eng, onPick: () => setToolDialog('watermark') },
              { label: '암호 걸어 저장…', disabled: !eng, startsGroup: true, onPick: () => setToolDialog('protect') },
              { label: '용량 줄여 저장…', disabled: !eng, onPick: () => void handleSaveSmaller() },
              { label: '이 쪽을 그림으로 저장…', disabled: !eng, onPick: () => void handleSavePageImage() },
              { label: '그림으로 PDF 만들기…', startsGroup: true, onPick: () => void handleMakeFromImages() },
            ]}
          />
        </div>

        <div className="toolbar-group">
          <button
            type="button"
            className="tool-btn icon-only"
            disabled={!canUndo}
            onClick={handleUndo}
            title={`실행 취소 (${platformLabels.undoShortcut})`}
            aria-label="실행 취소"
          >
            <IconUndo />
          </button>
          <button
            type="button"
            className="tool-btn icon-only"
            disabled={!canRedo}
            onClick={handleRedo}
            title={`다시 실행 (${platformLabels.redoShortcut})`}
            aria-label="다시 실행"
          >
            <IconRedo />
          </button>
          <button
            type="button"
            className="tool-btn icon-only"
            disabled={!eng}
            onClick={() => (searchOpen ? closeSearch() : setSearchOpen(true))}
            aria-pressed={searchOpen}
            title={`찾기 (${platformLabels.searchShortcut})`}
            aria-label="찾기"
          >
            <IconSearch />
          </button>

          <div className="toolbar-sep" />

          <form
            className="page-jump"
            onSubmit={(e) => {
              e.preventDefault();
              const index = parsePageNumber(pageInput ?? '', pageCount);
              if (index !== null) goToPage(index);
              setPageInput(null);
              (document.activeElement as HTMLElement | null)?.blur();
            }}
          >
            <input
              aria-label="쪽 번호로 이동"
              title="쪽 번호를 넣고 Enter"
              inputMode="numeric"
              disabled={!eng}
              value={pageInput ?? (eng ? currentPage + 1 : '')}
              onFocus={(e) => e.target.select()}
              onChange={(e) => setPageInput(e.target.value)}
              onBlur={() => setPageInput(null)}
            />
            <span>/ {pageCount}</span>
          </form>

          <div className="toolbar-sep" />

          <button
            type="button"
            className="tool-btn icon-only"
            disabled={!eng}
            onClick={() => setZoom((z) => clampZoom(z / 1.15))}
            title="축소"
            aria-label="축소"
          >
            −
          </button>
          <select
            className="prop-select zoom-select"
            aria-label="화면 크기"
            disabled={!eng}
            value="current"
            onChange={(e) => {
              const picked = e.target.value;
              if (picked === 'width' || picked === 'page') handleFit(picked);
              else setZoom(Number(picked) / 100);
            }}
          >
            <option value="current" hidden>
              {Math.round(zoom * 100)}%
            </option>
            <option value="width">폭 맞춤</option>
            <option value="page">한 쪽 맞춤</option>
            {ZOOM_STEPS.map((step) => (
              <option key={step} value={step}>
                {step}%
              </option>
            ))}
          </select>
          <button
            type="button"
            className="tool-btn icon-only"
            disabled={!eng}
            onClick={() => setZoom((z) => clampZoom(z * 1.15))}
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

      {eng && (
        <div className="property-bar">
          {barInUse && textSelection && (
            <div className="prop-group">
              <span>고른 글자</span>
              <button
                type="button"
                className="tool-btn outline"
                title={platformLabels.copyShortcut}
                onClick={() => void copyText(textSelection.text, '고른 글자를 복사했습니다.')}
              >
                복사
              </button>
              {MARKUP_KINDS.map((kind) => (
                <button key={kind} type="button" className="tool-btn" onClick={() => markSelection(kind)}>
                  {MARKUP[kind].label}
                </button>
              ))}
            </div>
          )}

          {barInUse && tool === 'redact' && <span>지울 곳을 끌어서 고르세요. 그 자리의 글자와 그림이 파일에서 지워집니다.</span>}
          {barInUse && tool === 'note' && !selectedAnnot && <span>메모를 붙일 곳을 누르세요.</span>}

          {barInUse && tool === 'highlight' && !selectedAnnot && (
            <div className="prop-group" role="group" aria-label="표시 종류">
              {MARKUP_KINDS.map((kind) => (
                <button
                  key={kind}
                  type="button"
                  className={`format-btn${markupKind === kind ? ' active' : ''}`}
                  aria-pressed={markupKind === kind}
                  onClick={() => {
                    setMarkupKind(kind);
                    setActiveHex(MARKUP[kind].hex);
                  }}
                >
                  {MARKUP[kind].label}
                </button>
              ))}
            </div>
          )}

          {showColors && (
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
          )}

          {showColors &&
            (['square', 'line', 'arrow', 'ink'].includes(tool) ||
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

          {barInUse && selectedAnnot?.kind === 'FreeText' && (
            <div className="prop-group">
              <span>크기</span>
              <select
                className="prop-select"
                value={selectedAnnot.fontSize ? Math.round(selectedAnnot.fontSize) : activeFontSize}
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

          {barInUse && selectedAnnot?.isImageStamp && selectedAnnotIndex !== null && (
            <button
              type="button"
              className="tool-btn outline"
              title="자르기 (그림 더블클릭)"
              onClick={() => setCropRequest({ id: Date.now(), annotIndex: selectedAnnotIndex })}
            >
              자르기
            </button>
          )}

          {barInUse && selectedAnnotIndex !== null && (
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
        <main
          className="empty-state"
          onDragOver={handleHtmlDragOver}
          onDragLeave={handleHtmlDragLeave}
          onDrop={(e) => void handleHtmlDrop(e)}
        >
          <div className="empty-card">
            <h1 className="empty-title">PDF 편집</h1>
            <p className="empty-desc">{platformLabels.emptyDesc}</p>
            <div className="empty-actions">
              <button type="button" className="tool-btn primary" onClick={handleOpen}>
                <IconOpen />
                <span>PDF 파일 열기 ({platformLabels.openShortcut})</span>
              </button>
              <button
                type="button"
                className="tool-btn outline"
                onClick={() => setModalMode('help')}
              >
                안내 보기
              </button>
              <button type="button" className="tool-btn" onClick={() => void handleMakeFromImages()}>
                그림으로 PDF 만들기
              </button>
            </div>
            {recentFiles.length > 0 && (
              <section className="recent-files" aria-labelledby="recent-title">
                <div className="recent-head">
                  <h2 id="recent-title">최근 파일</h2>
                  <button type="button" className="tool-btn" onClick={() => updateRecentFiles(() => [])}>
                    기록 지우기
                  </button>
                </div>
                <ul>
                  {recentFiles.map((path) => {
                    const parts = path.replace(/\\/g, '/').split('/');
                    return (
                      <li key={path}>
                        <button type="button" title={path} onClick={() => void handleOpenRecent(path)}>
                          <span>{parts.at(-1)}</span>
                          <span>{parts.at(-2)}</span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </section>
            )}
            <div className="empty-meta">
              인터넷 0 · 원본 덮어쓰기 금지 · 기본 저장 {'<원본>-편집.pdf'} · {platformLabels.ocrEngineLabel}
            </div>
          </div>
        </main>
      ) : (
        <div className="workspace">
          <ThumbnailSidebar
            thumbnails={thumbnails}
            outline={outline}
            currentPage={currentPage}
            selectedPages={selectedPages}
            onSelectPage={(idx) => {
              setLastOcrLines(null);
              syncPageView(eng, idx);
            }}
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
                const otherBytes = await unlockWithPrompt(other.bytes, other.name);
                if (!otherBytes) return;
                const added = mergePdfAfter(eng, idx, otherBytes);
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
                  fileName,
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
            {searchOpen && (
              <SearchBar
                inputRef={searchInputRef}
                query={searchQuery}
                count={searchHits?.length ?? null}
                index={searchIndex}
                emptyHint={isCurrentScanned ? '없음 · 스캔한 쪽은 글자 인식 뒤에 찾을 수 있습니다' : '찾는 글자가 없습니다'}
                onQueryChange={setSearchQuery}
                onStep={stepSearch}
                onClose={closeSearch}
              />
            )}
            {ocrBusy && (
              <div className="ocr-status-bar" role="status">
                <span>{platformLabels.ocrRunningMessage}</span>
              </div>
            )}

            {!ocrBusy && lastOcrLines && lastOcrLines.length > 0 && (
              <div className="ocr-status-bar" role="status">
                <span>
                  오프라인 OCR 완료 ({lastOcrLines.length}줄 · 보이지 않는 검색/선택 텍스트 층 추가됨)
                </span>
                <div className="ocr-status-actions">
                  <button
                    type="button"
                    className="tool-btn outline"
                    onClick={() => {
                      const added = applyOcrAsEditableBoxes(eng, currentPage, lastOcrLines);
                      setLastOcrLines(null);
                      commitChange(`OCR 편집 상자 변환 (${added}개)`, currentPage, false);
                      showToast(`인식된 ${added}줄을 편집 가능한 글자 상자로 만들었습니다.`);
                    }}
                  >
                    편집 상자로 변환
                  </button>
                  <button
                    type="button"
                    className="tool-btn"
                    onClick={() => setLastOcrLines(null)}
                  >
                    닫기
                  </button>
                </div>
              </div>
            )}

            {!ocrBusy && isCurrentScanned && (
              <div className="scan-banner" role="status">
                <span>{SCANNED_PAGE_GUIDE}</span>
                <div className="ocr-status-actions">
                  <button
                    type="button"
                    className="tool-btn outline"
                    onClick={() => void runPageOcr(currentPage, false)}
                  >
                    오프라인 OCR 실행
                  </button>
                  <button
                    type="button"
                    className="tool-btn primary"
                    onClick={() => setTool('text')}
                  >
                    글자 도구로 전환
                  </button>
                </div>
              </div>
            )}

            <div ref={stageScrollRef} className="stage-scroll" onScroll={handleStageScroll}>
              {thumbnails.map((thumb) => (
                <div key={thumb.index} data-page-index={thumb.index}>
                  {thumb.index !== currentPage ? (
                    <PagePreview
                      engine={eng}
                      pageIndex={thumb.index}
                      revision={revision}
                      zoom={zoom}
                      width={Math.round(thumb.width * zoom)}
                      height={Math.round(thumb.height * zoom)}
                      searchMarks={searchMarksOf(thumb.index)}
                    />
                  ) : (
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
                links={links}
                fields={fields}
                textSelection={textSelection}
                searchMarks={searchMarksOf(currentPage)}
                quickTextSeed={quickTextSeed}
                cropRequest={cropRequest}
                isDropHighlighted={isPageDropActive}
                onQuickTextConsumed={() => setQuickTextSeed(null)}
                onCropRequestConsumed={() => setCropRequest(null)}
                onHtmlDragOver={handleHtmlDragOver}
                onHtmlDragLeave={handleHtmlDragLeave}
                onHtmlDrop={(e) => void handleHtmlDrop(e)}
                onInlineEditingChange={setIsInlineEditing}
                onSelectAnnot={setSelectedAnnotIndex}
                onAddRichFreeText={(rect: RectTuple, rich: RichTextDoc) => {
                  try {
                    const created = eng.addRichFreeText(currentPage, { rect, rich });
                    if (created) {
                      commitChange('글자 추가', currentPage, false);
                    }
                  } catch (err) {
                    showToast(err instanceof Error ? err.message : '글자 추가 실패', 'error');
                  }
                }}
                onUpdateRichFreeText={(annotIndex, rect, rich) => {
                  try {
                    eng.updateRichFreeText(currentPage, annotIndex, { rect, rich });
                    commitChange('글자 수정', currentPage, false);
                  } catch (err) {
                    showToast(err instanceof Error ? err.message : '글자 수정 실패', 'error');
                  }
                }}
                onDeleteAnnot={(annotIndex) => {
                  try {
                    eng.deleteAnnotation(currentPage, annotIndex);
                    commitChange('빈 글자 상자 삭제', currentPage, false);
                  } catch (err) {
                    showToast(err instanceof Error ? err.message : '삭제 실패', 'error');
                  }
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
                    kind: markupKind,
                  });
                  commitChange(`${MARKUP[markupKind].label} 추가`, currentPage, false);
                }}
                onMoveAnnot={(annotIndex, dx, dy) => {
                  eng.moveAnnotation(currentPage, annotIndex, dx, dy);
                  commitChange('주석 이동', currentPage, false, annotIndex);
                }}
                onResizeAnnot={(annotIndex, rect) => {
                  try {
                    eng.updateAnnotationStyle(currentPage, annotIndex, { rect });
                    commitChange('그림 크기 조절', currentPage, false, annotIndex);
                  } catch (err) {
                    showToast(err instanceof Error ? err.message : '그림 크기 조절 실패', 'error');
                  }
                }}
                onCropAnnot={(annotIndex, crop) => {
                  try {
                    eng.cropImageStamp(currentPage, annotIndex, crop);
                    commitChange('그림 자르기', currentPage, false, annotIndex);
                  } catch (err) {
                    showToast(err instanceof Error ? err.message : '그림 자르기 실패', 'error');
                  }
                }}
                onSelectText={setTextSelection}
                onFollowLink={(link) => {
                  if ('url' in link) void copyText(link.url, `링크 주소를 복사했습니다: ${link.url}`);
                  else goToPage(link.pageIndex);
                }}
                onAddNote={(at, text) => {
                  eng.addNote(currentPage, at, text, hexToRgb('#eab308'));
                  commitChange('메모 추가', currentPage, false);
                  setTool('select');
                }}
                onSetNoteText={(annotIndex, text) => {
                  eng.setNoteText(currentPage, annotIndex, text);
                  commitChange('메모 고치기', currentPage, false);
                }}
                onRedact={(rect) =>
                  void rewriteDocument('가리기', '글자까지 지웠습니다.', (bytes) => redactAreas(bytes, currentPage, [rect]))
                }
                onSetField={(index, value) => {
                  try {
                    setField(eng.doc, currentPage, index, value);
                    commitChange('양식 채우기', currentPage, false);
                  } catch (err) {
                    showToast(err instanceof Error ? err.message : '양식을 채우지 못했습니다.', 'error');
                  }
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
                  )}
                </div>
              ))}
            </div>
          </main>
        </div>
      )}

      {toolDialog && (
        <ToolDialog
          kind={toolDialog}
          onClose={() => setToolDialog(null)}
          onNumbers={(choice) =>
            void rewriteDocument('쪽 번호 넣기', '쪽 번호를 넣었습니다.', (bytes) => addPageNumbers(bytes, choice))
          }
          onWatermark={(text) =>
            void rewriteDocument('워터마크 넣기', '워터마크를 넣었습니다.', (bytes) =>
              addWatermark(bytes, text, { fontBytes: eng?.getFontBytes() }),
            )
          }
          onProtect={(password) => void handleProtect(password)}
          onSignature={(dataUrl) => void handleSignature(dataUrl)}
        />
      )}

      {printUrls && <PrintSheets urls={printUrls} />}

      {ask && <AskDialog key={ask.kind === 'password' ? ask.message : ask.kind} ask={ask} />}

      {modalMode && <LimitsModal mode={modalMode} onClose={() => setModalMode(null)} />}

      {toast && (
        <div className={`toast ${toast.tone}`} role="status" aria-live="polite">
          {toast.message}
        </div>
      )}
    </div>
  );
}
