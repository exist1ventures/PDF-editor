import Tesseract, { type Worker, type WorkerOptions } from 'tesseract.js';
import type { OcrLine } from './ocr';

export interface TesseractBboxLike {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface TesseractLineLike {
  text?: string;
  confidence?: number;
  bbox?: TesseractBboxLike;
}

export interface TesseractParagraphLike {
  lines?: TesseractLineLike[];
}

export interface TesseractBlockLike {
  paragraphs?: TesseractParagraphLike[];
}

export interface OfflineBrowserOcrOptions extends Partial<WorkerOptions> {
  workerPath: string;
  corePath: string;
  langPath: string;
  workerBlobURL: false;
  gzip: true;
  cacheMethod: 'none';
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

export function parsePngDimensions(pngBytes: Uint8Array): { width: number; height: number } {
  if (pngBytes.length < 24) {
    throw new Error('올바른 PNG 이미지 데이터가 아닙니다.');
  }
  for (let i = 0; i < PNG_SIGNATURE.length; i += 1) {
    if (pngBytes[i] !== PNG_SIGNATURE[i]) {
      throw new Error('올바른 PNG 헤더가 아닙니다.');
    }
  }
  const view = new DataView(pngBytes.buffer, pngBytes.byteOffset, pngBytes.byteLength);
  const width = view.getUint32(16, false);
  const height = view.getUint32(20, false);
  if (width === 0 || height === 0) {
    throw new Error('PNG 이미지 크기가 올바르지 않습니다.');
  }
  return { width, height };
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

export function parseTesseractBlocksToOcrLines(
  blocks: TesseractBlockLike[] | null | undefined,
  imageWidth: number,
  imageHeight: number,
): OcrLine[] {
  if (!blocks || imageWidth <= 0 || imageHeight <= 0) return [];
  const results: OcrLine[] = [];

  for (const block of blocks) {
    for (const para of block.paragraphs ?? []) {
      for (const line of para.lines ?? []) {
        const clean = (line.text ?? '').replace(/\s+/g, ' ').trim();
        if (!clean || !line.bbox) continue;
        const x0 = clamp01(line.bbox.x0 / imageWidth);
        const y0 = clamp01(line.bbox.y0 / imageHeight);
        const x1 = clamp01(line.bbox.x1 / imageWidth);
        const y1 = clamp01(line.bbox.y1 / imageHeight);
        if (x1 <= x0 || y1 <= y0) continue;
        const conf = clamp01((line.confidence ?? 0) / 100);
        results.push({
          text: clean,
          bbox: [x0, y0, x1, y1],
          confidence: conf,
        });
      }
    }
  }

  return results;
}

export function buildBrowserOfflineOcrOptions(origin: string): OfflineBrowserOcrOptions {
  const base = origin.replace(/\/+$/, '');
  return {
    workerPath: `${base}/ocr/worker.min.js`,
    corePath: `${base}/ocr/tesseract-core-lstm.wasm.js`,
    langPath: `${base}/ocr/lang`,
    workerBlobURL: false,
    gzip: true,
    cacheMethod: 'none',
  };
}

let sharedWorkerPromise: Promise<Worker> | null = null;

async function getSharedBrowserWorker(): Promise<Worker> {
  if (typeof window === 'undefined' || !window.location?.origin || window.location.origin === 'null') {
    throw new Error('브라우저 환경의 로컬 OCR 자산 경로를 찾을 수 없습니다.');
  }
  if (!sharedWorkerPromise) {
    const opts = buildBrowserOfflineOcrOptions(window.location.origin);
    sharedWorkerPromise = Tesseract.createWorker(['kor', 'eng'], Tesseract.OEM.LSTM_ONLY, opts).catch((err) => {
      sharedWorkerPromise = null;
      throw err;
    });
  }
  return sharedWorkerPromise;
}

export async function terminateOfflineTesseractWorker(): Promise<void> {
  if (!sharedWorkerPromise) return;
  const worker = await sharedWorkerPromise.catch(() => null);
  sharedWorkerPromise = null;
  if (worker) {
    await worker.terminate();
  }
}

export async function runOfflineTesseractOcr(
  pngBytes: Uint8Array,
  overrideOptions?: Partial<WorkerOptions>,
): Promise<OcrLine[]> {
  if (pngBytes.length === 0) {
    throw new Error('OCR 입력 이미지가 비어 있습니다.');
  }
  const { width, height } = parsePngDimensions(pngBytes);

  if (overrideOptions) {
    const worker = await Tesseract.createWorker(['kor', 'eng'], Tesseract.OEM.LSTM_ONLY, {
      gzip: true,
      cacheMethod: 'none',
      ...overrideOptions,
    });
    try {
      const imageInput =
        typeof Buffer !== 'undefined' ? Buffer.from(pngBytes) : new Blob([pngBytes.slice()], { type: 'image/png' });
      const res = await worker.recognize(imageInput, {}, { blocks: true, text: true });
      return parseTesseractBlocksToOcrLines(res.data.blocks, width, height);
    } finally {
      await worker.terminate();
    }
  }

  const worker = await getSharedBrowserWorker();
  const blob = new Blob([pngBytes.slice()], { type: 'image/png' });
  const res = await worker.recognize(blob, {}, { blocks: true, text: true });
  return parseTesseractBlocksToOcrLines(res.data.blocks, width, height);
}
