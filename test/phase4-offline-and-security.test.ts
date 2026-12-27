import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = process.cwd();

function collectFiles(dir: string, exts: string[]): string[] {
  if (!fs.existsSync(dir)) return [];
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectFiles(full, exts));
    } else if (exts.some((ext) => entry.name.endsWith(ext))) {
      results.push(full);
    }
  }
  return results;
}

describe('Phase 4: Offline guarantee (0 internet), Tauri config, README license, and overwrite guard', () => {
  it('enforces strict offline Tauri CSP, app identity, and zero HTTP plugins', () => {
    const tauriConf = JSON.parse(
      fs.readFileSync(path.join(ROOT, 'src-tauri', 'tauri.conf.json'), 'utf8'),
    );
    expect(tauriConf.productName).toBe('PDF 편집');
    expect(tauriConf.identifier).toBe('com.exist1.pdfeditor');
    expect(tauriConf.app.security.csp).toContain("default-src 'self'");
    expect(tauriConf.app.security.csp).toContain('http://ipc.localhost');
    const cspWithoutWinIpc = tauriConf.app.security.csp.replace(/http:\/\/ipc\.localhost/g, '');
    expect(cspWithoutWinIpc).not.toMatch(/https?:\/\//i);
    expect(tauriConf.bundle?.resources ?? []).not.toContain('resources/vision-ocr');
    expect(tauriConf.bundle?.targets).toBeUndefined();

    const macConf = JSON.parse(
      fs.readFileSync(path.join(ROOT, 'src-tauri', 'tauri.macos.conf.json'), 'utf8'),
    );
    expect(macConf.bundle.targets).toEqual(['app']);
    expect(macConf.bundle.resources).toContain('resources/vision-ocr');
    expect(macConf.bundle.icon).toContain('icons/icon.icns');

    const winConf = JSON.parse(
      fs.readFileSync(path.join(ROOT, 'src-tauri', 'tauri.windows.conf.json'), 'utf8'),
    );
    expect(winConf.bundle.targets).toEqual(['nsis']);
    expect(winConf.bundle.icon).toContain('icons/icon.ico');
    expect(winConf.bundle.resources ?? []).not.toContain('resources/vision-ocr');

    const icoPath = path.join(ROOT, 'src-tauri', 'icons', 'icon.ico');
    expect(fs.existsSync(icoPath), 'Windows icon.ico must exist').toBe(true);
    const icoHeader = fs.readFileSync(icoPath).subarray(0, 4);
    expect(Array.from(icoHeader)).toEqual([0, 0, 1, 0]);

    const cargoToml = fs.readFileSync(path.join(ROOT, 'src-tauri', 'Cargo.toml'), 'utf8');
    expect(cargoToml).not.toMatch(/tauri-plugin-http|reqwest|hyper|ureq/i);

    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    const allDeps = { ...pkg.dependencies, ...pkg.devDependencies };
    expect(Object.keys(allDeps).some((k) => /plugin-http/i.test(k))).toBe(false);
    expect(allDeps.mupdf).toBeTruthy();

    const rustMain = fs.readFileSync(path.join(ROOT, 'src-tauri', 'src', 'main.rs'), 'utf8');
    expect(rustMain).toContain('write_pdf_safe');
    expect(rustMain).toContain('원본 PDF 파일에는 덮어쓸 수 없습니다');
  });

  it('ships the AGPL-3.0 (mupdf) and Apache-2.0 (tesseract) texts and documents them', () => {
    const readme = fs.readFileSync(path.join(ROOT, 'docs', 'DEVELOPMENT.md'), 'utf8');
    expect(readme).toContain('AGPL-3.0');
    for (const [file, title] of [['LICENSE', 'GNU AFFERO'], ['public/licenses/AGPL-3.0.txt', 'GNU AFFERO'], ['public/licenses/Apache-2.0.txt', 'Apache License']]) {
      expect(fs.readFileSync(path.join(ROOT, file), 'utf8')).toContain(title);
    }
    expect(JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).license).toBe('AGPL-3.0-or-later');
    expect(readme).toContain('com.exist1.pdfeditor');
    expect(readme).toContain('VNRecognizeTextRequest');
    expect(readme).toContain('tesseract.js');
    expect(readme).toContain('PaddleOCR');
  });

  it('builds the macOS OCR helper for the same minimum macOS as the app', () => {
    const conf = JSON.parse(fs.readFileSync(path.join(ROOT, 'src-tauri', 'tauri.macos.conf.json'), 'utf8'));
    const buildRs = fs.readFileSync(path.join(ROOT, 'src-tauri', 'build.rs'), 'utf8');
    expect(buildRs).toContain(`apple-macos${conf.bundle.macOS.minimumSystemVersion}`);
  });

  it('contains zero external http:// or https:// fetch/network URLs in src/ and built dist/', () => {
    const srcFiles = collectFiles(path.join(ROOT, 'src'), ['.ts', '.tsx', '.css']);
    for (const file of srcFiles) {
      const content = fs.readFileSync(file, 'utf8');
      // Strip benign W3C SVG XML namespace if present
      const stripped = content.replace(/http:\/\/www\.w3\.org\/2000\/svg/g, '');
      expect(stripped, `External URL found in ${file}`).not.toMatch(/https?:\/\//i);
    }

    const distDir = path.join(ROOT, 'dist');
    expect(fs.existsSync(distDir), 'dist/ must be built before running offline bundle check').toBe(true);
    const distFiles = collectFiles(distDir, ['.html', '.js', '.css']);
    expect(distFiles.length).toBeGreaterThan(0);

    for (const file of distFiles) {
      const content = fs.readFileSync(file, 'utf8');
      // Verify no fetch("http://...") or fetch("https://...") or external API URLs
      expect(content, `External fetch found in ${file}`).not.toMatch(
        /fetch\s*\(\s*['"`]https?:\/\//i,
      );
      expect(content, `External XHR found in ${file}`).not.toMatch(
        /\.open\s*\(\s*['"`][A-Z]+['"`]\s*,\s*['"`]https?:\/\//i,
      );
      // Also check no unexpected external URLs outside standard W3C XML namespaces / React error doc comments
      const urls = content.match(/https?:\/\/[a-zA-Z0-9.-]+/g) ?? [];
      const allowedVendorStrings = new Set([
        'http://www.w3.org',
        'https://react.dev',
        'https://reactjs.org',
        // Unused tesseract.js default option fallback string; overridden with local /ocr/* paths and blocked by CSP
        'https://cdn.jsdelivr.net',
      ]);
      const unexpected = urls.filter((u) => !allowedVendorStrings.has(u));
      expect(unexpected, `Unexpected external URLs in ${file}: ${unexpected.join(', ')}`).toEqual([]);
    }
  });

  it('passes macOS codesign -v --deep verification when release .app bundle is present', () => {
    const appPath = path.join(
      ROOT,
      'src-tauri',
      'target',
      'release',
      'bundle',
      'macos',
      'PDF 편집.app',
    );
    if (process.platform !== 'darwin' || !fs.existsSync(appPath)) {
      return;
    }
    expect(() =>
      execFileSync('codesign', ['-v', '--deep', '--strict', appPath], { stdio: 'pipe' }),
    ).not.toThrow();
  });
});
