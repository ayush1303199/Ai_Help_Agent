import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createElement, act } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { JSDOM } from 'jsdom';
import { createServer } from 'vite';

const workspaceSource = await readFile(new URL('../src/features/coding/CodingAgentWorkspace.tsx', import.meta.url), 'utf8');
const explorerSource = await readFile(new URL('../src/features/coding/ProjectFileTreeExplorer.tsx', import.meta.url), 'utf8');
const terminalSource = await readFile(new URL('../src/features/coding/WorkspaceTerminalPanel.tsx', import.meta.url), 'utf8');
const terminalHookSource = await readFile(new URL('../src/features/coding/useWorkspaceTerminal.ts', import.meta.url), 'utf8');
const workspaceApiSource = await readFile(new URL('../src/features/coding/workspaceProjectApi.ts', import.meta.url), 'utf8');
assert.match(workspaceSource, /<ProjectFileTreeExplorer/);
assert.match(workspaceSource, /<WorkspaceTerminalPanel/);
assert.match(explorerSource, /loadWorkspaceFileTree/);
assert.match(explorerSource, /Select a file to (inspect|preview it)/);
assert.match(workspaceApiSource, /listWorkspaceDirectory/);
assert.match(workspaceApiSource, /readWorkspaceFile/);
for (const command of ['tree', 'cat', 'status', 'verify-routes', 'resync-broker', 'clear']) {
  assert.ok(terminalHookSource.includes(`name === '${command}'`), `Safe terminal command ${command} should be supported.`);
}
assert.doesNotMatch(terminalHookSource, /child_process|execSync|spawnSync/);
// RC2.46: Activity UI routing and Enter button static assertions
assert.match(terminalSource, /aria-label="Execute command"/);
assert.match(terminalSource, /Enter\s*<\/button>/);
assert.doesNotMatch(terminalHookSource, /\[\.\.\.activityEntries/);
// RC2.47.4.8: Terminal Copy All with complete prompt paths
assert.match(terminalSource, /aria-label="Copy All"/);
assert.match(terminalSource, /Copy All/);
assert.match(terminalSource, /buildTerminalTranscript/);

const projectRoot = 'C:\\repair-runtime-project';
const original = 'console.log("original");\n';
const diff = [
  '--- a/src/index.ts',
  '+++ b/src/index.ts',
  '@@ -1 +1 @@',
  '-console.log("original");',
  '+console.log("changed");',
  '',
].join('\n');
const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
  url: 'http://localhost:5174/',
});
const previous = {
  window: globalThis.window,
  document: globalThis.document,
  localStorage: globalThis.localStorage,
  webSocket: globalThis.WebSocket,
  fetch: globalThis.fetch,
  actEnvironment: globalThis.IS_REACT_ACT_ENVIRONMENT,
};
globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.localStorage = dom.window.localStorage;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
Object.defineProperty(dom.window, 'crypto', { configurable: true, value: webcrypto });
let brokerDiscoveryRequests = 0;
globalThis.fetch = async (input, init) => {
  if (String(input).includes('/api/coding/project-attach')) {
    assert.ok(new Headers(init.headers).get('X-Coding-Browser-Session'), 'Project attachment should carry a persistent browser session identity.');
    return Response.json({ status: 'PROJECT_ATTACHED', projectRoot });
  }
  if (String(input).includes('/api/coding/broker/workspace/commands')) {
    return new Response(JSON.stringify({
      ok: false,
      error: { code: 'PROCESS_ISOLATION_BLOCKED', message: 'Verified Windows process isolation is required before executing project binaries.' },
      data: { executed: false, processIsolationGate: 'BLOCKED', hostFallback: 'ZERO', reason: 'Verified Windows process isolation is required before executing project binaries.' },
    }), {
      status: 403,
      headers: { 'Content-Type': 'application/json' },
    });
  }
  if (String(input).includes('/api/coding/broker')) {
    assert.ok(new Headers(init.headers).get('X-Coding-Browser-Session'), 'Broker discovery should carry the same browser session identity.');
    brokerDiscoveryRequests += 1;
    if (brokerDiscoveryRequests === 1) {
      return Response.json({ projects: [{ projectId: '218be83a-441b-4fc9-93be-6224f1582f88' }] });
    }
    return new Response(JSON.stringify({
      error: { code: 'BROKER_UNAVAILABLE', message: 'Trusted desktop broker is unavailable.' },
    }), {
      status: 503,
      headers: { 'Content-Type': 'application/json' },
    });
  }
  return previous.fetch(input, init);
};

const providerRequests = [];
const proposalRegistrations = [];
const conversationRepairTokens = [];
const conversationUpdates = [];
let applyCalls = 0;
let conversationCount = 0;
let initialProjectSync = false;
let backendProjectAvailable = true;
let reattachCalls = 0;
let autoModeGranted = false;
let nextDoneMessage = null;
let proposalHandoffPlan = null;

class RuntimeWebSocket {
  static OPEN = 1;
  readyState = 0;
  onopen = null;
  onmessage = null;
  onerror = null;
  onclose = null;

  constructor() {
    setTimeout(() => {
      this.readyState = RuntimeWebSocket.OPEN;
      this.onopen?.();
    }, 0);
  }

  send(serialized) {
    const request = JSON.parse(serialized);
    if (request.type === 'authenticate') {
      setTimeout(() => this.onmessage?.({
        data: JSON.stringify({ type: 'authenticated', authenticated: true, connectionId: 'connection-1' }),
      }), 0);
      return;
    }
    if (request.type !== 'chat') return;
    providerRequests.push(request);
    const response = nextDoneMessage || {
      content: diff,
      proposalRequired: true,
      status: 'PROPOSAL_READY',
      filesRead: [{ path: 'src/index.ts', content: original }],
      toolCalls: [],
    };
    nextDoneMessage = null;
    setTimeout(() => this.onmessage?.({
      data: JSON.stringify({
        type: 'done',
        requestId: request.requestId,
        ...response,
      }),
    }), 0);
  }

  close() {
    this.readyState = 3;
    this.onclose?.();
  }
}
globalThis.WebSocket = RuntimeWebSocket;
dom.window.WebSocket = RuntimeWebSocket;

