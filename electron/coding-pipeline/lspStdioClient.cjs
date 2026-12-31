'use strict';

function envTimeoutMs(name, fallback, minValue = 500) {
  const raw = process.env[name];
  if (raw === undefined || raw === null || String(raw).trim() === '') return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= minValue ? Math.floor(parsed) : fallback;
}

/**
 * Real JSON-RPC 2.0 Stdio Language Server Protocol (LSP) Client.
 *
 * Manages bounded child LSP processes with Content-Length framing for polyglot
 * projects when an external server binary is present on PATH or node_modules:
 *   - Python: pyright-langserver --stdio
 *   - PHP:    intelephense --stdio
 *   - Go:     gopls serve
 *   - Rust:   rust-analyzer
 *   - Java:   jdtls
 *
 * Gracefully returns { available: false } when no external server binary is installed.
 */

const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { spawn, execFileSync } = require('node:child_process');

const SERVER_SPECS = Object.freeze({
  '.py': { languageId: 'python', candidates: [['pyright-langserver', ['--stdio']]] },
  '.php': { languageId: 'php', candidates: [['intelephense', ['--stdio']]] },
  '.go': { languageId: 'go', candidates: [['gopls', ['serve']]] },
  '.rs': { languageId: 'rust', candidates: [['rust-analyzer', []]] },
  '.java': { languageId: 'java', candidates: [['jdtls', []]] },
});

const binaryAvailabilityCache = new Map();
const activeClients = new Map(); // key: `${projectRoot}::${languageId}`

function resolveServerBinary(projectRoot, ext) {
  const spec = SERVER_SPECS[String(ext || '').toLowerCase()];
  if (!spec) return null;
  for (const [cmd, args] of spec.candidates) {
    if (projectRoot) {
      const localName = process.platform === 'win32' ? `${cmd}.cmd` : cmd;
      const localPath = path.join(projectRoot, 'node_modules', '.bin', localName);
      if (fs.existsSync(localPath)) {
        return { cmd: localPath, args, languageId: spec.languageId };
      }
    }
    const cacheKey = `${process.platform}:${cmd}`;
    let available = binaryAvailabilityCache.get(cacheKey);
    if (available === undefined) {
      try {
        const probe = process.platform === 'win32' ? 'where.exe' : 'which';
        execFileSync(probe, [cmd], { timeout: envTimeoutMs('AI_LSP_TIMEOUT_MS', 5000, 500), stdio: ['ignore', 'pipe', 'ignore'] });
        available = true;
      } catch {
        available = false;
      }
      binaryAvailabilityCache.set(cacheKey, available);
    }
    if (available) {
      return { cmd, args, languageId: spec.languageId };
    }
  }
  return null;
}

