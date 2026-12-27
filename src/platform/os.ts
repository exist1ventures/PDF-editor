export interface PlatformLabels {
  isMac: boolean;
  openShortcut: string;
  saveAsShortcut: string;
  viewShortcutSummary: string;
  undoShortcut: string;
  searchShortcut: string;
  copyShortcut: string;
  redoShortcut: string;
  pasteShortcut: string;
  boldShortcut: string;
  italicShortcut: string;
  underlineShortcut: string;
  strikeShortcut: string;
  formatShortcutSummary: string;
  ocrEngineLabel: string;
  ocrRunningMessage: string;
  emptyDesc: string;
  helpSubtitle: string;
}

export function isMacPlatform(platformOrUa?: string): boolean {
  const probe =
    platformOrUa ??
    (typeof navigator !== 'undefined' ? `${navigator.platform ?? ''} ${navigator.userAgent ?? ''}` : '');
  return /mac|darwin/i.test(probe);
}

export function getPlatformLabels(isMac = isMacPlatform()): PlatformLabels {
  if (isMac) {
    return {
      isMac: true,
      openShortcut: '⌘O',
      saveAsShortcut: '⌘⇧S',
      viewShortcutSummary: '인쇄 ⌘P · 확대 ⌘+ · 축소 ⌘− · 폭 맞춤 ⌘0 · 쪽 넘기기 Page Up/Down',
      undoShortcut: '⌘Z',
      searchShortcut: '⌘F',
      copyShortcut: '⌘C',
      redoShortcut: '⌘⇧Z',
      pasteShortcut: '⌘V',
      boldShortcut: '⌘B',
      italicShortcut: '⌘I',
      underlineShortcut: '⌘U',
      strikeShortcut: '⌘⇧X',
      formatShortcutSummary: '⌘B/I/U, ⌘⇧X(취소선)',
      ocrEngineLabel: '오프라인 Vision OCR',
      ocrRunningMessage: '스캔 페이지 감지 · macOS 오프라인 글자 인식(OCR) 실행 중…',
      emptyDesc:
        'PDF를 열어 클릭한 자리에 바로 글자를 쓰고, 스크린샷을 ⌘V로 붙이고, 스캔 페이지 자동 OCR과 페이지 정리를 모두 맥 안에서 오프라인으로 처리합니다.',
      helpSubtitle:
        '완전 오프라인 맥 PDF 편집 앱입니다. 저장 시 원본은 유지되며 다른 이름으로 저장됩니다.',
    };
  }

  return {
    isMac: false,
    openShortcut: 'Ctrl+O',
    saveAsShortcut: 'Ctrl+Shift+S',
    viewShortcutSummary: '인쇄 Ctrl+P · 확대 Ctrl++ · 축소 Ctrl+− · 폭 맞춤 Ctrl+0 · 쪽 넘기기 Page Up/Down',
    undoShortcut: 'Ctrl+Z',
    searchShortcut: 'Ctrl+F',
    copyShortcut: 'Ctrl+C',
    redoShortcut: 'Ctrl+Shift+Z',
    pasteShortcut: 'Ctrl+V',
    boldShortcut: 'Ctrl+B',
    italicShortcut: 'Ctrl+I',
    underlineShortcut: 'Ctrl+U',
    strikeShortcut: 'Ctrl+Shift+X',
    formatShortcutSummary: 'Ctrl+B/I/U, Ctrl+Shift+X(취소선)',
    ocrEngineLabel: '오프라인 OCR (Tesseract)',
    ocrRunningMessage: '스캔 페이지 감지 · 오프라인 글자 인식(OCR) 실행 중…',
    emptyDesc:
      'PDF를 열어 클릭한 자리에 바로 글자를 쓰고, 스크린샷을 Ctrl+V로 붙이고, 스캔 페이지 자동 OCR과 페이지 정리를 모두 기기 안에서 오프라인으로 처리합니다.',
    helpSubtitle:
      '완전 오프라인 PDF 편집 앱입니다. 저장 시 원본은 유지되며 다른 이름으로 저장됩니다.',
  };
}
