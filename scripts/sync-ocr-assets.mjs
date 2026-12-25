import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const OUT_DIR = path.join(ROOT, 'public', 'ocr');
const LANG_DIR = path.join(OUT_DIR, 'lang');

const FILES = [
  {
    src: path.join(ROOT, 'node_modules', 'tesseract.js', 'dist', 'worker.min.js'),
    dest: path.join(OUT_DIR, 'worker.min.js'),
  },
  {
    src: path.join(
      ROOT,
      'node_modules',
      'tesseract.js-core',
      'tesseract-core-lstm.wasm.js',
    ),
    dest: path.join(OUT_DIR, 'tesseract-core-lstm.wasm.js'),
  },
  {
    src: path.join(
      ROOT,
      'node_modules',
      '@tesseract.js-data',
      'kor',
      '4.0.0_best_int',
      'kor.traineddata.gz',
    ),
    dest: path.join(LANG_DIR, 'kor.traineddata.gz'),
  },
  {
    src: path.join(
      ROOT,
      'node_modules',
      '@tesseract.js-data',
      'eng',
      '4.0.0_best_int',
      'eng.traineddata.gz',
    ),
    dest: path.join(LANG_DIR, 'eng.traineddata.gz'),
  },
];

fs.mkdirSync(LANG_DIR, { recursive: true });

let totalBytes = 0;
for (const { src, dest } of FILES) {
  if (!fs.existsSync(src)) {
    throw new Error(`Missing OCR asset source: ${src} (run npm ci first)`);
  }
  const srcStat = fs.statSync(src);
  const needsCopy =
    !fs.existsSync(dest) ||
    fs.statSync(dest).size !== srcStat.size ||
    fs.statSync(dest).mtimeMs < srcStat.mtimeMs;
  if (needsCopy) {
    fs.copyFileSync(src, dest);
  }
  totalBytes += srcStat.size;
}

if (process.argv.includes('--verbose')) {
  console.log(
    `Synced ${FILES.length} offline OCR assets into public/ocr (${(totalBytes / (1024 * 1024)).toFixed(2)} MiB)`,
  );
}
