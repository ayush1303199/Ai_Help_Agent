const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { authorizeAppOwnedMutation } = require('./appOwnedPersistence.cjs');
const { INDEX_STAGE, runIndexStage } = require('./coding-pipeline/index/indexStage.cjs');
const { createSemanticProjectGraph } = require('./coding-pipeline/projectGraphModel.cjs');
const { extractPathAliases } = require('./coding-pipeline/moduleResolver.cjs');
const { parseAstEvidence } = require('./coding-pipeline/astParser.cjs');

const SUPPORTED = new Set(['.js', '.jsx', '.ts', '.tsx', '.mjs', '.cjs', '.php', '.java', '.kt', '.go', '.rb', '.cs', '.fs', '.vb', '.rs', '.py']);
const ignored = new Set(['.git', 'node_modules', 'dist', 'build', 'coverage', '.next', '.turbo', '.cache', 'logs', 'tmp', 'temp']);
const sensitiveNames = /^(?:\.env(?:\..*)?|.*\.(?:pem|key|p12|pfx|crt|cer|der)|id_rsa(?:\..*)?)$/i;
const sensitiveDirectories = new Set(['.ssh', '.aws', '.azure', '.config']);
const SEMANTIC_MODEL_ID = 'jinaai/jina-embeddings-v2-base-code';
const SEMANTIC_CACHE_VERSION = 1;
const SEMANTIC_MAX_FILES = 1200;
const SEMANTIC_MAX_FILE_BYTES = 256 * 1024;
const SEMANTIC_MAX_CHUNKS = 12000;
const SEMANTIC_CHUNK_LINES = 40;
const SEMANTIC_CHUNK_OVERLAP = 10;
const SEMANTIC_BATCH_SIZE = 16;
let semanticConfiguration = null;
let semanticPipelinePromise = null;
const semanticIndexes = new Map();
const semanticLocks = new Map();
function isIgnoredName(name) {
  const normalized = String(name || '').toLowerCase();
  return ignored.has(normalized) || normalized.startsWith('.developer-journal-') || normalized.endsWith('.log');
}
function isSensitivePath(relativePath) {
  return String(relativePath || '').replace(/\\/g, '/').split('/').filter(Boolean)
    .some((segment) => sensitiveDirectories.has(segment.toLowerCase()) || sensitiveNames.test(segment));
}
const digest = (text) => crypto.createHash('sha256').update(text).digest('hex');
const REPO_CONFIG_FILES = new Set([
  'package.json', 'tsconfig.json', 'tsconfig.app.json',
  'vite.config.js', 'vite.config.ts', 'vite.config.mjs',
  'eslint.config.js', 'eslint.config.mjs',
  'playwright.config.js', 'playwright.config.ts',
  'composer.json', 'composer.lock', 'phpunit.xml', 'phpunit.xml.dist',
  'requirements.txt', 'pyproject.toml', 'Gemfile', 'pom.xml', 'build.gradle',
  'Cargo.toml', 'go.mod', 'README.md', 'README.MD', '.gitignore'
]);

