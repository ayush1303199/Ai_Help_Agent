const fs = require('node:fs');
const path = require('node:path');

const ALLOWLISTED_EXECUTABLES = Object.freeze([
  'php.exe',
  'composer.bat',
  'composer.phar',
  'mysql.exe',
  'mysqldump.exe',
  'node.exe',
  'npm.cmd',
  'npx.cmd',
  'python.exe',
  'git.exe',
]);

const COMMAND_TO_BINARIES = Object.freeze({
  php: ['php.exe'],
  composer: ['composer.bat', 'composer.phar'],
  mysql: ['mysql.exe'],
  mysqldump: ['mysqldump.exe'],
  node: ['node.exe'],
  npm: ['npm.cmd'],
  npx: ['npx.cmd'],
  python: ['python.exe'],
  python3: ['python.exe'],
  git: ['git.exe'],
});

const SECRET_ENV_NAME_RE = /(?:TOKEN|SECRET|PASSWORD|PASSWD|PRIVATE_KEY|API_KEY|CREDENTIAL|AUTH|DATABASE_URL|^(?:AWS|AZURE|GCP|OPENAI|ANTHROPIC|GEMINI)_)/i;
const SAFE_BASE_ENV_KEYS = Object.freeze([
  'SystemRoot',
  'WINDIR',
  'ComSpec',
  'OS',
  'PATHEXT',
  'NUMBER_OF_PROCESSORS',
  'PROCESSOR_ARCHITECTURE',
  'TEMP',
  'TMP',
  'ProgramFiles',
  'ProgramFiles(x86)',
  'LOCALAPPDATA',
  'APPDATA',
]);

function getCandidateToolchainDirs(env = process.env) {
  const candidates = [];
  const add = (dirPath) => {
    const clean = String(dirPath || '').trim().replace(/^["']|["']$/g, '');
    if (clean) candidates.push(clean);
  };

  const programFiles = env.ProgramFiles || 'C:\\Program Files';
  const localAppData = env.LOCALAPPDATA || '';
  const appData = env.APPDATA || '';

  // Well-known Windows toolchain locations
  add('C:\\xampp\\php');
  add('C:\\xampp\\mysql\\bin');
  add('C:\\php');
  add('C:\\composer');
  add(path.join(programFiles, 'nodejs'));
  add(path.join(programFiles, 'Git', 'cmd'));
  add(path.join(programFiles, 'MySQL', 'MySQL Server 8.4', 'bin'));
  add(path.join(programFiles, 'MySQL', 'MySQL Server 8.0', 'bin'));
  if (appData) {
    add(path.join(appData, 'Composer', 'vendor', 'bin'));
    add(path.join(appData, 'npm'));
  }
  if (localAppData) {
    const pyRoot = path.join(localAppData, 'Programs', 'Python');
    try {
      if (fs.existsSync(pyRoot)) {
        const pyDirs = fs.readdirSync(pyRoot, { withFileTypes: true })
          .filter((d) => d.isDirectory() && /^Python\d+/i.test(d.name))
          .map((d) => d.name)
          .sort()
          .reverse();
        for (const d of pyDirs) add(path.join(pyRoot, d));
      }
    } catch (_) {}
  }

  // Existing PATH entries (filtered later to only dirs containing allowlisted binaries)
  const rawPath = String(env.PATH || env.Path || '');
  for (const seg of rawPath.split(path.delimiter)) {
    add(seg);
  }
  return candidates;
}

function discoverAllowlistedToolchains({ env = process.env, extraDirs = [] } = {}) {
  const candidates = [...(Array.isArray(extraDirs) ? extraDirs : []), ...getCandidateToolchainDirs(env)];
  const seenDirs = new Set();
  const searchedDirs = [];
  const resolvedDirs = [];
  const binaries = {};

  for (const rawDir of candidates) {
    const clean = String(rawDir || '').trim();
    if (!clean) continue;
    const normKey = path.resolve(clean).toLowerCase();
    if (seenDirs.has(normKey)) continue;
    seenDirs.add(normKey);
    searchedDirs.push(clean);

    let dirExists = false;
    try {
      dirExists = fs.existsSync(clean) && fs.statSync(clean).isDirectory();
    } catch (_) {
      dirExists = false;
    }
    if (!dirExists) continue;

    let matchedAny = false;
    for (const exe of ALLOWLISTED_EXECUTABLES) {
      const fullExe = path.join(clean, exe);
      try {
        if (fs.existsSync(fullExe) && fs.statSync(fullExe).isFile()) {
          matchedAny = true;
          if (!binaries[exe]) binaries[exe] = fullExe;
        }
      } catch (_) {}
    }
    if (matchedAny) {
      resolvedDirs.push(clean);
    }
  }

  return {
    resolvedDirs,
    binaries,
    searchedDirs,
    pathString: resolvedDirs.join(path.delimiter),
  };
}

function buildSanitizedSandboxEnv({ baseEnv = process.env, discoveredDirs = [] } = {}) {
  const cleanEnv = {};
  for (const key of SAFE_BASE_ENV_KEYS) {
    const val = baseEnv[key];
    if (typeof val === 'string' && val.length > 0 && !SECRET_ENV_NAME_RE.test(key)) {
      cleanEnv[key] = val;
    }
  }
  const deduped = [];
  const seen = new Set();
  for (const d of [...discoveredDirs, ...String(baseEnv.PATH || baseEnv.Path || '').split(path.delimiter)]) {
    const clean = String(d || '').trim();
    if (!clean) continue;
    const k = clean.toLowerCase();
    if (seen.has(k)) continue;
    if (discoveredDirs.includes(clean) || /^C:\\Windows(?:\\System32)?$/i.test(clean)) {
      seen.add(k);
      deduped.push(clean);
    }
  }
  cleanEnv.PATH = deduped.join(path.delimiter);
  return cleanEnv;
}

function checkRequestedToolchainAvailability(command, discovered) {
  const trimmed = String(command || '').trim();
  if (!trimmed) return { available: true };
  const firstTok = trimmed.split(/\s+/)[0].replace(/^["']|["']$/g, '');
  const baseName = path.basename(firstTok).toLowerCase().replace(/\.(?:exe|cmd|bat)$/i, '');
  const expectedExes = COMMAND_TO_BINARIES[baseName];
  if (!expectedExes) return { available: true };

  const bins = (discovered && discovered.binaries) || {};
  const foundExe = expectedExes.find((exe) => Boolean(bins[exe]));
  if (foundExe) {
    return { available: true, binary: foundExe, resolvedPath: bins[foundExe] };
  }
  return {
    available: false,
    code: 'TOOLCHAIN_NOT_FOUND',
    binary: baseName,
    expectedExecutables: expectedExes,
    resolvedToolchains: bins,
    searchedDirsCount: Array.isArray(discovered?.searchedDirs) ? discovered.searchedDirs.length : 0,
    message: `Toolchain binary '${baseName}' (${expectedExes.join(' / ')}) was not found in allowlisted local toolchain directories.`,
  };
}

module.exports = {
  ALLOWLISTED_EXECUTABLES,
  COMMAND_TO_BINARIES,
  discoverAllowlistedToolchains,
  buildSanitizedSandboxEnv,
  checkRequestedToolchainAvailability,
};
