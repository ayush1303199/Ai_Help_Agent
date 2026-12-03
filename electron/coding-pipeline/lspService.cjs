'use strict';

/**
 * In-Process Language Server Protocol (LSP) Service (Phase 3).
 *
 * Wraps the TypeScript Compiler LanguageService API (`ts.createLanguageService`)
 * to provide real-time, sub-second IDE-grade code intelligence for TypeScript
 * and JavaScript projects without spawning heavy external compiler processes:
 *  1. Semantic & Syntactic Diagnostics (`getDiagnostics`) - catches type mismatches,
 *     missing properties, invalid imports, undeclared variables, and syntax errors,
 *     including against unsaved/in-memory virtual edits (`content` overlays).
 *  2. Go-to-Definition (`getDefinition`) - resolves symbols at line/col or by name.
 *  3. Hover Type Info (`getTypeInfo`) - extracts full inferred/declared type signatures
 *     and JSDoc documentation (`getQuickInfoAtPosition`).
 *  4. Type-Aware References (`getReferences`) - finds definitions and all references.
 *  5. Fallback integration with `diagnosticEngine.fastDiagnosticCheck` and `developerIndex`
 *     AST indexes for Python, JSON, and non-TS languages.
 */

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const ts = require('typescript');
const { fastDiagnosticCheck } = require('./diagnosticEngine.cjs');
const lspStdioClient = require('./lspStdioClient.cjs');

let cachedPyrightBin;
function resolvePyrightBin(projectRoot) {
  if (projectRoot) {
    const localBin = path.join(
      projectRoot,
      'node_modules',
      '.bin',
      process.platform === 'win32' ? 'pyright.cmd' : 'pyright',
    );
    if (fs.existsSync(localBin)) return localBin;
  }
  if (cachedPyrightBin !== undefined) return cachedPyrightBin;
  const binName = process.platform === 'win32' ? 'pyright.cmd' : 'pyright';
  for (const candidate of [binName, 'pyright']) {
    try {
      execFileSync(candidate, ['--version'], { timeout: 1000, stdio: ['ignore', 'pipe', 'ignore'] });
      cachedPyrightBin = candidate;
      return cachedPyrightBin;
    } catch {
      // try next candidate
    }
  }
  cachedPyrightBin = null;
  return cachedPyrightBin;
}

function runOptionalPyrightDiagnostics({ projectRoot, absPath }) {
  if (!projectRoot || !absPath || !fs.existsSync(absPath)) return null;
  const bin = resolvePyrightBin(projectRoot);
  if (!bin) return null;
  try {
    let stdout = '';
    try {
      stdout = execFileSync(bin, ['--outputjson', absPath], {
        cwd: projectRoot,
        encoding: 'utf8',
        timeout: 4500,
        stdio: ['ignore', 'pipe', 'ignore'],
      });
    } catch (err) {
      if (err && typeof err.stdout === 'string' && err.stdout.trim()) {
        stdout = err.stdout;
      } else {
        return null;
      }
    }
    const parsed = JSON.parse(stdout || '{}');
    const diags = Array.isArray(parsed.generalDiagnostics) ? parsed.generalDiagnostics : [];
    const mapped = diags.slice(0, 40).map((diag) => ({
      line: Number(diag?.range?.start?.line ?? 0) + 1,
      column: Number(diag?.range?.start?.character ?? 0) + 1,
      message: String(diag?.message || 'Pyright diagnostic'),
      severity: diag?.severity === 'warning' ? 'warning' : 'error',
      rule: diag?.rule || undefined,
      source: 'pyright',
    }));
    const hasErrors = mapped.some((d) => d.severity === 'error');
    return {
      valid: !hasErrors,
      errors: mapped,
      syntaxChecked: true,
      semanticChecked: true,
      provider: 'pyright-lsp',
    };
  } catch {
    return null;
  }
}

const MAX_CACHED_PROJECTS = 6;
const TS_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts']);
const IGNORED_DIRS = new Set(['.git', 'node_modules', 'dist', 'build', 'coverage', '.next', '.turbo', '.cache']);

const projectServiceCache = new Map();

