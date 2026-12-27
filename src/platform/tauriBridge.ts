import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { open, save } from '@tauri-apps/plugin-dialog';
import type { OcrLine } from '../core/ocr';
import type { ExtraFontBytes } from '../core/pdfEngine';
import {
  assertNotOriginalPath,
  defaultEditedFileName,
  defaultEditedFilePath,
} from '../core/saveGuard';
import { runOfflineTesseractOcr } from '../core/tesseractOcr';
import { isMacPlatform } from './os';

export interface OpenedFile {
  path: string;
  name: string;
  bytes: Uint8Array;
}

export interface DroppedFileResult {
  kind: 'image' | 'pdf';
  mime: string;
  fileName: string;
  bytes: Uint8Array;
}

export interface NativeDragStatePayload {
  phase: 'over' | 'leave';
  x: number;
  y: number;
}

export interface NativeDropPayload {
  kind: 'files' | 'image-bytes' | 'url-only' | 'error';
  paths: string[];
  bytesBase64?: string | null;
  fileName?: string | null;
  url?: string | null;
  message?: string | null;
  x: number;
  y: number;
}

export interface BundledFontSet {
  regular: Uint8Array;
  extra: ExtraFontBytes;
}

export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

function fileNameFromPath(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/');
  return normalized.split('/').pop() || filePath;
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function base64ToUint8(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

async function readLocalBytes(filePath: string): Promise<Uint8Array> {
  const result = await invoke<ArrayBuffer | Uint8Array | number[]>('read_binary_file', {
    path: filePath,
  });
  if (result instanceof Uint8Array) return result;
  if (result instanceof ArrayBuffer) return new Uint8Array(result);
  return new Uint8Array(result);
}

export async function openPdfByPath(filePath: string): Promise<OpenedFile> {
  const bytes = await readLocalBytes(filePath);
  return {
    path: filePath,
    name: fileNameFromPath(filePath),
    bytes,
  };
}

export async function pickAndOpenPdf(title = 'PDF 파일 열기'): Promise<OpenedFile | null> {
  if (isTauriRuntime()) {
    const selected = await open({
      title,
      multiple: false,
      filters: [{ name: 'PDF 문서', extensions: ['pdf'] }],
    });
    if (!selected || typeof selected !== 'string') return null;
    return openPdfByPath(selected);
  }
  return pickBrowserFile('.pdf,application/pdf');
}

export async function pickImageFile(): Promise<OpenedFile | null> {
  if (isTauriRuntime()) {
    const selected = await open({
      title: '삽입할 그림 선택',
      multiple: false,
      filters: [{ name: '이미지', extensions: ['png', 'jpg', 'jpeg'] }],
    });
    if (!selected || typeof selected !== 'string') return null;
    return openPdfByPath(selected);
  }
  return pickBrowserFile('image/png,image/jpeg');
}

export async function pickImageFiles(): Promise<Uint8Array[]> {
  if (isTauriRuntime()) {
    const selected = await open({
      title: 'PDF로 만들 그림 선택',
      multiple: true,
      filters: [{ name: '이미지', extensions: ['png', 'jpg', 'jpeg'] }],
    });
    return Promise.all((selected ?? []).map(readLocalBytes));
  }
  const files = await pickBrowserFiles('image/png,image/jpeg', true);
  return files.map((f) => f.bytes);
}

export async function savePdfAsDialog(
  bytes: Uint8Array,
  sourcePath: string | null,
  suggestedPath?: string,
  title = '다른 이름으로 저장',
  sourceFileName?: string | null,
  type: { name: string; extension: string; mime: string } = { name: 'PDF 문서', extension: 'pdf', mime: 'application/pdf' },
): Promise<string | null> {
  const defaultPath =
    suggestedPath ??
    (sourcePath
      ? defaultEditedFilePath(sourcePath)
      : sourceFileName
        ? defaultEditedFileName(sourceFileName)
        : '문서-편집.pdf');

  if (isTauriRuntime()) {
    const targetPath = await save({
      title,
      defaultPath,
      filters: [{ name: type.name, extensions: [type.extension] }],
    });
    if (!targetPath) return null;

    assertNotOriginalPath(sourcePath, targetPath, sourceFileName);

    await invoke<string>('write_pdf_safe', {
      targetPath,
      sourcePath,
      sourceName: sourceFileName ?? null,
      bytesBase64: uint8ToBase64(bytes),
    });
    return targetPath;
  }

  const blob = new Blob([bytes.slice()], { type: type.mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileNameFromPath(defaultPath);
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return fileNameFromPath(defaultPath);
}

async function fetchLocalAssetBytes(assetPath: string): Promise<Uint8Array> {
  const res = await fetch(assetPath);
  if (!res.ok) {
    throw new Error(`내장 리소스를 불러오지 못했습니다: ${assetPath} (${res.status})`);
  }
  const buf = await res.arrayBuffer();
  return new Uint8Array(buf);
}

export async function loadBundledFontSetInBrowser(): Promise<BundledFontSet> {
  const [regular, bold, serif, mono] = await Promise.all([
    fetchLocalAssetBytes('/fonts/NotoSansKR.ttf'),
    fetchLocalAssetBytes('/fonts/IBMPlexSansKR-Bold.ttf').catch(() => undefined),
    fetchLocalAssetBytes('/fonts/NanumMyeongjo-Regular.ttf').catch(() => undefined),
    fetchLocalAssetBytes('/fonts/NanumGothicCoding-Regular.ttf').catch(() => undefined),
  ]);
  return {
    regular,
    extra: { bold, serif, mono },
  };
}

export async function runOfflineVisionOcr(pagePngBytes: Uint8Array): Promise<OcrLine[]> {
  if (!isTauriRuntime()) {
    return [];
  }
  return invoke<OcrLine[]>('run_vision_ocr', {
    imagePngBase64: uint8ToBase64(pagePngBytes),
  });
}

export async function runOfflineOcr(pagePngBytes: Uint8Array): Promise<OcrLine[]> {
  if (isTauriRuntime() && isMacPlatform()) {
    return runOfflineVisionOcr(pagePngBytes);
  }
  return runOfflineTesseractOcr(pagePngBytes);
}

export async function takePendingOpenPdf(): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  const result = await invoke<string | null>('take_pending_open_pdf');
  return typeof result === 'string' && result.trim().length > 0 ? result : null;
}

export async function readDroppedFile(filePath: string): Promise<DroppedFileResult> {
  const res = await invoke<{
    kind: 'image' | 'pdf';
    mime: string;
    fileName: string;
    bytesBase64: string;
  }>('read_dropped_file', { path: filePath });
  return {
    kind: res.kind,
    mime: res.mime,
    fileName: res.fileName,
    bytes: base64ToUint8(res.bytesBase64),
  };
}

export async function convertImageBytesToPngNative(
  bytes: Uint8Array,
  extension: string,
): Promise<Uint8Array> {
  const pngB64 = await invoke<string>('convert_image_bytes_to_png', {
    bytesBase64: uint8ToBase64(bytes),
    extension,
  });
  return base64ToUint8(pngB64);
}

export async function subscribeNativeDragState(
  handler: (payload: NativeDragStatePayload) => void,
): Promise<() => void> {
  if (!isTauriRuntime()) return () => {};
  return listen<NativeDragStatePayload>('native-drag-state', (event) => {
    if (event.payload) handler(event.payload);
  });
}

export async function subscribeNativeDropPayload(
  handler: (payload: NativeDropPayload) => void,
): Promise<() => void> {
  if (!isTauriRuntime()) return () => {};
  return listen<NativeDropPayload>('native-drop-payload', (event) => {
    if (event.payload) handler(event.payload);
  });
}

export async function subscribeFileOpenEvent(
  handler: (filePath: string) => void,
): Promise<() => void> {
  if (!isTauriRuntime()) return () => {};
  const unlisten = await listen<string>('open-pdf-path', (event) => {
    if (typeof event.payload === 'string' && event.payload.trim().length > 0) {
      handler(event.payload);
    }
  });
  return unlisten;
}

/** `mayClose` decides whether the window closes; ⌘Q and Dock quit arrive here too while work is unsaved. */
export async function subscribeCloseRequest(mayClose: () => Promise<boolean>): Promise<() => void> {
  if (!isTauriRuntime()) return () => {};
  return getCurrentWindow().onCloseRequested(async (event) => {
    if (!(await mayClose())) event.preventDefault();
  });
}

export function reportUnsaved(unsaved: boolean): void {
  if (isTauriRuntime()) void invoke('set_unsaved', { unsaved });
}

async function pickBrowserFile(accept: string): Promise<OpenedFile | null> {
  return (await pickBrowserFiles(accept, false))[0] ?? null;
}

function pickBrowserFiles(accept: string, multiple: boolean): Promise<OpenedFile[]> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.multiple = multiple;
    input.onchange = async () => {
      resolve(
        await Promise.all(
          Array.from(input.files ?? [], async (file) => ({
            path: file.name,
            name: file.name,
            bytes: new Uint8Array(await file.arrayBuffer()),
          })),
        ),
      );
    };
    input.click();
  });
}
