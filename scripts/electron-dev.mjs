import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { portOpen } from './launcher-preflight.mjs';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const require = createRequire(import.meta.url);
const { services } = require('../src/config/runtimeSettings.json');
const { http: httpService, websocket: websocketService, codingWebsocket: codingWebsocketService, devServer } = services;
const npmCommand = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const viteCommand = process.platform === 'win32'
  ? path.join(root, 'node_modules', '.bin', 'vite.cmd')
  : path.join(root, 'node_modules', '.bin', 'vite');
const electronCommand = process.platform === 'win32'
  ? path.join(root, 'node_modules', '.bin', 'electron.cmd')
  : path.join(root, 'node_modules', '.bin', 'electron');
const children = [];
const codingAuthToken = randomBytes(32).toString('base64url');
const codingMutationHandshakeSecret = randomBytes(32).toString('base64url');
const codingPublisherSessionId = randomBytes(16).toString('hex');
const codingAuthEnvironment = {
  AI_CODING_AUTH_TOKEN: codingAuthToken,
  AI_CODING_MUTATION_HANDSHAKE_SECRET: codingMutationHandshakeSecret,
  AI_CODING_PUBLISHER_SESSION_ID: codingPublisherSessionId,
  AI_CODING_BROWSER_ACCESS: process.env.AI_CODING_BROWSER_ACCESS === '0'
    ? '0'
    : (process.env.AI_CODING_BROWSER_ACCESS || '1'),
  AI_CODING_BROKER_HOST: '0',
};
let shuttingDown = false;

function start(command, args, environment = {}, options = {}) {
  const { exitOnFailure = true } = options;
  const child = process.platform === 'win32' && /\.cmd$/i.test(command)
    ? spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', [command, ...args].join(' ')], { cwd: root, stdio: 'inherit', windowsHide: true, env: { ...process.env, ...environment } })
    : spawn(command, args, { cwd: root, stdio: 'inherit', windowsHide: true, env: { ...process.env, ...environment } });
  children.push(child);
  child.once('exit', (code, signal) => {
    if (!shuttingDown && code !== 0 && exitOnFailure) {
      console.error(`[DEV] Child exited unexpectedly: ${command} ${args.join(' ')} code=${code} signal=${signal || 'none'}`);
      void shutdown(code || 1);
    }
  });
  return child;
}

function isGpuFatalExitCode(code) {
  return code === 86 || code === 2147483651 || code === -2147483645 || code === 3221225477 || code === -1073741819;
}

function isSandboxCrashExitCode(code) {
  return code === 87;
}

async function stopChild(child) {
  if (!child || child.exitCode !== null || child.killed) return;

  if (process.platform === 'win32') {
    await new Promise((resolve) => {
      const killer = spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore', windowsHide: true });
      killer.once('exit', () => setTimeout(resolve, 250));
      killer.once('error', () => setTimeout(resolve, 250));
    });
    return;
  }

  child.kill('SIGTERM');
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (child.exitCode === null) child.kill('SIGKILL');
}

function waitForHttp(url, timeoutMs = devServer.startupTimeoutMs) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const attempt = () => {
      const request = http.get(url, (response) => {
        response.resume();
        if (response.statusCode && response.statusCode < 500) return resolve();
        retry();
      });
      request.on('error', retry);
      request.setTimeout(devServer.httpProbeTimeoutMs, () => { request.destroy(); retry(); });
    };
    const retry = () => {
      if (Date.now() >= deadline) reject(new Error(`Timed out waiting for ${url}`));
      else setTimeout(attempt, devServer.probeIntervalMs);
    };
    attempt();
  });
}

function waitForTcp(port, timeoutMs = devServer.startupTimeoutMs) {
  const deadline = Date.now() + timeoutMs;
  const hosts = ['localhost', '127.0.0.1', '::1'];
  let attemptIndex = 0;

  return new Promise((resolve, reject) => {
    const attempt = () => {
      const host = hosts[attemptIndex % hosts.length];
      attemptIndex += 1;
      const socket = net.createConnection({ host, port });
      socket.once('connect', () => { socket.destroy(); resolve(); });
      socket.once('error', () => {
        socket.destroy();
        if (Date.now() >= deadline) {
          reject(new Error(`Timed out waiting for TCP port ${port} on ${host}`));
          return;
        }
        setTimeout(attempt, devServer.probeIntervalMs);
      });
      socket.setTimeout(devServer.tcpProbeTimeoutMs, () => {
        socket.destroy();
        if (Date.now() >= deadline) {
          reject(new Error(`Timed out waiting for TCP port ${port} on ${host}`));
          return;
        }
        setTimeout(attempt, devServer.probeIntervalMs);
      });
    };

    const start = () => {
      if (Date.now() >= deadline) {
        reject(new Error(`Timed out waiting for TCP port ${port}`));
        return;
      }
      attempt();
    };

    start();
  });
}

async function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  process.exitCode = code;
  for (const child of children.slice().reverse()) {
    await stopChild(child);
  }
  setTimeout(() => process.exit(code), 750).unref();
}

