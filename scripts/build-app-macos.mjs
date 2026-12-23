import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const APP_PATH = path.join(
  process.cwd(),
  'src-tauri',
  'target',
  'release',
  'bundle',
  'macos',
  'PDF 편집.app',
);

const verifyOnly = process.argv.includes('--verify-only');
const signOnly = process.argv.includes('--sign-only');

if (!verifyOnly && !signOnly) {
  execFileSync('npm', ['run', 'tauri', '--', 'build', '--bundles', 'app'], {
    stdio: 'inherit',
    env: {
      ...process.env,
      CARGO_BUILD_JOBS: process.env.CARGO_BUILD_JOBS || '2',
      PATH: `${process.env.HOME}/.cargo/bin:${process.env.PATH || ''}`,
    },
  });
}

if (!fs.existsSync(APP_PATH)) {
  console.error(`Release app bundle not found: ${APP_PATH}`);
  process.exit(1);
}

if (!verifyOnly) {
  console.log(`Re-signing ad-hoc bundle: ${APP_PATH}`);
  execFileSync('codesign', ['--force', '--deep', '-s', '-', APP_PATH], {
    stdio: 'inherit',
  });
}

console.log(`Verifying bundle signature: ${APP_PATH}`);
execFileSync('codesign', ['-v', '--deep', '--strict', '--verbose=2', APP_PATH], {
  stdio: 'inherit',
});
console.log('codesign verification PASS');
