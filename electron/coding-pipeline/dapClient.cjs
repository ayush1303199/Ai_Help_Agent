'use strict';

/**
 * Live Debugger / DAP-Compatible Inspection Client (Upgrade 7b).
 * Supports Node.js V8 Inspector CDP sessions (`--inspect-brk=0`) and
 * Python `sys.settrace` frame/variable inspection over bounded file runs.
 */

const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');

function envTimeoutMs(name, fallback, minValue = 500) {
  const raw = process.env[name];
  if (raw === undefined || raw === null || String(raw).trim() === '') return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= minValue ? Math.floor(parsed) : fallback;
}

function resolveContainedTarget(projectRoot, relativeFile) {
  const cleanRel = String(relativeFile || '').replace(/\\/g, '/').replace(/^\.\//, '').trim();
  if (!cleanRel || path.isAbsolute(cleanRel)) {
    throw new Error('Debug target file must be a relative path inside the project.');
  }
  const absRoot = path.resolve(projectRoot);
  const absTarget = path.resolve(absRoot, cleanRel);
  const rel = path.relative(absRoot, absTarget);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`Debug target "${relativeFile}" escapes the project root.`);
  }
  return { absRoot, absTarget, cleanRel };
}

async function inspectNodeWithV8({ absRoot, absTarget, cleanRel, breakLine = null, expression = '', timeoutMs = envTimeoutMs('AI_DAP_TIMEOUT_MS', 15000, 1000) }) {
  return new Promise((resolve) => {
    const proc = spawn(process.execPath, ['--inspect-brk=0', absTarget], {
      cwd: absRoot,
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let finished = false;
    let inspectorWs = null;

    const finalize = (payload) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      try { inspectorWs?.close(); } catch {}
      if (proc.exitCode === null) {
        try { proc.kill(); } catch {}
      }
      resolve({
        ok: Boolean(payload.ok),
        runtime: 'node-v8-inspector',
        file: cleanRel,
        stdout: stdout.slice(0, 4000),
        stderr: stderr.slice(0, 4000),
        ...payload,
      });
    };

    const timer = setTimeout(() => {
      finalize({ ok: false, error: `Debug session timed out after ${timeoutMs}ms.` });
    }, timeoutMs);

    proc.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
    });

    let wsStarted = false;
    proc.stderr.on('data', async (chunk) => {
      const text = chunk.toString('utf8');
      stderr += text;
      const wsMatch = text.match(/Debugger listening on (ws:\/\/127\.0\.0\.1:\d+\/[^\s\r\n]+)/i);
      if (wsMatch && !wsStarted) {
        wsStarted = true;
        try {
          const result = await driveCdpSession(wsMatch[1], absTarget, breakLine, expression);
          finalize({ ok: true, ...result });
        } catch (err) {
          finalize({ ok: false, error: err?.message || String(err) });
        }
      }
    });

    proc.once('exit', (code) => {
      if (!wsStarted && !finished) {
        finalize({
          ok: code === 0,
          exitCode: code,
          callFrames: [],
          reason: 'Process exited before opening V8 inspector session.',
        });
      }
    });

    async function driveCdpSession(wsUrl, targetFile, targetLine, evalExpr) {
      const ws = new WebSocket(wsUrl);
      inspectorWs = ws;
      let seq = 1;
      const pending = new Map();
      const pausedQueue = [];

      await new Promise((res, rej) => {
        ws.addEventListener('open', res, { once: true });
        ws.addEventListener('error', (e) => rej(new Error(e?.message || 'Inspector WebSocket error')), { once: true });
      });

      ws.addEventListener('message', (event) => {
        let msg;
        try { msg = JSON.parse(String(event.data)); } catch { return; }
        if (msg.id && pending.has(msg.id)) {
          const p = pending.get(msg.id);
          pending.delete(msg.id);
          if (msg.error) p.rej(new Error(msg.error.message || JSON.stringify(msg.error)));
          else p.res(msg.result);
        } else if (msg.method === 'Debugger.paused') {
          pausedQueue.forEach((fn) => fn(msg.params));
          pausedQueue.length = 0;
        }
      });

      const sendCdp = (method, params = {}) => {
        const id = seq++;
        return new Promise((res, rej) => {
          pending.set(id, { res, rej });
          ws.send(JSON.stringify({ id, method, params }));
        });
      };

      const waitForPaused = (ms = 4000) => new Promise((res) => {
        const t = setTimeout(() => res(null), ms);
        pausedQueue.push((params) => {
          clearTimeout(t);
          res(params);
        });
      });

      await sendCdp('Runtime.enable');
      await sendCdp('Debugger.enable');
      await sendCdp('Runtime.runIfWaitingForDebugger');

      let paused = await waitForPaused(2500);
      if (targetLine && Number.isInteger(Number(targetLine)) && Number(targetLine) >= 1) {
        const normUrlSuffix = path.basename(targetFile).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        await sendCdp('Debugger.setBreakpointByUrl', {
          lineNumber: Number(targetLine) - 1,
          urlRegex: `.*${normUrlSuffix}$`,
        });
        const nextPausedPromise = waitForPaused(4000);
        await sendCdp('Debugger.resume');
        paused = (await nextPausedPromise) || paused;
      }

      const rawFrames = Array.isArray(paused?.callFrames) ? paused.callFrames : [];
      const callFrames = rawFrames.slice(0, 10).map((f) => ({
        callFrameId: f.callFrameId,
        functionName: f.functionName || '<anonymous>',
        line: (f.location?.lineNumber ?? 0) + 1,
        column: (f.location?.columnNumber ?? 0) + 1,
      }));

      let evaluation = null;
      if (evalExpr && rawFrames[0]?.callFrameId) {
        const evalRes = await sendCdp('Debugger.evaluateOnCallFrame', {
          callFrameId: rawFrames[0].callFrameId,
          expression: String(evalExpr).slice(0, 500),
          returnByValue: true,
        }).catch((err) => ({ exceptionDetails: { text: err.message } }));
        if (evalRes?.exceptionDetails) {
          evaluation = { ok: false, error: evalRes.exceptionDetails.text || 'Evaluation threw exception' };
        } else {
          evaluation = {
            ok: true,
            value: evalRes?.result?.value !== undefined ? evalRes.result.value : evalRes?.result?.description,
            type: evalRes?.result?.type || 'unknown',
          };
        }
      }

      const locals = [];
      const localScope = rawFrames[0]?.scopeChain?.find((s) => s.type === 'local');
      if (localScope?.object?.objectId) {
        const props = await sendCdp('Runtime.getProperties', {
          objectId: localScope.object.objectId,
          ownProperties: true,
        }).catch(() => null);
        for (const prop of (props?.result || []).slice(0, 20)) {
          locals.push({
            name: prop.name,
            type: prop.value?.type || 'unknown',
            preview: prop.value?.value !== undefined ? prop.value.value : prop.value?.description,
          });
        }
      }

      return {
        reason: paused?.reason || 'inspect',
        callFrames,
        locals,
        evaluation,
      };
    }
  });
}