process.once('SIGINT', () => void shutdown(0));
process.once('SIGTERM', () => void shutdown(0));
process.once('SIGBREAK', () => void shutdown(0));
process.once('SIGHUP', () => void shutdown(0));

try {
  const backendAlreadyRunning = await portOpen(httpService.port);
  const websocketAlreadyRunning = await portOpen(websocketService.port);
  const codingWebsocketAlreadyRunning = await portOpen(codingWebsocketService.port);
  const frontendAlreadyRunning = await portOpen(devServer.port);

  if (backendAlreadyRunning || websocketAlreadyRunning || codingWebsocketAlreadyRunning) {
    throw new Error('A backend service is already running without this launch authentication context. Stop it and start the app with npm run dev.');
  }

  if (!backendAlreadyRunning || !websocketAlreadyRunning || !codingWebsocketAlreadyRunning) {
    start(npmCommand, ['run', 'server:dev'], codingAuthEnvironment);
  } else {
    console.log(`[DEV] Reusing the existing backend on ports ${httpService.port}, ${websocketService.port}, and ${codingWebsocketService.port}.`);
  }

  await Promise.all([
    waitForHttp(`${httpService.baseUrl}/api/health`),
    waitForTcp(websocketService.port),
    waitForTcp(codingWebsocketService.port),
  ]);

  if (!frontendAlreadyRunning) {
    start(viteCommand, ['--host', devServer.host, '--port', String(devServer.port), '--strictPort']);
  } else {
    console.log(`[DEV] Reusing the existing Vite frontend on port ${devServer.port}.`);
  }

  await waitForTcp(devServer.port);
  const softwareGpuArgs = [
    '--disable-gpu',
    '--disable-gpu-sandbox',
  ];
  const initialGpuDisabled = process.env.AI_DISABLE_GPU === '1';
  const initialNoSandbox = process.env.AI_NO_SANDBOX === '1';
  const initialArgs = ['electron/main.cjs'];
  if (initialGpuDisabled) initialArgs.push(...softwareGpuArgs);
  if (initialNoSandbox) initialArgs.push('--no-sandbox');
  let electron = start(
    electronCommand,
    initialArgs,
    { ...codingAuthEnvironment, AI_ELECTRON_DEV_LAUNCHER: '1' },
    { exitOnFailure: false },
  );
  let electronExit = await new Promise((resolve) => electron.once('exit', (code, signal) => resolve({ code: code ?? 0, signal })));
  if (!shuttingDown && electronExit.code !== 0 && (isGpuFatalExitCode(electronExit.code) || isSandboxCrashExitCode(electronExit.code))) {
    const useNoSandbox = initialNoSandbox || isSandboxCrashExitCode(electronExit.code);
    const useNoGpu = initialGpuDisabled || isGpuFatalExitCode(electronExit.code);
    const retryArgs = ['electron/main.cjs'];
    if (useNoGpu) retryArgs.push(...softwareGpuArgs);
    if (useNoSandbox) retryArgs.push('--no-sandbox');
    console.warn(`[DEV] Electron child exited (code=${electronExit.code}); retrying with${useNoGpu ? ' AI_DISABLE_GPU=1' : ''}${useNoSandbox ? ' --no-sandbox' : ''}...`);
    electron = start(
      electronCommand,
      retryArgs,
      {
        ...codingAuthEnvironment,
        AI_ELECTRON_DEV_LAUNCHER: '1',
        ...(useNoGpu ? { AI_DISABLE_GPU: '1' } : {}),
        ...(useNoSandbox ? { AI_NO_SANDBOX: '1' } : {}),
      },
      { exitOnFailure: false },
    );
    electronExit = await new Promise((resolve) => electron.once('exit', (code, signal) => resolve({ code: code ?? 0, signal })));
  }
  if (!shuttingDown && electronExit.code !== 0 && (isGpuFatalExitCode(electronExit.code) || isSandboxCrashExitCode(electronExit.code))) {
    console.warn(`[DEV] Electron exited again (code=${electronExit.code}); retrying with both AI_DISABLE_GPU=1 and --no-sandbox...`);
    electron = start(
      electronCommand,
      ['electron/main.cjs', ...softwareGpuArgs, '--no-sandbox'],
      { ...codingAuthEnvironment, AI_ELECTRON_DEV_LAUNCHER: '1', AI_DISABLE_GPU: '1', AI_NO_SANDBOX: '1' },
      { exitOnFailure: false },
    );
    electronExit = await new Promise((resolve) => electron.once('exit', (code, signal) => resolve({ code: code ?? 0, signal })));
  }
  if (!shuttingDown && electronExit.code !== 0) {
    console.error(`[DEV] Child exited unexpectedly: ${electronCommand} electron/main.cjs code=${electronExit.code} signal=${electronExit.signal || 'none'}`);
    await shutdown(electronExit.code || 1);
  } else {
    await shutdown(0);
  }
} catch (error) {
  console.error(`[DEV] ${error.message}`);
  await shutdown(1);
}