function normalizeSlashes(p) {
  return String(p || '').replace(/\\/g, '/');
}

function isInsideRoot(rootDir, targetPath) {
  const rel = path.relative(rootDir, targetPath);
  return rel === '' || (!rel.startsWith(`..${path.sep}`) && !rel.startsWith('../') && !path.isAbsolute(rel));
}

function collectProjectSourceFiles(rootDir, maxFiles = 600) {
  const collected = [];
  const walk = (dir, depth = 0) => {
    if (depth > 8 || collected.length >= maxFiles) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (collected.length >= maxFiles) break;
      const lower = entry.name.toLowerCase();
      if (entry.isDirectory()) {
        if (IGNORED_DIRS.has(lower) || lower.startsWith('.')) continue;
        walk(path.join(dir, entry.name), depth + 1);
      } else if (entry.isFile()) {
        const ext = path.extname(lower);
        if (TS_EXTENSIONS.has(ext) || lower.endsWith('.d.ts')) {
          collected.push(normalizeSlashes(path.join(dir, entry.name)));
        }
      }
    }
  };
  walk(rootDir, 0);
  return collected;
}

function loadCompilerOptions(rootDir) {
  const defaults = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    jsx: ts.JsxEmit.ReactJSX,
    allowJs: true,
    checkJs: false,
    esModuleInterop: true,
    allowSyntheticDefaultImports: true,
    resolveJsonModule: true,
    skipLibCheck: true,
    noEmit: true,
    strict: false,
  };

  for (const configName of ['tsconfig.app.json', 'tsconfig.json', 'jsconfig.json']) {
    const configPath = path.join(rootDir, configName);
    if (!fs.existsSync(configPath)) continue;
    try {
      const readResult = ts.readConfigFile(configPath, ts.sys.readFile);
      if (readResult.error || !readResult.config) continue;
      const parsed = ts.parseJsonConfigFileContent(
        readResult.config,
        ts.sys,
        rootDir,
        defaults,
        configPath,
      );
      if (parsed && parsed.options) {
        return {
          options: { ...defaults, ...parsed.options, noEmit: true, skipLibCheck: true },
          fileNames: Array.isArray(parsed.fileNames) && parsed.fileNames.length > 0
            ? parsed.fileNames.map(normalizeSlashes)
            : null,
        };
      }
    } catch {
      // Fall through to next config candidate or defaults
    }
  }

  return { options: defaults, fileNames: null };
}

