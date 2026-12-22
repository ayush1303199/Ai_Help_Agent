/**
 * Generic Model Context Protocol (MCP) Tool Adapter for Omni Coding Agent.
 * Capability-driven, permission-gated, vendor-agnostic tool execution engine.
 * Zero-hardcoding.
 */

const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

const MCP_TOOL_CATEGORIES = Object.freeze([
  'filesystem',
  'git',
  'runtime',
  'database',
  'documentation',
  'http',
]);

const DEFAULT_MCP_TOOLS = Object.freeze({
  mcp_read_file: {
    name: 'mcp_read_file',
    category: 'filesystem',
    description: 'Safely read bounded contents of a text file inside the project.',
    inputSchema: {
      type: 'object',
      properties: {
        filePath: { type: 'string' },
        maxLines: { type: 'number' },
      },
      required: ['filePath'],
    },
    riskLevel: 'LOW',
    permissionsRequired: ['read'],
    timeoutMs: 5000,
  },
  mcp_list_directory: {
    name: 'mcp_list_directory',
    category: 'filesystem',
    description: 'List directories and files to discover repository structure.',
    inputSchema: {
      type: 'object',
      properties: {
        dirPath: { type: 'string' },
        maxDepth: { type: 'number' },
      },
      required: ['dirPath'],
    },
    riskLevel: 'LOW',
    permissionsRequired: ['read'],
    timeoutMs: 5000,
  },
  mcp_search_code: {
    name: 'mcp_search_code',
    category: 'filesystem',
    description: 'Search files for regular expressions or substring queries.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        filePattern: { type: 'string' },
      },
      required: ['query'],
    },
    riskLevel: 'LOW',
    permissionsRequired: ['read'],
    timeoutMs: 10000,
  },
  mcp_query_symbols: {
    name: 'mcp_query_symbols',
    category: 'documentation',
    description: 'Query symbol table for declarations and references.',
    inputSchema: {
      type: 'object',
      properties: {
        symbolName: { type: 'string' },
      },
      required: ['symbolName'],
    },
    riskLevel: 'LOW',
    permissionsRequired: ['read'],
    timeoutMs: 5000,
  },
  mcp_git_status: {
    name: 'mcp_git_status',
    category: 'git',
    description: 'Inspect current working tree changes and active branch.',
    inputSchema: {
      type: 'object',
      properties: {
        repoPath: { type: 'string' },
      },
      required: ['repoPath'],
    },
    riskLevel: 'LOW',
    permissionsRequired: ['read'],
    timeoutMs: 5000,
  },
  mcp_run_verification: {
    name: 'mcp_run_verification',
    category: 'runtime',
    description: 'Run allow-listed verification script (test, lint, typecheck, build).',
    inputSchema: {
      type: 'object',
      properties: {
        scriptName: { type: 'string' },
      },
      required: ['scriptName'],
    },
    riskLevel: 'MEDIUM',
    permissionsRequired: ['execute:allowlisted'],
    timeoutMs: 30000,
  },
  mcp_probe_server: {
    name: 'mcp_probe_server',
    category: 'http',
    description: 'Probe HTTP endpoint or local dev server for health and headers.',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string' },
      },
      required: ['url'],
    },
    riskLevel: 'LOW',
    permissionsRequired: ['network:local'],
    timeoutMs: 5000,
  },
  mcp_browser_eval: {
    name: 'mcp_browser_eval',
    category: 'runtime',
    description: 'Evaluate DOM query and console status via task-owned browser.',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string' },
        selector: { type: 'string' },
      },
      required: ['url'],
    },
    riskLevel: 'MEDIUM',
    permissionsRequired: ['browser:task_owned'],
    timeoutMs: 15000,
  },
});

