const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { developer: developerSettings, services } = require('../src/config/runtimeSettings.json');
const { detectProject, PROJECT_MANIFESTS, VERIFICATION_PROFILES } = require('./coding-pipeline/detect/projectDetector.cjs');
const { maskNonCodeSource } = require('./coding-pipeline/investigationWorkflowContract.cjs');
const {
  markProjectProcessIsolationUnavailable,
  requireProjectProcessIsolation,
} = require('./coding-pipeline/projectProcessIsolation.cjs');
const { runWindowsSandboxCommand } = require('./coding-pipeline/windowsSandboxRunner.cjs');

const MAX_FILE_BYTES = developerSettings.maxFileBytes;
const MAX_TARGETED_READ_LINES = 500;
const ON_DEMAND_LARGE_FILE_THRESHOLD = 250;
const ON_DEMAND_PREVIEW_LINES = 120;
const MAX_SEARCH_FILE_BYTES = developerSettings.maxSearchFileBytes;
const MAX_SEARCH_RESULTS = developerSettings.maxSearchResults;
const MAX_SEARCH_FILES = developerSettings.maxSearchFiles;
const MAX_SEARCH_DURATION_MS = developerSettings.investigationSearchTimeoutMs;
const IGNORED_NAMES = new Set(['.git', 'node_modules', 'dist', 'build', '.next', 'coverage', 'logs', 'tmp', 'temp', '.dev-mode-audit.log']);
function isIgnoredName(name) {
  const normalized = String(name || '').toLowerCase();
  return IGNORED_NAMES.has(normalized) || normalized.startsWith('.developer-journal-') || normalized.endsWith('.log');
}
const MAX_COMMAND_DURATION_MS = developerSettings.maxCommandDurationMs;
const MAX_OUTPUT_CHARS = developerSettings.maxOutputChars;
const MAX_RUNTIME_FRAMES = developerSettings.maxRuntimeFrames;
const MAX_RUNTIME_SOURCE_LINES = developerSettings.maxRuntimeSourceLines;
const PROJECT_DISCOVERY_MAX_DEPTH = developerSettings.projectDiscoveryMaxDepth;
const PROJECT_DISCOVERY_TIMEOUT_MS = developerSettings.projectDiscoveryTimeoutMs;
const PROJECT_DISCOVERY_MAX_DIRECTORIES = developerSettings.projectDiscoveryMaxDirectories;
const PROJECT_DISCOVERY_MAX_MATCHES = developerSettings.projectDiscoveryMaxMatches;
const PROJECT_DISCOVERY_EXCLUDED_NAMES = new Set([
  ...IGNORED_NAMES,
  '.ssh',
  '.aws',
  '.azure',
  '.config',
  '.venv',
  'venv',
  'vendor',
  'windows',
  'program files',
  'program files (x86)',
  'programdata',
  'appdata',
  '$recycle.bin',
  'system volume information',
]);
const SAFE_SCRIPT_NAMES = new Set(['lint', 'typecheck', 'test', 'build', 'check', 'validate', 'verify']);
const UNSAFE_SCRIPT_PATTERN = /[;&|<>`]|\$\(|\b(?:npm|npm\.cmd|yarn|pnpm|npx|git|rm|del|erase|format|powershell|cmd|install|publish|deploy|release|commit|push|reset|clean|generate|fix|update|write)\b/i;
const SAFE_COMMAND_PATTERN = /^\s*(?:tsc|eslint|vite|vitest|jest|mocha|ava|biome|webpack|rollup|next)(?:\s|$)/i;
const SAFE_ENV_KEYS = new Set(['PATH', 'PATHEXT', 'SystemRoot', 'SYSTEMROOT', 'ComSpec', 'TEMP', 'TMP', 'HOME', 'USERPROFILE', 'CI']);
const CREDENTIAL_ENV_PATTERN = /(?:key|token|secret|pass|credential|auth|private|cookie|session|client[_-]?secret|access[_-]?id)/i;
const NETWORK_POLICY = Object.freeze({ mode: 'restricted', outbound: 'not-granted-by-verification-layer' });
const WINDOWS_SANDBOX_RESULT_CHANNEL_AUTHENTICATED = false;
const SENSITIVE_NAME_PATTERN = /^(?:\.env(?:\..*)?|\.npmrc|.*\.(?:pem|key|p12|pfx|crt|cer|der)|id_rsa(?:\..*)?)$/i;
const SENSITIVE_DIRECTORY_NAMES = new Set(['.ssh', '.aws', '.azure', '.config']);
const LOW_VALUE_PATH_PATTERN = /(?:^|[\\/])(?:\.idea|assets?|fonts?|vendor|node_modules|dist|build|coverage|tmp|cache)(?:[\\/]|$)|\.(?:ttf|woff2?|eot|map|min\.(?:js|css))$/i;
const CHECK_COMMANDS = {
  'maven-test': { executable: 'mvn', args: ['test'] },
  'maven-build': { executable: 'mvn', args: ['package', '-DskipTests'] },
  'gradle-test': { executable: process.platform === 'win32' ? 'gradlew.bat' : './gradlew', args: ['test'] },
  'gradle-build': { executable: process.platform === 'win32' ? 'gradlew.bat' : './gradlew', args: ['build'] },
  'go-test': { executable: 'go', args: ['test', './...'] },
  'go-vet': { executable: 'go', args: ['vet', './...'] },
  'go-build': { executable: 'go', args: ['build', './...'] },
  'ruby-test': { executable: 'bundle', args: ['exec', 'rspec'] },
  'ruby-lint': { executable: 'rubocop', args: [] },
  'dotnet-test': { executable: 'dotnet', args: ['test', '--no-restore'] },
  'dotnet-build': { executable: 'dotnet', args: ['build', '--no-restore'] },
  'cargo-test': { executable: 'cargo', args: ['test'] },
  'cargo-clippy': { executable: 'cargo', args: ['clippy', '--', '-D', 'warnings'] },
  'cargo-build': { executable: 'cargo', args: ['build'] },
  'python-test': { executable: 'python', args: ['-m', 'pytest'] },
  'python-lint': { executable: 'python', args: ['-m', 'compileall', '-q', '.'] },
};

const PROJECT_STATUSES = Object.freeze({
  ATTACHED: 'PROJECT_ATTACHED',
  DETACHED: 'PROJECT_DETACHED',
  STALE: 'PROJECT_STALE',
  MISSING: 'PROJECT_MISSING',
  INACCESSIBLE: 'PROJECT_INACCESSIBLE',
  RECONNECTING: 'PROJECT_SESSION_RECONNECTING',
  NOT_ATTACHED: 'PROJECT_NOT_ATTACHED',
});

const projectRoots = new Map();
const projectDiscoveryMatches = new Map();
const pendingAttachmentSequences = new Map();
let authoritativeProjectRoot = null;
let authoritativeProjectStatus = PROJECT_STATUSES.NOT_ATTACHED;
let auditDirectory = null;

function sanitizeAttachmentErrorMessage(error, defaultFallback = 'Project directory could not be accessed.') {
  if (!error) return defaultFallback;
  if (error.code === 'ENOENT' || error.code === 'ENOTDIR') {
    return 'The selected project folder could not be found on disk (PROJECT_MISSING).';
  }
  if (error.code === 'EACCES' || error.code === 'EPERM') {
    return 'The selected project folder is not accessible (PROJECT_INACCESSIBLE).';
  }
  const rawMsg = typeof error.message === 'string' ? error.message : String(error);
  if (typeof redactOutput === 'function') {
    return redactOutput(rawMsg).slice(0, 300);
  }
  return rawMsg.replace(/(sk-[A-Za-z0-9_-]{12,}|Bearer\s+[A-Za-z0-9._-]+|(?:api[_-]?key|token|secret|password|credential)\s*[:=]\s*\S+)/gi, '[REDACTED]').slice(0, 300);
}

function projectStatusForFsError(error) {
  return error?.code === 'ENOENT' || error?.code === 'ENOTDIR'
    ? PROJECT_STATUSES.MISSING
    : PROJECT_STATUSES.INACCESSIBLE;
}

function isInsideRoot(root, target) {
  const relative = path.relative(root, target);
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

function isSensitivePath(relativePath) {
  const segments = String(relativePath || '').replace(/\\/g, '/').split('/').filter(Boolean);
  return segments.some((segment) => SENSITIVE_DIRECTORY_NAMES.has(segment.toLowerCase()) || SENSITIVE_NAME_PATTERN.test(segment));
}

function isExcludedDiscoveryPath(target) {
  return path.resolve(target).split(/[\\/]/).filter(Boolean)
    .some((segment) => PROJECT_DISCOVERY_EXCLUDED_NAMES.has(segment.toLowerCase()));
}

function getProjectDiscoveryRoots() {
  const configured = String(process.env.AI_HELP_AGENT_CODING_PROJECT_ROOTS || '')
    .split(path.delimiter)
    .map((entry) => entry.trim())
    .filter(Boolean);

  const candidateRoots = [...configured];

  // Derive roots from current runtime/application context if available
  for (const assignedRoot of projectRoots.values()) {
    if (assignedRoot && typeof assignedRoot === 'string') {
      const parentDir = path.dirname(path.resolve(assignedRoot));
      if (!candidateRoots.includes(parentDir)) candidateRoots.push(parentDir);
    }
  }

  // If no configured roots, include current process working workspace if safe
  if (candidateRoots.length === 0 && process.cwd()) {
    try {
      const cwd = path.resolve(process.cwd());
      const cwdParent = path.dirname(cwd);
      if (!isExcludedDiscoveryPath(cwd) && cwd.toLowerCase() !== path.parse(cwd).root.toLowerCase()) {
        candidateRoots.push(cwd);
      }
      if (!isExcludedDiscoveryPath(cwdParent) && cwdParent.toLowerCase() !== path.parse(cwdParent).root.toLowerCase()) {
        candidateRoots.push(cwdParent);
      }
    } catch {}
  }

  const roots = [];
  for (const entry of candidateRoots) {
    const isNetworkPath = process.platform === 'win32' && /^\\\\/.test(entry);
    if (!path.isAbsolute(entry) || isNetworkPath) {
      throw new Error(`Invalid Coding project discovery root: ${entry}`);
    }
    const root = path.resolve(entry);
    const driveRoot = path.parse(root).root;
    if (root.toLowerCase() === driveRoot.toLowerCase() || isExcludedDiscoveryPath(root)) {
      throw new Error(`Invalid Coding project discovery root: ${root}`);
    }
    if (!roots.some((existing) => existing.toLowerCase() === root.toLowerCase())) roots.push(root);
  }
  return roots;
}

const PROJECT_ROOT_MANIFEST_SIGNATURES = [
  'package.json',
  'composer.json',
  'pom.xml',
  'build.gradle',
  'build.gradle.kts',
  'go.mod',
  'Cargo.toml',
  'requirements.txt',
  'pyproject.toml',
  'Gemfile',
  'artisan',
  'yii',
];

async function findEnclosingProjectRoot(filePath, boundaryRoots = []) {
  const normalizedBoundaries = new Set(boundaryRoots.map((r) => path.resolve(r).toLowerCase()));
  let currentDir = path.resolve(path.dirname(filePath));
  let topCandidate = null;

  while (currentDir) {
    let canonicalCurrent;
    try {
      canonicalCurrent = await fs.realpath(currentDir);
    } catch {
      break;
    }
    const currentLower = canonicalCurrent.toLowerCase();
    if (normalizedBoundaries.has(currentLower) || isExcludedDiscoveryPath(canonicalCurrent)) {
      break;
    }
    const parsed = path.parse(canonicalCurrent);
    if (currentLower === parsed.root.toLowerCase()) {
      break;
    }

    for (const signature of PROJECT_ROOT_MANIFEST_SIGNATURES) {
      try {
        const manifestPath = path.join(canonicalCurrent, signature);
        const stat = await fs.stat(manifestPath);
        if (stat.isFile()) {
          return canonicalCurrent;
        }
      } catch {}
    }

    try {
      const gitPath = path.join(canonicalCurrent, '.git');
      const gitStat = await fs.stat(gitPath);
      if (gitStat.isDirectory() || gitStat.isFile()) {
        return canonicalCurrent;
      }
    } catch {}

    const parent = path.dirname(canonicalCurrent);
    if (parent === canonicalCurrent || normalizedBoundaries.has(parent.toLowerCase())) {
      topCandidate = canonicalCurrent;
      break;
    }
    topCandidate = canonicalCurrent;
    currentDir = parent;
  }

  return topCandidate;
}

async function rankProjectCandidates(candidates, targetName, roots = []) {
  if (!Array.isArray(candidates) || candidates.length <= 1) return Array.isArray(candidates) ? [...candidates] : [];
  const normalizedTarget = String(targetName || '').toLowerCase();
  const scored = await Promise.all(candidates.map(async (candidateRoot) => {
    let score = 0;
    const folderName = path.basename(candidateRoot).toLowerCase();
    if (folderName === normalizedTarget) score += 100;
    for (const signature of PROJECT_ROOT_MANIFEST_SIGNATURES) {
      try {
        const stat = await fs.stat(path.join(candidateRoot, signature));
        if (stat.isFile()) {
          score += 30;
          break;
        }
      } catch {}
    }
    try {
      const entries = await fs.readdir(candidateRoot, { withFileTypes: true });
      const hasStructure = entries.some((e) => e.isDirectory() && !PROJECT_DISCOVERY_EXCLUDED_NAMES.has(e.name.toLowerCase()));
      if (hasStructure) score += 15;
    } catch {}
    const depth = candidateRoot.split(/[\\/]/).filter(Boolean).length;
    score -= depth * 2;
    return { root: candidateRoot, score };
  }));
  scored.sort((a, b) => b.score - a.score || a.root.localeCompare(b.root));
  return scored.map((item) => item.root);
}

async function discoverProjectByName(projectName, ownerWebContentsId) {
  if (ownerWebContentsId === undefined) throw new Error('Developer project ownership is required.');
  const name = typeof projectName === 'string' ? projectName.trim() : '';
  if (!name || name.length > 512) {
    throw new TypeError('Coding project name must be a bounded folder name.');
  }
  const pendingMatches = projectDiscoveryMatches.get(ownerWebContentsId) || [];
  if (path.isAbsolute(name)) {
    const selected = pendingMatches.find((match) => match.toLowerCase() === path.resolve(name).toLowerCase());
    if (!selected) throw new Error('The selected project path was not one of the discovered matches.');
    projectRoots.set(ownerWebContentsId, selected);
    projectDiscoveryMatches.delete(ownerWebContentsId);
    try {
      await validateProjectRoot(ownerWebContentsId);
    } catch (error) {
      projectRoots.delete(ownerWebContentsId);
      throw error;
    }
    return { matches: [selected], projectRoot: selected, roots: [] };
  }
  if (!name || (name !== '*' && (name.length > 128 || name === '.' || name === '..'
    || path.basename(name) !== name || /[<>:"/\\|?*\u0000-\u001f]/.test(name)))) {
    throw new TypeError('Coding project name must be a bounded folder name.');
  }

  const roots = getProjectDiscoveryRoots();
  const deadline = Date.now() + PROJECT_DISCOVERY_TIMEOUT_MS;
  const targetName = name.toLowerCase();
  const matches = new Set();
  const queue = [];
  const visitedDirectories = new Set();
  let timedOut = false;
  let directoryLimitReached = false;
  const inaccessible = new Set(['ENOENT', 'EACCES', 'EPERM', 'ENOTDIR', 'ELOOP']);

  for (const root of roots) {
    if (Date.now() >= deadline) {
      timedOut = true;
      break;
    }
    try {
      const canonicalRoot = await fs.realpath(root);
      if (isExcludedDiscoveryPath(canonicalRoot)) continue;
      const stat = await fs.stat(canonicalRoot);
      if (!stat.isDirectory()) continue;
      const rootKey = canonicalRoot.toLowerCase();
      if (!visitedDirectories.has(rootKey)) {
        visitedDirectories.add(rootKey);
        queue.push({ directory: canonicalRoot, depth: 0 });
      }
    } catch (error) {
      if (!inaccessible.has(error.code)) throw error;
    }
  }

  while (queue.length) {
    if (Date.now() >= deadline) {
      timedOut = true;
      break;
    }
    if (visitedDirectories.size >= PROJECT_DISCOVERY_MAX_DIRECTORIES) {
      directoryLimitReached = true;
      break;
    }
    const current = queue.shift();
    if (current.depth >= PROJECT_DISCOVERY_MAX_DEPTH) continue;

    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) {
      timedOut = true;
      break;
    }
    let timer;
    let entries;
    try {
      entries = await Promise.race([
        fs.readdir(current.directory, { withFileTypes: true }),
        new Promise((resolve) => { timer = setTimeout(() => resolve(null), remainingMs); }),
      ]);
    } catch (error) {
      if (!inaccessible.has(error.code)) throw error;
      continue;
    } finally {
      if (timer) clearTimeout(timer);
    }
    if (!entries) {
      timedOut = true;
      break;
    }

    for (const entry of entries) {
      if (Date.now() >= deadline) {
        timedOut = true;
        break;
      }
      const entryNameLower = entry.name.toLowerCase();
      if (PROJECT_DISCOVERY_EXCLUDED_NAMES.has(entryNameLower)) continue;

      let isDirectory = entry.isDirectory();
      let isFile = entry.isFile();
      if (!isDirectory && !isFile) {
        try {
          const entryStat = await fs.stat(path.join(current.directory, entry.name));
          isDirectory = entryStat.isDirectory();
          isFile = entryStat.isFile();
        } catch {
          continue;
        }
      }

      const candidatePath = path.join(current.directory, entry.name);

      if (isDirectory) {
        let canonicalCandidate;
        try {
          canonicalCandidate = await fs.realpath(candidatePath);
        } catch (error) {
          if (!inaccessible.has(error.code)) throw error;
          continue;
        }
        if (isExcludedDiscoveryPath(canonicalCandidate)) continue;

        if (targetName === '*' || entryNameLower === targetName) {
          try {
            const stat = await fs.stat(canonicalCandidate);
            if (stat.isDirectory()) {
              if (targetName === '*') {
                let hasManifest = false;
                for (const signature of PROJECT_ROOT_MANIFEST_SIGNATURES) {
                  try {
                    const s = await fs.stat(path.join(canonicalCandidate, signature));
                    if (s.isFile()) { hasManifest = true; break; }
                  } catch {}
                }
                if (hasManifest) matches.add(canonicalCandidate);
              } else {
                matches.add(canonicalCandidate);
              }
            }
          } catch (error) {
            if (!inaccessible.has(error.code)) throw error;
          }
        }

        if (current.depth + 1 < PROJECT_DISCOVERY_MAX_DEPTH) {
          const canonicalKey = canonicalCandidate.toLowerCase();
          if (!visitedDirectories.has(canonicalKey)) {
            visitedDirectories.add(canonicalKey);
            queue.push({ directory: canonicalCandidate, depth: current.depth + 1 });
          }
        }
      } else if (isFile) {
        if (entryNameLower === targetName) {
          try {
            const enclosingRoot = await findEnclosingProjectRoot(candidatePath, roots);
            if (enclosingRoot) {
              const canonicalRoot = await fs.realpath(enclosingRoot);
              const stat = await fs.stat(canonicalRoot);
              if (stat.isDirectory() && !isExcludedDiscoveryPath(canonicalRoot)) {
                matches.add(canonicalRoot);
              }
            }
          } catch (error) {
            if (!inaccessible.has(error.code)) throw error;
          }
        }
      }
    }
  }

  if (timedOut || directoryLimitReached) {
    projectDiscoveryMatches.delete(ownerWebContentsId);
    return {
      matches: [...matches].sort().slice(0, PROJECT_DISCOVERY_MAX_MATCHES),
      projectRoot: null,
      roots,
      timedOut,
      directoryLimitReached,
    };
  }

  const foundUnsorted = [...matches].slice(0, PROJECT_DISCOVERY_MAX_MATCHES);
  const found = await rankProjectCandidates(foundUnsorted, name, roots);
  const projectRoot = found.length === 1 ? found[0] : null;
  if (projectRoot) {
    projectDiscoveryMatches.delete(ownerWebContentsId);
    projectRoots.set(ownerWebContentsId, projectRoot);
    try {
      await validateProjectRoot(ownerWebContentsId);
      await setAuthoritativeProject(projectRoot, ownerWebContentsId);
    } catch (error) {
      projectRoots.delete(ownerWebContentsId);
      throw error;
    }
  } else if (found.length > 1) {
    projectDiscoveryMatches.set(ownerWebContentsId, found);
  } else {
    projectDiscoveryMatches.delete(ownerWebContentsId);
  }

  if (process.env.DEBUG || process.env.AI_HELP_AGENT_LOG_DISCOVERY) {
    console.log(`[CODING DISCOVERY] target=${name} visitedDirectories=${visitedDirectories.size} candidates=${matches.size} selectedProject=${projectRoot || 'none'}`);
  }

  return { matches: found, projectRoot, roots, timedOut: false, directoryLimitReached: false };
}

async function realPathOrParent(target) {
  try {
    return await fs.realpath(target);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    const parent = path.dirname(target);
    if (parent === target) throw error;
    return path.join(await realPathOrParent(parent), path.basename(target));
  }
}

async function resolveWithinRoot(root, requestedPath = '.') {
  const canonicalRoot = await fs.realpath(root);
  if (typeof requestedPath !== 'string' || path.isAbsolute(requestedPath)) {
    throw new Error('Access denied: project paths must be relative.');
  }
  const requested = path.resolve(canonicalRoot, requestedPath || '.');
  const realTarget = await realPathOrParent(requested);
  if (!isInsideRoot(canonicalRoot, realTarget)) {
    throw new Error('Access denied: the requested path is outside the selected project.');
  }
  const relative = path.relative(canonicalRoot, realTarget);
  if (isSensitivePath(relative)) throw new Error('Access denied: sensitive project files are not available to the Coding Agent.');
  return { root: canonicalRoot, target: realTarget };
}

async function resolveReadOnlyWithinRoot(root, requestedPath = '.') {
  const canonicalRoot = await fs.realpath(root);
  if (typeof requestedPath !== 'string' || path.isAbsolute(requestedPath)) {
    throw new Error('Access denied: project paths must be relative.');
  }
  const cleanLexical = String(requestedPath || '.').replace(/\\/g, '/').trim().replace(/^(?:\.\/)+/, '') || '.';
  if (cleanLexical.split('/').includes('..')) {
    throw new Error('Access denied: path traversal is not allowed.');
  }
  const requested = path.resolve(canonicalRoot, cleanLexical);
  if (!isInsideRoot(canonicalRoot, requested)) {
    throw new Error('Access denied: the requested path is outside the selected project.');
  }
  const lexicalRel = path.relative(canonicalRoot, requested);
  if (isSensitivePath(lexicalRel) || /(?:^|[\\/])\.git(?:[\\/]|$)/i.test(lexicalRel)) {
    throw new Error('Access denied: sensitive project files are not available to the Coding Agent.');
  }
  const realTarget = await realPathOrParent(requested);
  const insideWorkspace = isInsideRoot(canonicalRoot, realTarget);
  const isVendorPackageLink = /^vendor[\\/][^\\/]+(?:[\\/]|$)/i.test(lexicalRel);
  if (!insideWorkspace && !isVendorPackageLink) {
    throw new Error('Access denied: the requested path is outside the selected project.');
  }
  if (insideWorkspace) {
    const relative = path.relative(canonicalRoot, realTarget);
    if (isSensitivePath(relative) || /(?:^|[\\/])\.git(?:[\\/]|$)/i.test(relative)) {
      throw new Error('Access denied: sensitive project files are not available to the Coding Agent.');
    }
  } else if (isSensitivePath(path.basename(realTarget))) {
    throw new Error('Access denied: sensitive project files are not available to the Coding Agent.');
  }
  return { root: canonicalRoot, target: realTarget, lexicalRelative: lexicalRel.replace(/\\/g, '/') || '.' };
}

function normalizeScopedProjectPath(root, scope, requestedPath) {
  if (typeof requestedPath !== 'string' || requestedPath.length > 512 || path.isAbsolute(requestedPath)) {
    throw new TypeError('Coding Agent tool path must be a bounded relative path.');
  }
  const clean = requestedPath.replace(/\\/g, '/').trim().replace(/^(?:\.\/)+/, '') || '.';
  if (clean.split('/').includes('..')) throw new Error('Coding Agent tool path traversal is denied.');
  const normalizedScope = String(scope || '.').replace(/\\/g, '/').replace(/\/+$/, '') || '.';
  const scopePath = path.resolve(root, normalizedScope);
  const alreadyScoped = normalizedScope === '.'
    || clean === normalizedScope
    || clean.startsWith(`${normalizedScope}/`);
  const requested = path.resolve(
    root,
    clean === '.' ? normalizedScope : alreadyScoped ? clean : path.join(normalizedScope, clean),
  );
  const relativeToScope = path.relative(scopePath, requested);
  if (relativeToScope === '..' || relativeToScope.startsWith(`..${path.sep}`) || path.isAbsolute(relativeToScope)) {
    throw new Error('Coding Agent tool path is outside the selected scope.');
  }
  const relativeToRoot = path.relative(root, requested);
  if (relativeToRoot === '..' || relativeToRoot.startsWith(`..${path.sep}`) || path.isAbsolute(relativeToRoot)) {
    throw new Error('Coding Agent tool path is outside the selected project.');
  }
  return relativeToRoot.replace(/\\/g, '/') || '.';
}

function assertProjectOwner(ownerWebContentsId) {
  if (ownerWebContentsId === undefined) {
    const err = new Error('Developer project owner is required.');
    err.code = 'PROJECT_NOT_ATTACHED';
    throw err;
  }
  if (authoritativeProjectStatus === PROJECT_STATUSES.DETACHED) {
    const err = new Error('Developer project is detached (PROJECT_DETACHED).');
    err.code = 'PROJECT_DETACHED';
    throw err;
  }
  let assignedRoot = projectRoots.get(ownerWebContentsId);
  if (!assignedRoot && projectRoots.size > 0) {
    const err = new Error('Developer project access is not owned by this renderer session.');
    err.code = 'PROJECT_NOT_OWNED';
    throw err;
  }
  if (!assignedRoot && projectRoots.size === 0 && authoritativeProjectRoot && authoritativeProjectStatus === PROJECT_STATUSES.ATTACHED) {
    assignedRoot = authoritativeProjectRoot;
    projectRoots.set(ownerWebContentsId, assignedRoot);
  }
  if (!assignedRoot) {
    const err = new Error('Developer project access is not owned by this renderer session.');
    err.code = 'PROJECT_NOT_ATTACHED';
    throw err;
  }
  const fsSync = require('node:fs');
  try {
    const stat = fsSync.statSync(assignedRoot);
    if (!stat.isDirectory()) {
      authoritativeProjectStatus = PROJECT_STATUSES.MISSING;
      const err = new Error(`Developer project directory does not exist on disk (PROJECT_MISSING): ${assignedRoot}`);
      err.code = 'PROJECT_MISSING';
      throw err;
    }
  } catch (err) {
    if (err.code === 'PROJECT_MISSING') throw err;
    authoritativeProjectStatus = projectStatusForFsError(err);
    const statusError = new Error(
      authoritativeProjectStatus === PROJECT_STATUSES.MISSING
        ? `Developer project directory does not exist on disk (${authoritativeProjectStatus}): ${assignedRoot}`
        : `Developer project directory is inaccessible (${authoritativeProjectStatus}): ${assignedRoot}`,
    );
    statusError.code = authoritativeProjectStatus;
    throw statusError;
  }
  return assignedRoot;
}

async function validateProjectRoot(ownerWebContentsId) {
  assertProjectOwner(ownerWebContentsId);
  const root = projectRoots.get(ownerWebContentsId) || authoritativeProjectRoot;
  if (!root) {
    const err = new Error('No project folder selected.');
    err.code = 'PROJECT_NOT_ATTACHED';
    throw err;
  }
  try {
    const resolvedRoot = await fs.realpath(root);
    const stat = await fs.stat(resolvedRoot);
    if (!stat.isDirectory()) {
      authoritativeProjectStatus = PROJECT_STATUSES.MISSING;
      const err = new Error(`Invalid project path (PROJECT_MISSING): ${root}`);
      err.code = 'PROJECT_MISSING';
      throw err;
    }
    return resolvedRoot;
  } catch (err) {
    authoritativeProjectStatus = projectStatusForFsError(err);
    const error = new Error(`Invalid project path (${authoritativeProjectStatus}): ${err.message}`);
    error.code = authoritativeProjectStatus;
    throw error;
  }
}

function appendAudit(root, tool, target, result, { throwOnFailure = false } = {}) {
  const destination = auditDirectory || path.join(os.homedir(), '.ai-help-agent', 'developer-audit');
  const rootKey = crypto.createHash('sha256').update(path.resolve(root)).digest('hex');
  return fs.appendFile(
    path.join(destination, `${rootKey}.jsonl`),
    `${new Date().toISOString()}\ttool=${tool}\ttarget=${JSON.stringify(target)}\tresult=${result}\n`,
    'utf8',
  ).catch(async (error) => {
    if (error.code !== 'ENOENT') {
      console.error(`[DEVELOPER_AUDIT] Failed to append audit event: ${error.message}`);
      if (throwOnFailure) throw error;
      return;
    }
    try {
      await fs.mkdir(destination, { recursive: true });
      await fs.appendFile(
        path.join(destination, `${rootKey}.jsonl`),
        `${new Date().toISOString()}\ttool=${tool}\ttarget=${JSON.stringify(target)}\tresult=${result}\n`,
        'utf8',
      );
    } catch (writeError) {
      console.error(`[DEVELOPER_AUDIT] Failed to initialize audit storage: ${writeError.message}`);
      if (throwOnFailure) throw writeError;
    }
  });
}

async function resolveProjectPath(relativePath = '.', ownerWebContentsId) {
  const root = await validateProjectRoot(ownerWebContentsId);
  return resolveWithinRoot(root, relativePath);
}

async function resolveReadOnlyProjectPath(relativePath = '.', ownerWebContentsId) {
  const root = await validateProjectRoot(ownerWebContentsId);
  return resolveReadOnlyWithinRoot(root, relativePath);
}

async function resolveProjectScope(ownerWebContentsId, relativePath = '.') {
  const requested = String(relativePath || '.').trim() || '.';
  const resolved = await resolveProjectPath(requested, ownerWebContentsId);
  const stat = await fs.stat(resolved.target);
  if (!stat.isDirectory()) throw new Error('Proposal scope must be a directory.');
  return path.relative(resolved.root, resolved.target).replace(/\\/g, '/') || '.';
}

async function chooseProjectFolder(dialog, ownerWebContentsId, parentWindow = null) {
  if (ownerWebContentsId === undefined) throw new Error('Developer project ownership is required.');
  const previousRoot = (ownerWebContentsId !== null && projectRoots.get(ownerWebContentsId)) || authoritativeProjectRoot || null;
  const previousStatus = authoritativeProjectStatus;
  const scaffoldPath = previousRoot || process.cwd() || require('node:os').homedir();
  const options = {
    title: 'Select project folder',
    defaultPath: scaffoldPath,
    properties: ['openDirectory'],
  };
  const result = parentWindow && !parentWindow.isDestroyed()
    ? await dialog.showOpenDialog(parentWindow, options)
    : await dialog.showOpenDialog(options);
  if (result.canceled || !result.filePaths || !result.filePaths[0]) {
    return { canceled: true, status: previousStatus, projectRoot: previousRoot };
  }

  const seq = (pendingAttachmentSequences.get(ownerWebContentsId) || 0) + 1;
  pendingAttachmentSequences.set(ownerWebContentsId, seq);

  try {
    const selectedRoot = await fs.realpath(result.filePaths[0]);
    const stat = await fs.stat(selectedRoot);
    if (!stat.isDirectory()) {
      return {
        canceled: false,
        status: PROJECT_STATUSES.MISSING,
        projectRoot: null,
        previousProjectRoot: previousRoot,
        reason: 'Selected project path is not a directory.',
        code: 'VALIDATION_FAILED',
      };
    }
    if (pendingAttachmentSequences.get(ownerWebContentsId) !== seq) {
      return {
        canceled: false,
        status: PROJECT_STATUSES.STALE,
        projectRoot: null,
        previousProjectRoot: previousRoot,
        reason: 'Project attachment was superseded by a newer selection.',
        code: 'STALE_OPERATION',
      };
    }
    await setAuthoritativeProject(selectedRoot, ownerWebContentsId);
    if (pendingAttachmentSequences.get(ownerWebContentsId) !== seq) {
      return {
        canceled: false,
        status: PROJECT_STATUSES.STALE,
        projectRoot: null,
        previousProjectRoot: previousRoot,
        reason: 'Project attachment was superseded by a newer selection.',
        code: 'STALE_OPERATION',
      };
    }
    return { canceled: false, status: PROJECT_STATUSES.ATTACHED, projectRoot: selectedRoot };
  } catch (err) {
    const status = projectStatusForFsError(err);
    return {
      canceled: false,
      status,
      projectRoot: null,
      previousProjectRoot: previousRoot,
      reason: sanitizeAttachmentErrorMessage(err),
      code: 'VALIDATION_FAILED',
    };
  }
}

async function listDirectory(relativePath = '.', ownerWebContentsId) {
  const { root, target } = await resolveReadOnlyProjectPath(relativePath, ownerWebContentsId);
  const stat = await fs.stat(target);
  if (!stat.isDirectory()) throw new Error('The requested path is not a directory.');
  const entries = await fs.readdir(target, { withFileTypes: true });
  const result = await Promise.all(entries
    .filter((entry) => !isIgnoredName(entry.name) && !isSensitivePath(entry.name))
    .map(async (entry) => {
      let isDirectory = entry.isDirectory();
      let itemStat = null;
      try {
        itemStat = await fs.stat(path.join(target, entry.name));
        if (entry.isSymbolicLink()) isDirectory = itemStat.isDirectory();
      } catch {}
      const item = { name: entry.name, type: isDirectory ? 'directory' : 'file' };
      if (itemStat) {
        item.lastModified = itemStat.mtime.toISOString();
        if (!isDirectory && itemStat.isFile()) {
          item.size = itemStat.size;
        }
      }
      return item;
    }));
  result.sort((a, b) => a.type.localeCompare(b.type) || a.name.localeCompare(b.name));
  await appendAudit(root, 'list_directory', relativePath, 'success');
  return result;
}

async function readFile(relativePath, ownerWebContentsId, options = {}) {
  const { root, target } = await resolveReadOnlyProjectPath(relativePath, ownerWebContentsId);
  const stat = await fs.stat(target);
  if (!stat.isFile()) throw new Error('The requested path is not a file.');
  if (stat.size > MAX_FILE_BYTES) throw new Error(`File is too large to read (${Math.floor(MAX_FILE_BYTES / 1024)}KB limit).`);
  const content = await fs.readFile(target, 'utf8');
  const lines = content.split(/\r?\n/);
  const hasTargetedRange = options.startLine !== undefined || options.endLine !== undefined;
  let resultContent = content;
  let lineRange = { startLine: 1, endLine: lines.length, totalLines: lines.length, complete: true };
  if (hasTargetedRange) {
    const startLine = options.startLine === undefined ? 1 : options.startLine;
    const endLine = options.endLine === undefined ? lines.length : options.endLine;
    if (!Number.isInteger(startLine) || !Number.isInteger(endLine)
      || startLine < 1 || endLine < startLine
      || endLine - startLine + 1 > MAX_TARGETED_READ_LINES) {
      throw new Error(`Targeted reads require a valid range of at most ${MAX_TARGETED_READ_LINES} lines.`);
    }
    if (startLine > lines.length) throw new Error('Targeted read starts beyond the end of the source file.');
    const boundedEnd = Math.min(endLine, lines.length);
    resultContent = lines.slice(startLine - 1, boundedEnd).join('\n');
    lineRange = {
      startLine,
      endLine: boundedEnd,
      totalLines: lines.length,
      complete: startLine === 1 && boundedEnd === lines.length,
    };
  } else if (lines.length > ON_DEMAND_LARGE_FILE_THRESHOLD) {
    const previewLines = lines.slice(0, ON_DEMAND_PREVIEW_LINES);
    resultContent = previewLines.map((line, idx) => `${idx + 1}: ${line}`).join('\n');
    lineRange = {
      startLine: 1,
      endLine: previewLines.length,
      totalLines: lines.length,
      complete: false,
    };
    const result = {
      path: relativePath,
      content: resultContent,
      lineRange,
      totalLines: lines.length,
      truncatedForOnDemand: true,
      hint: `File has ${lines.length} lines. Use view_code_item(path, symbol) or read_file(path, startLine, endLine) to fetch only the exact code section you need.`,
    };
    await appendAudit(root, 'read_file', relativePath, 'success');
    return result;
  }
  const result = { path: relativePath, content: resultContent, lineRange };
  await appendAudit(root, 'read_file', relativePath, 'success');
  return result;
}

async function searchCode(query, ownerWebContentsId, relativeScope = '.') {
  let rawQuery = typeof query === 'string' ? query.trim() : '';
  if (rawQuery.includes('*') && !/[[\]()+?{}^$\\|]/.test(rawQuery)) {
    const stripped = rawQuery.replace(/^\*+|\*+$/g, '').trim();
    if (stripped) rawQuery = stripped;
  }
  const queryLower = rawQuery.toLowerCase();
  if (!queryLower) throw new Error('Search query is required.');
  const root = await validateProjectRoot(ownerWebContentsId);
  let scope = String(relativeScope || '.').trim() || '.';
  let scopeTarget = await resolveReadOnlyProjectPath(scope, ownerWebContentsId);
  const scopeStat = await fs.stat(scopeTarget.target);
  if (!scopeStat.isDirectory()) {
    scope = path.dirname(scope);
    scopeTarget = await resolveReadOnlyProjectPath(scope, ownerWebContentsId);
    if (!(await fs.stat(scopeTarget.target)).isDirectory()) throw new Error('Search scope must be a directory.');
  }
  const results = [];
  let filesVisited = 0;
  const searchDeadline = Date.now() + Math.max(1000, Number(MAX_SEARCH_DURATION_MS) || 15000);
  let timeBudgetExceeded = false;
  const searchStopped = () => {
    if (Date.now() >= searchDeadline) timeBudgetExceeded = true;
    return timeBudgetExceeded || filesVisited >= MAX_SEARCH_FILES;
  };

  const queryTokens = rawQuery
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/[_\-/.\\]+/g, ' ')
    .toLowerCase()
    .split(/\s+/)
    .filter((t) => t.length > 1);
  const normalizedQueryText = rawQuery.replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2').replace(/[_\-/.\\]+/g, ' ').replace(/\s+/g, ' ').trim();
  const foldedQueryText = normalizedQueryText.toLowerCase();

  const visitedDirs = new Set();
  async function walk(relativeDirectory, allowVendor = false) {
    if (searchStopped()) return;
    let directory;
    try {
      directory = await resolveReadOnlyProjectPath(relativeDirectory, ownerWebContentsId);
    } catch {
      return;
    }
    if (visitedDirs.has(directory.target)) return;
    visitedDirs.add(directory.target);
    let entries = [];
    try {
      entries = await fs.readdir(directory.target, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (searchStopped()) return;
      const childRelative = relativeDirectory === '.' ? entry.name : path.join(relativeDirectory, entry.name);
      if (isIgnoredName(entry.name) || isSensitivePath(childRelative)) continue;
      if (!allowVendor && LOW_VALUE_PATH_PATTERN.test(childRelative)) continue;
      if (allowVendor && /(?:^|[\\/])(?:\.idea|assets?|fonts?|node_modules|dist|build|coverage|tmp|cache)(?:[\\/]|$)|\.(?:ttf|woff2?|eot|map|min\.(?:js|css))$/i.test(childRelative)) continue;
      let isDir = entry.isDirectory();
      let isFile = entry.isFile();
      if (entry.isSymbolicLink()) {
        try {
          const linkRes = await resolveReadOnlyProjectPath(childRelative, ownerWebContentsId);
          const linkStat = await fs.stat(linkRes.target);
          isDir = linkStat.isDirectory();
          isFile = linkStat.isFile();
        } catch {
          continue;
        }
      }
      if (isDir) {
        if (entry.name.toLowerCase().includes(queryLower)) {
          results.push({
            path: childRelative.replace(/\\/g, '/'),
            line: 0,
            text: entry.name,
            matchType: 'directory',
            score: 120,
          });
        }
        await walk(childRelative, allowVendor);
        continue;
      }

      if (!isFile) continue;
      filesVisited += 1;
      const target = await resolveReadOnlyProjectPath(childRelative, ownerWebContentsId);
      const stat = await fs.stat(target.target);
      const normalizedPath = childRelative.replace(/\\/g, '/').toLowerCase();
      const normalizedEntryName = entry.name.toLowerCase();
      const nameMatch = normalizedEntryName.includes(queryLower);
      const normalizedName = entry.name
        .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
        .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
        .replace(/[_\-/.\\]+/g, ' ')
        .toLowerCase();
      const normalizedFullPath = childRelative
        .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
        .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
        .replace(/[_\-/.\\]+/g, ' ')
        .toLowerCase();
      const filenameTerms = queryTokens.filter((token) => normalizedName.includes(token)).length;
      const pathTerms = queryTokens.filter((token) => normalizedFullPath.includes(token)).length;
      const multiTokenMatch = queryTokens.length > 1 && pathTerms === queryTokens.length;
      const rolePathMatch = /(?:controllers?|handlers?|routes?|services?|models?|modules?)/i.test(normalizedPath);
      const pathRelevance = pathTerms * 18 + (rolePathMatch ? 24 : 0);
      const pathSegmentMatch = queryTokens.length === 1
        && queryTokens[0].length >= 3
        && normalizedPath.split('/').slice(0, -1).some((seg) => seg === queryTokens[0])
        && /(?:controller|service|handler|model|route|view|form|api|repo)/i.test(normalizedEntryName);
      const hasStructuralIntent = queryTokens.some((t) => (
        ['action', 'method', 'function', 'func', 'fn', 'handler', 'controller', 'service', 'class'].includes(t)
      )) || /^(?:action[A-Z]|handle[A-Z]|get[A-Z]|post[A-Z]|def_|fn_|func_)/.test(rawQuery);
      const isViewOrTemplate = /(?:[\/\\]views?[\/\\]|[\/\\]templates?[\/\\]|[\/\\]tpl[\/\\]|\.(?:phtml|blade\.php|twig|html)$)/i.test(childRelative);
      const declarationPattern = /^\s*(?:(?:export|abstract|final|public|private|protected|static|async)\s+)*(?:class|interface|trait|enum|function|def|fn|func|sub)?\s*(?:[A-Za-z_$][\w$]*\s+)?([A-Za-z_$][\w$]*)\s*\(/i;
      const queryPathNormalized = rawQuery.replace(/\\/g, '/').toLowerCase();
      const pathMatch = normalizedPath.includes(queryLower)
        || normalizedPath.endsWith('/' + queryLower)
        || (queryPathNormalized.includes('/') && normalizedPath.includes(queryPathNormalized));
      const filenameCandidate = nameMatch
        || pathMatch
        || (queryTokens.length > 0 && filenameTerms === queryTokens.length)
        || multiTokenMatch
        || pathSegmentMatch;
      if (filenameCandidate) {
        results.push({
          path: childRelative,
          line: 0,
          text: entry.name,
          matchType: 'filename',
          score: (pathMatch ? 150 : (nameMatch ? 120 : 0))
            + (filenameTerms === queryTokens.length ? 80 : filenameTerms * 20)
            + (multiTokenMatch ? 35 : 0)
            + (pathSegmentMatch ? 25 : 0)
            + (rolePathMatch ? 24 : 0),
        });
      }
      if (stat.size > MAX_SEARCH_FILE_BYTES) continue;
      const content = await fs.readFile(target.target, 'utf8');
      const lines = content.split(/\r?\n/);
      let executableLines = null;
      let matchingLines = 0;
      lines.forEach((line, lineIndex) => {
        if (matchingLines >= 3) return;
        const normalizedLine = line
          .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
          .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
          .replace(/[_\-/.\\]+/g, ' ')
          .toLowerCase();
        const matchedTerms = queryTokens.filter((token) => normalizedLine.includes(token)).length;
        const exactMatch = line.toLowerCase().includes(rawQuery.toLowerCase())
          || normalizedLine.includes(foldedQueryText);
        if (exactMatch || (matchedTerms > 0 && (queryTokens.length === 1 || matchedTerms === queryTokens.length))) {
          matchingLines += 1;
          executableLines ||= maskNonCodeSource(content, childRelative).split(/\r?\n/);
          const isDeclaration = declarationPattern.test(executableLines[lineIndex] || '');
          results.push({
            path: childRelative,
            line: lineIndex + 1,
            text: line.slice(0, 240),
            matchType: isDeclaration ? 'definition' : 'content',
            score: (exactMatch ? 100 : 0)
              + (matchedTerms === queryTokens.length ? 50 : matchedTerms * 15)
              + (isDeclaration ? 30 : 0)
              + (/(?:route|router|path|url|endpoint)/i.test(line) ? 10 : 0)
              + pathRelevance,
          });
        }
      });
    }
  }

  const explicitVendorScope = /(?:^|[\\/])vendor(?:[\\/]|$)/i.test(scope);
  await walk(scope, explicitVendorScope);
  if (results.length === 0 && !explicitVendorScope) {
    try {
      const vendorScope = scope === '.' ? 'vendor' : path.join(scope, 'vendor');
      const vendorTarget = await resolveReadOnlyProjectPath(vendorScope, ownerWebContentsId);
      if ((await fs.stat(vendorTarget.target)).isDirectory()) {
        await walk(vendorScope, true);
      }
    } catch {}
  }
  if (results.length === 0 && queryTokens.length > 0) {
    async function addScopeFallback(relativeDirectory, depth = 0) {
      if (depth > 6 || results.length >= 40 || searchStopped()) return;
      const directory = await resolveReadOnlyProjectPath(relativeDirectory, ownerWebContentsId);
      const entries = await fs.readdir(directory.target, { withFileTypes: true });
      for (const entry of entries) {
        if (results.length >= 40 || searchStopped() || isIgnoredName(entry.name) || isSensitivePath(entry.name)) continue;
        const childRelative = relativeDirectory === '.' ? entry.name : path.join(relativeDirectory, entry.name);
        if (LOW_VALUE_PATH_PATTERN.test(childRelative)) continue;
        if (entry.isDirectory()) {
          if (depth < 4) await addScopeFallback(childRelative, depth + 1);
          continue;
        }
        const normalizedChild = childRelative.replace(/\\/g, '/').toLowerCase();
        const nonGenericTokens = queryTokens.filter((tok) => !['module', 'modules', 'app', 'apps', 'file', 'files', 'code'].includes(tok));
        const effectiveTokens = nonGenericTokens.length > 0 ? nonGenericTokens : queryTokens;
        if (entry.isFile()
          && effectiveTokens.some((tok) => tok.length >= 3 && normalizedChild.includes(tok))
          && /(?:controllers?|models?|views?|services?|modules?|components?|routes?|handlers?|api)/i.test(normalizedChild)) {
          const normalizedChildFolded = childRelative.replace(/([a-z0-9])([A-Z])/g, '$1 $2')
            .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
            .replace(/[_\-/.\\]+/g, ' ').toLowerCase();
          const matchedTerms = queryTokens.filter((token) => normalizedChildFolded.includes(token)).length;
          results.push({
            path: childRelative,
            line: 0,
            text: entry.name,
            matchType: 'scope-fallback',
            relationship: 'scope',
            score: matchedTerms * 20 + (/(?:controllers?|models?|views?|services?|modules?|components?|routes?|handlers?|api)/i.test(normalizedChild) ? 15 : 0),
          });
        }
      }
    }
    await addScopeFallback(scope);
  }
  results.sort((left, right) => (right.score || 0) - (left.score || 0)
    || left.path.localeCompare(right.path)
    || left.line - right.line);
  const truncatedResults = results.slice(0, MAX_SEARCH_RESULTS);
  const result = {
    query,
    scope,
    results: truncatedResults,
    filesVisited,
    truncated: results.length > MAX_SEARCH_RESULTS || filesVisited >= MAX_SEARCH_FILES || timeBudgetExceeded,
    stopReason: timeBudgetExceeded ? 'TIME_BUDGET' : filesVisited >= MAX_SEARCH_FILES ? 'FILE_LIMIT' : null,
  };
  await appendAudit(root, 'search_code', `${scope}:${query}`, 'success');
  return result;
}

function limitOutput(value) {
  const text = String(value || '');
  if (text.length <= MAX_OUTPUT_CHARS) return text;
  const head = Math.floor(MAX_OUTPUT_CHARS * 0.7);
  const tail = MAX_OUTPUT_CHARS - head;
  return `${text.slice(0, head)}\n... output truncated ...\n${text.slice(-tail)}`;
}
function redactOutput(value) {
  return limitOutput(value).replace(/(sk-[A-Za-z0-9_-]{12,}|Bearer\s+[A-Za-z0-9._-]+|(?:api[_-]?key|token|secret|password|credential)\s*[:=]\s*\S+|\$_(?:ENV|SERVER)\s*\[[^\]]+\]\s*=>\s*[^\r\n]+)/gi, '[REDACTED]');
}
function redactRuntimeValue(value, key = '') {
  if (CREDENTIAL_ENV_PATTERN.test(key) || /authorization|cookie|session|^\$_(?:env|server)$/i.test(key)) return '[REDACTED]';
  if (Array.isArray(value)) return value.slice(0, 20).map((item) => redactRuntimeValue(item, key));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).slice(0, 40).map(([childKey, childValue]) => [childKey, redactRuntimeValue(childValue, childKey)]));
  }
  return redactOutput(String(value ?? '')).slice(0, 1000);
}
function parseRuntimeFailure(output) {
  const text = String(output || '');
  const frames = [];
  const seen = new Set();
  const patterns = [
    /(?:at\s+(?:[^()\r\n]+\s+\()?|File\s+["'])([A-Za-z]:[\\/][^()\r\n"']+|\/[^()\r\n"']+|[^()\s:"']+\.[cm]?[jt]sx?|[^()\s:"']+\.py):(\d+)(?::(\d+))?/g,
    /File\s+["']([^"']+)["'],\s*line\s+(\d+)/g,
    /(?:PHP\s+(?:Fatal error|Parse error|Warning|Notice):.*?\s+in\s+|#\d+\s+)([A-Za-z]:[\\/][^()\r\n]+|\/[^()\r\n]+|[^()\s:()]+\.php)\s*(?:on line\s+|\()(\d+)/gi,
    /([A-Za-z]:[\\/][^()\r\n]+|\/[^()\r\n]+|[^()\s:()]+\.(?:php|java|kt|go|rb|cs|fs|vb|rs|py|js|jsx|ts|tsx))(?::(\d+)|\((\d+)(?::(\d+))?\))/gi,
  ];
  patterns.forEach((pattern) => {
    let match;
    while ((match = pattern.exec(text)) && frames.length < MAX_RUNTIME_FRAMES) {
      const line = Number(match[2] || match[3]);
      const column = match[4] ? Number(match[4]) : (match[3] && match[2] ? Number(match[3]) : null);
      const frameKey = `${match[1]}:${line}:${column || ''}`;
      if (seen.has(frameKey)) continue;
      seen.add(frameKey);
      frames.push({ file: match[1], line, column });
    }
  });
  const message = text.split(/\r?\n/).map((line) => line.trim())
    .find((line) => line && !/^(?:at\s|file\s|npm\s+(?:error|warn)|#\d+\s)/i.test(line)) || '';
  return { message: redactOutput(message).slice(0, 1000), frames, frameCount: frames.length };
}
async function mapRuntimeSource(root, runtimeFailure) {
  const mapped = [];
  for (const frame of runtimeFailure.frames || []) {
    try {
      const absolute = path.isAbsolute(frame.file) ? frame.file : path.resolve(root, frame.file);
      if (!isInsideRoot(root, await realPathOrParent(absolute))) continue;
      const relative = path.relative(root, absolute);
      if (isSensitivePath(relative)) continue;
      const target = await resolveWithinRoot(root, relative);
      const lines = (await fs.readFile(target.target, 'utf8')).split(/\r?\n/);
      const start = Math.max(0, frame.line - 1 - Math.floor(MAX_RUNTIME_SOURCE_LINES / 2));
      const end = Math.min(lines.length, start + MAX_RUNTIME_SOURCE_LINES);
      mapped.push({ file: relative, line: frame.line, column: frame.column, source: lines.slice(start, end).map((text, index) => ({ line: start + index + 1, text: redactOutput(text).slice(0, 240) })) });
    } catch {
      // Omit missing, inaccessible, or sensitive source locations.
    }
  }
  return mapped;
}
async function enrichRuntimeEvidence(root, stdout, stderr, options = {}) {
  const runtimeFailure = parseRuntimeFailure(`${stderr}\n${stdout}`);
  return {
    status: 'captured',
    observed: true,
    message: runtimeFailure.message,
    frames: runtimeFailure.frames,
    mapped: await mapRuntimeSource(root, runtimeFailure),
    redacted: true,
    debugger: {
      requested: Boolean(options.debuggerCapture),
      captured: false,
      reason: options.debuggerCapture ? 'Debugger locals capture requires a separately approved hook.' : 'Debugger locals capture is off by default.',
    },
  };
}
function safeEnvironment(env = process.env) {
  return Object.fromEntries(Object.entries(env)
    .filter(([key]) => SAFE_ENV_KEYS.has(key) && !CREDENTIAL_ENV_PATTERN.test(key)));
}

function spawnReadOnlyGit(root, args, maxOutputChars = MAX_OUTPUT_CHARS) {
  const env = {
    ...safeEnvironment(),
    GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_NO_LAZY_FETCH: '1',
    GIT_OPTIONAL_LOCKS: '0',
    GIT_TERMINAL_PROMPT: '0',
  };
  const child = spawn('git', args, { cwd: root, env, shell: false, windowsHide: true });
  let stdout = '';
  let stderr = '';
  let outputTruncated = false;

  const appendBounded = (current, chunk) => {
    const text = chunk.toString();
    const available = Math.max(0, maxOutputChars - current.length);
    if (text.length > available) outputTruncated = true;
    return current + text.slice(0, available);
  };

  return new Promise((resolve, reject) => {
    let settled = false;
    let timedOut = false;
    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve(result);
    };
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, MAX_COMMAND_DURATION_MS);

    child.stdout.on('data', (chunk) => { stdout = appendBounded(stdout, chunk); });
    child.stderr.on('data', (chunk) => { stderr = appendBounded(stderr, chunk); });
    child.on('error', (error) => finish(new Error(`Unable to start read-only Git inspection: ${error.message}`)));
    child.on('close', (exitCode) => {
      if (timedOut) {
        finish(new Error(`Read-only Git inspection exceeded ${MAX_COMMAND_DURATION_MS} ms.`));
        return;
      }
      finish(null, { exitCode, stdout, stderr, outputTruncated });
    });
  });
}

async function runWindowsReadOnlyGitInspection(root, args) {
  const isStatus = args.length === 2 && args[0] === 'status' && args[1] === '--short';
  const isDiff = args[0] === 'diff'
    && args.length > 1
    && args.slice(1).every((argument) => ['--stat', '--name-only', '--no-ext-diff'].includes(argument));
  if (!isStatus && !isDiff) {
    throw new Error('Windows Git inspection permits only status --short and read-only diff options.');
  }

  // Repository-configured clean/smudge/process filters can execute commands during Git inspection.
  const filterConfig = await spawnReadOnlyGit(root, [
    'config',
    '--local',
    '--name-only',
    '--get-regexp',
    '^filter\\..*\\.(clean|smudge|process)$',
  ]);
  if (filterConfig.exitCode === 1 && !filterConfig.stdout && !filterConfig.stderr) return runWindowsGitCommand(root, args, []);
  if (filterConfig.exitCode !== 0) {
    throw new Error(limitOutput(filterConfig.stderr || 'Unable to inspect repository Git filter configuration.'));
  }
  if (filterConfig.outputTruncated) {
    throw new Error('Repository Git filter configuration exceeds the safe inspection limit.');
  }

  const filterKeys = [...new Set(filterConfig.stdout.split(/\r?\n/).filter(Boolean))];
  if (filterKeys.some((key) => !/^filter\..+\.(clean|smudge|process)$/i.test(key))) {
    throw new Error('Repository Git filter configuration could not be safely constrained.');
  }
  return runWindowsGitCommand(root, args, filterKeys);
}

async function runWindowsGitCommand(root, args, filterKeys) {
  const protectedArgs = [
    '--no-pager',
    '--no-optional-locks',
    '-c', 'core.fsmonitor=false',
    '-c', 'core.hooksPath=NUL',
    '-c', 'core.attributesFile=NUL',
    '-c', 'diff.external=',
    ...filterKeys.flatMap((key) => ['-c', `${key}=`]),
    ...args,
    '--ignore-submodules=all',
  ];
  if (args[0] === 'diff') protectedArgs.push('--no-ext-diff', '--no-textconv');

  const result = await spawnReadOnlyGit(root, protectedArgs);
  if (result.exitCode !== 0) {
    throw new Error(limitOutput(result.stderr || 'Read-only Git inspection failed.'));
  }
  return { args, stdout: limitOutput(result.stdout), stderr: limitOutput(result.stderr) };
}

async function runGit(args, ownerWebContentsId) {
  const root = await validateProjectRoot(ownerWebContentsId);
  if (!Array.isArray(args) || args.some((arg) => typeof arg !== 'string')) throw new Error('Invalid git inspection request.');
  const allowed = args[0] === 'status' || (args[0] === 'diff' && args.every((arg) => ['diff', '--stat', '--name-only', '--no-ext-diff'].includes(arg)));
  if (!allowed) throw new Error('Only read-only git status and diff are permitted.');
  if (process.platform === 'win32') {
    // Keep this fixed read-only path separate from project build, test, install, and run execution.
    try {
      const result = await runWindowsReadOnlyGitInspection(root, args);
      await appendAudit(root, 'git_inspection', args.join(' '), 'success');
      return result;
    } catch (error) {
      await appendAudit(root, 'git_inspection', args.join(' '), 'failure');
      throw error;
    }
  }
  requireProjectProcessIsolation('Project Git inspection');
  const child = spawn('git', args, { cwd: root, shell: false, windowsHide: true });
  let stdout = ''; let stderr = '';
  child.stdout.on('data', (chunk) => { stdout = limitOutput(stdout + chunk.toString()); });
  child.stderr.on('data', (chunk) => { stderr = limitOutput(stderr + chunk.toString()); });
  const result = await new Promise((resolve) => {
    child.on('error', (error) => resolve({ code: null, error: error.message }));
    child.on('close', (code) => resolve({ code }));
  });
  await appendAudit(root, 'git_inspection', args.join(' '), result.code === 0 ? 'success' : 'failure');
  if (result.code !== 0) throw new Error(limitOutput(stderr || result.error || 'git inspection failed'));
  return { args, stdout, stderr };
}

async function runBoundedGitAction(root, args) {
  const child = spawn('git', args, { cwd: root, shell: false, windowsHide: true });
  let stdout = '';
  let stderr = '';
  return new Promise((resolve, reject) => {
    let settled = false;
    let timedOut = false;
    const finish = (err, res) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) reject(err);
      else resolve(res);
    };
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, 10000);
    child.stdout.on('data', (chunk) => { stdout = limitOutput(stdout + chunk.toString()); });
    child.stderr.on('data', (chunk) => { stderr = limitOutput(stderr + chunk.toString()); });
    child.on('error', (err) => finish(new Error(`Git process failed: ${err.message}`)));
    child.on('close', (code) => {
      if (timedOut) {
        finish(new Error('Git operation timed out.'));
        return;
      }
      if (code !== 0) {
        finish(new Error(limitOutput(stderr || stdout || `Git exited with code ${code}`)));
        return;
      }
      finish(null, { code, stdout, stderr });
    });
  });
}

async function commitGitChanges({ ownerWebContentsId, message, paths = null }) {
  const root = await validateProjectRoot(ownerWebContentsId);
  const cleanMessage = String(message || '').replace(/\r\n?/g, '\n').replace(/\0/g, '').trim().slice(0, 600);
  if (!cleanMessage) throw new Error('A non-empty Git commit message is required.');
  const safePaths = [];
  if (Array.isArray(paths) && paths.length > 0) {
    for (const rel of paths.slice(0, 100)) {
      const cleanRel = String(rel || '').trim();
      if (!cleanRel) continue;
      await resolveWithinRoot(root, cleanRel);
      safePaths.push(cleanRel);
    }
  }
  const addArgs = safePaths.length > 0 ? ['add', '--', ...safePaths] : ['add', '-A', '--', '.'];
  try {
    await runBoundedGitAction(root, addArgs);
    const commitRes = await runBoundedGitAction(root, ['commit', '-m', cleanMessage]);
    await appendAudit(root, 'git_commit', cleanMessage, 'success');
    return {
      ok: true,
      message: cleanMessage,
      stagedPaths: safePaths.length > 0 ? safePaths : ['.'],
      stdout: commitRes.stdout,
      stderr: commitRes.stderr,
    };
  } catch (error) {
    await appendAudit(root, 'git_commit', cleanMessage, 'failure');
    throw error;
  }
}

const detectProjectType = detectProject;

function classifyProjectSignals({ hasPackageJson = false, composer = false, hasPhpFile = false, hasPhpUnitConfig = false } = {}) {
  return { isPhp: !hasPackageJson && Boolean(composer || hasPhpFile), hasPhpUnitConfig };
}

async function readComposer(root, relativePath) {
  if (!relativePath) return null;
  try {
    const file = await resolveWithinRoot(root, relativePath);
    return JSON.parse(await fs.readFile(file.target, 'utf8'));
  } catch {
    return null;
  }
}

async function hasProjectExecutable(root, relativePath) {
  try {
    const target = await resolveWithinRoot(root, relativePath);
    const stat = await fs.stat(target.target);
    return stat.isFile();
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return false;
    throw error;
  }
}

async function findChangedPhpFiles(root) {
  requireProjectProcessIsolation('PHP changed-file inspection');
  if (process.platform === 'win32') {
    const { verifyLiveSupervisorProcessIsolation, executeWithSupervisor } = require('./coding-pipeline/windowsSandboxProviderAdapter.cjs');
    const liveIso = await verifyLiveSupervisorProcessIsolation({
      workspaceRoot: root,
      userApproved: true,
      autoAuthorizeAttachedProject: true,
    });
    if (!liveIso?.client) {
      throw new Error('PHP changed-file inspection is unavailable because Git metadata is not mounted into Windows Sandbox.');
    }
    const snapshotDigest = liveIso.grant?.approvedSnapshotDigest || crypto.createHash('sha256').update(`php-git-${root}`).digest('hex');
    const result = await executeWithSupervisor({
      supervisor: liveIso.client,
      runId: crypto.randomUUID(),
      workspaceRoot: root,
      approvedSnapshotDigest: snapshotDigest,
      command: 'git status --porcelain -- *.php',
      timeoutMs: 15000,
    });
    if (!result.ok) throw new Error(result.stderr || 'Git status inspection failed.');
    return (result.stdout || '').split(/\r?\n/).filter(Boolean).map((l) => l.slice(3).trim());
  }
  return new Promise((resolve, reject) => {
    const child = spawn('git', ['status', '--porcelain', '--', '*.php'], { cwd: root, shell: false, windowsHide: true });
    let output = '';
    let settled = false;
    const finish = (callback, value) => {
      if (settled) return;
      settled = true;
      callback(value);
    };
    child.stdout.on('data', (chunk) => { output = `${output}${chunk}`.slice(0, MAX_OUTPUT_CHARS); });
    child.on('error', (error) => finish(
      reject,
      new Error(`Unable to inspect changed PHP files: ${error.message}`),
    ));
    child.on('close', (code) => {
      if (code !== 0) {
        finish(reject, new Error(`Unable to inspect changed PHP files (git exited with ${code}).`));
        return;
      }
      finish(resolve, output.split(/\r?\n/).map((item) => item.slice(3).trim())
        .filter((item) => item && /\.php$/i.test(item) && !isSensitivePath(item)).slice(0, 20));
    });
  });
}

async function assertWorkspaceCopyable(root, current = root) {
  for (const entry of await fs.readdir(current, { withFileTypes: true })) {
    if (entry.name === '.git') continue;
    const target = path.join(current, entry.name);
    if (entry.isSymbolicLink()) {
      const resolved = await fs.realpath(target);
      if (!isInsideRoot(root, resolved)) {
        throw new Error(`Verification isolation refused an external symlink: ${path.relative(root, target)}.`);
      }
      continue;
    }
    if (entry.isDirectory()) await assertWorkspaceCopyable(root, target);
  }
}

async function assertCopiedSymlinksIsolated(root, current = root) {
  for (const entry of await fs.readdir(current, { withFileTypes: true })) {
    if (entry.name === '.git') continue;
    const target = path.join(current, entry.name);
    if (entry.isSymbolicLink()) {
      const resolved = await fs.realpath(target);
      if (!isInsideRoot(root, resolved)) {
        throw new Error(`Verification isolation refused a copied symlink escape: ${path.relative(root, target)}.`);
      }
      continue;
    }
    if (entry.isDirectory()) await assertCopiedSymlinksIsolated(root, target);
  }
}

async function createIsolatedWorkspaceCopy(sourceRoot, prefix = 'ai-help-agent-isolated-') {
  const resolvedSourceRoot = await fs.realpath(sourceRoot);
  const temporaryRoot = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  const workspaceRoot = path.join(temporaryRoot, 'project');
  try {
    await assertWorkspaceCopyable(resolvedSourceRoot);
    await fs.cp(resolvedSourceRoot, workspaceRoot, {
      recursive: true,
      filter: (source) => {
        const relative = path.relative(resolvedSourceRoot, source);
        const segments = relative.split(path.sep);
        return !segments.includes('.git') && !isSensitivePath(relative);
      },
    });
    await assertCopiedSymlinksIsolated(workspaceRoot);
    return {
      root: workspaceRoot,
      cleanup: () => fs.rm(temporaryRoot, { recursive: true, force: true }),
    };
  } catch (error) {
    await fs.rm(temporaryRoot, { recursive: true, force: true });
    throw error;
  }
}

async function runVerificationInWorktree(script, ownerWebContentsId, worktreeRoot, scope = '.') {
  if (typeof script !== 'string' || !/^[a-z][a-z0-9:_-]{0,31}$/i.test(script)) {
    throw new Error('Verification script name is invalid.');
  }
  const sourceRoot = await validateProjectRoot(ownerWebContentsId);
  requireProjectProcessIsolation('Project verification');
  await fs.mkdir(path.join(worktreeRoot, '.verification-temp'), { recursive: true });
  return runVerificationInWorkspace(
    script,
    ownerWebContentsId,
    { scope, isolatedTemp: path.join(worktreeRoot, '.verification-temp') },
    sourceRoot,
    worktreeRoot,
    scope,
  );
}

async function runVerification(script, ownerWebContentsId, options = {}) {
  if (typeof script !== 'string' || !/^[a-z][a-z0-9:_-]{0,31}$/i.test(script)) {
    throw new Error('Verification script name is invalid.');
  }
  const sourceRoot = await validateProjectRoot(ownerWebContentsId);
  requireProjectProcessIsolation('Project verification');
  const scope = await resolveProjectScope(ownerWebContentsId, options.scope || '.');
  const isolatedWorkspace = await createIsolatedWorkspaceCopy(sourceRoot, 'ai-help-agent-verification-');
  try {
    const verificationRoot = isolatedWorkspace.root;
    await fs.mkdir(path.join(verificationRoot, '.verification-temp'), { recursive: true });
    return await runVerificationInWorkspace(
      script,
      ownerWebContentsId,
      { ...options, isolatedTemp: path.join(verificationRoot, '.verification-temp') },
      sourceRoot,
      verificationRoot,
      scope,
    );
  } finally {
    await isolatedWorkspace.cleanup();
  }
}

function applyWindowsCleanupOutcome(result) {
  const cleanupOutcome = result.cleanupOutcome;
  const cleanupFailures = [];
  const hostLifecycle = result.hostLifecycleObservation;
  if (!hostLifecycle
    || hostLifecycle.launcherTerminated !== true
    || hostLifecycle.sandboxClientsRemaining !== 0
    || hostLifecycle.stagingDirectoryRemoved !== true
    || hostLifecycle.cleanupVerified !== true
    || hostLifecycle.resourceDeleted !== true
    || hostLifecycle.runId !== result.runId) {
    cleanupFailures.push('Host-observed Windows Sandbox termination and staging cleanup are incomplete or bound to a different run.');
  }
  if (!WINDOWS_SANDBOX_RESULT_CHANNEL_AUTHENTICATED) {
    cleanupFailures.push('The guest result channel is writable by the guest and is not authenticated by the host.');
  }
  if (cleanupOutcome?.accountCleanup === 'failed') {
    cleanupFailures.push('Guest account cleanup failed.');
  } else if (cleanupOutcome?.accountCleanup !== 'succeeded') {
    cleanupFailures.push('Guest account cleanup outcome is unknown or invalid.');
  }
  if (cleanupOutcome?.shutdownCommand === 'failed') {
    cleanupFailures.push('Guest shutdown command failed.');
  } else if (cleanupOutcome?.shutdownCommand !== 'succeeded') {
    cleanupFailures.push('Guest shutdown command outcome is unknown or invalid.');
  }
  const cleanupError = cleanupFailures.join(' ');
  return {
    ...result,
    cleanupError,
    ok: result.exitCode === 0 && !result.timedOut && !result.cancelled && !cleanupError,
    stderr: [result.stderr || '', cleanupError].filter(Boolean).join('\n'),
  };
}

async function auditAndPropagateWindowsSandboxFailure(sourceRoot, script, error) {
  const failureMessage = `Windows Sandbox verification failed closed: ${error instanceof Error ? error.message : String(error)}`;
  try {
    await appendAudit(
      sourceRoot,
      'run_command',
      script,
      error?.isolationFailure ? 'failure:cleanup' : 'failure:execution',
      { throwOnFailure: true },
    );
  } catch (auditError) {
    throw new AggregateError(
      [error, auditError],
      `${failureMessage} The run_command failure audit could not be recorded: ${auditError instanceof Error ? auditError.message : String(auditError)}`,
    );
  }
  throw new Error(failureMessage, { cause: error });
}

async function runVerificationInWorkspace(script, ownerWebContentsId, options, sourceRoot, root, scope) {
  if (typeof script !== 'string' || !/^[a-z][a-z0-9:_-]{0,31}$/i.test(script)) throw new Error('Verification script name is invalid.');
  const scopedRoot = scope === '.' ? root : path.join(root, ...scope.split('/'));
  const projectType = await detectProjectType(scopedRoot);
  const rootProjectType = scope === '.' ? projectType : await detectProjectType(root);
  if (process.platform === 'win32' && projectType.type !== 'node') {
    throw new Error(`Windows Sandbox verification currently supports npm-based Node projects; "${projectType.type}" project commands were not started.`);
  }
  let phpCommand = null;
  if (projectType.type === 'php') {
    if (script === 'phpunit' && projectType.hasPhpUnitConfig
      && await hasProjectExecutable(root, process.platform === 'win32' ? 'vendor/bin/phpunit.bat' : 'vendor/bin/phpunit')) {
      phpCommand = { executable: process.platform === 'win32' ? 'vendor\\bin\\phpunit.bat' : './vendor/bin/phpunit', args: [] };
    } else if (script === 'phpunit' && projectType.hasPhpUnitConfig) {
      throw new Error('PHPUnit is not installed for this project (vendor/bin/phpunit not found); use php-lint instead.');
    } else if (script === 'composer-test' && projectType.composer) {
      const composer = await readComposer(root, projectType.composer);
      if (typeof composer?.scripts?.test === 'string' && composer.scripts.test.trim()
        && !UNSAFE_SCRIPT_PATTERN.test(composer.scripts.test)) {
        phpCommand = { executable: process.platform === 'win32' ? 'composer.bat' : 'composer', args: ['run-script', 'test'] };
      }
    } else if (script === 'php-lint') {
      const changedFiles = (await findChangedPhpFiles(sourceRoot))
        .filter((file) => scope === '.' || file.replace(/\\/g, '/').startsWith(`${scope}/`))
        .map((file) => path.relative(sourceRoot, path.resolve(sourceRoot, file)));
      if (!changedFiles.length) throw new Error('NOT_AVAILABLE (no changed PHP files available for syntax lint).');
      phpCommand = { executable: 'php', args: changedFiles.map((file) => ['-l', file]).flat(), lintFiles: changedFiles };
    }
    if (!phpCommand) throw new Error('PHP verification is not available for the selected project or requested check.');
  }
  if (phpCommand) {
    requireProjectProcessIsolation('PHP verification');
    const startedAt = Date.now();
    const safeEnv = safeEnvironment(process.env);
    if (options.isolatedTemp) {
      safeEnv.HOME = root;
      safeEnv.USERPROFILE = root;
      safeEnv.TEMP = options.isolatedTemp;
      safeEnv.TMP = options.isolatedTemp;
    }
    const child = process.platform === 'win32' && /\.(?:bat|cmd)$/i.test(phpCommand.executable)
      ? spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `${phpCommand.executable} ${phpCommand.args.join(' ')}`], { cwd: root, windowsHide: true, env: safeEnv })
      : spawn(phpCommand.executable, phpCommand.args, { cwd: root, shell: false, windowsHide: true, env: safeEnv });
    let stdout = '';
    let stderr = '';
    const appendBounded = (current, chunk) => current.length >= MAX_OUTPUT_CHARS ? current : (current + chunk.toString()).slice(0, MAX_OUTPUT_CHARS);
    child.stdout.on('data', (chunk) => { stdout = appendBounded(stdout, chunk); });
    child.stderr.on('data', (chunk) => { stderr = appendBounded(stderr, chunk); });
    const result = await new Promise((resolve) => {
      let settled = false;
      const finish = (value) => { if (settled) return; settled = true; clearTimeout(timer); resolve(value); };
      const timer = setTimeout(() => { child.kill(); finish({ timedOut: true, exitCode: null }); }, MAX_COMMAND_DURATION_MS);
      child.on('error', (error) => finish({ error: error.message, exitCode: null }));
      child.on('close', (code) => finish({ exitCode: code }));
    });
    const durationMs = Date.now() - startedAt;
    if (result.timedOut) return { ok: false, script, exitCode: null, executed: false, stdout: redactOutput(stdout), stderr: 'Verification command timed out.', durationMs, timedOut: true, networkPolicy: NETWORK_POLICY };
    if (result.error) {
      const missing = /enoent|not found/i.test(result.error);
      return { ok: false, script, exitCode: null, executed: false, stdout: redactOutput(stdout), stderr: missing ? `${phpCommand.executable} not found in PATH.` : redactOutput(result.error), durationMs, spawnError: true, reason: missing ? `NOT_AVAILABLE (${phpCommand.executable} not found in PATH)` : undefined, networkPolicy: NETWORK_POLICY };
    }
    const ok = result.exitCode === 0;
    await appendAudit(sourceRoot, 'run_php_verification', script, ok ? 'success' : `failure:exit-${result.exitCode}`);
    const runtimeEvidence = ok ? null : await enrichRuntimeEvidence(sourceRoot, stdout, stderr, options);
    const phpunitPath = process.platform === 'win32' ? 'vendor/bin/phpunit.bat' : 'vendor/bin/phpunit';
    const reason = script === 'php-lint'
      && (projectType.hasPhpUnitConfig || rootProjectType.hasPhpUnitConfig || projectType.composer || rootProjectType.composer)
      && !await hasProjectExecutable(root, phpunitPath)
      ? 'PHPUnit is not installed for this project (vendor/bin/phpunit not found); php-lint fallback used.'
      : null;
    return { ok, script, exitCode: result.exitCode, executed: Number.isInteger(result.exitCode), stdout: redactOutput(stdout), stderr: redactOutput(stderr), durationMs, runtimeEvidence, reason, networkPolicy: NETWORK_POLICY, lintFiles: phpCommand.lintFiles };
  }
  if (projectType.type !== 'node') {
    const commandSpec = CHECK_COMMANDS[script];
    if (!commandSpec || !projectType.profile.checks.includes(script)) {
      throw new Error(`Verification check "${script}" is not available for detected project type "${projectType.type}".`);
    }
    requireProjectProcessIsolation('Project verification');
    const startedAt = Date.now();
    const safeEnv = safeEnvironment(process.env);
    if (options.isolatedTemp) {
      safeEnv.HOME = root;
      safeEnv.USERPROFILE = root;
      safeEnv.TEMP = options.isolatedTemp;
      safeEnv.TMP = options.isolatedTemp;
    }
    const child = spawn(commandSpec.executable, commandSpec.args, { cwd: root, shell: false, windowsHide: true, env: safeEnv });
    let stdout = ''; let stderr = '';
    const appendBounded = (current, chunk) => current.length >= MAX_OUTPUT_CHARS ? current : (current + chunk.toString()).slice(0, MAX_OUTPUT_CHARS);
    child.stdout.on('data', (chunk) => { stdout = appendBounded(stdout, chunk); });
    child.stderr.on('data', (chunk) => { stderr = appendBounded(stderr, chunk); });
    const result = await new Promise((resolve) => {
      let settled = false;
      const finish = (value) => { if (settled) return; settled = true; clearTimeout(timer); resolve(value); };
      const timer = setTimeout(() => { child.kill(); finish({ timedOut: true, exitCode: null }); }, MAX_COMMAND_DURATION_MS);
      child.on('error', (error) => finish({ error: error.message, exitCode: null }));
      child.on('close', (code) => finish({ exitCode: code }));
    });
    const durationMs = Date.now() - startedAt;
    if (result.error) {
      const missing = /enoent|not found/i.test(result.error);
      return { ok: false, script, exitCode: null, executed: false, stdout: redactOutput(stdout), stderr: missing ? `${commandSpec.executable} not found in PATH.` : redactOutput(result.error), reason: missing ? `NOT_AVAILABLE (${commandSpec.executable} not found in PATH)` : null, spawnError: true, durationMs, networkPolicy: NETWORK_POLICY };
    }
    if (result.timedOut) return { ok: false, script, exitCode: null, executed: false, stdout: redactOutput(stdout), stderr: 'Verification command timed out.', durationMs, timedOut: true, networkPolicy: NETWORK_POLICY };
    const ok = result.exitCode === 0;
    await appendAudit(sourceRoot, 'run_verification', script, ok ? 'success' : `failure:exit-${result.exitCode}`);
    return { ok, script, exitCode: result.exitCode, executed: Number.isInteger(result.exitCode), stdout: redactOutput(stdout), stderr: redactOutput(stderr), durationMs, runtimeEvidence: ok ? null : await enrichRuntimeEvidence(sourceRoot, stdout, stderr, options), networkPolicy: NETWORK_POLICY };
  }
  let packageJson;
  try {
    const packageFile = await resolveWithinRoot(root, 'package.json');
    packageJson = JSON.parse(await fs.readFile(packageFile.target, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error('Selected project has no package.json.');
    throw new Error('Selected project package.json is invalid.');
  }

  const command = packageJson.scripts?.[script];
  if (typeof command !== 'string' || !command.trim()) throw new Error(`Verification script "${script}" is not defined.`);
  if (!SAFE_SCRIPT_NAMES.has(script.toLowerCase()) || UNSAFE_SCRIPT_PATTERN.test(command) || !SAFE_COMMAND_PATTERN.test(command)) {
    throw new Error(`Verification script "${script}" is not permitted.`);
  }
  requireProjectProcessIsolation('Project verification');

  async function runGit(args) {
    const root = await validateProjectRoot(ownerWebContentsId);
    if (!Array.isArray(args) || args.some((arg) => typeof arg !== 'string')) throw new Error('Invalid git inspection request.');
    const allowed = args[0] === 'status' || (args[0] === 'diff' && args.every((arg) => ['diff', '--stat', '--name-only', '--no-ext-diff'].includes(arg)));
    if (!allowed) throw new Error('Only read-only git status and diff are permitted.');
    requireProjectProcessIsolation('Project Git inspection');
    if (process.platform === 'win32') {
      throw new Error('Project Git inspection was not started because Git metadata is not mounted into the isolated Windows Sandbox workspace.');
    }
    const child = spawn('git', args, { cwd: root, shell: false, windowsHide: true });
    let stdout = ''; let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk.toString(); });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
    const result = await new Promise((resolve) => {
      child.on('error', (error) => resolve({ code: null, error: error.message }));
      child.on('close', (code) => resolve({ code }));
    });
    await appendAudit(root, 'git_inspection', args.join(' '), result.code === 0 ? 'success' : 'failure');
    if (result.code !== 0) throw new Error(limitOutput(stderr || result.error || 'git inspection failed'));
    return { args, stdout: limitOutput(stdout), stderr: limitOutput(stderr) };
  }
  const startedAt = Date.now();
  const executable = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  // Windows exposes npm as a .cmd shim. Invoke it through the fixed command
  // interpreter, while the script name remains strictly validated above.
  const safeEnv = safeEnvironment(process.env);
  if (options.isolatedTemp) {
    safeEnv.HOME = root;
    safeEnv.USERPROFILE = root;
    safeEnv.TEMP = options.isolatedTemp;
    safeEnv.TMP = options.isolatedTemp;
  }
  if (process.platform === 'win32') {
    const startedAt = Date.now();
    let result;
    try {
      result = await runWindowsSandboxCommand({
        projectRoot: root,
        workingDirectory: path.relative(root, scopedRoot) || '.',
        executable,
        args: ['run', script],
        environment: safeEnv,
        timeoutMs: MAX_COMMAND_DURATION_MS,
        isCancelled: options.isCancelled,
      });
    } catch (error) {
      if (error?.code === 'SANDBOX_TOOLCHAIN_UNAVAILABLE') {
        const message = error instanceof Error ? error.message : String(error);
        return {
          ok: false,
          script,
          exitCode: null,
          executed: false,
          spawnError: true,
          reason: `NOT_AVAILABLE (${message})`,
          stdout: '',
          stderr: message,
          durationMs: Date.now() - startedAt,
          networkPolicy: NETWORK_POLICY,
        };
      }
      if (error?.isolationFailure) {
        markProjectProcessIsolationUnavailable(error instanceof Error ? error.message : String(error));
      }
      await auditAndPropagateWindowsSandboxFailure(sourceRoot, script, error);
    }
    const durationMs = result.durationMs || Date.now() - startedAt;
    const verification = applyWindowsCleanupOutcome(result);
    const { cleanupError, ok, stderr } = verification;
    await appendAudit(sourceRoot, 'run_command', script, cleanupError ? 'failure:cleanup' : result.timedOut ? 'failure:timeout' : result.cancelled ? 'cancelled' : ok ? 'success' : `failure:exit-${result.exitCode}`);
    if (result.timedOut) {
      return { ok: false, script, exitCode: null, executed: false, stdout: redactOutput(result.stdout || ''), stderr: ['Verification command timed out.', cleanupError].filter(Boolean).join(' '), durationMs, timedOut: true, cleanupOutcome: result.cleanupOutcome, networkPolicy: NETWORK_POLICY };
    }
    if (result.cancelled) {
      return { ok: false, script, exitCode: null, executed: false, stdout: redactOutput(result.stdout || ''), stderr: ['Verification command cancelled.', cleanupError].filter(Boolean).join(' '), durationMs, cancelled: true, cleanupOutcome: result.cleanupOutcome, networkPolicy: NETWORK_POLICY };
    }
    return {
      ok,
      script,
      exitCode: verification.exitCode,
      executed: Number.isInteger(verification.exitCode),
      stdout: redactOutput(verification.stdout || ''),
      stderr: redactOutput(stderr),
      durationMs,
      cleanupOutcome: verification.cleanupOutcome,
      runtimeEvidence: result.exitCode === 0 ? null : await enrichRuntimeEvidence(sourceRoot, result.stdout || '', result.stderr || '', options),
      networkPolicy: NETWORK_POLICY,
    };
  }
  const child = spawn(executable, ['run', script], { cwd: root, shell: false, windowsHide: true, env: safeEnv });
  let stdout = '';
  let stderr = '';
  const appendBounded = (current, chunk) => current.length >= MAX_OUTPUT_CHARS
    ? current
    : (current + chunk.toString()).slice(0, MAX_OUTPUT_CHARS);
  child.stdout.on('data', (chunk) => { stdout = appendBounded(stdout, chunk); });
  child.stderr.on('data', (chunk) => { stderr = appendBounded(stderr, chunk); });
  const result = await new Promise((resolve) => {
    let settled = false;
    let cancellationTimer;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (cancellationTimer) clearInterval(cancellationTimer);
      resolve(value);
    };
    const terminate = () => {
      if (process.platform === 'win32' && child.pid) {
        spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true });
      } else {
        child.kill('SIGTERM');
      }
    };
    const timer = setTimeout(() => {
      terminate();
      finish({ timedOut: true, exitCode: null });
    }, MAX_COMMAND_DURATION_MS);
    if (typeof options.isCancelled === 'function') {
      cancellationTimer = setInterval(() => {
        if (!options.isCancelled()) return;
        terminate();
        finish({ cancelled: true, exitCode: null });
      }, 100);
    }
    child.on('error', (error) => finish({ error: error.message, exitCode: null }));
    child.on('close', (code) => finish({ exitCode: code }));
  });
  const durationMs = Date.now() - startedAt;
  const project = path.basename(sourceRoot);
  if (result.timedOut) {
    console.warn(`[DEV][VERIFY] project=${project} script=${script} exitCode=null durationMs=${durationMs} success=false timedOut=true`);
    await appendAudit(sourceRoot, 'run_command', script, 'failure:timeout');
    return { ok: false, script, exitCode: null, executed: false, stdout: redactOutput(stdout), stderr: 'Verification command timed out.', durationMs, timedOut: true, networkPolicy: NETWORK_POLICY };
  }
  if (result.cancelled) {
    await appendAudit(sourceRoot, 'run_command', script, 'cancelled');
    return { ok: false, script, exitCode: null, executed: false, stdout: redactOutput(stdout), stderr: 'Verification command cancelled.', durationMs, cancelled: true, networkPolicy: NETWORK_POLICY };
  }
  if (result.error) {
    console.warn(`[DEV][VERIFY] project=${project} script=${script} exitCode=null durationMs=${durationMs} success=false`);
    await appendAudit(sourceRoot, 'run_command', script, 'failure:spawn');
    return { ok: false, script, exitCode: null, executed: false, stdout: redactOutput(stdout), stderr: redactOutput(result.error), durationMs, spawnError: true, networkPolicy: NETWORK_POLICY };
  }
  const ok = result.exitCode === 0;
  console.info(`[DEV][VERIFY] project=${project} script=${script} exitCode=${result.exitCode} durationMs=${durationMs} success=${ok}`);
  await appendAudit(sourceRoot, 'run_command', script, ok ? 'success' : `failure:exit-${result.exitCode}`);
  const runtimeEvidence = ok ? null : await enrichRuntimeEvidence(sourceRoot, stdout, stderr, options);
  return { ok, script, exitCode: result.exitCode, executed: Number.isInteger(result.exitCode), stdout: redactOutput(stdout), stderr: redactOutput(stderr), durationMs, runtimeEvidence, networkPolicy: NETWORK_POLICY };
}

async function getVerificationScripts(ownerWebContentsId, requested = []) {
  const root = await validateProjectRoot(ownerWebContentsId);
  const scope = arguments.length > 2 ? await resolveProjectScope(ownerWebContentsId, arguments[2]) : '.';
  const scopedRoot = scope === '.' ? root : path.join(root, ...scope.split('/'));
  const projectType = await detectProjectType(scopedRoot);
  if (projectType.type === 'php') {
    const rootProjectType = scope === '.' ? projectType : await detectProjectType(root);
    const composer = await readComposer(scopedRoot, projectType.composer)
      || await readComposer(root, rootProjectType.composer);
    const available = [];
    const phpunitPath = process.platform === 'win32' ? 'vendor/bin/phpunit.bat' : 'vendor/bin/phpunit';
    const phpunitInstalled = (projectType.hasPhpUnitConfig || rootProjectType.hasPhpUnitConfig)
      && (await hasProjectExecutable(scopedRoot, phpunitPath) || await hasProjectExecutable(root, phpunitPath));
    if (phpunitInstalled) available.push('phpunit');
    if (typeof composer?.scripts?.test === 'string' && composer.scripts.test.trim()
      && !UNSAFE_SCRIPT_PATTERN.test(composer.scripts.test)) available.push('composer-test');
    available.push('php-lint');
    const hasRequestedScripts = Array.isArray(requested) && requested.length > 0;
    const requestedNames = hasRequestedScripts
      ? requested.map((script) => String(script).trim().toLowerCase())
      : available;
    const unavailablePhpUnit = requestedNames.includes('phpunit') && !phpunitInstalled;
    const fallbackRequested = unavailablePhpUnit || (!hasRequestedScripts && !available.includes('phpunit'));
    const scripts = [...new Set([...requestedNames, ...(fallbackRequested ? ['php-lint'] : [])])]
      .filter((script) => available.includes(script) || script === 'php-lint');
    const missing = hasRequestedScripts
      ? [...new Set(requestedNames)].filter((script) => !scripts.includes(script) && script !== 'phpunit')
      : [];
    return {
      scripts,
      missing,
      reason: unavailablePhpUnit
        ? 'PHPUnit is not installed for this project (vendor/bin/phpunit not found); using php-lint fallback.'
        : scripts.length
          ? (missing.length ? `Verification checks are unavailable: ${missing.join(', ')}.` : (scripts.includes('php-lint') && (projectType.composer || rootProjectType.composer) ? 'PHPUnit is not installed for this project (vendor/bin/phpunit not found); using php-lint fallback.' : null))
          : 'NOT_AVAILABLE (PHP verification tools/configuration unavailable).',
    };
  }
  if (projectType.type !== 'node') {
    const checks = projectType.profile.checks || [];
    return { scripts: checks, missing: [], reason: checks.length ? null : `NOT_AVAILABLE (no verification profile for detected project type "${projectType.type}")`, projectType: projectType.type, language: projectType.language, confidence: projectType.confidence };
  }
  let packageJson;
  try {
    const packageFile = await resolveWithinRoot(root, 'package.json');
    packageJson = JSON.parse(await fs.readFile(packageFile.target, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return { scripts: [], reason: 'Selected project has no package.json.' };
    throw new Error('Selected project package.json is invalid.');
  }
  const hasRequestedScripts = Array.isArray(requested) && requested.length > 0;
  const scriptNames = hasRequestedScripts
    ? requested
    : ['typecheck', 'lint', 'test', 'build'];
  const normalizedScripts = [...new Set(scriptNames.map((script) => String(script).trim().toLowerCase()))];
  const scripts = normalizedScripts
    .filter((script) => SAFE_SCRIPT_NAMES.has(script))
    .filter((script) => typeof packageJson.scripts?.[script] === 'string' && packageJson.scripts[script].trim());
  const missing = hasRequestedScripts ? normalizedScripts.filter((script) => !scripts.includes(script)) : [];
  return {
    scripts,
    missing,
    reason: scripts.length ? (missing.length ? `Verification scripts are unavailable: ${missing.join(', ')}.` : null) : 'No safe verification scripts are defined in package.json.',
  };
}

function syncProjectStateToBackend(projectRoot) {
  try {
    const baseUrl = services?.http?.baseUrl || `http://127.0.0.1:${services?.http?.port || 3001}`;
    const url = `${baseUrl.replace(/\/+$/, '')}/api/coding/project-state`;
    const authToken = process.env.AI_CODING_AUTH_TOKEN;
    return fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(authToken ? { 'X-Coding-Auth': authToken } : {}),
      },
      body: JSON.stringify({ projectRoot: projectRoot || null }),
    }).catch(() => undefined);
  } catch {
    return Promise.resolve();
  }
}