function createProjectLanguageContext(projectRoot) {
  const canonicalRoot = fs.realpathSync(path.resolve(projectRoot));
  const { options, fileNames } = loadCompilerOptions(canonicalRoot);
  const initialFiles = fileNames || collectProjectSourceFiles(canonicalRoot);
  const fileVersions = new Map();
  const overlays = new Map(); // normalizedAbsPath -> { content: string, version: number }
  const trackedFiles = new Set(initialFiles.map((f) => normalizeSlashes(path.resolve(f))));
  const tsLibDir = normalizeSlashes(path.dirname(ts.getDefaultLibFilePath(options)));

  const isReadablePath = (fileName) => {
    const norm = normalizeSlashes(path.resolve(fileName));
    if (overlays.has(norm)) return true;
    if (isInsideRoot(canonicalRoot, norm)) return true;
    // Allow TypeScript built-in lib.*.d.ts declarations
    if (norm.startsWith(tsLibDir)) return true;
    return false;
  };

  const host = {
    getScriptFileNames: () => {
      const all = new Set(trackedFiles);
      for (const overlayPath of overlays.keys()) {
        all.add(overlayPath);
      }
      return Array.from(all);
    },
    getScriptVersion: (fileName) => {
      const norm = normalizeSlashes(path.resolve(fileName));
      if (overlays.has(norm)) {
        return `overlay-${overlays.get(norm).version}`;
      }
      const existing = fileVersions.get(norm);
      if (existing !== undefined) return String(existing);
      try {
        if (isReadablePath(norm) && fs.existsSync(norm)) {
          const stat = fs.statSync(norm);
          const ver = `${stat.mtimeMs}:${stat.size}`;
          fileVersions.set(norm, ver);
          return ver;
        }
      } catch {
        // Ignore stat failures
      }
      return '0';
    },
    getScriptSnapshot: (fileName) => {
      const norm = normalizeSlashes(path.resolve(fileName));
      if (overlays.has(norm)) {
        return ts.ScriptSnapshot.fromString(overlays.get(norm).content);
      }
      if (!isReadablePath(norm)) return undefined;
      try {
        if (!fs.existsSync(norm)) return undefined;
        return ts.ScriptSnapshot.fromString(fs.readFileSync(norm, 'utf8'));
      } catch {
        return undefined;
      }
    },
    getCurrentDirectory: () => normalizeSlashes(canonicalRoot),
    getCompilationSettings: () => options,
    getDefaultLibFileName: (opts) => normalizeSlashes(ts.getDefaultLibFilePath(opts)),
    fileExists: (fileName) => {
      const norm = normalizeSlashes(path.resolve(fileName));
      if (overlays.has(norm)) return true;
      if (!isReadablePath(norm)) return false;
      return ts.sys.fileExists(norm);
    },
    readFile: (fileName) => {
      const norm = normalizeSlashes(path.resolve(fileName));
      if (overlays.has(norm)) return overlays.get(norm).content;
      if (!isReadablePath(norm)) return undefined;
      return ts.sys.readFile(norm);
    },
    readDirectory: (dirPath, extensions, excludes, includes, depth) => {
      const norm = normalizeSlashes(path.resolve(dirPath));
      if (!isInsideRoot(canonicalRoot, norm)) return [];
      return ts.sys.readDirectory(norm, extensions, excludes, includes, depth);
    },
    directoryExists: (dirPath) => {
      const norm = normalizeSlashes(path.resolve(dirPath));
      if (!isInsideRoot(canonicalRoot, norm) && !norm.startsWith(tsLibDir)) return false;
      return ts.sys.directoryExists(norm);
    },
  };

  const registry = ts.createDocumentRegistry();
  const service = ts.createLanguageService(host, registry);

  return {
    root: canonicalRoot,
    service,
    overlays,
    trackedFiles,
    fileVersions,
    options,
  };
}

function getOrCreateContext(projectRoot) {
  const canonicalRoot = fs.realpathSync(path.resolve(projectRoot));
  if (projectServiceCache.has(canonicalRoot)) {
    const ctx = projectServiceCache.get(canonicalRoot);
    // Refresh LRU order
    projectServiceCache.delete(canonicalRoot);
    projectServiceCache.set(canonicalRoot, ctx);
    return ctx;
  }
  const ctx = createProjectLanguageContext(canonicalRoot);
  if (projectServiceCache.size >= MAX_CACHED_PROJECTS) {
    const oldestKey = projectServiceCache.keys().next().value;
    const oldCtx = projectServiceCache.get(oldestKey);
    try {
      oldCtx?.service?.dispose();
    } catch {
      // ignore dispose errors
    }
    projectServiceCache.delete(oldestKey);
  }
  projectServiceCache.set(canonicalRoot, ctx);
  return ctx;
}

function resolveScopedAbsPath(canonicalRoot, filePath) {
  const resolved = path.resolve(canonicalRoot, String(filePath || ''));
  if (!isInsideRoot(canonicalRoot, resolved)) {
    throw new Error(`Path "${filePath}" escapes the active project root.`);
  }
  return normalizeSlashes(resolved);
}

function toRelativePosix(canonicalRoot, absPath) {
  return normalizeSlashes(path.relative(canonicalRoot, absPath));
}

function positionToOffset(content, line = 1, column = 1) {
  const targetLine = Math.max(1, Number(line) || 1);
  const targetCol = Math.max(1, Number(column) || 1);
  const lines = String(content || '').split('\n');
  let offset = 0;
  for (let i = 0; i < targetLine - 1 && i < lines.length; i += 1) {
    offset += lines[i].length + 1;
  }
  const lineText = lines[Math.min(targetLine - 1, Math.max(0, lines.length - 1))] || '';
  return offset + Math.min(targetCol - 1, lineText.length);
}

