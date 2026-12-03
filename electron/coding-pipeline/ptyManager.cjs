'use strict';

/**
 * Interactive ConPTY / PTY session manager for the Coding Agent workspace terminal.
 * Uses conpty_helper.py (Windows CreatePseudoConsole / POSIX pty) without native ABI compilation.
 */

const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');

const MAX_ACTIVE_PTY_SESSIONS = 8;
const helperPath = path.join(__dirname, 'conpty_helper.py');
const sessions = new Map();

function resolvePythonExecutable() {
  return process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
}

function createPtySession({ projectRoot, ownerWebContentsId, cols = 100, rows = 28, onData, onExit }) {
  if (sessions.size >= MAX_ACTIVE_PTY_SESSIONS) {
    throw new Error('Maximum number of active ConPTY terminal sessions reached.');
  }
  const sessionId = `pty-${crypto.randomUUID()}`;
  const cleanCols = Math.max(20, Math.min(300, Number.parseInt(cols, 10) || 100));
  const cleanRows = Math.max(5, minRows(Number.parseInt(rows, 10) || 28));

  const proc = spawn(
    resolvePythonExecutable(),
    ['-u', helperPath, projectRoot, String(cleanCols), String(cleanRows)],
    {
      cwd: projectRoot,
      shell: false,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    },
  );

  const session = {
    sessionId,
    ownerWebContentsId,
    projectRoot,
    proc,
    lineBuf: '',
    pid: null,
    closed: false,
  };
  sessions.set(sessionId, session);

  proc.stdout.on('data', (chunk) => {
    session.lineBuf += chunk.toString('utf8');
    let nl = session.lineBuf.indexOf('\n');
    while (nl !== -1) {
      const rawLine = session.lineBuf.slice(0, nl).trim();
      session.lineBuf = session.lineBuf.slice(nl + 1);
      if (rawLine) {
        try {
          const msg = JSON.parse(rawLine);
          if (msg.type === 'ready' && Number.isInteger(msg.pid)) {
            session.pid = msg.pid;
          } else if (msg.type === 'data' && typeof msg.b64 === 'string') {
            const text = Buffer.from(msg.b64, 'base64').toString('utf8');
            onData?.(sessionId, text);
          } else if (msg.type === 'exit') {
            session.closed = true;
            sessions.delete(sessionId);
            onExit?.(sessionId, Number(msg.code) || 0);
          } else if (msg.type === 'error') {
            onData?.(sessionId, `\r\n[PTY Error] ${msg.message}\r\n`);
          }
        } catch {
          // ignore partial/non-JSON output
        }
      }
      nl = session.lineBuf.indexOf('\n');
    }
  });

  proc.stderr.on('data', (chunk) => {
    const errText = chunk.toString('utf8');
    if (errText.trim()) {
      onData?.(sessionId, errText);
    }
  });

  proc.once('exit', (code) => {
    if (!session.closed) {
      session.closed = true;
      sessions.delete(sessionId);
      onExit?.(sessionId, Number(code) || 0);
    }
  });

  return {
    sessionId,
    cols: cleanCols,
    rows: cleanRows,
  };
}

function minRows(val) {
  return Math.max(5, Math.min(120, val));
}

function getOwnedSession(sessionId, ownerWebContentsId) {
  const session = sessions.get(String(sessionId || ''));
  if (!session || session.closed) throw new Error('Interactive PTY session is not active.');
  if (session.ownerWebContentsId !== ownerWebContentsId) {
    throw new Error('Interactive PTY session belongs to another window.');
  }
  return session;
}

function writePty(sessionId, ownerWebContentsId, data) {
  const session = getOwnedSession(sessionId, ownerWebContentsId);
  if (!session.proc.stdin || !session.proc.stdin.writable) {
    throw new Error('PTY stdin is closed.');
  }
  const b64 = Buffer.from(String(data || ''), 'utf8').toString('base64');
  session.proc.stdin.write(`${JSON.stringify({ type: 'input', b64 })}\n`);
  return true;
}

function resizePty(sessionId, ownerWebContentsId, cols, rows) {
  const session = getOwnedSession(sessionId, ownerWebContentsId);
  if (!session.proc.stdin || !session.proc.stdin.writable) return false;
  session.proc.stdin.write(`${JSON.stringify({
    type: 'resize',
    cols: Math.max(20, Math.min(300, Number(cols) || 100)),
    rows: minRows(Number(rows) || 28),
  })}\n`);
  return true;
}

function closePty(sessionId, ownerWebContentsId) {
  const session = sessions.get(String(sessionId || ''));
  if (!session) return false;
  if (ownerWebContentsId !== null && session.ownerWebContentsId !== ownerWebContentsId) {
    throw new Error('Interactive PTY session belongs to another window.');
  }
  session.closed = true;
  sessions.delete(sessionId);
  try {
    if (session.proc.stdin?.writable) {
      session.proc.stdin.write(`${JSON.stringify({ type: 'kill' })}\n`);
    }
    setTimeout(() => {
      if (session.proc.exitCode === null) {
        try { session.proc.kill(); } catch {}
      }
    }, 300);
  } catch {}
  return true;
}

function closeOwnerPtys(ownerWebContentsId) {
  for (const [id, session] of sessions.entries()) {
    if (session.ownerWebContentsId === ownerWebContentsId) {
      closePty(id, ownerWebContentsId);
    }
  }
}

module.exports = {
  createPtySession,
  writePty,
  resizePty,
  closePty,
  closeOwnerPtys,
};