async function inspectPythonWithTrace({ absRoot, absTarget, cleanRel, breakLine = null, expression = '', timeoutMs = envTimeoutMs('AI_DAP_TIMEOUT_MS', 15000, 1000) }) {
  const pythonBin = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
  const harness = [
    'import json, os, runpy, sys, traceback',
    'target = os.path.normcase(os.path.realpath(sys.argv[1]))',
    'bline, expr = int(sys.argv[2]), sys.argv[3]',
    'captured = {"reason": "completed", "callFrames": [], "locals": [], "evaluation": None}',
    'done = False',
    'def tracer(frame, event, arg):',
    '    global done',
    '    if done or event != "line": return tracer',
    '    cur_file = os.path.normcase(os.path.realpath(frame.f_code.co_filename))',
    '    if cur_file == target and (bline <= 0 or frame.f_lineno == bline):',
    '        done = True',
    '        captured["reason"] = "breakpoint" if bline > 0 else "entry"',
    '        cur = frame',
    '        while cur and len(captured["callFrames"]) < 10:',
    '            captured["callFrames"].append({"functionName": cur.f_code.co_name, "line": cur.f_lineno, "file": cur.f_code.co_filename})',
    '            cur = cur.f_back',
    '        for k, v in list(frame.f_locals.items())[:20]:',
    '            if str(k).startswith("__"): continue',
    '            captured["locals"].append({"name": str(k), "type": type(v).__name__, "preview": repr(v)[:200]})',
    '        if expr:',
    '            try:',
    '                captured["evaluation"] = {"ok": True, "value": repr(eval(expr, frame.f_globals, frame.f_locals))[:400]}',
    '            except Exception as ex:',
    '                captured["evaluation"] = {"ok": False, "error": str(ex)}',
    '        sys.settrace(None)',
    '        return None',
    '    return tracer',
    'sys.settrace(tracer)',
    'try:',
    '    runpy.run_path(target, run_name="__main__")',
    'except Exception as exc:',
    '    if not done:',
    '        captured["reason"] = "exception"',
    '        captured["error"] = traceback.format_exc()[-1500:]',
    'finally:',
    '    sys.settrace(None)',
    'print("__DAP_JSON__" + json.dumps(captured))',
  ].join('\n');

  return new Promise((resolve) => {
    const proc = spawn(pythonBin, ['-u', '-c', harness, absTarget, String(Number(breakLine) || 0), String(expression || '')], {
      cwd: absRoot,
      shell: false,
      windowsHide: true,
      timeout: timeoutMs,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    proc.stdout.on('data', (d) => { stdout += d.toString('utf8'); });
    proc.stderr.on('data', (d) => { stderr += d.toString('utf8'); });
    proc.once('error', (err) => {
      resolve({ ok: false, runtime: 'python-trace', file: cleanRel, error: err.message });
    });
    proc.once('close', () => {
      const markerIdx = stdout.lastIndexOf('__DAP_JSON__');
      let parsed = {};
      if (markerIdx !== -1) {
        try {
          parsed = JSON.parse(stdout.slice(markerIdx + '__DAP_JSON__'.length).trim());
        } catch {}
      }
      resolve({
        ok: !parsed.error,
        runtime: 'python-trace',
        file: cleanRel,
        stdout: markerIdx !== -1 ? stdout.slice(0, markerIdx).slice(0, 4000) : stdout.slice(0, 4000),
        stderr: stderr.slice(0, 4000),
        ...parsed,
      });
    });
  });
}

async function runDebugInspection({ projectRoot, filePath, breakLine = null, expression = '', timeoutMs = envTimeoutMs('AI_DAP_TIMEOUT_MS', 15000, 1000) }) {
  if (!projectRoot) throw new Error('Attached project root is required for debug inspection.');
  const { absRoot, absTarget, cleanRel } = resolveContainedTarget(projectRoot, filePath);
  const stat = await fs.lstat(absTarget);
  if (!stat.isFile()) {
    throw new Error(`Debug target "${cleanRel}" does not exist or is not a file.`);
  }
  const ext = path.extname(cleanRel).toLowerCase();
  if (ext === '.py') {
    return inspectPythonWithTrace({ absRoot, absTarget, cleanRel, breakLine, expression, timeoutMs });
  }
  if (['.js', '.mjs', '.cjs'].includes(ext)) {
    return inspectNodeWithV8({ absRoot, absTarget, cleanRel, breakLine, expression, timeoutMs });
  }
  throw new Error(`Debug inspection currently supports .js, .mjs, .cjs, and .py files (got "${ext || 'unknown'}").`);
}

module.exports = {
  runDebugInspection,
};