function inside(root, target) {
  const relative = path.relative(root, target);
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}
function symbolKind(match) {
  return match[1] || 'symbol';
}
function parseSource(relativePath, content) {
  const symbols = [];
  const imports = [];
  const exports = [];
  const definitions = [];
  const references = [];
  const lines = content.split(/\r?\n/);
  lines.forEach((line, index) => {
    const declaration = line.match(/\b(?:export\s+)?(?:async\s+)?(?:function|class|interface|type|enum|const|let|var)\s+([A-Za-z_$][\w$]*)|\b(?:class|function)\s+([A-Za-z_][\w]*)/);
    if (declaration) {
      const name = declaration[1] || declaration[2];
      const kind = symbolKind(line.match(/\b(function|class|interface|type|enum|const|let|var)\b/));
      const symbol = { name, kind, path: relativePath, line: index + 1, column: Math.max(0, line.indexOf(name)) + 1 };
      symbols.push(symbol); definitions.push(symbol);
      if (/^\s*export\b/.test(line)) exports.push({ name: declaration[1], path: relativePath, line: index + 1 });
    }
    const imported = line.match(/^\s*import\s+(?:.+?\s+from\s+)?['"]([^'"]+)['"]/);
    const required = line.match(/\brequire\(\s*['"]([^'"]+)['"]\s*\)/);
    if (imported || required) imports.push({ source: (imported || required)[1], path: relativePath, line: index + 1 });
    for (const reference of line.matchAll(/\b([A-Za-z_$][\w$]*)\s*\(/g)) references.push({ name: reference[1], path: relativePath, line: index + 1 });
  });

  let astData = null;
  try {
    astData = parseAstEvidence(relativePath, content);
  } catch {
    astData = null;
  }

  const symbolMap = new Map();
  for (const s of symbols) {
    symbolMap.set(`${s.name}:${s.line}`, s);
  }
  if (astData && Array.isArray(astData.symbols)) {
    for (const s of astData.symbols) {
      const key = `${s.name}:${s.line}`;
      if (!symbolMap.has(key)) {
        symbolMap.set(key, s);
      } else {
        const existing = symbolMap.get(key);
        if (s.signature && !existing.signature) existing.signature = s.signature;
        if (s.endLine && !existing.endLine) existing.endLine = s.endLine;
        if (s.extends && !existing.extends) existing.extends = s.extends;
        if (s.parent && !existing.parent) existing.parent = s.parent;
      }
    }
  }

  const mergedSymbols = Array.from(symbolMap.values());
  const calls = astData?.calls || [];
  const outline = astData?.outline || [];
  const inheritance = astData?.inheritance || [];

  return {
    path: relativePath,
    hash: digest(content),
    symbols: mergedSymbols,
    imports,
    exports,
    definitions: mergedSymbols,
    references,
    calls,
    outline,
    inheritance,
    dependencyEdges: imports.map((item) => ({ from: relativePath, to: item.source, line: item.line })),
    capabilities: {
      symbols: true,
      imports: true,
      exports: true,
      definitions: true,
      references: true,
      calls: true,
      outline: true,
      inheritance: true,
      typeResolution: false,
      guaranteedCallGraph: calls.length > 0,
      languages: ['javascript', 'typescript', 'php', 'java', 'go', 'ruby', 'dotnet', 'rust', 'python'],
    },
    unsupported: ['type resolution'],
  };
}

async function readProjectMetadata(root) {
  const entries = await fs.readdir(root, { withFileTypes: true });
  const nameLookup = new Set(entries.filter((entry) => entry.isFile()).map((entry) => entry.name.toLowerCase()));
  const packageJsonPath = path.join(root, 'package.json');
  let packageJson = null;
  try {
    packageJson = JSON.parse(await fs.readFile(packageJsonPath, 'utf8'));
  } catch {
    packageJson = null;
  }
  const languages = new Set();
  const featureHints = new Set();
  const entryPoints = [];
  const configFiles = [];
  const sourceDirectories = [];
  const testDirectories = [];
  const directoryNames = new Set();
  const walk = async (directory, depth = 0, maxDepth = 3) => {
    if (depth > maxDepth) return;
    let currentEntries;
    try { currentEntries = await fs.readdir(directory, { withFileTypes: true }); } catch { return; }
    for (const entry of currentEntries) {
      const normalizedName = entry.name.toLowerCase();
      if (entry.isDirectory()) {
        const relative = path.relative(root, path.join(directory, entry.name)).replace(/\\/g, '/');
        if (isIgnoredName(normalizedName) || isSensitivePath(relative) || normalizedName.startsWith('.')) continue;
        directoryNames.add(relative);
        if (['src', 'app', 'client', 'server', 'electron', 'scripts', 'tests', 'test', '__tests__', 'lib', 'modules', 'controllers', 'models', 'views', 'routes', 'api', 'handlers', 'services', 'packages'].includes(entry.name)) {
          sourceDirectories.push(relative);
          if (entry.name === 'test' || entry.name === 'tests' || normalizedName.includes('test')) testDirectories.push(relative);
          if (entry.name === 'server' || entry.name === 'electron') featureHints.add(entry.name);
        }
        if (['test', 'tests', '__tests__'].includes(entry.name) || normalizedName.includes('test')) testDirectories.push(relative);
        if (depth < maxDepth) await walk(path.join(directory, entry.name), depth + 1, maxDepth);
      } else if (entry.isFile()) {
        const lowerName = entry.name.toLowerCase();
        const relative = path.relative(root, path.join(directory, entry.name)).replace(/\\/g, '/');
        if (lowerName.endsWith('.php')) languages.add('php');
        if (lowerName.endsWith('.java') || lowerName.endsWith('.kt')) languages.add('java');
        if (lowerName.endsWith('.go')) languages.add('go');
        if (lowerName.endsWith('.rb')) languages.add('ruby');
        if (lowerName.endsWith('.cs') || lowerName.endsWith('.fs') || lowerName.endsWith('.vb')) languages.add('dotnet');
        if (lowerName.endsWith('.rs')) languages.add('rust');
        if (lowerName.endsWith('.py')) languages.add('python');
        if (lowerName.endsWith('.ts') || lowerName.endsWith('.tsx') || lowerName.endsWith('.js') || lowerName.endsWith('.jsx')) languages.add(lowerName.endsWith('.ts') || lowerName.endsWith('.tsx') ? 'typescript' : 'javascript');
        if (REPO_CONFIG_FILES.has(entry.name) || lowerName.endsWith('.config.js') || lowerName.endsWith('.config.ts') || lowerName.endsWith('.config.mjs') || lowerName.endsWith('.config.cjs')) configFiles.push(relative);
        if (entry.name === 'package.json' || entry.name === 'tsconfig.json' || entry.name === 'vite.config.ts' || entry.name === 'vite.config.js' || entry.name === 'electron' || relative.includes('/electron/')) featureHints.add(entry.name);
        if (['index.js', 'index.ts', 'main.js', 'main.ts', 'server.js', 'server.ts', 'preload.js', 'preload.cjs', 'electron/main.cjs', 'index.php', 'yii', 'artisan', 'manage.py', 'app.py', 'main.py', 'main.go'].includes(entry.name)) entryPoints.push(relative);
      }
    }
  };
  await walk(root, 0, 2);
  if (nameLookup.has('composer.json')) featureHints.add('composer');
  if (nameLookup.has('yii')) featureHints.add('yii2');
  if (nameLookup.has('artisan')) featureHints.add('laravel');
  if (nameLookup.has('manage.py')) featureHints.add('django');
  if (packageJson) {
    const depNames = Object.keys({ ...(packageJson.dependencies || {}), ...(packageJson.devDependencies || {}), ...(packageJson.peerDependencies || {}) });
    if (depNames.some((name) => /react|next|vue|svelte/.test(name))) featureHints.add('ui-framework');
    if (depNames.some((name) => /electron|tauri/.test(name))) featureHints.add('desktop-app');
    if (depNames.some((name) => /express|koa|fastify|ws/.test(name))) featureHints.add('server-runtime');
    if (packageJson.scripts) {
      for (const [name, command] of Object.entries(packageJson.scripts)) {
        if (typeof command === 'string') {
          if (/vite|webpack|rollup|esbuild/.test(command)) featureHints.add('build-tool');
          if (/electron/.test(command)) featureHints.add('electron');
          if (/(test|vitest|jest|mocha|ava)/.test(command)) testDirectories.push('package.json');
        }
      }
    }
  }
  const packageManager = packageJson ? (
    nameLookup.has('pnpm-lock.yaml') ? 'pnpm' :
    nameLookup.has('yarn.lock') ? 'yarn' :
    nameLookup.has('package-lock.json') ? 'npm' : 'unknown'
  ) : (nameLookup.has('composer.json') ? 'composer' : nameLookup.has('gemfile') ? 'bundler' : nameLookup.has('cargo.toml') ? 'cargo' : 'unknown');
  const sourceSet = [...new Set(sourceDirectories)].slice(0, 32);
  if (sourceSet.length === 0 && (languages.size || entryPoints.length)) sourceSet.push('.');
  const priorityFiles = [...new Set([...configFiles, ...entryPoints, ...sourceSet].filter((value) => value && !value.startsWith('.')))].slice(0, 80);
  return {
    root,
    packageManager,
    packageScripts: packageJson?.scripts && typeof packageJson.scripts === 'object' ? { ...packageJson.scripts } : {},
    languages: [...languages].sort(),
    frameworks: [...featureHints].sort(),
    type: 'repository-map',
    entryPoints: [...new Set(entryPoints)].slice(0, 32),
    sourceDirectories: sourceSet,
    testDirectories: [...new Set(testDirectories)].slice(0, 32),
    configFiles: [...new Set(configFiles)].slice(0, 64),
    importantFiles: priorityFiles,
    directorySummary: [...new Set(directoryNames)].slice(0, 80),
    serverClientBoundary: {
      hasServer: sourceDirectories.some((directory) => directory.toLowerCase().includes('server')),
      hasClient: sourceDirectories.some((directory) => directory.toLowerCase().includes('src') || directory.toLowerCase().includes('client') || directory.toLowerCase().includes('ui')),
      hasElectron: sourceDirectories.some((directory) => directory.toLowerCase().includes('electron')),
    },
  };
}

async function buildRepositoryMap(rootInput, previous = null) {
  const root = await fs.realpath(rootInput);
  const metadata = await readProjectMetadata(root);
  const directorySummary = metadata.directorySummary;
  const structure = directorySummary.slice(0, 200).map((entry) => ({ path: entry, type: entry.includes('.') ? 'file' : 'directory' }));
  const scripts = metadata.packageScripts || {};
  const cacheKey = digest(JSON.stringify({ root, metadata }));
  return { root, generatedAt: new Date().toISOString(), cacheKey, ...metadata, scripts, structure, previousCacheHit: Boolean(previous && previous.cacheKey === cacheKey) };
}

async function buildSemanticProjectGraph(root, contentsMap = null, options = {}) {
  let aliasConfig = null;
  try {
    const tsconfigRaw = await fs.readFile(path.join(root, 'tsconfig.json'), 'utf8');
    aliasConfig = extractPathAliases(JSON.parse(tsconfigRaw));
  } catch {
    try {
      const jsconfigRaw = await fs.readFile(path.join(root, 'jsconfig.json'), 'utf8');
      aliasConfig = extractPathAliases(JSON.parse(jsconfigRaw));
    } catch {
      aliasConfig = null;
    }
  }

  const graph = createSemanticProjectGraph(root, { aliasConfig, ...options });
  if (contentsMap) {
    graph.buildFromWorkspace(contentsMap);
  }
  return graph;
}

async function buildIndex(rootInput, previous = null) {
  const root = await fs.realpath(rootInput);
  const files = [];
  const walk = async (directory) => {
    for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
      const absolute = path.join(directory, entry.name);
      const relative = path.relative(root, absolute).replace(/\\/g, '/');
      if (isIgnoredName(entry.name) || isSensitivePath(relative)) continue;
      if (entry.isDirectory()) {
        const canonical = await fs.realpath(absolute);
        if (!inside(root, canonical) || canonical !== absolute) continue;
        await walk(canonical);
      }
      else if (entry.isFile() && SUPPORTED.has(path.extname(entry.name).toLowerCase())) files.push(absolute);
    }
  };
  await walk(root);
  const old = previous?.files || {};
  const indexed = {};
  const contentsMap = new Map();
  for (const absolute of files) {
    const relative = path.relative(root, absolute).replace(/\\/g, '/');
    const content = await fs.readFile(absolute, 'utf8');
    contentsMap.set(relative, content);
    const oldEntry = old[relative];
    indexed[relative] = oldEntry?.hash === digest(content) ? oldEntry : parseSource(relative, content);
  }
  const semanticGraph = await buildSemanticProjectGraph(root, contentsMap);
  const dependencyEdges = Object.values(indexed).flatMap((file) => file.dependencyEdges || []);
  const dependencyGraph = {
    nodes: Object.keys(indexed),
    edges: semanticGraph.edges.length > 0 ? semanticGraph.edges : dependencyEdges.slice(0, 2000),
    unresolved: semanticGraph.unresolvedReferences,
    capabilities: {
      staticImports: true,
      resolvedPaths: semanticGraph.edges.length > 0,
      dynamicImports: true,
      reExports: true,
      pathAliases: Boolean(semanticGraph.aliasConfig),
    },
    semanticGraph,
  };
  const cacheHits = files.filter((absolute) => {
    const relative = path.relative(root, absolute).replace(/\\/g, '/');
    return Boolean(old[relative] && old[relative].hash === indexed[relative].hash);
  }).length;
  return {
    root, createdAt: new Date().toISOString(), files: indexed,
    cacheHits,
    capabilities: { parser: 'deterministic-regex', typeResolution: false, guaranteedCallGraph: false,
      supportedExtensions: [...SUPPORTED] },
    dependencyGraph,
    repositoryMap: await buildRepositoryMap(root),
  };
}
function searchSymbols(index, query) {
  const normalized = String(query || '').toLowerCase();
  if (!normalized) return [];
  return Object.values(index.files).flatMap((file) => file.symbols.filter((symbol) => symbol.name.toLowerCase().includes(normalized)).map((symbol) => ({ ...symbol, relationship: 'symbol' }))).slice(0, 100);
}
function definitions(index, name) {
  return Object.values(index.files).flatMap((file) => file.definitions.filter((item) => item.name === name));
}
function relationships(index, name) {
  return Object.values(index.files).flatMap((file) => file.references.filter((item) => item.name === name).map((item) => ({ ...item, relationship: 'reference' })));
}
function findReferences(index, query) {
  const normalized = String(query || '').trim();
  if (!normalized) return [];
  const matches = [];
  for (const file of Object.values(index.files)) {
    for (const item of file.definitions) {
      if (item.name === normalized) matches.push({ symbol: item.name, kind: item.kind, file: item.path, line: item.line, relationship: 'definition' });
    }
    for (const item of file.references) {
      if (item.name === normalized) matches.push({ symbol: item.name, kind: 'reference', file: item.path, line: item.line, relationship: 'reference' });
    }
  }
  return matches.slice(0, 100);
}

