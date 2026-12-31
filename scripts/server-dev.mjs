import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolvePythonExecutable } from './python-runtime.mjs';

const serverRoot = path.resolve(fileURLToPath(new URL('../server', import.meta.url)));
const repositoryRoot = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const pythonExecutable = resolvePythonExecutable({ repositoryRoot });
const codingRuntimeEnvironment = {
  PYTHON: pythonExecutable,
  AI_CODING_AUTH_TOKEN: process.env.AI_CODING_AUTH_TOKEN || randomBytes(32).toString('base64url'),
  AI_CODING_MUTATION_HANDSHAKE_SECRET: process.env.AI_CODING_MUTATION_HANDSHAKE_SECRET
    || randomBytes(32).toString('base64url'),
  AI_CODING_BROWSER_ACCESS: process.env.AI_CODING_BROWSER_ACCESS === '0'
    ? '0'
    : (process.env.AI_CODING_BROWSER_ACCESS || '1'),
  AI_CODING_DEV_BROWSER_ATTACH: process.env.AI_CODING_BROWSER_ACCESS === '0'
    ? '0'
    : (process.env.AI_CODING_DEV_BROWSER_ATTACH || '1'),
};
const serverSrcRoot = path.join(serverRoot, 'src');
const childEnvironment = { ...process.env, ...codingRuntimeEnvironment };
let server = null;
let restarting = false;
let restartTimer = null;
let watcher = null;
let shuttingDown = false;

function spawnBackendServer() {
  const proc = spawn(pythonExecutable, ['src/index.py'], {
    cwd: serverRoot,
    stdio: 'inherit',
    windowsHide: true,
    env: childEnvironment,
  });
  proc.once('error', (error) => {
    console.error(`Could not start the development backend: ${error.message}`);
    process.exitCode = 1;
  });
  proc.once('exit', (code, signal) => {
    if (restarting && proc === server) {
      restarting = false;
      if (!shuttingDown) {
        server = spawnBackendServer();
      }
      return;
    }
    if (!shuttingDown && brokerHost && brokerHost.exitCode === null) brokerHost.kill('SIGTERM');
    if (!signal) process.exitCode = code ?? 1;
  });
  return proc;
}

server = spawnBackendServer();
const brokerHost = process.env.AI_CODING_BROKER_HOST === '0'
  ? null
  : spawn(process.execPath, ['electron/trustedLocalDesktopBrokerHost.cjs'], {
    cwd: repositoryRoot,
    stdio: 'inherit',
    windowsHide: true,
    env: childEnvironment,
  });

function killProcessTree(proc, signal = 'SIGTERM') {
  if (!proc || proc.exitCode !== null) return;
  if (process.platform === 'win32' && proc.pid) {
    spawn('taskkill', ['/pid', String(proc.pid), '/t', '/f'], { stdio: 'ignore', windowsHide: true });
    return;
  }
  proc.kill(signal);
}

function scheduleBackendRestart(changedFile) {
  if (shuttingDown) return;
  if (restartTimer) clearTimeout(restartTimer);
  restartTimer = setTimeout(() => {
    restartTimer = null;
    if (shuttingDown) return;
    console.log(`[server-dev] Detected change in server/src/${changedFile}; restarting Python backend...`);
    if (server && server.exitCode === null) {
      restarting = true;
      killProcessTree(server, 'SIGTERM');
    } else {
      server = spawnBackendServer();
    }
  }, 500);
}

if (process.env.AI_SERVER_WATCH !== '0') {
  try {
    watcher = fs.watch(serverSrcRoot, (_eventType, filename) => {
      if (!filename || !String(filename).endsWith('.py')) return;
      scheduleBackendRestart(String(filename));
    });
    watcher.on('error', (err) => {
      console.warn(`[server-dev] Python file watcher error: ${err.message}`);
    });
  } catch (err) {
    console.warn(`[server-dev] Could not watch server/src: ${err.message}`);
  }
}

function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  if (restartTimer) {
    clearTimeout(restartTimer);
    restartTimer = null;
  }
  if (watcher) {
    watcher.close();
    watcher = null;
  }
  killProcessTree(brokerHost, signal);
  killProcessTree(server, signal);
}

for (const signal of ['SIGINT', 'SIGTERM', 'SIGBREAK', 'SIGHUP']) {
  process.on(signal, () => shutdown(signal));
}

brokerHost?.once('error', (error) => {
  console.error(`Could not start the standalone trusted broker host: ${error.message}`);
  shutdown('SIGTERM');
  process.exitCode = 1;
});
brokerHost?.once('exit', (code, signal) => {
  if (!shuttingDown && code !== 0) {
    console.error(`Standalone trusted broker host exited unexpectedly (code=${code}, signal=${signal || 'none'}).`);
    shutdown('SIGTERM');
    process.exitCode = code ?? 1;
  }
});