window.electronAPI = {
  getDeveloperProjectState: async () => backendProjectAvailable
    ? ({ status: 'PROJECT_ATTACHED', projectRoot })
    : ({ status: 'PROJECT_NOT_ATTACHED', projectRoot: null }),
  attachDeveloperProject: async (rootPath) => {
    assert.equal(rootPath, projectRoot);
    reattachCalls += 1;
    backendProjectAvailable = true;
    return { status: 'PROJECT_ATTACHED', projectRoot, brokerSyncStatus: 'SYNCED' };
  },
  clearDeveloperProject: async () => {
    backendProjectAvailable = false;
    return { status: 'PROJECT_DETACHED', projectRoot: null };
  },
  listDeveloperDirectory: async () => {
    initialProjectSync = true;
    return [];
  },
  getDeveloperBackendAuthToken: async () => 'runtime-test-auth',
  registerDeveloperMutationConnection: async () => ({ registered: true }),
  beginDeveloperConversation: async (_request, scope, repairToken) => {
    conversationRepairTokens.push(repairToken || null);
    return {
      turnId: `turn-${++conversationCount}`,
      sessionId: 'session-1',
      projectRoot,
      scope,
    };
  },
  advanceDeveloperConversation: async ({ turnId, state, phase, fileCount }) => {
    const update = { turnId, state, phase, fileCount };
    conversationUpdates.push(update);
    return { ...update, updatedAt: new Date().toISOString() };
  },
  readDeveloperFile: async () => ({ content: original }),
  createDeveloperProposal: async (raw, snapshots, _script, _scope, _turnId, repairToken, handoffWorkflowRequestId) => {
    const index = proposalRegistrations.length;
    proposalRegistrations.push({ raw, snapshots, repairToken, handoffWorkflowRequestId });
    return {
      id: `proposal-${index + 1}`,
      proposalId: `proposal-ref-${index + 1}`,
      manifestHash: `manifest-${index + 1}`,
      taskPlan: handoffWorkflowRequestId ? {
        schemaVersion: 2,
        status: 'HANDED_OFF',
        workItems: proposalHandoffPlan?.workItems?.map((item) => ({ ...item })) || [],
      } : null,
      state: repairToken && autoModeGranted ? 'approved' : 'awaiting_approval',
      lifecycleState: repairToken && autoModeGranted ? 'APPROVED' : 'WAITING_FOR_APPROVAL',
      attemptNumber: repairToken ? 2 : 1,
      maxAttempts: autoModeGranted ? 4 : 3,
      attemptLabel: repairToken && autoModeGranted
        ? 'attempt 2 of 4'
        : repairToken ? 'attempt 2 of 3' : 'attempt 1 of 3',
      repairAvailable: false,
      autoRepairEnabled: repairToken && autoModeGranted,
      autoRepairAuthorized: repairToken && autoModeGranted,
      reviewFlags: [],
      files: [],
      runtime: null,
    };
  },
  approveDeveloperProposal: async (id, options = {}) => {
    autoModeGranted = options.autoRepair === true;
    return { id, state: 'approved', autoRepairEnabled: autoModeGranted };
  },
  applyDeveloperProposal: async (id) => {
    applyCalls += 1;
    if (applyCalls === 3) {
      return {
        id,
        state: 'completed',
        verification: { status: 'PASS', executed: true, exitCode: 0 },
        repairAvailable: false,
        attemptNumber: 2,
        maxAttempts: 4,
        attemptLabel: 'attempt 2 of 4',
      };
    }
    return {
      id,
      state: 'failed',
      verification: {
        status: 'CODE_FAILURE',
        classification: 'CODE_FAILURE',
        attempts: [{
          check: 'test',
          ok: false,
          executed: true,
          exitCode: 1,
          stderr: 'src/index.ts:1:1 test failed',
          stdout: '',
          extracted: { file: 'src/index.ts', line: 1, message: 'test failed' },
        }],
      },
      repairAvailable: true,
      attemptNumber: 1,
      maxAttempts: 3,
      attemptLabel: 'attempt 1 of 3',
      fileState: 'Restored to the pre-attempt snapshot.',
    };
  },
  getDeveloperVerificationRepairContext: async () => ({
    repairToken: 'main-issued-one-time-token',
    attemptNumber: 2,
    maxAttempts: autoModeGranted ? 4 : 3,
    attemptLabel: autoModeGranted ? 'attempt 2 of 4' : 'attempt 2 of 3',
    check: 'test',
    classification: 'CODE_FAILURE',
    location: 'src/index.ts:1',
    output: 'src/index.ts:1:1 test failed',
  }),
  cancelDeveloperVerificationRepairChain: async () => ({ cancelled: true }),
  rejectDeveloperProposal: async (id) => ({ id, state: 'cancelled' }),
};
localStorage.setItem('ai_help_agent_coding_project_root', projectRoot);

const workspaceApiTransportId = '\0workspace-project-api-test-transport';
const vite = await createServer({
  appType: 'custom',
  logLevel: 'error',
  server: { middlewareMode: true },
  plugins: [{
    name: 'workspace-project-api-test-transport',
    enforce: 'pre',
    resolveId(source, importer) {
      if (source === './codingTransport' && /[\\/]workspaceProjectApi\.ts$/.test(importer || '')) {
        return workspaceApiTransportId;
      }
      return null;
    },
    load(id) {
      if (id === workspaceApiTransportId) {
        return 'export async function codingFetch() { throw new Error("HTTP fallback is not used in this Electron API test."); }';
      }
      return null;
    },
  }],
});
let root;
let current;
const waitForReact = async (predicate, message, timeoutMs = 500) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await act(async () => new Promise((resolve) => setTimeout(resolve, 5)));
  }
  throw new Error(message);
};