function findSymbolOffset(content, symbol, preferredLine = null) {
  const text = String(content || '');
  const sym = String(symbol || '').trim();
  if (!sym) return null;
  const escaped = sym.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const regex = new RegExp(`\\b${escaped}\\b`, 'g');
  const lines = text.split('\n');

  if (Number.isInteger(preferredLine) && preferredLine >= 1 && preferredLine <= lines.length) {
    const lineContent = lines[preferredLine - 1];
    const m = new RegExp(`\\b${escaped}\\b`).exec(lineContent);
    if (m) {
      return positionToOffset(text, preferredLine, m.index + 1);
    }
  }
  const match = regex.exec(text);
  return match ? match.index : null;
}

function formatTsDiagnostics(canonicalRoot, program, diagnostics) {
  const formatted = [];
  for (const diag of diagnostics) {
    const message = ts.flattenDiagnosticMessageText(diag.messageText, ' ');
    const severity = diag.category === ts.DiagnosticCategory.Error
      ? 'error'
      : diag.category === ts.DiagnosticCategory.Warning
        ? 'warning'
        : 'info';
    let line = 1;
    let column = 1;
    let endLine = 1;
    let endColumn = 1;
    let relPath = null;
    if (diag.file && typeof diag.start === 'number') {
      const startLC = diag.file.getLineAndCharacterOfPosition(diag.start);
      const endPos = diag.start + (typeof diag.length === 'number' ? diag.length : 0);
      const endLC = diag.file.getLineAndCharacterOfPosition(endPos);
      line = startLC.line + 1;
      column = startLC.character + 1;
      endLine = endLC.line + 1;
      endColumn = endLC.character + 1;
      relPath = toRelativePosix(canonicalRoot, diag.file.fileName);
    }
    formatted.push({
      filePath: relPath,
      line,
      column,
      endLine,
      endColumn,
      code: `TS${diag.code}`,
      severity,
      category: 'typecheck',
      message,
    });
  }
  return formatted;
}

function withTemporaryOverlay(ctx, absPath, content, fn) {
  if (typeof content !== 'string') {
    return fn();
  }
  const previousOverlay = ctx.overlays.get(absPath);
  const nextVersion = (previousOverlay?.version || 0) + 1;
  ctx.overlays.set(absPath, { content, version: nextVersion });
  const wasTracked = ctx.trackedFiles.has(absPath);
  ctx.trackedFiles.add(absPath);
  try {
    return fn();
  } finally {
    if (previousOverlay) {
      ctx.overlays.set(absPath, previousOverlay);
    } else {
      ctx.overlays.delete(absPath);
      if (!wasTracked && !fs.existsSync(absPath)) {
        ctx.trackedFiles.delete(absPath);
      }
    }
  }
}

/**
 * Runs LSP syntactic + semantic diagnostics for a file (or optional in-memory content).
 */
