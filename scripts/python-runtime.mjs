import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const defaultRepositoryRoot = path.resolve(fileURLToPath(new URL('..', import.meta.url)));

function isWindowsStoreAlias(candidate) {
  return process.platform === 'win32'
    && /[\\/]microsoft[\\/]windowsapps[\\/]python(?:\d+(?:\.\d+)*)?\.exe$/i.test(candidate);
}

function findRealPythonInPath() {
  const command = process.platform === 'win32' ? 'where.exe' : 'which';
  const names = process.platform === 'win32' ? ['python'] : ['python3', 'python'];
  for (const name of names) {
    try {
      const output = execFileSync(command, [name], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
      for (const rawLine of output.split(/\r?\n/)) {
        const candidate = rawLine.trim();
        if (!candidate || isWindowsStoreAlias(candidate)) continue;
        if (fs.existsSync(candidate)) return candidate;
      }
    } catch {
      // Ignore missing command and continue fallback chain.
    }
  }
  return null;
}

function findWindowsPythonLauncher() {
  if (process.platform !== 'win32') return null;
  try {
    const output = execFileSync('py', ['-3', '-c', 'import sys; print(sys.executable)'], {
      encoding: 'utf8',
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (output && !isWindowsStoreAlias(output) && fs.existsSync(output)) {
      return output;
    }
  } catch {
    // Windows py launcher not installed.
  }
  return null;
}

function findStandardWindowsPython() {
  if (process.platform !== 'win32') return null;
  const roots = [
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Programs', 'Python') : null,
    'C:\\',
    process.env.ProgramFiles || 'C:\\Program Files',
  ].filter(Boolean);

  const candidates = [];
  for (const baseDir of roots) {
    try {
      for (const entry of fs.readdirSync(baseDir, { withFileTypes: true })) {
        if (!entry.isDirectory() || !/^Python3\d*$/i.test(entry.name)) continue;
        const exe = path.join(baseDir, entry.name, 'python.exe');
        if (fs.existsSync(exe)) candidates.push(exe);
      }
    } catch {
      // Directory unreadable or absent.
    }
  }

  candidates.sort((a, b) => b.localeCompare(a, undefined, { numeric: true, sensitivity: 'base' }));
  return candidates[0] || null;
}

export function resolvePythonExecutable({ repositoryRoot = defaultRepositoryRoot } = {}) {
  const configured = String(process.env.PYTHON || '').trim();
  if (configured) return configured;

  const venvCandidates = process.platform === 'win32'
    ? [
      path.join(repositoryRoot, 'server', '.venv', 'Scripts', 'python.exe'),
      path.join(repositoryRoot, '.venv', 'Scripts', 'python.exe'),
    ]
    : [
      path.join(repositoryRoot, 'server', '.venv', 'bin', 'python'),
      path.join(repositoryRoot, '.venv', 'bin', 'python'),
    ];
  for (const candidate of venvCandidates) {
    if (fs.existsSync(candidate)) return candidate;
  }

  return (
    findRealPythonInPath()
    || findWindowsPythonLauncher()
    || findStandardWindowsPython()
    || (process.platform === 'win32' ? 'python' : 'python3')
  );
}