class LspStdioConnection {
  constructor({ projectRoot, cmd, args, languageId }) {
    this.projectRoot = projectRoot;
    this.cmd = cmd;
    this.args = args;
    this.languageId = languageId;
    this.nextId = 1;
    this.pending = new Map();
    this.diagnosticsByUri = new Map();
    this.docVersions = new Map();
    this.buffer = Buffer.alloc(0);
    this.initializedPromise = null;
    this.closed = false;

    this.proc = spawn(cmd, args, {
      cwd: projectRoot,
      shell: false,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.proc.stdout.on('data', (chunk) => this._onStdout(chunk));
    this.proc.on('exit', () => {
      this.closed = true;
      for (const [, waiter] of this.pending.entries()) {
        clearTimeout(waiter.timer);
        waiter.reject(new Error(`LSP server ${cmd} exited.`));
      }
      this.pending.clear();
    });
    this.proc.on('error', () => {
      this.closed = true;
    });
  }

  _writeFrame(payload) {
    if (this.closed || !this.proc.stdin || !this.proc.stdin.writable) {
      throw new Error('LSP stdio pipe closed.');
    }
    const body = JSON.stringify({ jsonrpc: '2.0', ...payload });
    const byteLen = Buffer.byteLength(body, 'utf8');
    const frame = `Content-Length: ${byteLen}\r\n\r\n${body}`;
    this.proc.stdin.write(frame, 'utf8');
  }

  _onStdout(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    while (true) {
      const headerEnd = this.buffer.indexOf('\r\n\r\n');
      if (headerEnd === -1) break;
      const headerText = this.buffer.slice(0, headerEnd).toString('ascii');
      const lenMatch = headerText.match(/Content-Length:\s*(\d+)/i);
      if (!lenMatch) {
        this.buffer = this.buffer.slice(headerEnd + 4);
        continue;
      }
      const bodyLen = Number.parseInt(lenMatch[1], 10);
      const totalLen = headerEnd + 4 + bodyLen;
      if (this.buffer.length < totalLen) break;
      const bodyStr = this.buffer.slice(headerEnd + 4, totalLen).toString('utf8');
      this.buffer = this.buffer.slice(totalLen);
      try {
        const msg = JSON.parse(bodyStr);
        this._handleMessage(msg);
      } catch {
        // ignore malformed LSP frame
      }
    }
  }

  _handleMessage(msg) {
    if (msg && Object.prototype.hasOwnProperty.call(msg, 'id') && this.pending.has(msg.id)) {
      const waiter = this.pending.get(msg.id);
      this.pending.delete(msg.id);
      clearTimeout(waiter.timer);
      if (msg.error) {
        waiter.reject(new Error(msg.error.message || 'LSP request error'));
      } else {
        waiter.resolve(msg.result);
      }
      return;
    }
    if (msg?.method === 'textDocument/publishDiagnostics' && msg.params?.uri) {
      this.diagnosticsByUri.set(
        String(msg.params.uri),
        Array.isArray(msg.params.diagnostics) ? msg.params.diagnostics : [],
      );
    }
  }

  request(method, params, timeoutMs = envTimeoutMs('AI_LSP_TIMEOUT_MS', 10000, 500)) {
    if (this.closed) return Promise.reject(new Error('LSP connection closed.'));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`LSP request '${method}' timed out.`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this._writeFrame({ id, method, params });
      } catch (err) {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(err);
      }
    });
  }

  notify(method, params) {
    if (this.closed) return;
    try {
      this._writeFrame({ method, params });
    } catch {
      // ignore closed pipe
    }
  }

  async ensureInitialized() {
    if (!this.initializedPromise) {
      const rootUri = pathToFileURL(this.projectRoot).href;
      this.initializedPromise = (async () => {
        await this.request('initialize', {
          processId: process.pid,
          rootUri,
          capabilities: {
            textDocument: {
              publishDiagnostics: { relatedInformation: false },
              definition: { linkSupport: false },
              hover: { contentFormat: ['plaintext', 'markdown'] },
            },
          },
        }, 3500);
        this.notify('initialized', {});
        return true;
      })();
    }
    return this.initializedPromise;
  }

  syncDocument(absPath, content) {
    const uri = pathToFileURL(absPath).href;
    const prevVersion = this.docVersions.get(uri) || 0;
    const nextVersion = prevVersion + 1;
    this.docVersions.set(uri, nextVersion);
    if (prevVersion === 0) {
      this.notify('textDocument/didOpen', {
        textDocument: {
          uri,
          languageId: this.languageId,
          version: nextVersion,
          text: content,
        },
      });
    } else {
      this.notify('textDocument/didChange', {
        textDocument: { uri, version: nextVersion },
        contentChanges: [{ text: content }],
      });
    }
    return uri;
  }

  close() {
    this.closed = true;
    try {
      this.notify('shutdown', {});
      this.proc.kill();
    } catch {
      // ignore
    }
  }
}