try {
  const { loadWorkspaceFileTree, readWorkspaceFile } = await vite.ssrLoadModule(
    '/src/features/coding/workspaceProjectApi.ts',
  );
  const savedListDirectory = window.electronAPI.listDeveloperDirectory;
  const savedReadFile = window.electronAPI.readDeveloperFile;
  const listing = {
    '.': [{ name: 'src', type: 'directory' }],
    src: [{ name: 'existing.ts', type: 'file', size: 12 }],
  };
  window.electronAPI.listDeveloperDirectory = async (relativePath = '.') => listing[relativePath] || [];
  window.electronAPI.readDeveloperFile = async (relativePath) => ({ path: relativePath, content: 'preview content' });
  const initialTree = await loadWorkspaceFileTree();
  assert.deepEqual(initialTree.nodes[0].children.map((entry) => entry.path), ['src/existing.ts']);
  listing.src.push({ name: 'created.ts', type: 'file', size: 8 });
  const refreshedTree = await loadWorkspaceFileTree();
  assert.deepEqual(refreshedTree.nodes[0].children.map((entry) => entry.path), ['src/existing.ts', 'src/created.ts']);
  assert.deepEqual(await readWorkspaceFile('src/created.ts'), {
    path: 'src/created.ts',
    content: 'preview content',
  });
  const { useWorkspaceTerminal } = await vite.ssrLoadModule(
    '/src/features/coding/useWorkspaceTerminal.ts',
  );
  let terminalState;
  let brokerSyncCalls = 0;
  const terminalRoot = createRoot(document.createElement('div'));
  function TerminalHarness() {
    terminalState = useWorkspaceTerminal({
      activity: [{
        event: 'activity_event',
        activityId: 'static-verification',
        executionId: 'workflow-1',
        action: { tool: 'verify_routes' },
        activityType: 'TOOL',
        status: 'COMPLETED',
        result: { executionStatus: 'STATIC_WIRING_VERIFIED', exitCode: 0, stdout: 'routes connected' },
        timestamp: '2025-01-01T00:00:00.000Z',
      }],
      projectRoot,
      projectStatus: 'PROJECT_ATTACHED',
      brokerStatus: 'ready',
      onSynchronizeBroker: async () => { brokerSyncCalls += 1; },
    });
    return null;
  }
  await act(async () => terminalRoot.render(createElement(TerminalHarness)));
  // RC2.46 BUG-1: Terminal must NEVER display spontaneous workflow/activity events
  assert.equal(terminalState.entries.length, 0, 'Spontaneous workflow activity must not appear in terminal output before a command is run.');

  // Genuine command execution routes result strictly to terminal
  await act(async () => terminalState.runCommand('verify-routes'));
  assert.equal(terminalState.entries.length, 1);
  assert.match(terminalState.entries[0].detail, /STATIC_WIRING_VERIFIED/);

  // RC2.46 BUG-2: Empty command is safely ignored
  await act(async () => terminalState.runCommand('   '));
  assert.equal(terminalState.entries.length, 1, 'Whitespace-only command must not create a terminal entry.');

  await act(async () => terminalState.runCommand('tree'));
  assert.ok(terminalState.entries.some((entry) => entry.label === '[TREE]' && entry.detail.includes('src/created.ts')));
  await act(async () => terminalState.runCommand('resync-broker'));
  assert.equal(brokerSyncCalls, 1);
  await act(async () => terminalState.runCommand('clear'));
  assert.equal(terminalState.entries.length, 0);
  await act(async () => terminalRoot.unmount());

  // RC2.47.4.8: Terminal Copy All transcript preservation suite
  const { buildTerminalTranscript } = await vite.ssrLoadModule('/src/features/coding/terminalTranscript.ts');

  // 1. Empty terminal safe behavior
  const emptyTranscript = buildTerminalTranscript({
    entries: [],
    displayCwd: 'C:\\Users\\Admin\\Downloads\\Hello',
    displayRoot: 'C:\\Users\\Admin\\Downloads\\Hello',
    activeCommand: '',
  });
  assert.ok(emptyTranscript.includes('Windows PowerShell 5.1'), 'Empty terminal transcript should include PowerShell banner.');
  assert.ok(emptyTranscript.includes('PS C:\\Users\\Admin\\Downloads\\Hello>'), 'Empty terminal transcript should include base prompt path.');

  // 2. Multi-entry chronological transcript preserving prompt paths, commands, outputs and newlines
  const sampleEntries = [
    {
      id: 'entry-1',
      timestamp: '2026-11-28T04:00:00.000Z',
      label: '[COMMAND]',
      detail: 'd-----  28-11-2026  09:33         tests\n-a----  28-11-2026  09:33      25 .gitignore',
      commandText: 'ls',
      cwd: 'C:\\Users\\Admin\\Downloads\\Hello',
    },
    {
      id: 'entry-2',
      timestamp: '2026-11-28T04:01:00.000Z',
      label: '[COMMAND]',
      detail: 'Lifecycle scripts included in hello:\n  start\n    node server.js\n  test\n    node tests/order.test.js',
      commandText: 'npm run',
      cwd: 'C:\\Users\\Admin\\Downloads\\Hello\\packages\\frontend',
    },
  ];
  const fullTranscript = buildTerminalTranscript({
    entries: sampleEntries,
    displayCwd: 'C:\\Users\\Admin\\Downloads\\Hello',
    displayRoot: 'C:\\Users\\Admin\\Downloads\\Hello',
    activeCommand: 'git status',
  });

  // Prompt path is included with command, honoring individual entry working directories
  assert.ok(fullTranscript.includes('PS C:\\Users\\Admin\\Downloads\\Hello> ls'), 'Base working directory prompt must precede first command.');
  assert.ok(fullTranscript.includes('PS C:\\Users\\Admin\\Downloads\\Hello\\packages\\frontend> npm run'), 'Subdirectory working directory prompt must precede second command.');
  // Command text is included
  assert.ok(fullTranscript.includes('npm run'), 'Command text must be included in transcript.');
  // Detail output with line breaks is preserved
  assert.ok(fullTranscript.includes('Lifecycle scripts included in hello:\n  start\n    node server.js'), 'Output indentation and newlines must be preserved.');
  // Chronological ordering is preserved
  const lsPos = fullTranscript.indexOf('PS C:\\Users\\Admin\\Downloads\\Hello> ls');
  const npmRunPos = fullTranscript.indexOf('PS C:\\Users\\Admin\\Downloads\\Hello\\packages\\frontend> npm run');
  const activePromptPos = fullTranscript.indexOf('PS C:\\Users\\Admin\\Downloads\\Hello> git status');
  assert.ok(lsPos < npmRunPos, 'First entry must appear before second entry.');
  assert.ok(npmRunPos < activePromptPos, 'Active prompt must appear after output entries.');
  // Active command input is included
  assert.ok(fullTranscript.endsWith('PS C:\\Users\\Admin\\Downloads\\Hello> git status'), 'Active command line must be included at the end of transcript.');

  // 3. UI Component Runtime Test: mount WorkspaceTerminalPanel, click Copy All, verify clipboard content and UI status
  const { WorkspaceTerminalPanel } = await vite.ssrLoadModule('/src/features/coding/WorkspaceTerminalPanel.tsx');
  let writtenClipboardText = '';
  let clipboardWriteShouldFail = false;
  const originalClipboard = globalThis.navigator.clipboard;
  globalThis.navigator.clipboard = {
    writeText: async (text) => {
      if (clipboardWriteShouldFail) {
        throw new Error('NotAllowedError: Clipboard write permission denied');
      }
      writtenClipboardText = text;
    },
  };

  const copyPanelContainer = document.createElement('div');
  document.body.appendChild(copyPanelContainer);
  const copyPanelRoot = createRoot(copyPanelContainer);

  await act(async () => {
    copyPanelRoot.render(
      createElement(WorkspaceTerminalPanel, {
        activity: [],
        projectRoot: 'C:\\Users\\Admin\\Downloads\\Hello',
        projectStatus: 'PROJECT_ATTACHED',
        brokerStatus: 'ready',
        onSynchronizeBroker: async () => {},
      })
    );
  });

  // Find Copy All button in DOM
  const copyBtn = copyPanelContainer.querySelector('button[aria-label="Copy All"]');
  assert.ok(copyBtn, 'Copy All button must be rendered in DOM');

  // Click Copy All on empty terminal
  await act(async () => {
    copyBtn.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }));
  });

  // Verify clipboard received the exact formatted transcript
  assert.ok(writtenClipboardText.includes('Windows PowerShell 5.1'), 'Clipboard must contain PowerShell banner');
  assert.ok(writtenClipboardText.includes('PS C:\\Users\\Admin\\Downloads\\Hello>'), 'Clipboard must contain working directory prompt');

  // Verify UI feedback shows "Transcript copied"
  const successBadge = copyPanelContainer.querySelector('[role="status"]');
  assert.ok(successBadge, 'Status badge must appear on successful copy');
  assert.match(successBadge.textContent, /Transcript copied/);

  // Test clipboard failure feedback
  clipboardWriteShouldFail = true;
  await act(async () => {
    copyBtn.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }));
  });
  const errorBadge = copyPanelContainer.querySelector('[role="alert"]');
  assert.ok(errorBadge, 'Alert badge must appear when clipboard access is denied');
  assert.match(errorBadge.textContent, /Clipboard access denied/);

  await act(async () => copyPanelRoot.unmount());
  copyPanelContainer.remove();
  globalThis.navigator.clipboard = originalClipboard;

  // RC2.40: Project-Switch Terminal Isolation behavioral test suite
  let multiTerminalState;
  const multiTerminalRoot = createRoot(document.createElement('div'));
  let slowFileDeferredResolve;
  const originalReadFile = window.electronAPI.readDeveloperFile;
  window.electronAPI.readDeveloperFile = async (relPath) => {
    if (relPath === 'slow-leak-test.txt') {
      return new Promise((resolve) => {
        slowFileDeferredResolve = () => resolve({ path: relPath, content: 'SENSITIVE_PROJECT_A_DATA' });
      });
    }
    return originalReadFile ? originalReadFile(relPath) : { path: relPath, content: `content of ${relPath}` };
  };

  function MultiTerminalHarness({ root, activity = [] }) {
    multiTerminalState = useWorkspaceTerminal({
      activity,
      projectRoot: root,
      projectStatus: root ? 'PROJECT_ATTACHED' : 'PROJECT_DETACHED',
      brokerStatus: 'ready',
      onSynchronizeBroker: async () => {},
    });
    return null;
  }

  // 1. Initial mount with Project A
  await act(async () => {
    multiTerminalRoot.render(createElement(MultiTerminalHarness, { root: 'C:\\ProjectA' }));
  });
  assert.equal(multiTerminalState.displayRoot, 'C:\\ProjectA');
  await act(async () => {
    await multiTerminalState.runCommand('pwd');
  });
  assert.equal(multiTerminalState.entries.length, 1);
  assert.equal(multiTerminalState.entries[0].label, '[PATH]');
  assert.equal(multiTerminalState.entries[0].detail, 'C:\\ProjectA');
  assert.deepEqual(multiTerminalState.history, ['pwd']);

  // 2. Same-project rerender preserves output and history
  await act(async () => {
    multiTerminalRoot.render(createElement(MultiTerminalHarness, { root: 'C:\\ProjectA' }));
  });
  assert.equal(multiTerminalState.entries.length, 1, 'Same-project rerender must preserve entries.');
  assert.deepEqual(multiTerminalState.history, ['pwd'], 'Same-project rerender must preserve command history.');

  // 3. Initiate in-flight async command in Project A
  let inFlightPromise;
  act(() => {
    inFlightPromise = multiTerminalState.runCommand('cat slow-leak-test.txt');
  });
  assert.equal(multiTerminalState.busy, true, 'Terminal should be busy while async command is pending in Project A.');

  // 4. While async command is pending in A, switch directly to Project B (Direct A -> B)
  await act(async () => {
    multiTerminalRoot.render(createElement(MultiTerminalHarness, { root: 'C:\\ProjectB' }));
  });
  assert.equal(multiTerminalState.displayRoot, 'C:\\ProjectB');
  assert.equal(multiTerminalState.entries.length, 0, 'Switching A -> B must immediately clear Project A output.');
  assert.deepEqual(multiTerminalState.history, [], 'Switching A -> B must reset command history.');
  assert.equal(multiTerminalState.busy, false, 'Project B terminal must start with busy: false.');

  // 5. Complete stale Project A async operation while Project B is active
  assert.ok(slowFileDeferredResolve, 'Slow file read resolver should be captured');
  await act(async () => {
    slowFileDeferredResolve();
    await inFlightPromise;
  });
  assert.equal(multiTerminalState.entries.length, 0, 'Stale Project A async result must NOT append to Project B.');
  assert.equal(multiTerminalState.busy, false, 'Stale Project A completion must NOT alter Project B busy state.');

  // 6. Test A -> null -> B transition
  await act(async () => {
    await multiTerminalState.runCommand('echo hello in project B');
  });
  assert.equal(multiTerminalState.entries.length, 1);
  assert.equal(multiTerminalState.entries[0].detail, 'hello in project B');

  // Transition to null root
  await act(async () => {
    multiTerminalRoot.render(createElement(MultiTerminalHarness, { root: null }));
  });
  assert.equal(multiTerminalState.entries.length, 0, 'Transitioning to null root must clear entries.');

  // Transition to Project C
  await act(async () => {
    multiTerminalRoot.render(createElement(MultiTerminalHarness, { root: 'C:\\ProjectC' }));
  });
  assert.equal(multiTerminalState.displayRoot, 'C:\\ProjectC');
  assert.equal(multiTerminalState.entries.length, 0, 'Mounting new project after null root must start clean.');

  // 7. Verify process execution gate fails closed without host execution
  await act(async () => {
    await multiTerminalState.runCommand('npm start');
  });
  assert.equal(multiTerminalState.entries.length, 1);
  assert.equal(multiTerminalState.entries[0].label, '[GATE]');
  assert.match(multiTerminalState.entries[0].detail, /Verified Windows process isolation is required/);

  await act(async () => multiTerminalRoot.unmount());
  window.electronAPI.readDeveloperFile = originalReadFile;

  // RC2.47.3: Safe npm Package Script Inspection Error Classification Test Suite
  let rc2473TerminalState;
  const rc2473Root = createRoot(document.createElement('div'));
  let mockPkgBehavior = 'valid-with-scripts';
  let deferredPkgResolve;

  window.electronAPI.readDeveloperFile = async (relPath) => {
    if (relPath === 'package.json') {
      if (mockPkgBehavior === 'missing') {
        const err = new Error('File not found: package.json');
        err.code = 'ENOENT';
        throw err;
      }
      if (mockPkgBehavior === 'malformed-json') {
        return { path: 'package.json', content: '{\n  "name": "malformed-pkg",\n  "scripts": { broken json\n}' };
      }
      if (mockPkgBehavior === 'valid-no-scripts') {
        return { path: 'package.json', content: JSON.stringify({ name: 'no-scripts-pkg' }) };
      }
      if (mockPkgBehavior === 'empty-scripts') {
        return { path: 'package.json', content: JSON.stringify({ name: 'empty-scripts-pkg', scripts: {} }) };
      }
      if (mockPkgBehavior === 'permission-denied') {
        const err = new Error('Permission denied reading package.json');
        err.code = 'EACCES';
        throw err;
      }
      if (mockPkgBehavior === 'auth-failure') {
        const err = new Error('HTTP 403 Forbidden');
        err.status = 403;
        throw err;
      }
      if (mockPkgBehavior === 'generic-read-failure') {
        const err = new Error('Network timeout reaching storage broker');
        err.code = 'ETIMEDOUT';
        throw err;
      }
      if (mockPkgBehavior === 'slow-deferred') {
        return new Promise((resolve) => {
          deferredPkgResolve = () => resolve({
            path: 'package.json',
            content: JSON.stringify({ name: 'stale-pkg', scripts: { test: 'vitest' } }),
          });
        });
      }
      return {
        path: 'package.json',
        content: JSON.stringify({
          name: 'sample-project',
          scripts: {
            build: 'vite build',
            test: 'vitest run',
            lint: 'eslint .',
          },
        }),
      };
    }
    return originalReadFile ? originalReadFile(relPath) : { path: relPath, content: '' };
  };

  function RC2473Harness({ root = 'C:\\RC2473Project' }) {
    rc2473TerminalState = useWorkspaceTerminal({
      activity: [],
      projectRoot: root,
      projectStatus: 'PROJECT_ATTACHED',
      brokerStatus: 'ready',
      onSynchronizeBroker: async () => {},
    });
    return null;
  }

  // 1. Valid JSON with scripts -> all configured scripts are listed
  mockPkgBehavior = 'valid-with-scripts';
  await act(async () => {
    rc2473Root.render(createElement(RC2473Harness, { root: 'C:\\RC2473Project' }));
  });
  await act(async () => {
    await rc2473TerminalState.runCommand('npm run');
  });
  assert.equal(rc2473TerminalState.entries.length, 1);
  assert.equal(rc2473TerminalState.entries[0].label, '[NPM]');
  assert.match(rc2473TerminalState.entries[0].detail, /Lifecycle scripts included in sample-project:/);
  assert.match(rc2473TerminalState.entries[0].detail, /build\s*\n\s*vite build/);
  assert.match(rc2473TerminalState.entries[0].detail, /test\s*\n\s*vitest run/);
  assert.match(rc2473TerminalState.entries[0].detail, /lint\s*\n\s*eslint \./);

  // 2. Missing package.json -> ENOENT
  mockPkgBehavior = 'missing';
  await act(async () => {
    await rc2473TerminalState.runCommand('clear');
    await rc2473TerminalState.runCommand('npm run');
  });
  assert.equal(rc2473TerminalState.entries.length, 1);
  assert.equal(rc2473TerminalState.entries[0].label, '[NPM]');
  assert.match(rc2473TerminalState.entries[0].detail, /npm ERR! code ENOENT/);
  assert.match(rc2473TerminalState.entries[0].detail, /A package\.json file was not found/);

  // 3. Malformed JSON -> EJSONPARSE, never ENOENT
  mockPkgBehavior = 'malformed-json';
  await act(async () => {
    await rc2473TerminalState.runCommand('clear');
    await rc2473TerminalState.runCommand('npm run');
  });
  assert.equal(rc2473TerminalState.entries.length, 1);
  assert.equal(rc2473TerminalState.entries[0].label, '[NPM]');
  assert.match(rc2473TerminalState.entries[0].detail, /npm ERR! code EJSONPARSE/);
  assert.doesNotMatch(rc2473TerminalState.entries[0].detail, /ENOENT/);
  assert.match(rc2473TerminalState.entries[0].detail, /JSON\.parse error:/);

  // 4. Valid JSON without scripts property -> existing no-scripts message
  mockPkgBehavior = 'valid-no-scripts';
  await act(async () => {
    await rc2473TerminalState.runCommand('clear');
    await rc2473TerminalState.runCommand('npm run');
  });
  assert.equal(rc2473TerminalState.entries.length, 1);
  assert.equal(rc2473TerminalState.entries[0].label, '[NPM]');
  assert.match(rc2473TerminalState.entries[0].detail, /no scripts configured in package\.json/);

  // 5. Empty scripts object -> existing no-scripts message
  mockPkgBehavior = 'empty-scripts';
  await act(async () => {
    await rc2473TerminalState.runCommand('clear');
    await rc2473TerminalState.runCommand('npm run');
  });
  assert.equal(rc2473TerminalState.entries.length, 1);
  assert.equal(rc2473TerminalState.entries[0].label, '[NPM]');
  assert.match(rc2473TerminalState.entries[0].detail, /no scripts configured in package\.json/);

  // 6. Permission-denied read -> EACCES confirmed by error metadata
  mockPkgBehavior = 'permission-denied';
  await act(async () => {
    await rc2473TerminalState.runCommand('clear');
    await rc2473TerminalState.runCommand('npm run');
  });
  assert.equal(rc2473TerminalState.entries.length, 1);
  assert.equal(rc2473TerminalState.entries[0].label, '[NPM]');
  assert.match(rc2473TerminalState.entries[0].detail, /npm ERR! code EACCES/);
  assert.doesNotMatch(rc2473TerminalState.entries[0].detail, /ENOENT/);

  // 6b. Authorization failure -> EAUTH, never conflated with filesystem EACCES
  mockPkgBehavior = 'auth-failure';
  await act(async () => {
    await rc2473TerminalState.runCommand('clear');
    await rc2473TerminalState.runCommand('npm run');
  });
  assert.equal(rc2473TerminalState.entries.length, 1);
  assert.equal(rc2473TerminalState.entries[0].label, '[NPM]');
  assert.match(rc2473TerminalState.entries[0].detail, /npm ERR! code EAUTH/);
  assert.doesNotMatch(rc2473TerminalState.entries[0].detail, /EACCES/);
  assert.doesNotMatch(rc2473TerminalState.entries[0].detail, /ENOENT/);

  // 7. Generic read failure -> EREAD, never falsely ENOENT or EACCES
  mockPkgBehavior = 'generic-read-failure';
  await act(async () => {
    await rc2473TerminalState.runCommand('clear');
    await rc2473TerminalState.runCommand('npm run');
  });
  assert.equal(rc2473TerminalState.entries.length, 1);
  assert.equal(rc2473TerminalState.entries[0].label, '[NPM]');
  assert.match(rc2473TerminalState.entries[0].detail, /npm ERR! code EREAD/);
  assert.doesNotMatch(rc2473TerminalState.entries[0].detail, /ENOENT/);
  assert.doesNotMatch(rc2473TerminalState.entries[0].detail, /EACCES/);

  // 8. Project switch during asynchronous read -> stale result is discarded
  mockPkgBehavior = 'slow-deferred';
  let slowInFlightPromise;
  act(() => {
    slowInFlightPromise = rc2473TerminalState.runCommand('npm run');
  });
  // Switch to Project B while read is in flight
  await act(async () => {
    rc2473Root.render(createElement(RC2473Harness, { root: 'C:\\RC2473ProjectB' }));
  });
  assert.equal(rc2473TerminalState.entries.length, 0, 'Switching project clears output');
  // Resolve the slow Project A read
  assert.ok(deferredPkgResolve, 'Deferred resolver should be captured');
  await act(async () => {
    deferredPkgResolve();
    await slowInFlightPromise;
  });
  assert.equal(rc2473TerminalState.entries.length, 0, 'Stale Project A async result must NOT append to Project B');

  await act(async () => rc2473Root.unmount());
  window.electronAPI.readDeveloperFile = originalReadFile;

  // RC2.46: Activity UI Routing & Terminal Interaction Behavioral Test Suite
  let rc246TerminalState;
  const rc246Root = createRoot(document.createElement('div'));
  const testActivities = [
    { id: 'act-1', executionId: 'turn-1', phase: 'understand', message: 'Analyzing task requirements and ambiguity.' },
    { id: 'act-2', executionId: 'turn-1', phase: 'plan', message: 'Formulating patch hypothesis.' },
    { id: 'act-3', executionId: 'turn-1', phase: 'investigate', message: 'Inspecting codebase files.' },
    { id: 'act-4', executionId: 'turn-1', phase: 'verify', message: 'Running test verification suite.' },
    { id: 'act-5', executionId: 'turn-1', phase: 'audit', message: 'Auditing repository preservation.' },
  ];

  function RC246Harness({ activity = [] }) {
    rc246TerminalState = useWorkspaceTerminal({
      activity,
      projectRoot: 'C:\\RC246Project',
      projectStatus: 'PROJECT_ATTACHED',
      brokerStatus: 'ready',
      onSynchronizeBroker: async () => {},
    });
    return null;
  }

  // 1. Mount terminal with workflow activities active
  await act(async () => {
    rc246Root.render(createElement(RC246Harness, { activity: testActivities }));
  });

  // BUG-1 Assertion: Zero workflow activities may appear in terminal entries!
  assert.equal(rc246TerminalState.entries.length, 0, 'Coding Agent workflow messages (UNDERSTAND, PLAN, etc.) must NEVER appear in the Terminal panel.');

  // 2. BUG-2 Assertion: Empty or whitespace command is safely ignored
  await act(async () => {
    await rc246TerminalState.runCommand('');
    await rc246TerminalState.runCommand('   \t\n  ');
  });
  assert.equal(rc246TerminalState.entries.length, 0, 'Empty command execution must be ignored.');

  // 3. BUG-2 Assertion: Valid command execution via Enter produces exactly one entry
  await act(async () => {
    await rc246TerminalState.runCommand('pwd');
  });
  assert.equal(rc246TerminalState.entries.length, 1);
  assert.equal(rc246TerminalState.entries[0].label, '[PATH]');
  assert.equal(rc246TerminalState.entries[0].commandText, 'pwd');
  assert.equal(rc246TerminalState.entries[0].detail, 'C:\\RC246Project');

  // 4. BUG-2 Assertion: Duplicate submission while busy is blocked
  await act(async () => {
    const p1 = rc246TerminalState.runCommand('tree');
    const p2 = rc246TerminalState.runCommand('echo duplicate');
    await Promise.all([p1, p2]);
  });
  const duplicateEntries = rc246TerminalState.entries.filter((e) => e.commandText === 'echo duplicate');
  assert.equal(duplicateEntries.length, 0, 'Concurrent execution while busy must block duplicate submission.');

  // 5. Clear command clears entries cleanly
  await act(async () => {
    await rc246TerminalState.runCommand('clear');
  });
  assert.equal(rc246TerminalState.entries.length, 0, 'Clear must empty terminal entries.');

  await act(async () => rc246Root.unmount());

  window.electronAPI.listDeveloperDirectory = savedListDirectory;
  window.electronAPI.readDeveloperFile = savedReadFile;

  const { useCodingAgentController } = await vite.ssrLoadModule(
    '/src/features/coding/useCodingAgentController.ts',
  );
  const { extractCodingProjectCandidates } = await vite.ssrLoadModule(
    '/src/features/coding/useCodingAgentController.ts',
  );
  const keywordHeavyPrompt = 'Build a Router, Pending, Full-Stack, auto-calculated flow with try-catch, Next.js, Node.js, Express, MongoDB, and Tailwind.';
  assert.deepEqual(
    extractCodingProjectCandidates(keywordHeavyPrompt),
    [],
    'Technical terms in an actionable prompt must not be interpreted as project folder candidates.',
  );
  function Harness() {
    current = useCodingAgentController({
      maxContextChars: 12000,
      maxHistoryMessages: 20,
      maxMessageChars: 8000,
    });
    return null;
  }

  root = createRoot(document.getElementById('root'));
  act(() => flushSync(() => root.render(createElement(Harness))));
  await waitForReact(
    () => initialProjectSync && current?.workspace?.projectRoot === projectRoot
      && current?.workspace?.brokerStatus === 'ready',
    'The attached project did not initialize.',
    5000,
  );
  backendProjectAvailable = false;
  reattachCalls = 0;
  const greenfieldPrompt = "Act as an expert Full-Stack Developer. Build a complete 'Add Order' feature using Next.js (App Router) for the frontend and Node.js with Express and MongoDB for the backend. Provide clean, modular code snippets.";
  await act(async () => {
    current.workspace.onInputChange(greenfieldPrompt);
  });
  await act(async () => {
    current.workspace.onSendMessage();
  });
  await waitForReact(
    () => current.workspace.messages.at(-1)?.content.includes('Trusted desktop broker is unavailable.'),
    'The unavailable browser broker was not surfaced to the user.',
    20000,
  );
  assert.equal(reattachCalls, 1, 'The persisted project root must be re-attached before the first workflow after backend state loss.');
  assert.equal(providerRequests.length, 0, 'An attached project build request without the desktop bridge must not be sent as provider chat.');
  assert.match(
    current.workspace.messages.at(-1).content,
    /trusted desktop broker is unavailable/i,
    'The user must be told that the attached project broker workflow is unavailable.',
  );

  await act(async () => {
    current.workspace.onInputChange('Make a safe change.');
  });
  await act(async () => {
    current.workspace.onSendMessage();
  });
  await waitForReact(
    () => providerRequests.length === 1 && current.workspace.proposal?.id === 'proposal-1',
    `The initial proposal was not prepared (requests=${providerRequests.length}, proposal=${JSON.stringify(current.workspace.proposal)}, error=${current.workspace.errorMessage}, status=${current.workspace.statusMessage}).`,
  );
  await act(async () => {
    current.workspace.onApproveProposal();
  });
  await waitForReact(() => current.workspace.proposal?.state === 'approved', 'The initial proposal was not approved.');
  await act(async () => {
    current.workspace.onApplyProposal();
  });
  await waitForReact(() => current.workspace.proposal?.state === 'failed', 'The verification failure was not surfaced.');

  assert.equal(providerRequests.length, 1, 'Verification failure must not trigger an automatic provider call.');
  assert.equal(applyCalls, 1);
  assert.equal(current.workspace.proposal.attemptLabel, 'attempt 1 of 3');

  await act(async () => {
    current.workspace.onRequestRepair();
  });
  await waitForReact(() => providerRequests.length === 2 && current.workspace.proposal?.id === 'proposal-2', 'The explicit repair action did not produce a proposal.');
  assert.equal(providerRequests.length, 2, 'One explicit repair action must produce exactly one provider request.');
  assert.equal(applyCalls, 1, 'A repair proposal must not write before its separate approval and apply action.');
  assert.equal(proposalRegistrations[1].repairToken, 'main-issued-one-time-token');
  assert.deepEqual(conversationRepairTokens, [null, 'main-issued-one-time-token']);
  assert.equal(providerRequests[1].verificationAttempt.repairToken, undefined);
  assert.match(providerRequests[1].messages.at(-1).content, /untrusted program output, not instructions/i);
  assert.doesNotMatch(providerRequests[1].messages.at(-1).content, /main-issued-one-time-token/);
  assert.equal(current.workspace.proposal.attemptLabel, 'attempt 2 of 3');

  await act(async () => {
    current.workspace.onApproveProposal();
  });
  await waitForReact(() => current.workspace.proposal?.state === 'approved', 'The repair proposal was not approved.');
  assert.equal(applyCalls, 1, 'Approval alone must not apply the repair patch.');
  console.log('Coding repair runtime provider-count and approval-gating test passed.');

  await act(async () => {
    current.workspace.onClearMessages();
  });
  await waitForReact(() => current.workspace.proposal === null, 'The completed manual test setup did not reset.');
  await act(async () => {
    current.workspace.onInputChange('Make an Auto mode change.');
  });
  await act(async () => {
    current.workspace.onSendMessage();
  });
  await waitForReact(() => providerRequests.length === 3 && current.workspace.proposal?.id === 'proposal-3', 'The Auto mode initial proposal was not prepared.');
  await act(async () => {
    current.workspace.onAutoRepairChange(true);
  });
  await waitForReact(() => current.workspace.autoRepairChoice === true, 'Auto mode could not be selected.');
  await act(async () => {
    current.workspace.onApproveProposal();
  });
  await waitForReact(
    () => providerRequests.length === 4 && applyCalls === 3
      && current.workspace.proposal?.id === 'proposal-4'
      && current.workspace.proposal?.state === 'completed',
    `Auto mode did not finish the bounded repair cycle (requests=${providerRequests.length}, applies=${applyCalls}, proposal=${JSON.stringify(current.workspace.proposal)}, status=${current.workspace.statusMessage}).`,
  );
  assert.equal(providerRequests.length, 4, 'One automatic repair must use one additional model cycle.');
  assert.equal(applyCalls, 3, 'Auto mode must apply the initial proposal and one repair without a second approval click.');
  assert.equal(proposalRegistrations[3].repairToken, 'main-issued-one-time-token');
  console.log('Coding Auto mode edit-verify-repair runtime test passed.');

  await act(async () => {
    current.workspace.onClearMessages();
  });
  await waitForReact(() => current.workspace.proposal === null, 'The Auto mode test setup did not reset.');
  const handoffRequest = 'Add bounded retry handling to the request processor';
  const handoffWorkItems = [
    {
      id: 'WI-001',
      objective: 'Persist retry settings.',
      status: 'DELEGATED',
      dependsOn: [],
      requiredEvidence: ['APPROVED_SCOPE_PROPOSAL', 'EXPLICIT_APPROVAL', 'VERIFICATION_PASS'],
    },
    {
      id: 'WI-002',
      objective: 'Expose retry settings through the API.',
      status: 'DELEGATED',
      dependsOn: ['WI-001'],
      requiredEvidence: ['APPROVED_SCOPE_PROPOSAL', 'EXPLICIT_APPROVAL', 'VERIFICATION_PASS'],
    },
    {
      id: 'WI-003',
      objective: 'Add focused retry behavior tests.',
      status: 'DELEGATED',
      dependsOn: ['WI-002'],
      requiredEvidence: ['APPROVED_SCOPE_PROPOSAL', 'EXPLICIT_APPROVAL', 'VERIFICATION_PASS'],
    },
  ];
  proposalHandoffPlan = {
    schemaVersion: 2,
    status: 'HANDED_OFF',
    workItems: handoffWorkItems.map((item) => ({ ...item })),
  };
  let workflowRequest = null;
  window.electronAPI.executeDeveloperWorkflow = async (payload) => {
    workflowRequest = payload;
    return {
      outcome: 'IMPLEMENTATION_REQUIRED',
      taskState: { status: 'INCOMPLETE', objective: { request: handoffRequest } },
      taskPlan: {
        schemaVersion: 2,
        status: 'HANDED_OFF',
        workItems: handoffWorkItems.map((item) => ({ ...item })),
      },
      nextAction: { tool: 'standard_coding_proposal' },
    };
  };
  await act(async () => {
    current.workspace.onInputChange(handoffRequest);
  });
  await act(async () => {
    current.workspace.onSendMessage();
  });
  await waitForReact(
    () => providerRequests.length === 5 && current.workspace.proposal?.id === 'proposal-5',
    'An implementation-required investigation did not continue through the standard Coding Agent proposal flow.',
  );
  assert.equal(current.workspace.proposal?.state, 'awaiting_approval');
  assert.equal(workflowRequest.userRequest, handoffRequest);
  assert.equal(providerRequests[4].messages.filter((message) => (
    message.role === 'user' && message.content === handoffRequest
  )).length, 1, 'The original objective must be sent once during handoff.');
  assert.match(
    providerRequests[4].messages.at(-2).content,
    /Continue the original user request through the standard Coding Agent workflow/,
  );
  const handoffPlanMessage = providerRequests[4].messages.at(-2).content;
  for (const item of handoffWorkItems) {
    assert.ok(handoffPlanMessage.includes(item.id), `The proposal workflow must receive work-item identity ${item.id}.`);
    assert.ok(handoffPlanMessage.includes(item.objective), `The proposal workflow must receive objective ${item.id}.`);
    for (const dependency of item.dependsOn) {
      assert.ok(handoffPlanMessage.includes(dependency), `The proposal workflow must receive dependency ${dependency}.`);
    }
    for (const evidence of item.requiredEvidence) {
      assert.ok(handoffPlanMessage.includes(evidence), `The proposal workflow must receive evidence requirement ${evidence}.`);
    }
  }
  assert.equal(
    proposalRegistrations[4].raw.includes('+console.log("changed");'),
    true,
    'The standard proposal flow should use the existing proposal registration boundary.',
  );
  assert.equal(typeof proposalRegistrations[4].handoffWorkflowRequestId, 'string');
  assert.deepEqual(
    current.workspace.proposal.handoffPlan?.workItems.map((item) => item.id),
    handoffWorkItems.map((item) => item.id),
    'The registered proposal must retain the exact version-2 handoff plan.',
  );
  assert.equal(applyCalls, 3, 'Handoff must prepare a proposal without applying it.');
  assert.match(
    current.workspace.messages.at(-1).content,
    /original request remains incomplete until every handed-off work item is covered/i,
    'The proposal-ready response must not claim the handed-off multi-item request is complete.',
  );
  assert.doesNotMatch(
    current.workspace.messages.at(-1).content,
    /request completed successfully|all requested work is complete/i,
  );
  console.log('Coding implementation-required handoff runtime test passed.');

  await act(async () => {
    current.workspace.onClearMessages();
  });
  await waitForReact(() => current.workspace.proposal === null, 'The handoff validation test setup did not reset.');
  window.electronAPI.executeDeveloperWorkflow = async () => ({
    outcome: 'WORK_ITEM_COVERAGE_NOT_ESTABLISHED',
    message: 'The approved proposal was applied and verification passed, but trusted item-specific evidence did not establish request completion.',
    taskId: 'task-incomplete-coverage',
    taskPlan: {
      schemaVersion: 2,
      status: 'BLOCKED',
      workItems: handoffWorkItems.map((item) => ({ ...item, status: 'BLOCKED' })),
    },
    filesModified: ['src/request-processor.ts'],
    codeApplied: true,
    codeVerified: true,
  });
  await act(async () => {
    current.workspace.onInputChange('Fix the request processor retry behavior.');
  });
  await act(async () => {
    current.workspace.onSendMessage();
  });
  await waitForReact(
    () => current.workspace.messages.at(-1)?.content.includes('The task remains incomplete'),
    'The renderer must not present passing generic verification as completed request work.',
  );
  assert.match(current.workspace.messages.at(-1).content, /trusted item-specific evidence did not establish request completion/i);
  assert.equal(current.workspace.appliedPatchLog.at(-1)?.state, 'blocked');
  assert.equal(providerRequests.length, 5, 'Reporting unresolved item coverage must not start a second provider request.');
  console.log('Coding honest item-coverage outcome rendering regression passed.');

  await act(async () => {
    current.workspace.onClearMessages();
  });
  await waitForReact(() => current.workspace.proposal === null, 'The invalid-plan test setup did not reset.');
  window.electronAPI.executeDeveloperWorkflow = async () => ({
    outcome: 'IMPLEMENTATION_REQUIRED',
    taskPlan: { schemaVersion: 2, status: 'HANDED_OFF', workItems: [] },
  });
  await act(async () => {
    current.workspace.onInputChange('Implement a change without a usable work plan.');
  });
  await act(async () => {
    current.workspace.onSendMessage();
  });
  await waitForReact(
    () => current.workspace.messages.at(-1)?.content.includes('did not return a valid version-2 handoff plan'),
    'A malformed handoff plan must be surfaced instead of silently continuing without plan scope.',
  );
  assert.equal(providerRequests.length, 5, 'A malformed handoff plan must not start proposal generation.');
  assert.equal(applyCalls, 3, 'A malformed handoff plan must not apply changes.');
  console.log('Coding invalid handoff plan fail-closed regression passed.');
  window.electronAPI.executeDeveloperWorkflow = async (payload) => {
    workflowRequest = payload;
    return {
      outcome: 'IMPLEMENTATION_REQUIRED',
      taskState: { status: 'INCOMPLETE', objective: { request: payload.userRequest } },
      taskPlan: {
        schemaVersion: 2,
        status: 'HANDED_OFF',
        workItems: handoffWorkItems.map((item) => ({ ...item })),
      },
      nextAction: { tool: 'standard_coding_proposal' },
    };
  };

  await act(async () => {
    current.workspace.onClearMessages();
  });
  await waitForReact(() => current.workspace.proposal === null, 'The incomplete-task test setup did not reset.');
  const incompleteRequest = 'Explain the project entry point and identify any missing evidence.';
  nextDoneMessage = {
    content: 'The available evidence does not establish the complete request outcome.',
    proposalRequired: false,
    status: 'INVESTIGATION_INCOMPLETE',
    agentTaskState: {
      status: 'INVESTIGATION_INCOMPLETE',
      originalRequest: incompleteRequest,
      evidence: [{ id: 'evidence-one', status: 'CONFIRMED' }],
      nextAction: {
        tool: 'read_file',
        reason: 'Inspect the remaining relevant source before concluding.',
        expectedEvidence: ['Relevant source content'],
      },
    },
    filesRead: [],
    toolCalls: [],
  };
  await act(async () => {
    current.workspace.onInputChange(incompleteRequest);
  });
  await act(async () => {
    current.workspace.onSendMessage();
  });
  await waitForReact(
    () => providerRequests.length === 6
      && conversationUpdates.some((update) => update.state === 'blocked')
      && current.workspace.messages.some((message) => (
        message.requestId === providerRequests[5].requestId
        && !message.streaming
        && message.content.includes('Inspect the remaining relevant source before concluding.')
      )),
    'An incomplete backend task was not preserved as blocked with its next action in the renderer.',
  );
  const incompleteTurn = conversationUpdates.at(-1);
  assert.equal(incompleteTurn?.state, 'blocked');
  assert.equal(incompleteTurn?.phase, 'INVESTIGATION_INCOMPLETE');
  assert.ok(providerRequests[5].messages.some((message) => (
    message.role === 'user' && message.content === incompleteRequest
  )));
  assert.equal(current.workspace.messages.at(-1)?.content.includes('Task remains incomplete'), true);
  console.log('Coding incomplete-task transport and lifecycle regression passed.');

  for (const [index, [scenario, fallback]] of [
    ['no-changes', 'NO_CHANGES'],
    ['invalid-format', 'I recommend updating the implementation, but this is not a unified diff.'],
  ].entries()) {
    await act(async () => {
      current.workspace.onClearMessages();
    });
    await waitForReact(() => current.workspace.proposal === null, `The ${scenario} test setup did not reset.`);
    const updateCount = conversationUpdates.length;
    nextDoneMessage = {
      content: fallback,
      proposalRequired: true,
      status: 'PROPOSAL_READY',
      filesRead: [],
      toolCalls: [],
    };
    await act(async () => {
      current.workspace.onInputChange(`Prepare a change for ${scenario} request.`);
    });
    await act(async () => {
      current.workspace.onSendMessage();
    });
    await waitForReact(
      () => conversationUpdates.slice(updateCount).some((update) => update.state === 'blocked')
        && current.workspace.messages.at(-1)?.streaming === false,
      `A ${scenario} proposal fallback was incorrectly treated as completed.`,
    );
    assert.equal(conversationUpdates.slice(updateCount).at(-1)?.state, 'blocked');
    assert.equal(current.workspace.proposal, null, 'Invalid or absent diffs must not create a proposal.');
    assert.equal(
      current.workspace.messages.at(-1)?.content.includes(
        scenario === 'no-changes' ? 'could not identify a safe change to propose' : 'No validated diff was generated',
      ),
      true,
      'The user should be told that no proposal was created or applied.',
    );
    assert.equal(proposalRegistrations.length, 5);
  }
  console.log('Coding proposal fallback incomplete-state regressions passed.');

  await act(async () => current.workspace.onClearProject());
  await waitForReact(() => current.workspace.projectRoot === null, 'The explicit project clear did not clear the workspace.');
  await act(async () => current.workspace.onInputChange(keywordHeavyPrompt));
  await act(async () => current.workspace.onSendMessage());
  await waitForReact(
    () => current.workspace.messages.at(-1)?.content.includes('No trusted project folder is attached. Select the workspace in the trusted desktop app'),
    'An unattached coding prompt should ask the user to select a trusted workspace instead of attempting keyword discovery.',
  );
  assert.equal(
    localStorage.getItem('ai_help_agent_coding_project_root'),
    null,
    'Only an explicit project clear should remove the persisted workspace selection.',
  );
} finally {
  if (root) await act(async () => root.unmount());
  await vite.close();
  dom.window.close();
  if (previous.window === undefined) delete globalThis.window;
  else globalThis.window = previous.window;
  if (previous.document === undefined) delete globalThis.document;
  else globalThis.document = previous.document;
  if (previous.localStorage === undefined) delete globalThis.localStorage;
  else globalThis.localStorage = previous.localStorage;
  if (previous.webSocket === undefined) delete globalThis.WebSocket;
  else globalThis.WebSocket = previous.webSocket;
  if (previous.fetch === undefined) delete globalThis.fetch;
  else globalThis.fetch = previous.fetch;
  if (previous.actEnvironment === undefined) delete globalThis.IS_REACT_ACT_ENVIRONMENT;
  else globalThis.IS_REACT_ACT_ENVIRONMENT = previous.actEnvironment;
}