async function setAuthoritativeProject(selectedRoot, ownerWebContentsId = null) {
  if (!selectedRoot || typeof selectedRoot !== 'string') {
    throw new Error('Valid project path is required.');
  }
  const resolved = await fs.realpath(selectedRoot);
  const stat = await fs.stat(resolved);
  if (!stat.isDirectory()) throw new Error('Selected project path is not a directory.');
  authoritativeProjectRoot = resolved;
  authoritativeProjectStatus = PROJECT_STATUSES.ATTACHED;
  await syncProjectStateToBackend(resolved);
  if (ownerWebContentsId !== undefined && ownerWebContentsId !== null) {
    projectRoots.set(ownerWebContentsId, resolved);
    projectDiscoveryMatches.delete(ownerWebContentsId);
  }
  return resolved;
}

function detachAuthoritativeProject() {
  authoritativeProjectRoot = null;
  authoritativeProjectStatus = PROJECT_STATUSES.DETACHED;
  syncProjectStateToBackend(null);
  projectRoots.clear();
  projectDiscoveryMatches.clear();
  pendingAttachmentSequences.clear();
}

async function getProjectState(ownerWebContentsId = null) {
  if (authoritativeProjectStatus === PROJECT_STATUSES.DETACHED) {
    return { status: PROJECT_STATUSES.DETACHED, projectRoot: null, reason: 'Project was intentionally detached.' };
  }
  let candidate = null;
  if (ownerWebContentsId !== null && ownerWebContentsId !== undefined) {
    candidate = projectRoots.get(ownerWebContentsId) || null;
  }
  if (!candidate && projectRoots.size === 0 && authoritativeProjectRoot) {
    candidate = authoritativeProjectRoot;
  }

  if (!candidate) {
    if (authoritativeProjectStatus === PROJECT_STATUSES.MISSING) {
      return { status: PROJECT_STATUSES.MISSING, projectRoot: null, reason: 'Project directory is missing from disk.' };
    }
    if (authoritativeProjectStatus === PROJECT_STATUSES.INACCESSIBLE) {
      return { status: PROJECT_STATUSES.INACCESSIBLE, projectRoot: null, reason: 'Project directory is inaccessible.' };
    }
    return { status: PROJECT_STATUSES.NOT_ATTACHED, projectRoot: null, reason: 'No project attached.' };
  }

  try {
    const stat = await fs.stat(candidate);
    if (!stat.isDirectory()) {
      authoritativeProjectStatus = PROJECT_STATUSES.MISSING;
      return { status: PROJECT_STATUSES.MISSING, projectRoot: candidate, reason: 'Project path is not a directory.' };
    }
  } catch (error) {
    authoritativeProjectStatus = projectStatusForFsError(error);
    return {
      status: authoritativeProjectStatus,
      projectRoot: candidate,
      reason: authoritativeProjectStatus === PROJECT_STATUSES.MISSING
        ? 'Project directory is missing from disk.'
        : 'Project directory is inaccessible.',
    };
  }

  authoritativeProjectRoot = candidate;
  authoritativeProjectStatus = PROJECT_STATUSES.ATTACHED;
  if (ownerWebContentsId !== null && ownerWebContentsId !== undefined) {
    projectRoots.set(ownerWebContentsId, candidate);
  }
  return { status: PROJECT_STATUSES.ATTACHED, projectRoot: candidate };
}