function getFileOutline(index, filePath) {
  if (!index?.files) return [];
  const normalized = String(filePath || '').replace(/\\/g, '/').replace(/^\.\//, '');
  const file = index.files[normalized];
  if (file?.outline) return file.outline;
  for (const [key, val] of Object.entries(index.files)) {
    if (key.endsWith(normalized) || normalized.endsWith(key)) {
      if (val.outline) return val.outline;
    }
  }
  return [];
}

function findCallers(index, targetSymbol, targetFilePath = null) {
  if (!index?.files) return [];
  const query = String(targetSymbol || '').trim();
  if (!query) return [];
  const shortQuery = query.includes('.') ? query.split('.').pop() : query;
  const normalizedTarget = targetFilePath && targetFilePath !== '.'
    ? String(targetFilePath).replace(/\\/g, '/').replace(/^\.\//, '')
    : null;
  const callers = [];
  const seen = new Set();

  for (const file of Object.values(index.files)) {
    if (Array.isArray(file.calls)) {
      for (const call of file.calls) {
        if (call.callee === query || call.callee === shortQuery || call.callee.endsWith(`.${shortQuery}`)) {
          const key = `${call.path}:${call.line}:${call.caller}`;
          if (!seen.has(key)) {
            seen.add(key);
            const sameFile = normalizedTarget ? (call.path === normalizedTarget || call.path.endsWith(normalizedTarget)) : false;
            const importsTarget = normalizedTarget && Array.isArray(file.imports)
              ? file.imports.some((imp) => {
                  const src = String(imp.source || imp.specifier || '');
                  const targetStem = normalizedTarget.replace(/\.[^/.]+$/, '').split('/').pop();
                  return src.includes(normalizedTarget.replace(/\.[^/.]+$/, '')) || (targetStem && src.endsWith(`/${targetStem}`)) || src === targetStem;
                })
              : false;
            callers.push({
              caller: call.caller,
              callee: call.callee,
              file: call.path,
              line: call.line,
              relationship: 'caller',
              _score: sameFile ? 2 : (importsTarget ? 1 : 0),
            });
          }
        }
      }
    }
  }
  if (normalizedTarget) {
    callers.sort((a, b) => b._score - a._score || a.file.localeCompare(b.file) || a.line - b.line);
  }
  return callers.map(({ _score, ...rest }) => rest).slice(0, 100);
}

function findCallees(index, sourceSymbol, sourceFilePath = null) {
  if (!index?.files) return [];
  const query = String(sourceSymbol || '').trim();
  if (!query) return [];
  const shortQuery = query.includes('.') ? query.split('.').pop() : query;
  const normalizedPath = sourceFilePath && sourceFilePath !== '.'
    ? String(sourceFilePath).replace(/\\/g, '/').replace(/^\.\//, '')
    : null;
  const callees = [];
  const seen = new Set();

  for (const file of Object.values(index.files)) {
    if (normalizedPath && !file.path.endsWith(normalizedPath) && !normalizedPath.endsWith(file.path)) {
      continue;
    }
    if (Array.isArray(file.calls)) {
      for (const call of file.calls) {
        if (
          call.caller === query
          || call.caller === shortQuery
          || call.caller.endsWith(`.${shortQuery}`)
          || (query === '*' && (!normalizedPath || file.path.endsWith(normalizedPath)))
        ) {
          const key = `${call.path}:${call.line}:${call.callee}`;
          if (!seen.has(key)) {
            seen.add(key);
            callees.push({
              caller: call.caller,
              callee: call.callee,
              file: call.path,
              line: call.line,
              relationship: 'callee',
            });
          }
        }
      }
    }
  }
  return callees.slice(0, 100);
}

function getCallGraph(index, options = {}) {
  const symbol = options.symbol || options.name || null;
  const filePath = options.filePath || options.path || null;
  const callers = symbol ? findCallers(index, symbol, filePath) : [];
  const callees = symbol ? findCallees(index, symbol, filePath) : (filePath ? findCallees(index, '*', filePath) : []);
  const outline = filePath && filePath !== '.' ? getFileOutline(index, filePath) : [];
  return {
    symbol,
    filePath,
    callers,
    callees,
    outline,
    totalCallers: callers.length,
    totalCallees: callees.length,
  };
}
async function assertWithinRoot(rootInput, relativePath) {
  const root = await fs.realpath(rootInput);
  const lexical = path.resolve(root, String(relativePath || ''));
  if (!inside(root, lexical)) throw new Error('Path is outside the indexed root.');
  let target;
  try { target = await fs.realpath(lexical); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    target = await fs.realpath(path.dirname(lexical)).then((parent) => path.join(parent, path.basename(lexical)));
  }
  if (!inside(root, target)) throw new Error('Path is outside the indexed root.');
  return target;
}

function configureSemanticSearch(options = {}) {
  if (!options.cacheDirectory) throw new TypeError('Semantic search cache directory is required.');
  semanticConfiguration = {
    cacheDirectory: path.resolve(options.cacheDirectory),
    modelCacheDirectory: path.resolve(options.modelCacheDirectory || path.join(options.cacheDirectory, 'models')),
    createPipeline: options.createPipeline || null,
  };
  semanticPipelinePromise = null;
  semanticIndexes.clear();
  semanticLocks.clear();
}

async function getSemanticPipeline() {
  if (!semanticConfiguration) throw new Error('Semantic search has not been configured by the application.');
  if (!semanticPipelinePromise) {
    semanticPipelinePromise = (async () => {
      await authorizeAppOwnedMutation({
        root: semanticConfiguration.cacheDirectory,
        target: semanticConfiguration.modelCacheDirectory,
        resource: 'cache',
        operation: 'write',
      });
      await fs.mkdir(semanticConfiguration.modelCacheDirectory, { recursive: true });
      if (semanticConfiguration.createPipeline) {
        return semanticConfiguration.createPipeline(semanticConfiguration.modelCacheDirectory);
      }
      const { env, pipeline } = await import('@huggingface/transformers');
      env.cacheDir = semanticConfiguration.modelCacheDirectory;
      env.allowRemoteModels = true;
      return pipeline('feature-extraction', SEMANTIC_MODEL_ID, { dtype: 'q8' });
    })().catch((error) => {
      semanticPipelinePromise = null;
      throw error;
    });
  }
  return semanticPipelinePromise;
}

function semanticCachePath(root) {
  const rootId = digest(root).slice(0, 32);
  const modelId = digest(SEMANTIC_MODEL_ID).slice(0, 16);
  return path.join(semanticConfiguration.cacheDirectory, `${rootId}-${modelId}.json`);
}

async function readSemanticIndex(root) {
  if (semanticIndexes.has(root)) return semanticIndexes.get(root);
  const cachePath = semanticCachePath(root);
  let cached;
  try {
    cached = JSON.parse(await fs.readFile(cachePath, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') {
      const empty = { files: {} };
      semanticIndexes.set(root, empty);
      return empty;
    }
    throw new Error(`Could not read semantic search cache: ${error.message}`);
  }
  if (cached.version !== SEMANTIC_CACHE_VERSION || cached.modelId !== SEMANTIC_MODEL_ID || cached.root !== root || !cached.files || typeof cached.files !== 'object') {
    const empty = { files: {} };
    semanticIndexes.set(root, empty);
    return empty;
  }
  semanticIndexes.set(root, cached);
  return cached;
}

async function writeSemanticIndex(root, semanticIndex) {
  const cachePath = semanticCachePath(root);
  await authorizeAppOwnedMutation({
    root: semanticConfiguration.cacheDirectory,
    target: path.dirname(cachePath),
    resource: 'cache',
    operation: 'write',
  });
  await fs.mkdir(path.dirname(cachePath), { recursive: true });
  const temporaryPath = `${cachePath}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  const payload = JSON.stringify({
    version: SEMANTIC_CACHE_VERSION,
    modelId: SEMANTIC_MODEL_ID,
    root,
    files: semanticIndex.files,
  });
  try {
    await authorizeAppOwnedMutation({
      root: semanticConfiguration.cacheDirectory,
      target: temporaryPath,
      resource: 'cache',
      operation: 'write',
    });
    await fs.writeFile(temporaryPath, payload, { encoding: 'utf8', flag: 'wx' });
    await authorizeAppOwnedMutation({
      root: semanticConfiguration.cacheDirectory,
      target: cachePath,
      resource: 'cache',
      operation: 'replace',
    });
    await fs.rename(temporaryPath, cachePath);
  } catch (error) {
    await authorizeAppOwnedMutation({
      root: semanticConfiguration.cacheDirectory,
      target: temporaryPath,
      resource: 'cache',
      operation: 'remove',
    });
    await fs.rm(temporaryPath, { force: true });
    throw new Error(`Could not write semantic search cache: ${error.message}`);
  }
}

function validSemanticFileCache(fileCache, expectedHash) {
  if (!fileCache || fileCache.hash !== expectedHash || !Array.isArray(fileCache.chunks)) return false;
  return fileCache.chunks.every((chunk) =>
    Number.isInteger(chunk.startLine) && chunk.startLine > 0
    && Number.isInteger(chunk.endLine) && chunk.endLine >= chunk.startLine
    && Number.isInteger(chunk.dimensions) && chunk.dimensions > 0
    && typeof chunk.vector === 'string'
    && Buffer.from(chunk.vector, 'base64').length === chunk.dimensions
  );
}

function encodeVector(vector) {
  if (!Array.isArray(vector) || vector.length === 0 || vector.some((value) => !Number.isFinite(value))) {
    throw new Error('Semantic model returned an invalid embedding vector.');
  }
  const bytes = Buffer.alloc(vector.length);
  for (let index = 0; index < vector.length; index += 1) {
    bytes[index] = Math.max(-127, Math.min(127, Math.round(vector[index] * 127))) & 0xff;
  }
  return { vector: bytes.toString('base64'), dimensions: vector.length };
}

function decodedVector(encoded) {
  return Int8Array.from(Buffer.from(encoded, 'base64'));
}

function offlineDenseHashEmbedding(text, dim = 256) {
  const vec = new Float32Array(dim);
  const tokens = String(text || '').match(/[A-Za-z_][A-Za-z0-9_]*|\d+/g) || [];
  for (let tIdx = 0; tIdx < Math.min(tokens.length, 400); tIdx += 1) {
    const raw = tokens[tIdx];
    const parts = raw.match(/[A-Z]?[a-z]+|[A-Z]+(?=[A-Z]|$)|\d+/g) || [raw];
    const features = [raw.toLowerCase(), ...parts.map((p) => p.toLowerCase())];
    for (const feat of features) {
      if (feat.length < 2) continue;
      const hash = crypto.createHash('blake2b512').update(feat).digest();
      const idx = hash.readUInt32LE(0) % dim;
      const sign = (hash[4] & 1) === 0 ? 1 : -1;
      vec[idx] += sign;
    }
  }
  let sqSum = 0;
  for (let i = 0; i < dim; i += 1) sqSum += vec[i] * vec[i];
  const norm = Math.sqrt(sqSum);
  const arr = new Array(dim);
  for (let i = 0; i < dim; i += 1) arr[i] = norm > 1e-8 ? vec[i] / norm : 0;
  return encodeVector(arr);
}

async function embedTexts(texts) {
  if (!texts.length) return [];
  let extractor;
  try {
    extractor = await getSemanticPipeline();
  } catch (pipelineError) {
    if (semanticConfiguration?.createPipeline) {
      throw pipelineError;
    }
    return texts.map((text) => offlineDenseHashEmbedding(text));
  }
  const embeddings = [];
  for (let offset = 0; offset < texts.length; offset += SEMANTIC_BATCH_SIZE) {
    const batch = texts.slice(offset, offset + SEMANTIC_BATCH_SIZE);
    const output = await extractor(batch, { pooling: 'mean', normalize: true });
    const vectors = typeof output?.tolist === 'function' ? output.tolist() : output;
    if (!Array.isArray(vectors) || vectors.length !== batch.length) {
      throw new Error('Semantic model returned an unexpected embedding batch.');
    }
    for (const vector of vectors) {
      if (!Array.isArray(vector)) throw new Error('Semantic model returned an unexpected embedding vector.');
      embeddings.push(encodeVector(vector));
    }
  }
  return embeddings;
}

function splitSemanticChunks(relativePath, content) {
  const lines = content.split(/\r?\n/);
  const chunks = [];
  const stride = SEMANTIC_CHUNK_LINES - SEMANTIC_CHUNK_OVERLAP;
  for (let start = 0; start < lines.length; start += stride) {
    const end = Math.min(lines.length, start + SEMANTIC_CHUNK_LINES);
    const text = lines.slice(start, end).join('\n').trim();
    if (text) chunks.push({ startLine: start + 1, endLine: end, text: `${relativePath}\n${text}` });
    if (end === lines.length) break;
  }
  return chunks;
}

function isWithinScope(relativePath, scope) {
  const rawScope = String(scope || '.').replace(/\\/g, '/');
  const normalizedScope = rawScope === '.' ? '' : rawScope.replace(/^\.\//, '').replace(/\/+$/g, '');
  return !normalizedScope || relativePath === normalizedScope || relativePath.startsWith(`${normalizedScope}/`);
}

async function buildSemanticSearchIndex(index, scope) {
  const cached = await readSemanticIndex(index.root);
  const indexedFiles = {};
  const allFiles = Object.entries(index.files)
    .filter(([relativePath]) => !isSensitivePath(relativePath) && isWithinScope(relativePath, scope))
    .sort(([left], [right]) => left.localeCompare(right));
  const filesToIndex = allFiles.slice(0, SEMANTIC_MAX_FILES);
  const pendingChunks = [];
  let cachedFiles = 0;
  let indexedChunks = 0;
  let skippedFiles = 0;

  for (const [relativePath, file] of filesToIndex) {
    const existing = cached.files[relativePath];
    if (validSemanticFileCache(existing, file.hash)) {
      indexedFiles[relativePath] = existing;
      cachedFiles += 1;
      continue;
    }
    if (indexedChunks >= SEMANTIC_MAX_CHUNKS) {
      skippedFiles += 1;
      continue;
    }
    const absolute = await assertWithinRoot(index.root, relativePath);
    let content;
    try {
      content = await fs.readFile(absolute, 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT') {
        skippedFiles += 1;
        continue;
      }
      throw error;
    }
    if (Buffer.byteLength(content, 'utf8') > SEMANTIC_MAX_FILE_BYTES || digest(content) !== file.hash) {
      skippedFiles += 1;
      continue;
    }
    const chunks = splitSemanticChunks(relativePath, content).slice(0, SEMANTIC_MAX_CHUNKS - indexedChunks);
    for (const chunk of chunks) pendingChunks.push({ relativePath, hash: file.hash, ...chunk });
    indexedChunks += chunks.length;
  }

  if (pendingChunks.length) {
    const vectors = await embedTexts(pendingChunks.map((chunk) => chunk.text));
    for (let indexInBatch = 0; indexInBatch < pendingChunks.length; indexInBatch += 1) {
      const chunk = pendingChunks[indexInBatch];
      if (!indexedFiles[chunk.relativePath]) {
        indexedFiles[chunk.relativePath] = { hash: chunk.hash, chunks: [] };
      }
      indexedFiles[chunk.relativePath].chunks.push({
        startLine: chunk.startLine,
        endLine: chunk.endLine,
        ...vectors[indexInBatch],
      });
    }
  }

  const currentFilePaths = new Set(Object.keys(index.files));
  for (const [relativePath, fileCache] of Object.entries(cached.files)) {
    if (!currentFilePaths.has(relativePath) || isSensitivePath(relativePath) || indexedFiles[relativePath]) continue;
    const current = index.files[relativePath];
    if (current && validSemanticFileCache(fileCache, current.hash)) indexedFiles[relativePath] = fileCache;
  }

  const semanticIndex = { version: SEMANTIC_CACHE_VERSION, modelId: SEMANTIC_MODEL_ID, root: index.root, files: indexedFiles };
  await writeSemanticIndex(index.root, semanticIndex);
  semanticIndexes.set(index.root, semanticIndex);
  return {
    semanticIndex,
    indexedFiles: Object.keys(indexedFiles).length,
    cachedFiles,
    indexedChunks,
    skippedFiles: skippedFiles + Math.max(0, allFiles.length - filesToIndex.length),
    truncated: allFiles.length > filesToIndex.length || skippedFiles > 0,
  };
}

async function searchSemantic(index, query, options = {}) {
  if (!index?.root || !index.files || typeof index.files !== 'object') throw new TypeError('A repository index is required for semantic search.');
  const normalizedQuery = String(query || '').trim();
  if (!normalizedQuery || normalizedQuery.length > 200) throw new TypeError('Semantic search query is invalid.');
  if (semanticLocks.has(index.root)) {
    await semanticLocks.get(index.root);
    return searchSemantic(index, normalizedQuery, options);
  }
  const operation = (async () => {
    const canonicalRoot = await fs.realpath(index.root);
    if (canonicalRoot !== index.root) throw new Error('Semantic search repository root changed; rebuild the repository index.');
    const built = await buildSemanticSearchIndex(index, options.scope || '.');
    const [queryVector] = await embedTexts([normalizedQuery]);
    const queryValues = decodedVector(queryVector.vector);
    const results = [];
    for (const [relativePath, fileCache] of Object.entries(built.semanticIndex.files)) {
      if (!isWithinScope(relativePath, options.scope || '.')) continue;
      for (const chunk of fileCache.chunks) {
        const values = decodedVector(chunk.vector);
        if (values.length !== queryValues.length) continue;
        let score = 0;
        for (let offset = 0; offset < values.length; offset += 1) score += (values[offset] / 127) * queryValues[offset] / 127;
        results.push({ path: relativePath, line: chunk.startLine, endLine: chunk.endLine, score, text: '' });
      }
    }
    results.sort((left, right) => right.score - left.score || left.path.localeCompare(right.path) || left.line - right.line);
    const freshResults = [];
    const perFile = new Map();
    for (const result of results) {
      if (freshResults.length >= 30) break;
      const count = perFile.get(result.path) || 0;
      if (count >= 3) continue;
      const absolute = await assertWithinRoot(index.root, result.path);
      const content = await fs.readFile(absolute, 'utf8');
      if (digest(content) !== index.files[result.path]?.hash) continue;
      const lines = content.split(/\r?\n/);
      freshResults.push({
        ...result,
        text: lines.slice(result.line - 1, result.endLine).join('\n'),
        matchType: 'semantic',
      });
      perFile.set(result.path, count + 1);
    }
    return {
      status: 'ready',
      model: SEMANTIC_MODEL_ID,
      indexedFiles: built.indexedFiles,
      cachedFiles: built.cachedFiles,
      indexedChunks: built.indexedChunks,
      skippedFiles: built.skippedFiles,
      truncated: built.truncated,
      results: freshResults,
    };
  })();
  semanticLocks.set(index.root, operation);
  try {
    return await operation;
  } finally {
    semanticLocks.delete(index.root);
  }
}

function mergeSearchResults(lexicalResults, semanticResults, limit = 100) {
  const merged = new Map();
  const add = (items, source) => {
    items.forEach((item, rank) => {
      const key = `${item.path}:${item.line || 0}`;
      const current = merged.get(key) || { ...item, hybridScore: 0, matchType: source };
      current.hybridScore += 1 / (60 + rank + 1);
      if (source === 'semantic') {
        current.semanticScore = item.score;
        if (!current.text || current.matchType === 'semantic') current.text = item.text;
        if (current.matchType === 'lexical') current.matchType = 'hybrid';
      } else if (current.matchType === 'semantic') {
        current.matchType = 'hybrid';
      }
      if (source === 'lexical' || !Number.isFinite(current.score)) current.score = item.score;
      merged.set(key, current);
    });
  };
  add(Array.isArray(lexicalResults) ? lexicalResults : [], 'lexical');
  add(Array.isArray(semanticResults) ? semanticResults : [], 'semantic');
  return [...merged.values()]
    .sort((left, right) => right.hybridScore - left.hybridScore || String(left.path).localeCompare(String(right.path)) || (left.line || 0) - (right.line || 0))
    .slice(0, Math.max(0, limit));
}

module.exports = {
  SUPPORTED, parseSource, buildIndex, buildRepositoryMap, readProjectMetadata, searchSymbols, definitions, relationships,
  findReferences, inside, assertWithinRoot, isIgnoredName, isSensitivePath,
  configureSemanticSearch, searchSemantic, mergeSearchResults,
  getFileOutline, findCallers, findCallees, getCallGraph,
  INDEX_STAGE, runIndexStage,
  buildSemanticProjectGraph,
};