class McpToolAdapter {
  constructor() {
    this._tools = new Map();
    this._handlers = new Map();
    this._auditLog = [];
    this._invocationsCount = 0;

    // Register defaults
    for (const [name, def] of Object.entries(DEFAULT_MCP_TOOLS)) {
      this.registerTool(def);
    }

    // Register project-confined path helper
    const resolveAuthorizedPath = async (rawTarget, context = {}) => {
      const attachedRoot = context.projectRoot || context.taskContext?.projectRoot || context.taskContext?.workspace || process.cwd();
      const rootReal = await fs.realpath(attachedRoot);
      const candidate = path.isAbsolute(String(rawTarget || ''))
        ? String(rawTarget)
        : path.resolve(rootReal, String(rawTarget || '.'));
      const targetReal = await fs.realpath(candidate);
      const rel = path.relative(rootReal, targetReal);
      if (rel.startsWith('..') || path.isAbsolute(rel)) {
        throw new Error(`Unauthorized path outside project root: ${rawTarget}`);
      }
      return { rootReal, targetReal, rel: rel.replace(/\\/g, '/') || '.' };
    };

    // Real bounded file read (confined to project root)
    this.registerHandler('mcp_read_file', async (params, context = {}) => {
      const { targetReal, rel } = await resolveAuthorizedPath(params.filePath, context);
      const stat = await fs.stat(targetReal);
      if (!stat.isFile()) {
        throw new Error(`Target is not a file: ${rel}`);
      }
      const maxLines = Math.max(1, Math.min(Number(params.maxLines) || 200, 1000));
      const raw = await fs.readFile(targetReal, 'utf8');
      const allLines = raw.split(/\r?\n/);
      const sliced = allLines.slice(0, maxLines);
      return {
        executed: true,
        toolName: 'mcp_read_file',
        category: 'filesystem',
        filePath: rel,
        content: sliced.join('\n'),
        lineCount: sliced.length,
        totalLines: allLines.length,
        truncated: allLines.length > maxLines,
      };
    });

    // Real bounded directory listing (confined to project root)
    this.registerHandler('mcp_list_directory', async (params, context = {}) => {
      const { targetReal, rel } = await resolveAuthorizedPath(params.dirPath || '.', context);
      const entries = await fs.readdir(targetReal, { withFileTypes: true });
      const bounded = entries.slice(0, 200).map((entry) => ({
        name: entry.name,
        type: entry.isDirectory() ? 'directory' : 'file',
      }));
      return {
        executed: true,
        toolName: 'mcp_list_directory',
        category: 'filesystem',
        dirPath: rel,
        entries: bounded,
        truncated: entries.length > 200,
      };
    });

    // Real bounded code search (confined to project root)
    this.registerHandler('mcp_search_code', async (params, context = {}) => {
      const { rootReal } = await resolveAuthorizedPath('.', context);
      const query = String(params.query || '');
      const matches = [];
      const skipDirs = new Set([
        'node_modules', '.git', 'dist', 'build', 'runtime', 'cache',
        'resources', '.venv', 'venv', '__pycache__', 'coverage', 'out',
      ]);
      const walk = async (dir, depth = 0) => {
        if (depth > 4 || matches.length >= 50) return;
        let items;
        try {
          items = await fs.readdir(dir, { withFileTypes: true });
        } catch {
          return;
        }
        for (const item of items) {
          if (matches.length >= 50) break;
          if (item.isDirectory()) {
            if (!skipDirs.has(item.name)) await walk(path.join(dir, item.name), depth + 1);
            continue;
          }
          if (!/\.(cjs|mjs|js|ts|tsx|jsx|py|php|json|md)$/i.test(item.name)) continue;
          const full = path.join(dir, item.name);
          try {
            const text = await fs.readFile(full, 'utf8');
            if (!text.includes(query)) continue;
            const lines = text.split(/\r?\n/);
            for (let i = 0; i < lines.length && matches.length < 50; i++) {
              if (lines[i].includes(query)) {
                matches.push({
                  file: path.relative(rootReal, full).replace(/\\/g, '/'),
                  line: i + 1,
                  preview: lines[i].trim().slice(0, 160),
                });
              }
            }
          } catch {
            // Skip unreadable file
          }
        }
      };
      await walk(rootReal, 0);
      return {
        executed: true,
        toolName: 'mcp_search_code',
        category: 'filesystem',
        query,
        matches,
      };
    });

    // Real symbol table query via developerIndex when projectRoot is available
    this.registerHandler('mcp_query_symbols', async (params, context = {}) => {
      const attachedRoot = context.projectRoot || context.taskContext?.projectRoot;
      if (!attachedRoot) {
        throw new Error('Symbol query requires an attached project root.');
      }
      const developerIndex = require('../developerIndex.cjs');
      const index = await developerIndex.buildProjectIndex(attachedRoot);
      const matches = developerIndex.searchSymbols(index, params.symbolName);
      return {
        executed: true,
        toolName: 'mcp_query_symbols',
        category: 'documentation',
        symbolName: params.symbolName,
        matches,
      };
    });

    // Real loopback-only HTTP probe
    this.registerHandler('mcp_probe_server', async (params) => {
      const parsed = new URL(String(params.url || ''));
      if (!['http:', 'https:'].includes(parsed.protocol) || !['127.0.0.1', 'localhost', '::1'].includes(parsed.hostname)) {
        throw new Error(`mcp_probe_server only allows loopback URLs (received ${parsed.hostname}).`);
      }
      const resp = await fetch(parsed.toString(), { method: 'GET' });
      return {
        executed: true,
        toolName: 'mcp_probe_server',
        category: 'http',
        url: parsed.toString(),
        status: resp.status,
        ok: resp.ok,
      };
    });

    // Verification requires an authorized developer session & fail-closed isolation boundary
    this.registerHandler('mcp_run_verification', async (params, context = {}) => {
      const ownerWebContentsId = context.ownerWebContentsId ?? context.taskContext?.ownerWebContentsId;
      const attachedRoot = context.projectRoot || context.taskContext?.projectRoot;
      if (ownerWebContentsId === undefined || ownerWebContentsId === null || !attachedRoot) {
        throw new Error('Verification execution requires an authorized developer session and attached project root.');
      }
      const developerFiles = require('../developerFiles.cjs');
      if (typeof developerFiles.runVerification !== 'function') {
        throw new Error('Verification runner is unavailable.');
      }
      return await developerFiles.runVerification(
        { scriptName: params.scriptName, projectRoot: attachedRoot },
        ownerWebContentsId,
      );
    });

    // Browser eval requires an explicit task-owned browser evaluator
    this.registerHandler('mcp_browser_eval', async (params, context = {}) => {
      if (typeof context.browserEval !== 'function') {
        throw new Error('No task-owned browser evaluator is attached to this context.');
      }
      return await context.browserEval(params, context);
    });

    // Register authorized git status handler
    this.registerHandler('mcp_git_status', async (params, context = {}) => {
      // 1. Authoritative project root resolution from task context or verified session
      const task = context.taskContext;
      const ownerWebContentsId = context.ownerWebContentsId || task?.ownerWebContentsId;
      const attachedRoot = context.projectRoot || task?.projectRoot;

      const developerFiles = require('../developerFiles.cjs');

      // Caller cannot supply an arbitrary authorized repoPath
      if (params.repoPath && attachedRoot) {
        let isAuthorized = false;
        try {
          // Resolve canonical filesystem realpaths; fail closed if either path cannot be canonicalized
          const canonicalParam = await fs.realpath(params.repoPath);
          const canonicalAttached = await fs.realpath(attachedRoot);

          // Platform-aware identity comparison
          if (process.platform === 'win32') {
            const normParam = canonicalParam.toLowerCase().replace(/\\/g, '/').replace(/\/+$/, '');
            const normAttached = canonicalAttached.toLowerCase().replace(/\\/g, '/').replace(/\/+$/, '');
            isAuthorized = normParam === normAttached;
          } else {
            isAuthorized = canonicalParam === canonicalAttached;
          }
        } catch {
          // Inaccessible, non-existent, unresolvable or escaping paths must fail closed
          isAuthorized = false;
        }

        if (!isAuthorized) {
          throw new Error(`Unauthorized repository path: ${params.repoPath}. Access is restricted to the attached project root.`);
        }
      }

      // If we have an ownerWebContentsId, delegate to developerFiles.runGit which enforces project ownership
      if (ownerWebContentsId !== undefined && ownerWebContentsId !== null) {
        const res = await developerFiles.runGit(['status', '--short'], ownerWebContentsId);
        const lines = (res.stdout || '').split(/\r?\n/).filter(Boolean);
        return {
          executed: true,
          toolName: 'mcp_git_status',
          category: 'git',
          status: 'ok',
          rawOutput: res.stdout,
          changedFilesCount: lines.length,
          files: lines.map((line) => {
            const statusCode = line.slice(0, 2).trim();
            const filePath = line.slice(3).trim();
            return { statusCode, filePath };
          }),
        };
      }

      // If no valid project session or ownership exists, fail closed
      if (!attachedRoot) {
        throw new Error('No attached project root or developer session available for Git inspection.');
      }

      // Check if developerFiles provides getProjectRoot
      const currentRoot = developerFiles.getProjectRoot ? developerFiles.getProjectRoot() : null;
      if (!currentRoot || path.resolve(currentRoot) !== path.resolve(attachedRoot)) {
        throw new Error('Project ownership or attached root verification failed.');
      }

      throw new Error('Direct Git execution requires an active authenticated developer session.');
    });
  }