function getDiagnostics({ projectRoot, filePath, content = null, includeSemantic = true }) {
  const relPath = String(filePath || '').trim();
  const ext = path.extname(relPath).toLowerCase();

  // For Python, JSON, or standalone invocations without a projectRoot, use fastDiagnosticCheck
  if (!projectRoot || !TS_EXTENSIONS.has(ext)) {
    const diskContent = typeof content === 'string'
      ? content
      : (projectRoot && relPath ? (() => {
          try {
            const abs = resolveScopedAbsPath(fs.realpathSync(path.resolve(projectRoot)), relPath);
            return fs.readFileSync(abs, 'utf8');
          } catch {
            return '';
          }
        })() : '');
    const fast = fastDiagnosticCheck({ filePath: relPath, content: diskContent });
    if (ext === '.py' && projectRoot && relPath && content === null && includeSemantic !== false) {
      try {
        const abs = resolveScopedAbsPath(fs.realpathSync(path.resolve(projectRoot)), relPath);
        const pyrightResult = runOptionalPyrightDiagnostics({ projectRoot, absPath: abs });
        if (pyrightResult) {
          const mergedErrors = fast.errors.length > 0 && pyrightResult.errors.length === 0
            ? fast.errors
            : pyrightResult.errors;
          return {
            valid: fast.valid && pyrightResult.valid,
            errors: mergedErrors,
            syntaxChecked: true,
            semanticChecked: true,
            filePath: relPath,
            provider: 'pyright-lsp',
          };
        }
      } catch {
        // fall through cleanly to python-ast-fast
      }
    }
    const providerName = ext === '.py'
      ? 'python-ast-fast'
      : ext === '.php'
        ? 'php-lint'
        : (ext === '.go' || ext === '.rs' || ext === '.java')
          ? `${ext.slice(1)}-syntax-fast`
          : 'fast-diagnostic';
    return {
      ...fast,
      filePath: relPath,
      provider: providerName,
      semanticChecked: false,
    };
  }

  const ctx = getOrCreateContext(projectRoot);
  const absPath = resolveScopedAbsPath(ctx.root, relPath);

  if (typeof content !== 'string' && !fs.existsSync(absPath)) {
    return {
      valid: false,
      errors: [{ line: 1, column: 1, message: `File not found: ${relPath}`, severity: 'error' }],
      syntaxChecked: false,
      semanticChecked: false,
      filePath: relPath,
      provider: 'typescript-lsp',
    };
  }

  return withTemporaryOverlay(ctx, absPath, content, () => {
    const syntactic = ctx.service.getSyntacticDiagnostics(absPath) || [];
    const semantic = includeSemantic ? (ctx.service.getSemanticDiagnostics(absPath) || []) : [];
    const allDiags = [...syntactic, ...semantic].slice(0, 30);
    const errors = formatTsDiagnostics(ctx.root, null, allDiags);
    return {
      valid: errors.filter((e) => e.severity === 'error').length === 0,
      errors,
      syntacticCount: syntactic.length,
      semanticCount: semantic.length,
      syntaxChecked: true,
      semanticChecked: Boolean(includeSemantic),
      filePath: toRelativePosix(ctx.root, absPath),
      provider: 'typescript-lsp',
    };
  });
}

/**
 * Resolves Go-to-Definition at a specific line/column or symbol name.
 */
function getDefinition({ projectRoot, filePath, line = null, column = null, symbol = null, content = null }) {
  if (!projectRoot || !filePath) {
    return { found: false, definitions: [], provider: 'none' };
  }
  const ext = path.extname(String(filePath)).toLowerCase();
  if (!TS_EXTENSIONS.has(ext)) {
    return { found: false, definitions: [], provider: 'unsupported-extension' };
  }

  const ctx = getOrCreateContext(projectRoot);
  const absPath = resolveScopedAbsPath(ctx.root, filePath);

  return withTemporaryOverlay(ctx, absPath, content, () => {
    const sourceText = typeof content === 'string'
      ? content
      : (fs.existsSync(absPath) ? fs.readFileSync(absPath, 'utf8') : '');
    if (!sourceText) {
      return { found: false, definitions: [], provider: 'typescript-lsp' };
    }

    let offset = null;
    if (Number.isInteger(line) && Number.isInteger(column) && line >= 1 && column >= 1) {
      offset = positionToOffset(sourceText, line, column);
    } else if (symbol) {
      offset = findSymbolOffset(sourceText, symbol, line);
    }
    if (offset === null) {
      return { found: false, definitions: [], provider: 'typescript-lsp' };
    }

    const defs = ctx.service.getDefinitionAtPosition(absPath, offset) || [];
    const program = ctx.service.getProgram();
    const mapped = [];
    for (const def of defs.slice(0, 20)) {
      const defAbs = normalizeSlashes(path.resolve(def.fileName));
      if (!isInsideRoot(ctx.root, defAbs) && !defAbs.includes('/node_modules/')) continue;
      const sf = program?.getSourceFile(def.fileName);
      let defLine = 1;
      let defCol = 1;
      let preview = '';
      if (sf && def.textSpan) {
        const lc = sf.getLineAndCharacterOfPosition(def.textSpan.start);
        defLine = lc.line + 1;
        defCol = lc.character + 1;
        const lines = sf.getFullText().split(/\r?\n/);
        preview = (lines[lc.line] || '').trim().slice(0, 160);
      }
      mapped.push({
        name: def.name,
        kind: def.kind,
        containerName: def.containerName || null,
        filePath: toRelativePosix(ctx.root, defAbs),
        line: defLine,
        column: defCol,
        preview,
      });
    }
    return {
      found: mapped.length > 0,
      definitions: mapped,
      provider: 'typescript-lsp',
    };
  });
}