async function getOrStartClient(projectRoot, ext) {
  const resolved = resolveServerBinary(projectRoot, ext);
  if (!resolved) return null;
  const key = `${projectRoot}::${resolved.languageId}`;
  let client = activeClients.get(key);
  if (client && !client.closed) {
    await client.ensureInitialized();
    return client;
  }
  client = new LspStdioConnection({
    projectRoot,
    cmd: resolved.cmd,
    args: resolved.args,
    languageId: resolved.languageId,
  });
  activeClients.set(key, client);
  await client.ensureInitialized();
  return client;
}

async function queryLspDiagnostics({ projectRoot, absPath, ext, content }) {
  const client = await getOrStartClient(projectRoot, ext);
  if (!client) return null;
  const uri = client.syncDocument(absPath, content);
  await new Promise((resolve) => setTimeout(resolve, 250));
  const raw = client.diagnosticsByUri.get(uri) || [];
  const errors = raw.slice(0, 40).map((d) => ({
    line: Number(d?.range?.start?.line ?? 0) + 1,
    column: Number(d?.range?.start?.character ?? 0) + 1,
    message: String(d?.message || 'LSP diagnostic'),
    severity: d?.severity === 2 ? 'warning' : 'error',
    rule: d?.code ? String(d.code) : undefined,
    source: client.cmd,
  }));
  return {
    valid: !errors.some((e) => e.severity === 'error'),
    errors,
    syntaxChecked: true,
    semanticChecked: true,
    provider: `lsp:${client.languageId}`,
  };
}

async function queryLspDefinition({ projectRoot, absPath, ext, content, line, column }) {
  const client = await getOrStartClient(projectRoot, ext);
  if (!client) return null;
  const uri = client.syncDocument(absPath, content);
  const res = await client.request('textDocument/definition', {
    textDocument: { uri },
    position: { line: Math.max(0, Number(line || 1) - 1), character: Math.max(0, Number(column || 1) - 1) },
  });
  const items = Array.isArray(res) ? res : (res ? [res] : []);
  const definitions = items.slice(0, 15).map((loc) => {
    const locUri = String(loc?.uri || loc?.targetUri || '');
    const range = loc?.range || loc?.targetSelectionRange || loc?.targetRange;
    let relPath = locUri;
    try {
      if (locUri.startsWith('file://')) {
        relPath = path.relative(projectRoot, new URL(locUri)).replace(/\\/g, '/');
      }
    } catch {
      // keep raw uri fallback
    }
    return {
      filePath: relPath,
      line: Number(range?.start?.line ?? 0) + 1,
      column: Number(range?.start?.character ?? 0) + 1,
    };
  });
  return {
    found: definitions.length > 0,
    definitions,
    provider: `lsp:${client.languageId}`,
  };
}

async function queryLspHover({ projectRoot, absPath, ext, content, line, column }) {
  const client = await getOrStartClient(projectRoot, ext);
  if (!client) return null;
  const uri = client.syncDocument(absPath, content);
  const res = await client.request('textDocument/hover', {
    textDocument: { uri },
    position: { line: Math.max(0, Number(line || 1) - 1), character: Math.max(0, Number(column || 1) - 1) },
  });
  const rawContents = res?.contents;
  let docText = '';
  if (typeof rawContents === 'string') {
    docText = rawContents;
  } else if (rawContents && typeof rawContents === 'object') {
    if (typeof rawContents.value === 'string') {
      docText = rawContents.value;
    } else if (Array.isArray(rawContents)) {
      docText = rawContents.map((item) => (typeof item === 'string' ? item : item?.value || '')).join('\n');
    }
  }
  return {
    found: Boolean(docText.trim()),
    signature: docText.trim().split(/\r?\n/)[0] || null,
    documentation: docText.trim(),
    provider: `lsp:${client.languageId}`,
  };
}

function shutdownAllServers() {
  for (const [, client] of activeClients.entries()) {
    client.close();
  }
  activeClients.clear();
}

module.exports = {
  SERVER_SPECS,
  resolveServerBinary,
  queryLspDiagnostics,
  queryLspDefinition,
  queryLspHover,
  shutdownAllServers,
};
