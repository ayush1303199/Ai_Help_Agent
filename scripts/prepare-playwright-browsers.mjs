import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..');
const targetDir = path.join(repoRoot, 'resources', 'playwright-browsers');

fs.mkdirSync(targetDir, { recursive: true });

const force = process.argv.includes('--force');
const existingEntries = fs.readdirSync(targetDir).filter((name) => name.startsWith('chromium'));
if (!force && existingEntries.length > 0) {
  console.log(`[prepare:playwright] Already staged in ${targetDir}: ${existingEntries.join(', ')}`);
  process.exit(0);
}

console.log(`[prepare:playwright] Staging Playwright Chromium into ${targetDir}`);
const pythonBin = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
execFileSync(pythonBin, ['-m', 'playwright', 'install', 'chromium'], {
  cwd: repoRoot,
  stdio: 'inherit',
  env: {
    ...process.env,
    PLAYWRIGHT_BROWSERS_PATH: targetDir,
  },
});

const entries = fs.readdirSync(targetDir);
if (!entries.length) {
  throw new Error(`No Playwright browser files staged in ${targetDir}`);
}
console.log(`[prepare:playwright] Staged entries: ${entries.join(', ')}`);