/**
 * Extracts type signature and JSDoc hover information (`QuickInfo`) at position or symbol.
 */
function getTypeInfo({ projectRoot, filePath, line = null, column = null, symbol = null, content = null }) {
  if (!projectRoot || !filePath) {
    return { found: false, signature: null, provider: 'none' };
  }
  const ext = path.extname(String(filePath)).toLowerCase();
  if (!TS_EXTENSIONS.has(ext)) {
    return { found: false, signature: null, provider: 'unsupported-extension' };
  }

  const ctx = getOrCreateContext(projectRoot);
  const absPath = resolveScopedAbsPath(ctx.root, filePath);

  return withTemporaryOverlay(ctx, absPath, content, () => {
    const sourceText = typeof content === 'string'
      ? content
      : (fs.existsSync(absPath) ? fs.readFileSync(absPath, 'utf8') : '');
    if (!sourceText) {
      return { found: false, signature: null, provider: 'typescript-lsp' };
    }

    let offset = null;
    if (Number.isInteger(line) && Number.isInteger(column) && line >= 1 && column >= 1) {
      offset = positionToOffset(sourceText, line, column);
    } else if (symbol) {
      offset = findSymbolOffset(sourceText, symbol, line);
    }
    if (offset === null) {
      return { found: false, signature: null, provider: 'typescript-lsp' };
    }

    const quickInfo = ctx.service.getQuickInfoAtPosition(absPath, offset);
    if (!quickInfo) {
      return { found: false, signature: null, provider: 'typescript-lsp' };
    }

    const sf = ctx.service.getProgram()?.getSourceFile(absPath);
    const lc = sf ? sf.getLineAndCharacterOfPosition(quickInfo.textSpan.start) : { line: 0, character: 0 };
    return {
      found: true,
      symbol: symbol || undefined,
      kind: quickInfo.kind,
      kindModifiers: quickInfo.kindModifiers || '',
      signature: ts.displayPartsToString(quickInfo.displayParts),
      documentation: ts.displayPartsToString(quickInfo.documentation),
      filePath: toRelativePosix(ctx.root, absPath),
      line: lc.line + 1,
      column: lc.character + 1,
      provider: 'typescript-lsp',
    };
  });
}

/**
 * Finds all semantic references across the project for a symbol at position.
 */
function getReferences({ projectRoot, filePath, line = null, column = null, symbol = null, content = null }) {
  if (!projectRoot || !filePath) {
    return { found: false, references: [], provider: 'none' };
  }
  const ext = path.extname(String(filePath)).toLowerCase();
  if (!TS_EXTENSIONS.has(ext)) {
    return { found: false, references: [], provider: 'unsupported-extension' };
  }

  const ctx = getOrCreateContext(projectRoot);
  const absPath = resolveScopedAbsPath(ctx.root, filePath);

  return withTemporaryOverlay(ctx, absPath, content, () => {
    const sourceText = typeof content === 'string'
      ? content
      : (fs.existsSync(absPath) ? fs.readFileSync(absPath, 'utf8') : '');
    if (!sourceText) {
      return { found: false, references: [], provider: 'typescript-lsp' };
    }

    let offset = null;
    if (Number.isInteger(line) && Number.isInteger(column) && line >= 1 && column >= 1) {
      offset = positionToOffset(sourceText, line, column);
    } else if (symbol) {
      offset = findSymbolOffset(sourceText, symbol, line);
    }
    if (offset === null) {
      return { found: false, references: [], provider: 'typescript-lsp' };
    }

    const refGroups = ctx.service.findReferences(absPath, offset) || [];
    const program = ctx.service.getProgram();
    const references = [];
    for (const group of refGroups) {
      for (const ref of group.references || []) {
        const refAbs = normalizeSlashes(path.resolve(ref.fileName));
        if (!isInsideRoot(ctx.root, refAbs)) continue;
        const sf = program?.getSourceFile(ref.fileName);
        let refLine = 1;
        let refCol = 1;
        let preview = '';
        if (sf && ref.textSpan) {
          const lc = sf.getLineAndCharacterOfPosition(ref.textSpan.start);
          refLine = lc.line + 1;
          refCol = lc.character + 1;
          const lines = sf.getFullText().split(/\r?\n/);
          preview = (lines[lc.line] || '').trim().slice(0, 160);
        }
        references.push({
          filePath: toRelativePosix(ctx.root, refAbs),
          line: refLine,
          column: refCol,
          isDefinition: Boolean(ref.isDefinition),
          isWriteAccess: Boolean(ref.isWriteAccess),
          preview,
        });
        if (references.length >= 100) break;
      }
      if (references.length >= 100) break;
    }
    return {
      found: references.length > 0,
      references,
      provider: 'typescript-lsp',
    };
  });
}