async function attachProject(projectRoot, ownerWebContentsId = null) {
  if (!projectRoot || typeof projectRoot !== 'string') {
    return { status: PROJECT_STATUSES.NOT_ATTACHED, projectRoot: null, reason: 'No project path specified.' };
  }
  const previousRoot = (ownerWebContentsId !== null && ownerWebContentsId !== undefined)
    ? (projectRoots.get(ownerWebContentsId) || null)
    : authoritativeProjectRoot;

  const seq = (pendingAttachmentSequences.get(ownerWebContentsId) || 0) + 1;
  pendingAttachmentSequences.set(ownerWebContentsId, seq);

  try {
    const resolved = await fs.realpath(projectRoot);
    const stat = await fs.stat(resolved);
    if (!stat.isDirectory()) {
      const err = new Error('Selected project path is not a directory.');
      err.code = 'ENOTDIR';
      throw err;
    }
    if (pendingAttachmentSequences.get(ownerWebContentsId) !== seq) {
      return {
        status: PROJECT_STATUSES.STALE,
        projectRoot: null,
        previousProjectRoot: previousRoot,
        reason: 'Project attachment was superseded by a newer selection.',
        code: 'STALE_OPERATION',
      };
    }
    await setAuthoritativeProject(resolved, ownerWebContentsId);
    if (pendingAttachmentSequences.get(ownerWebContentsId) !== seq) {
      return {
        status: PROJECT_STATUSES.STALE,
        projectRoot: null,
        previousProjectRoot: previousRoot,
        reason: 'Project attachment was superseded by a newer selection.',
        code: 'STALE_OPERATION',
      };
    }
    return { status: PROJECT_STATUSES.ATTACHED, projectRoot: resolved };
  } catch (error) {
    const status = projectStatusForFsError(error);
    const sanitizedReason = sanitizeAttachmentErrorMessage(error);
    if (previousRoot) {
      return {
        status,
        projectRoot: null,
        previousProjectRoot: previousRoot,
        reason: sanitizedReason,
        code: 'VALIDATION_FAILED',
      };
    }
    authoritativeProjectRoot = projectRoot;
    authoritativeProjectStatus = status;
    if (ownerWebContentsId !== undefined && ownerWebContentsId !== null) {
      projectRoots.set(ownerWebContentsId, projectRoot);
      projectDiscoveryMatches.delete(ownerWebContentsId);
    }
    return {
      status,
      projectRoot,
      previousProjectRoot: null,
      reason: sanitizedReason,
      code: 'VALIDATION_FAILED',
    };
  }
}

