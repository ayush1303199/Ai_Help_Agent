'use strict';

/**
 * External Model Context Protocol (MCP) Client for the Coding Agent.
 * Discovers `.mcp.json`, `.ai/mcp.json`, or `mcp.json` inside an attached project root
 * and executes JSON-RPC 2.0 `tools/list` and `tools/call` over stdio or HTTP/SSE.
 */

const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');

const CONFIG_CANDIDATES = ['.mcp.json', path.join('.ai', 'mcp.json'), 'mcp.json'];
const DEFAULT_CALL_TIMEOUT_MS = 15000;
const BLOCKED_ENV_KEYS = new Set(['NODE_OPTIONS', 'LD_PRELOAD', 'DYLD_INSERT_LIBRARIES']);

const activeClients = new Map(); // `${projectRoot}::${serverName}` -> client record

function isPathInsideRoot(root, candidate) {
  const rel = path.relative(path.resolve(root), path.resolve(candidate));
  return Boolean(rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel)));
}

async function discoverMcpConfig(projectRoot) {
  if (!projectRoot) return { configPath: null, servers: {} };
  const resolvedRoot = await fs.realpath(projectRoot).catch(() => path.resolve(projectRoot));

  for (const rel of CONFIG_CANDIDATES) {
    const candidate = path.join(resolvedRoot, rel);
    if (!isPathInsideRoot(resolvedRoot, candidate)) continue;
    try {
      const stat = await fs.lstat(candidate);
      if (stat.isSymbolicLink() || !stat.isFile()) continue;
      const realCandidate = await fs.realpath(candidate);
      if (!isPathInsideRoot(resolvedRoot, realCandidate)) continue;
      const raw = await fs.readFile(realCandidate, 'utf8');
      const parsed = JSON.parse(raw);
      const rawServers = parsed?.mcpServers && typeof parsed.mcpServers === 'object' ? parsed.mcpServers : {};
      const servers = {};
      for (const [name, entry] of Object.entries(rawServers)) {
        if (!entry || typeof entry !== 'object' || entry.disabled === true) continue;
        const cleanName = String(name || '').trim().slice(0, 80);
        if (!cleanName) continue;
        servers[cleanName] = {
          name: cleanName,
          command: typeof entry.command === 'string' ? entry.command.trim() : '',
          args: Array.isArray(entry.args) ? entry.args.map((a) => String(a)) : [],
          env: entry.env && typeof entry.env === 'object' ? entry.env : {},
          url: typeof entry.url === 'string' ? entry.url.trim() : '',
          timeoutMs: Math.max(1000, Math.min(60000, Number(entry.timeoutMs) || DEFAULT_CALL_TIMEOUT_MS)),
        };
      }
      return { configPath: rel.replace(/\\/g, '/'), servers };
    } catch {
      continue;
    }
  }
  return { configPath: null, servers: {} };
}

function sanitizeChildEnv(extraEnv = {}) {
  const merged = { ...process.env };
  for (const [k, v] of Object.entries(extraEnv || {})) {
    const key = String(k || '').trim();
    if (!key || BLOCKED_ENV_KEYS.has(key.toUpperCase())) continue;
    if (v !== undefined && v !== null) merged[key] = String(v);
  }
  return merged;
}

class StdioMcpConnection {
  constructor(projectRoot, serverConfig) {
    this.projectRoot = projectRoot;
    this.config = serverConfig;
    this.proc = null;
    this.nextId = 1;
    this.pending = new Map();
    this.buffer = Buffer.alloc(0);
    this.initialized = false;
  }

  _cleanupPending(err) {
    for (const [, waiter] of this.pending.entries()) {
      clearTimeout(waiter.timer);
      waiter.reject(err);
    }
    this.pending.clear();
  }

  async ensureStarted() {
    if (this.proc && this.proc.exitCode === null && this.initialized) return;
    if (!this.config.command) {
      throw new Error(`MCP server "${this.config.name}" is missing a stdio command.`);
    }

    this.proc = spawn(this.config.command, this.config.args, {
      cwd: this.projectRoot,
      env: sanitizeChildEnv(this.config.env),
      shell: false,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.buffer = Buffer.alloc(0);
    this.initialized = false;

    this.proc.stdout.on('data', (chunk) => {
      this.buffer = Buffer.concat([this.buffer, chunk]);
      this._drainBuffer();
    });
    this.proc.once('error', (err) => {
      this.initialized = false;
      this._cleanupPending(err);
    });
    this.proc.once('exit', (code) => {
      this.initialized = false;
      this._cleanupPending(new Error(`MCP server "${this.config.name}" exited (${code}).`));
    });

    try {
      await this.request('initialize', {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'ai-help-agent-coding', version: '1.0.0' },
      }, 8000);
      this._sendRaw({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} });
      this.initialized = true;
    } catch (err) {
      this.close();
      throw err;
    }
  }