function getRenameLocations({ projectRoot, filePath, line = null, column = null, symbol = null, content = null }) {
  if (!projectRoot || !filePath) {
    return { found: false, locations: [], provider: 'none' };
  }
  const ext = path.extname(String(filePath || '')).toLowerCase();
  if (!TS_EXTENSIONS.has(ext)) {
    return { found: false, locations: [], provider: 'unsupported-extension' };
  }

  const ctx = getOrCreateContext(projectRoot);
  const absPath = resolveScopedAbsPath(ctx.root, filePath);

  return withTemporaryOverlay(ctx, absPath, content, () => {
    const sourceText = typeof content === 'string'
      ? content
      : (fs.existsSync(absPath) ? fs.readFileSync(absPath, 'utf8') : '');
    if (!sourceText) {
      return { found: false, locations: [], provider: 'typescript-lsp' };
    }

    let offset = null;
    if (Number.isInteger(line) && Number.isInteger(column) && line >= 1 && column >= 1) {
      offset = positionToOffset(sourceText, line, column);
    } else if (symbol) {
      offset = findSymbolOffset(sourceText, symbol, line);
    }
    if (offset === null) {
      return { found: false, locations: [], provider: 'typescript-lsp' };
    }

    const rawLocations = typeof ctx.service.findRenameLocations === 'function'
      ? (ctx.service.findRenameLocations(absPath, offset, false, false) || [])
      : [];
    const program = ctx.service.getProgram();
    const locations = [];
    for (const loc of rawLocations) {
      const refAbs = normalizeSlashes(path.resolve(loc.fileName));
      if (!isInsideRoot(ctx.root, refAbs)) continue;
      const sf = program?.getSourceFile(loc.fileName);
      let refLine = 1;
      let refCol = 1;
      let preview = '';
      if (sf && loc.textSpan) {
        const lc = sf.getLineAndCharacterOfPosition(loc.textSpan.start);
        refLine = lc.line + 1;
        refCol = lc.character + 1;
        const lines = sf.getFullText().split(/\r?\n/);
        preview = (lines[lc.line] || '').trim().slice(0, 160);
      }
      locations.push({
        filePath: toRelativePosix(ctx.root, refAbs),
        line: refLine,
        column: refCol,
        startOffset: loc.textSpan ? loc.textSpan.start : 0,
        length: loc.textSpan ? loc.textSpan.length : 0,
        preview,
      });
      if (locations.length >= 250) break;
    }
    return {
      found: locations.length > 0,
      locations,
      provider: 'typescript-lsp',
    };
  });
}

function invalidateFile(projectRoot, filePath = null) {
  if (!projectRoot) return;
  let canonicalRoot;
  try {
    canonicalRoot = fs.realpathSync(path.resolve(projectRoot));
  } catch {
    return;
  }
  const ctx = projectServiceCache.get(canonicalRoot);
  if (!ctx) return;
  if (!filePath) {
    ctx.fileVersions.clear();
    return;
  }
  try {
    const abs = resolveScopedAbsPath(canonicalRoot, filePath);
    ctx.fileVersions.delete(abs);
    ctx.trackedFiles.add(abs);
  } catch {
    // ignore outside root
  }
}