function clearProject(ownerWebContentsId) {
  detachAuthoritativeProject();
  if (ownerWebContentsId !== undefined) {
    projectRoots.delete(ownerWebContentsId);
    projectDiscoveryMatches.delete(ownerWebContentsId);
    pendingAttachmentSequences.delete(ownerWebContentsId);
  }
}

function configureAuditDirectory(directory) {
  if (directory === null || directory === undefined) {
    auditDirectory = null;
    return;
  }
  if (typeof directory !== 'string' || !path.isAbsolute(directory)
    || path.resolve(directory).toLowerCase() === path.parse(path.resolve(directory)).root.toLowerCase()) {
    throw new TypeError('Developer audit storage must be an absolute non-sensitive application-data path.');
  }
  auditDirectory = path.resolve(directory);
}

function releaseProject(ownerWebContentsId) {
  if (ownerWebContentsId !== undefined) {
    projectRoots.delete(ownerWebContentsId);
    projectDiscoveryMatches.delete(ownerWebContentsId);
  }
}

function getProjectRoot(ownerWebContentsId = null) {
  if (ownerWebContentsId !== null && ownerWebContentsId !== undefined) {
    return projectRoots.get(ownerWebContentsId) || null;
  }
  if (projectRoots.size === 1) return [...projectRoots.values()][0];
  if (projectRoots.size === 0 && authoritativeProjectStatus === PROJECT_STATUSES.ATTACHED && authoritativeProjectRoot) {
    return authoritativeProjectRoot;
  }
  return null;
}

