import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { open, save } from '@tauri-apps/plugin-dialog';
import type { OcrLine } from '../core/ocr';
import type { ExtraFontBytes } from '../core/pdfEngine';
import { assertNotOriginalPath, defaultEditedFilePath } from '../core/saveGuard';

export interface OpenedFile {
  path: string;
  name: string;
  bytes: Uint8Array;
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

export async function savePdfAsDialog(
  bytes: Uint8Array,
  sourcePath: string | null,
  suggestedPath?: string,
  title = '다른 이름으로 저장',
): Promise<string | null> {
  const defaultPath =
    suggestedPath ?? (sourcePath ? defaultEditedFilePath(sourcePath) : '문서-편집.pdf');

  if (isTauriRuntime()) {
    const targetPath = await save({
      title,
      defaultPath,
      filters: [{ name: 'PDF 문서', extensions: ['pdf'] }],
    });
    if (!targetPath) return null;

    assertNotOriginalPath(sourcePath, targetPath);

    await invoke<string>('write_pdf_safe', {
      targetPath,
      sourcePath,
      bytesBase64: uint8ToBase64(bytes),
    });
    return targetPath;
  }

  const blob = new Blob([bytes.slice()], { type: 'application/pdf' });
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

function pickBrowserFile(accept: string): Promise<OpenedFile | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) {
        resolve(null);
        return;
      }
      const buf = await file.arrayBuffer();
      resolve({
        path: file.name,
        name: file.name,
        bytes: new Uint8Array(buf),
      });
    };
    input.click();
  });
}