function clearProject(projectRoot) {
  if (!projectRoot) return;
  let canonicalRoot;
  try {
    canonicalRoot = fs.realpathSync(path.resolve(projectRoot));
  } catch {
    return;
  }
  const ctx = projectServiceCache.get(canonicalRoot);
  if (ctx) {
    try {
      ctx.service.dispose();
    } catch {
      // ignore
    }
    projectServiceCache.delete(canonicalRoot);
  }
}

async function getDiagnosticsAsync({ projectRoot, filePath, content = null, includeSemantic = true }) {
  const relPath = String(filePath || '').trim();
  const ext = path.extname(relPath).toLowerCase();
  if (projectRoot && relPath && includeSemantic !== false && lspStdioClient.SERVER_SPECS[ext]) {
    try {
      const canonicalRoot = fs.realpathSync(path.resolve(projectRoot));
      const absPath = resolveScopedAbsPath(canonicalRoot, relPath);
      const sourceText = typeof content === 'string'
        ? content
        : (fs.existsSync(absPath) ? fs.readFileSync(absPath, 'utf8') : '');
      if (sourceText) {
        const stdioRes = await lspStdioClient.queryLspDiagnostics({
          projectRoot: canonicalRoot,
          absPath,
          ext,
          content: sourceText,
        });
        if (stdioRes) {
          return {
            ...stdioRes,
            filePath: relPath,
          };
        }
      }
    } catch {
      // fall through cleanly to sync diagnostics
    }
  }
  return getDiagnostics({ projectRoot, filePath, content, includeSemantic });
}

async function getDefinitionAsync({ projectRoot, filePath, line = null, column = null, symbol = null, content = null }) {
  const ext = path.extname(String(filePath || '')).toLowerCase();
  if (projectRoot && filePath && Number.isInteger(line) && Number.isInteger(column) && lspStdioClient.SERVER_SPECS[ext]) {
    try {
      const canonicalRoot = fs.realpathSync(path.resolve(projectRoot));
      const absPath = resolveScopedAbsPath(canonicalRoot, filePath);
      const sourceText = typeof content === 'string'
        ? content
        : (fs.existsSync(absPath) ? fs.readFileSync(absPath, 'utf8') : '');
      if (sourceText) {
        const res = await lspStdioClient.queryLspDefinition({
          projectRoot: canonicalRoot,
          absPath,
          ext,
          content: sourceText,
          line,
          column,
        });
        if (res && res.found) return res;
      }
    } catch {
      // fall back cleanly
    }
  }
  return getDefinition({ projectRoot, filePath, line, column, symbol, content });
}

async function getTypeInfoAsync({ projectRoot, filePath, line = null, column = null, symbol = null, content = null }) {
  const ext = path.extname(String(filePath || '')).toLowerCase();
  if (projectRoot && filePath && Number.isInteger(line) && Number.isInteger(column) && lspStdioClient.SERVER_SPECS[ext]) {
    try {
      const canonicalRoot = fs.realpathSync(path.resolve(projectRoot));
      const absPath = resolveScopedAbsPath(canonicalRoot, filePath);
      const sourceText = typeof content === 'string'
        ? content
        : (fs.existsSync(absPath) ? fs.readFileSync(absPath, 'utf8') : '');
      if (sourceText) {
        const res = await lspStdioClient.queryLspHover({
          projectRoot: canonicalRoot,
          absPath,
          ext,
          content: sourceText,
          line,
          column,
        });
        if (res && res.found) return res;
      }
    } catch {
      // fall back cleanly
    }
  }
  return getTypeInfo({ projectRoot, filePath, line, column, symbol, content });
}

module.exports = {
  getDiagnostics,
  getDiagnosticsAsync,
  getDefinition,
  getDefinitionAsync,
  getTypeInfo,
  getTypeInfoAsync,
  getReferences,
  getRenameLocations,
  invalidateFile,
  clearProject,
  shutdownPolyglotLsp: lspStdioClient.shutdownAllServers,
};