async function detectDevServerConfiguration(projectRoot) {
  if (!projectRoot || typeof projectRoot !== 'string') {
    return { detected: false, reason: 'No project root provided' };
  }

  const resolvedRoot = path.resolve(projectRoot);

  // 1. Check Node package.json
  try {
    const pkgPath = path.join(resolvedRoot, 'package.json');
    const pkgStat = await fs.stat(pkgPath);
    if (pkgStat.isFile()) {
      const pkg = JSON.parse(await fs.readFile(pkgPath, 'utf8'));
      const scripts = pkg.scripts || {};
      const devScript = ['dev', 'start', 'serve', 'watch'].find((s) => typeof scripts[s] === 'string');
      let port = 3000;
      let framework = 'node';

      const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
      if (deps.vite) { framework = 'vite'; port = 5173; }
      else if (deps.next) { framework = 'next'; port = 3000; }
      else if (deps['@angular/core']) { framework = 'angular'; port = 4200; }
      else if (deps['react-scripts']) { framework = 'create-react-app'; port = 3000; }
      else if (deps.nuxt) { framework = 'nuxt'; port = 3000; }
      else if (deps.express) { framework = 'express'; port = 3000; }

      if (devScript) {
        const cmd = scripts[devScript];
        const portMatch = String(cmd).match(/(?:--port|-p)\s+([0-9]+)/);
        if (portMatch) port = parseInt(portMatch[1], 10);

        return {
          detected: true,
          type: 'node',
          framework,
          scriptName: devScript,
          command: `npm run ${devScript}`,
          port,
          confidence: 'HIGH',
        };
      }
    }
  } catch {}

  // 2. Check Python
  try {
    const managePy = path.join(resolvedRoot, 'manage.py');
    const manageStat = await fs.stat(managePy);
    if (manageStat.isFile()) {
      return {
        detected: true,
        type: 'python',
        framework: 'django',
        scriptName: 'runserver',
        command: 'python manage.py runserver',
        port: 8000,
        confidence: 'HIGH',
      };
    }
  } catch {}

  try {
    const appPy = path.join(resolvedRoot, 'app.py');
    const appStat = await fs.stat(appPy);
    if (appStat.isFile()) {
      return {
        detected: true,
        type: 'python',
        framework: 'flask-or-fastapi',
        scriptName: 'app.py',
        command: 'python app.py',
        port: 5000,
        confidence: 'MEDIUM',
      };
    }
  } catch {}

  // 3. Check PHP
  try {
    const artisanPath = path.join(resolvedRoot, 'artisan');
    const artisanStat = await fs.stat(artisanPath);
    if (artisanStat.isFile()) {
      return {
        detected: true,
        type: 'php',
        framework: 'laravel',
        scriptName: 'serve',
        command: 'php artisan serve',
        port: 8000,
        confidence: 'HIGH',
      };
    }
  } catch {}

  return { detected: false, reason: 'No dev server configuration recognized' };
}