  registerHandler(toolName, handler) {
    if (typeof handler === 'function') {
      this._handlers.set(toolName, handler);
    }
  }

  registerTool(toolDef, handler = null) {
    if (!toolDef || !toolDef.name || !toolDef.category) {
      throw new Error('Tool definition must provide name and category');
    }
    this._tools.set(toolDef.name, { ...toolDef });
    if (typeof handler === 'function') {
      this._handlers.set(toolDef.name, handler);
    }
  }

  getTool(name) {
    return this._tools.get(name) || null;
  }

  listTools() {
    return Array.from(this._tools.values());
  }

  getToolsByCategory(category) {
    return this.listTools().filter((t) => t.category === category);
  }

  validateParams(toolDef, params = {}) {
    if (!toolDef.inputSchema || !toolDef.inputSchema.required) return { valid: true };
    const missing = [];
    for (const req of toolDef.inputSchema.required) {
      if (params[req] === undefined || params[req] === null || params[req] === '') {
        missing.push(req);
      }
    }
    if (missing.length > 0) {
      return { valid: false, reason: `Missing required parameter(s): ${missing.join(', ')}` };
    }
    return { valid: true };
  }

  async callTool(toolName, params = {}, context = {}) {
    const startTime = Date.now();
    const toolDef = this.getTool(toolName);
    if (!toolDef) {
      return {
        ok: false,
        error: `Tool not found: ${toolName}`,
        toolName,
        durationMs: Date.now() - startTime,
      };
    }

    // Param validation
    const paramCheck = this.validateParams(toolDef, params);
    if (!paramCheck.valid) {
      return {
        ok: false,
        error: paramCheck.reason,
        toolName,
        durationMs: Date.now() - startTime,
      };
    }

    // Permission validation
    const allowedPermissions = Array.isArray(context.permissions) ? context.permissions : ['read', 'execute:allowlisted', 'network:local', 'browser:task_owned'];
    const missingPerms = toolDef.permissionsRequired.filter((p) => !allowedPermissions.includes(p));
    if (missingPerms.length > 0) {
      return {
        ok: false,
        error: `Tool call rejected: missing permissions [${missingPerms.join(', ')}]`,
        toolName,
        durationMs: Date.now() - startTime,
      };
    }

    this._invocationsCount++;

    let result = null;
    let error = null;

    try {
      const handler = this._handlers.get(toolName);
      if (!handler) {
        throw new Error(`No execution handler registered for MCP tool: ${toolName}`);
      }
      result = await Promise.race([
        handler(params, context),
        new Promise((_, reject) => setTimeout(() => reject(new Error('Tool execution timeout')), toolDef.timeoutMs || 10000)),
      ]);
    } catch (err) {
      error = err.message || String(err);
    }

    const durationMs = Date.now() - startTime;
    const callRecord = {
      callId: `mcp_call_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      toolName,
      category: toolDef.category,
      durationMs,
      ok: error === null,
      error,
      timestamp: new Date().toISOString(),
    };

    this._auditLog.push(callRecord);

    return {
      ok: error === null,
      result: error ? null : result,
      error,
      toolName,
      durationMs,
    };
  }

  getAuditLog(limit = 50) {
    return this._auditLog.slice(-limit);
  }

  getInvocationsCount() {
    return this._invocationsCount;
  }
}

const mcpToolAdapter = new McpToolAdapter();

module.exports = {
  MCP_TOOL_CATEGORIES,
  DEFAULT_MCP_TOOLS,
  McpToolAdapter,
  mcpToolAdapter,
};