  _drainBuffer() {
    // Support both newline-delimited JSON-RPC and Content-Length framed JSON-RPC
    while (this.buffer.length > 0) {
      const asText = this.buffer.toString('utf8');
      if (asText.startsWith('Content-Length:')) {
        const headerEnd = this.buffer.indexOf('\r\n\r\n');
        if (headerEnd === -1) break;
        const headerText = this.buffer.slice(0, headerEnd).toString('utf8');
        const lenMatch = headerText.match(/Content-Length:\s*(\d+)/i);
        const contentLen = lenMatch ? Number.parseInt(lenMatch[1], 10) : 0;
        const totalEnd = headerEnd + 4 + contentLen;
        if (this.buffer.length < totalEnd) break;
        const payload = this.buffer.slice(headerEnd + 4, totalEnd).toString('utf8');
        this.buffer = this.buffer.slice(totalEnd);
        this._handleJsonLine(payload);
        continue;
      }

      const nl = this.buffer.indexOf('\n');
      if (nl === -1) break;
      const line = this.buffer.slice(0, nl).toString('utf8').trim();
      this.buffer = this.buffer.slice(nl + 1);
      if (line) this._handleJsonLine(line);
    }
  }

  _handleJsonLine(line) {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if (msg && msg.id !== undefined && this.pending.has(msg.id)) {
      const waiter = this.pending.get(msg.id);
      this.pending.delete(msg.id);
      clearTimeout(waiter.timer);
      if (msg.error) {
        waiter.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
      } else {
        waiter.resolve(msg.result);
      }
    }
  }

  _sendRaw(payload) {
    if (!this.proc?.stdin?.writable) {
      throw new Error(`MCP server "${this.config.name}" stdin is not writable.`);
    }
    this.proc.stdin.write(`${JSON.stringify(payload)}\n`);
  }

  request(method, params = {}, timeoutMs = DEFAULT_CALL_TIMEOUT_MS) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MCP "${this.config.name}" ${method} timed out after ${timeoutMs}ms.`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this._sendRaw({ jsonrpc: '2.0', id, method, params });
      } catch (err) {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(err);
      }
    });
  }

  close() {
    this._cleanupPending(new Error('MCP client closed'));
    if (this.proc && this.proc.exitCode === null) {
      try { this.proc.kill(); } catch {}
    }
    this.proc = null;
    this.initialized = false;
  }
}

async function callHttpMcp(url, method, params = {}, timeoutMs = DEFAULT_CALL_TIMEOUT_MS) {
  const parsed = new URL(url);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http/https URLs are supported for remote MCP servers.');
  }
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: Date.now(), method, params }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) {
    throw new Error(`MCP HTTP ${response.status} from ${parsed.origin}`);
  }
  const data = await response.json();
  if (data?.error) {
    throw new Error(data.error.message || JSON.stringify(data.error));
  }
  return data?.result ?? data;
}

function getStdioClient(projectRoot, serverConfig) {
  const key = `${path.resolve(projectRoot)}::${serverConfig.name}`;
  let existing = activeClients.get(key);
  if (!existing) {
    existing = new StdioMcpConnection(projectRoot, serverConfig);
    activeClients.set(key, existing);
  }
  return existing;
}

async function listConfiguredMcpServers(projectRoot) {
  const { configPath, servers } = await discoverMcpConfig(projectRoot);
  return {
    configPath,
    servers: Object.values(servers).map((s) => ({
      name: s.name,
      transport: s.url ? 'http' : 'stdio',
      target: s.url || [s.command, ...s.args].join(' '),
    })),
  };
}

async function listExternalMcpTools(projectRoot) {
  const { configPath, servers } = await discoverMcpConfig(projectRoot);
  const tools = [];
  const errors = [];

  for (const srv of Object.values(servers)) {
    try {
      let res;
      if (srv.url) {
        res = await callHttpMcp(srv.url, 'tools/list', {}, srv.timeoutMs);
      } else {
        const client = getStdioClient(projectRoot, srv);
        await client.ensureStarted();
        res = await client.request('tools/list', {}, srv.timeoutMs);
      }
      const srvTools = Array.isArray(res?.tools) ? res.tools : [];
      for (const tool of srvTools) {
        if (!tool || typeof tool !== 'object' || !tool.name) continue;
        tools.push({
          server: srv.name,
          name: String(tool.name),
          qualifiedName: `${srv.name}:${tool.name}`,
          description: String(tool.description || '').slice(0, 400),
          inputSchema: tool.inputSchema && typeof tool.inputSchema === 'object' ? tool.inputSchema : { type: 'object', properties: {} },
        });
      }
    } catch (err) {
      errors.push({ server: srv.name, error: err?.message || String(err) });
    }
  }

  return { configPath, serverCount: Object.keys(servers).length, tools, errors };
}

async function callExternalMcpTool(projectRoot, serverName, toolName, args = {}) {
  const { servers } = await discoverMcpConfig(projectRoot);
  const srv = servers[String(serverName || '').trim()];
  if (!srv) {
    throw new Error(`Configured MCP server "${serverName}" was not found in .mcp.json.`);
  }
  const cleanTool = String(toolName || '').trim();
  if (!cleanTool) {
    throw new Error('MCP tool name is required.');
  }

  if (srv.url) {
    const res = await callHttpMcp(srv.url, 'tools/call', { name: cleanTool, arguments: args || {} }, srv.timeoutMs);
    return { server: srv.name, tool: cleanTool, result: res };
  }
  const client = getStdioClient(projectRoot, srv);
  await client.ensureStarted();
  const res = await client.request('tools/call', { name: cleanTool, arguments: args || {} }, srv.timeoutMs);
  return { server: srv.name, tool: cleanTool, result: res };
}

function closeAllExternalMcpClients() {
  for (const client of activeClients.values()) {
    client.close();
  }
  activeClients.clear();
}

module.exports = {
  discoverMcpConfig,
  listConfiguredMcpServers,
  listExternalMcpTools,
  callExternalMcpTool,
  closeAllExternalMcpClients,
};