async function collectWorkspaceSnapshotFiles(resolvedRoot) {
  const MAX_FILES = 300;
  const MAX_FILE_BYTES = 512 * 1024;
  const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', 'build', '.venv', 'venv', '__pycache__', '.ai-help-agent']);
  const files = {};

  async function walk(dir, relPrefix) {
    if (Object.keys(files).length >= MAX_FILES) return;
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (Object.keys(files).length >= MAX_FILES) break;
      const name = entry.name;
      if (SKIP_DIRS.has(name)) continue;
      if (entry.isSymbolicLink()) continue;
      const fullPath = path.join(dir, name);
      const relPath = relPrefix ? `${relPrefix}/${name}` : name;
      if (entry.isDirectory()) {
        await walk(fullPath, relPath);
      } else if (entry.isFile()) {
        try {
          const stat = await fs.lstat(fullPath);
          if (stat.isSymbolicLink() || stat.size > MAX_FILE_BYTES) continue;
          const buf = await fs.readFile(fullPath);
          if (buf.includes(0)) continue; // skip binary blobs cleanly
          files[relPath] = buf.toString('utf8');
        } catch {
          continue;
        }
      }
    }
  }

  await walk(resolvedRoot, '');
  return files;
}

async function createWorkspaceCheckpoint(ownerWebContentsId, { label = '', turnIndex = 0 } = {}) {
  const root = await fs.realpath(getProjectRoot(ownerWebContentsId));
  const checkpointDir = path.join(root, '.ai-help-agent', 'checkpoints');
  await fs.mkdir(checkpointDir, { recursive: true });
  const id = `cp-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
  const files = await collectWorkspaceSnapshotFiles(root);
  const record = {
    id,
    createdAt: new Date().toISOString(),
    turnIndex: Number(turnIndex) || 0,
    label: String(label || `Turn ${Number(turnIndex) || 0} snapshot`).slice(0, 160),
    fileCount: Object.keys(files).length,
    files,
  };
  await fs.writeFile(path.join(checkpointDir, `${id}.json`), JSON.stringify(record), 'utf8');
  const existing = await fs.readdir(checkpointDir, { withFileTypes: true }).catch(() => []);
  const cpFiles = existing
    .filter((e) => e.isFile() && e.name.endsWith('.json'))
    .map((e) => e.name)
    .sort()
    .reverse();
  for (const staleName of cpFiles.slice(25)) {
    await fs.unlink(path.join(checkpointDir, staleName)).catch(() => {});
  }
  return {
    id: record.id,
    createdAt: record.createdAt,
    turnIndex: record.turnIndex,
    label: record.label,
    fileCount: record.fileCount,
  };
}

async function listWorkspaceCheckpoints(ownerWebContentsId) {
  const root = await fs.realpath(getProjectRoot(ownerWebContentsId));
  const checkpointDir = path.join(root, '.ai-help-agent', 'checkpoints');
  const entries = await fs.readdir(checkpointDir, { withFileTypes: true }).catch(() => []);
  const items = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
    try {
      const parsed = JSON.parse(await fs.readFile(path.join(checkpointDir, entry.name), 'utf8'));
      items.push({
        id: String(parsed.id || entry.name.replace(/\.json$/, '')),
        createdAt: String(parsed.createdAt || ''),
        turnIndex: Number(parsed.turnIndex) || 0,
        label: String(parsed.label || 'Checkpoint'),
        fileCount: Number(parsed.fileCount) || Object.keys(parsed.files || {}).length,
      });
    } catch {
      continue;
    }
  }
  items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return items.slice(0, 25);
}

async function restoreWorkspaceCheckpoint(ownerWebContentsId, checkpointId) {
  const cleanId = String(checkpointId || '').replace(/[^a-zA-Z0-9_-]/g, '');
  if (!cleanId) throw new Error('Invalid checkpoint ID.');
  const root = await fs.realpath(getProjectRoot(ownerWebContentsId));
  const checkpointFile = path.join(root, '.ai-help-agent', 'checkpoints', `${cleanId}.json`);
  const parsed = JSON.parse(await fs.readFile(checkpointFile, 'utf8'));
  const targetFiles = parsed?.files && typeof parsed.files === 'object' ? parsed.files : {};
  const currentFiles = await collectWorkspaceSnapshotFiles(root);

  let restoredCount = 0;
  let removedCount = 0;
  for (const [relPath, content] of Object.entries(targetFiles)) {
    const dest = path.resolve(root, relPath);
    const relCheck = path.relative(root, dest);
    if (!relCheck || relCheck.startsWith('..') || path.isAbsolute(relCheck)) continue;
    if (currentFiles[relPath] !== content) {
      await fs.mkdir(path.dirname(dest), { recursive: true });
      await fs.writeFile(dest, String(content), 'utf8');
      restoredCount += 1;
    }
  }
  for (const relPath of Object.keys(currentFiles)) {
    if (!(relPath in targetFiles)) {
      const dest = path.resolve(root, relPath);
      const relCheck = path.relative(root, dest);
      if (!relCheck || relCheck.startsWith('..') || path.isAbsolute(relCheck)) continue;
      await fs.unlink(dest).catch(() => {});
      removedCount += 1;
    }
  }
  return {
    ok: true,
    id: cleanId,
    turnIndex: Number(parsed.turnIndex) || 0,
    restoredCount,
    removedCount,
  };
}

async function findFiles(pattern = '*', ownerWebContentsId, relativeScope = '.', options = {}) {
  const root = await validateProjectRoot(ownerWebContentsId);
  const rawPattern = String(pattern || '*').trim() || '*';
  const maxResults = Math.max(1, Math.min(500, Number(options.maxResults) || 200));
  const extensions = Array.isArray(options.extensions)
    ? options.extensions.map((e) => String(e).trim().toLowerCase().replace(/^\./, '')).filter(Boolean)
    : [];
  const scope = String(relativeScope || '.').trim() || '.';
  const globRegex = new RegExp(
    '^' + rawPattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$',
    'i',
  );
  const needle = rawPattern.replace(/[*?]/g, '').toLowerCase();
  const matches = [];
  const visited = new Set();
  const deadline = Date.now() + 8000;

  async function walkFind(relDir, allowVendor) {
    if (matches.length >= maxResults || Date.now() >= deadline) return;
    let resolved;
    try {
      resolved = await resolveReadOnlyProjectPath(relDir, ownerWebContentsId);
    } catch {
      return;
    }
    if (visited.has(resolved.target)) return;
    visited.add(resolved.target);
    let entries = [];
    try {
      entries = await fs.readdir(resolved.target, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (matches.length >= maxResults || Date.now() >= deadline) return;
      const childRel = relDir === '.' ? entry.name : path.join(relDir, entry.name);
      const childNorm = childRel.replace(/\\/g, '/');
      if (isIgnoredName(entry.name) || isSensitivePath(childRel)) continue;
      if (!allowVendor && LOW_VALUE_PATH_PATTERN.test(childRel)) continue;
      if (allowVendor && /(?:^|[\\/])(?:\.idea|assets?|fonts?|node_modules|dist|build|coverage|tmp|cache)(?:[\\/]|$)/i.test(childRel)) continue;
      let isDir = entry.isDirectory();
      let isFile = entry.isFile();
      if (entry.isSymbolicLink()) {
        try {
          const linkRes = await resolveReadOnlyProjectPath(childRel, ownerWebContentsId);
          const linkStat = await fs.stat(linkRes.target);
          isDir = linkStat.isDirectory();
          isFile = linkStat.isFile();
        } catch {
          continue;
        }
      }
      if (isDir) {
        if (globRegex.test(entry.name) || (needle && childNorm.toLowerCase().includes(needle))) {
          matches.push(childNorm);
        }
        await walkFind(childRel, allowVendor);
      } else if (isFile) {
        const ext = path.extname(entry.name).toLowerCase().replace(/^\./, '');
        if (extensions.length > 0 && !extensions.includes(ext)) continue;
        if (globRegex.test(entry.name) || globRegex.test(childNorm) || (needle && childNorm.toLowerCase().includes(needle))) {
          matches.push(childNorm);
        }
      }
    }
  }

  const explicitVendorScope = /(?:^|[\\/])vendor(?:[\\/]|$)/i.test(scope);
  await walkFind(scope, explicitVendorScope);
  if (matches.length === 0 && !explicitVendorScope) {
    try {
      const vendorScope = scope === '.' ? 'vendor' : path.join(scope, 'vendor');
      await walkFind(vendorScope, true);
    } catch {}
  }
  await appendAudit(root, 'find_files', `${scope}:${rawPattern}`, 'success');
  return {
    ok: true,
    pattern: rawPattern,
    scope,
    files: matches.slice(0, maxResults),
    truncated: matches.length >= maxResults,
  };
}

module.exports = {
  chooseProjectFolder, listDirectory, readFile, searchCode, findFiles, runVerification, runVerificationInWorktree, runGit, commitGitChanges,
  createWorkspaceCheckpoint, listWorkspaceCheckpoints, restoreWorkspaceCheckpoint,
  applyWindowsCleanupOutcome,
  auditAndPropagateWindowsSandboxFailure,
  getVerificationScripts, resolveWithinRoot, resolveReadOnlyWithinRoot, resolveProjectScope, normalizeScopedProjectPath, clearProject, releaseProject,
  assertProjectOwner, getProjectRoot, safeEnvironment, NETWORK_POLICY, isSensitivePath,
  discoverProjectByName, getProjectDiscoveryRoots, configureAuditDirectory, findEnclosingProjectRoot,
  rankProjectCandidates,
  redactRuntimeValue, parseRuntimeFailure, mapRuntimeSource, classifyProjectSignals,
  PROJECT_MANIFESTS, VERIFICATION_PROFILES,
  detectProjectType, detectDevServerConfiguration,
  createIsolatedWorkspaceCopy,
  getProjectState, attachProject, setAuthoritativeProject, detachAuthoritativeProject, PROJECT_STATUSES,
  projectStatusForFsError, pendingAttachmentSequences, sanitizeAttachmentErrorMessage,
};
