import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';

const require = createRequire(import.meta.url);
const Module = require('node:module');
const runtimeSettings = require('../src/config/runtimeSettings.json');
const { services } = runtimeSettings;
const overlayDefaults = runtimeSettings.electron.overlay;
const projectFiles = Object.freeze({
  source: `src/${randomUUID()}.js`,
  test: `tests/${randomUUID()}.test.js`,
  verification: `scripts/${randomUUID()}.js`,
  buildConfig: 'vite.config.js',
  meeting: `src/features/meeting/${randomUUID()}.ts`,
  rollbackCreated: `src/${randomUUID()}.js`,
  deleteTarget: `src/${randomUUID()}.js`,
  generatedUndo: `src/${randomUUID()}.js`,
});
const initialValueSeed = Number.parseInt(randomUUID().replaceAll('-', '').slice(0, 12), 16);
let valueSequence = 0;
const nextValueSeed = () => initialValueSeed + ++valueSequence;
const valueExpression = (seed) => `const value = ${seed};`;
const valueSource = (seed) => `const value = ${seed};\n`;
const sampleTestName = `sample-${randomUUID()}`;
const expandedTestName = `expanded-${randomUUID()}`;
const activeProviderId = `active-provider-${randomUUID()}`;
const sampleTestSource = (name) => `test(${JSON.stringify(name)}, () => {});\n`;
const processExitCall = (exitCode) => `process.exit(${exitCode})`;
const verificationSource = (exitCode) => `${processExitCall(exitCode)};\n`;
const packageTestCommand = (exitCode) => `node -e "${processExitCall(exitCode)}"`;
const buildConfigSource = (enabled) => `export default { test: ${enabled} };\n`;
const projectFile = (root, relativePath) => path.join(root, ...relativePath.split('/'));
const createTemporaryRoot = async (label) => {
  const root = path.join(os.tmpdir(), `${label}-${randomUUID()}`);
  await fs.mkdir(root);
  return root;
};
const makeForgedAttemptNumber = (maximum) => maximum + 1;
const makeForgedReference = (label) => `${label}-${randomUUID()}`;
const makeUntrustedSenderId = (trustedId) => {
  let senderId;
  do {
    senderId = Number.parseInt(randomUUID().slice(0, 8), 16);
  } while (!Number.isSafeInteger(senderId) || senderId <= 0 || senderId === trustedId);
  return senderId;
};
const originalLoad = Module._load;
const handlers = new Map();
const windows = [];
const userData = await createTemporaryRoot('developer-ipc-userdata');
const projectRoots = new Set();
const dialogResponses = [];
const dialogRequests = [];
const policyRequests = [];
const policyProofs = [];
let policyDecision = 'ALLOW';
let providerListFixture = { providers: [], activeProvider: null };
const electronMock = {
  app: Object.assign(new EventEmitter(), {
    isPackaged: false,
    getPath: () => userData,
    whenReady: () => Promise.resolve(),
    quit() {},
  }),
  ipcMain: {
    handle(name, handler) {
      if (handlers.has(name)) throw new Error(`Duplicate IPC handler: ${name}`);
      handlers.set(name, handler);
    },
  },
  session: {
    defaultSession: {
      webRequest: { onHeadersReceived() {} },
      setPermissionRequestHandler() {},
      setPermissionCheckHandler() {},
      setDisplayMediaRequestHandler() {},
    },
  },
  globalShortcut: {
    isRegistered: () => false,
    register: () => true,
    unregister() {},
    unregisterAll() {},
  },
  screen: {
    getPrimaryDisplay: () => ({
      id: 1,
      scaleFactor: 1,
      bounds: { x: 0, y: 0, width: overlayDefaults.defaultWidth, height: overlayDefaults.defaultHeight },
      workArea: { x: 0, y: 0, width: overlayDefaults.defaultWidth, height: overlayDefaults.defaultHeight },
    }),
    getDisplayNearestPoint: () => ({
      workArea: { x: 0, y: 0, width: overlayDefaults.defaultWidth, height: overlayDefaults.defaultHeight },
    }),
  },
  desktopCapturer: { getSources: async () => [] },
  dialog: {
    showMessageBox: async (_window, options) => {
      dialogRequests.push(options);
      return { response: dialogResponses.length ? dialogResponses.shift() : 0 };
    },
    showErrorBox() {},
  },
  BrowserWindow: null,
};

class FakeWebContents extends EventEmitter {
  constructor() {
    super();
    this.id = windows.length + 1;
    this.url = `http://${services.devServer.host}:${services.devServer.port}/`;
    this.sentMessages = [];
    this.destroyed = false;
  }
  getURL() { return this.url; }
  isDestroyed() { return this.destroyed; }
  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.emit('destroyed');
  }
  send(channel, ...args) { this.sentMessages.push({ channel, args }); }
  setWindowOpenHandler() {}
  loadURL(url) { this.url = url; }
}

class FakeBrowserWindow extends EventEmitter {
  constructor() {
    super();
    this.webContents = new FakeWebContents();
    this.destroyed = false;
    windows.push(this);
  }
  setContentProtection() {}
  loadURL(url) { this.webContents.loadURL(url); }
  loadFile() {}
  isDestroyed() { return this.destroyed; }
  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.webContents.destroy();
  }
  isVisible() { return true; }
  hide() {}
  show() {}
  showInactive() {}
  focus() {}
  setBounds() {}
  setAlwaysOnTop() {}
  setSkipTaskbar() {}
  static getAllWindows() { return windows.filter((window) => !window.destroyed); }
  static fromWebContents(contents) {
    return windows.find((window) => window.webContents === contents) || null;
  }
}
electronMock.BrowserWindow = FakeBrowserWindow;

Module._load = function patchedLoad(request, parent, isMain) {
  return request === 'electron' ? electronMock : originalLoad.call(this, request, parent, isMain);
};

const developerFiles = require('../electron/developerFiles.cjs');
const developerAgent = require('../electron/developerAgent.cjs');
const { multiRepoCoordinator } = require('../electron/coding-pipeline/multiRepo.cjs');
const originalRunVerification = developerFiles.runVerification;
let verificationOutcome = 'failure';
let verificationCalls = 0;
developerFiles.runVerification = async (script) => {
  verificationCalls += 1;
  if (verificationOutcome === 'pass') {
    return { ok: true, script, executed: true, exitCode: 0, stdout: '', stderr: '' };
  }
  return { ok: false, script, executed: true, exitCode: 1, stdout: '', stderr: 'assertion failed' };
};

const originalFetch = globalThis.fetch;
globalThis.fetch = async (url, options = {}) => {
  if (String(url).includes('/api/settings/providers')) {
    assert.match(options.headers?.['X-Coding-Auth'] || '', /\S/, 'Preflight provider lookup must authenticate.');
    return { ok: true, json: async () => providerListFixture };
  }
  if (String(url).includes('/api/coding/policy/file-mutation')) {
    policyRequests.push(JSON.parse(options.body || '{}'));
    policyProofs.push(options.headers?.['X-Coding-Mutation-Proof']);
    return { ok: true, json: async () => ({ decision: policyDecision }) };
  }
  return { ok: true, json: async () => ({ decision: 'ALLOW' }) };
};

let mainLoaded = false;
let realNow;
try {
  require('../electron/main.cjs');
  mainLoaded = true;
  for (let index = 0; index < 200 && (!handlers.has('developer:proposal-create') || windows.length === 0); index += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.ok(handlers.has('developer:proposal-create'), 'The actual main-process IPC handlers did not register.');

  const invoke = async (name, sender, ...args) => {
    const handler = handlers.get(name);
    assert.ok(handler, `Missing IPC handler ${name}`);
    return handler({ sender, senderFrame: { url: sender.getURL() } }, ...args);
  };
  const invokeFromFrame = async (name, sender, frameUrl, ...args) => {
    const handler = handlers.get(name);
    assert.ok(handler, `Missing IPC handler ${name}`);
    return handler({ sender, senderFrame: { url: frameUrl } }, ...args);
  };
  const createProject = async (sender, withScript = true) => {
    const root = await createTemporaryRoot('developer-repair-project');
    projectRoots.add(root);
    await fs.mkdir(path.join(root, 'src'));
    await fs.writeFile(projectFile(root, projectFiles.source), valueSource(initialValueSeed));
    await fs.mkdir(path.join(root, 'tests'));
    await fs.writeFile(projectFile(root, projectFiles.test), sampleTestSource(sampleTestName));
    await fs.mkdir(path.join(root, 'scripts'));
    await fs.writeFile(projectFile(root, projectFiles.verification), verificationSource(0));
    await fs.writeFile(projectFile(root, projectFiles.buildConfig), buildConfigSource(true));
    if (withScript) {
      await fs.writeFile(path.join(root, 'package.json'), JSON.stringify({
        name: `ipc-test-project-${randomUUID()}`,
        scripts: { test: packageTestCommand(0) },
      }, null, 2));
    } else {
      await fs.writeFile(path.join(root, 'package.json'), JSON.stringify({ name: `ipc-test-project-${randomUUID()}`, scripts: {} }, null, 2));
    }
    const attached = await invoke('developer:project-attach', sender, { projectRoot: root });
    assert.equal(attached.status, 'PROJECT_ATTACHED');
    return root;
  };
  const patch = (file, before, after) => [
    `--- a/${file}`,
    `+++ b/${file}`,
    '@@ -1 +1 @@',
    `-${before}`,
    `+${after}`,
    '',
  ].join('\n');
  const patchValue = (beforeSeed, afterSeed = nextValueSeed()) => (
    patch(projectFiles.source, valueExpression(beforeSeed), valueExpression(afterSeed))
  );
  const createProposal = async (sender, raw, extra = {}) => {
    const conversation = await invoke('developer:conversation-start', sender, {
      request: 'Update the project according to this test proposal.',
      scope: '.',
      repairToken: extra.repairToken,
    });
    await invoke('developer:conversation-update', sender, {
      turnId: conversation.turnId,
      state: 'understanding',
      phase: 'test-proposal',
    });
    return invoke('developer:proposal-create', sender, {
      raw,
      scope: '.',
      ...extra,
      conversationTurnId: conversation.turnId,
    });
  };
  const failProposal = async (sender, raw, extra = {}) => {
    const proposal = await createProposal(sender, raw, extra);
    await invoke('developer:proposal-approve', sender, proposal.id);
    const result = await invoke('developer:proposal-apply', sender, proposal.id, {
      attemptNumber: makeForgedAttemptNumber(runtimeSettings.developer.maxVerificationAttempts),
      repairOf: makeForgedReference('renderer-forged-proposal'),
    });
    assert.equal(result.state, 'failed');
    assert.equal(result.verification.status, 'CODE_FAILURE');
    assert.equal(result.attemptNumber, 1, 'Renderer-supplied attempt counters must be ignored.');
    assert.equal(await fs.readFile(projectFile(projectRootBySender.get(sender.id), projectFiles.source), 'utf8'), valueSource(initialValueSeed));
    return { proposal, result };
  };
  const projectRootBySender = new Map();
  const senderFor = () => windows[0].webContents;
  const sender = senderFor(1);
  const ownerId = sender.id;
  assert.ok(handlers.has('developer:acceptance-preflight'));
  const unattachedPreflight = await invoke('developer:acceptance-preflight', sender);
  assert.ok(unattachedPreflight.blockers.some((item) => item.code === 'runtime_provider_missing'));
  assert.ok(unattachedPreflight.blockers.some((item) => item.code === 'project_missing'));
  assert.ok(unattachedPreflight.blockers.some((item) => item.code === 'sandbox_unverified'));
  assert.equal(unattachedPreflight.canRunProjectCommands, false);
  const projectRoot = await createProject(sender);
  if (process.platform === 'win32') {
    execFileSync('git', ['init', '--quiet'], {
      cwd: projectRoot,
      env: {
        ...process.env,
        GIT_CONFIG_GLOBAL: 'NUL',
        GIT_CONFIG_NOSYSTEM: '1',
      },
      stdio: 'ignore',
    });
  }
  projectRootBySender.set(ownerId, projectRoot);
  const originalGetSession = developerAgent.getSession;
  const originalRunGit = developerFiles.runGit;
  let sessionLookups = 0;
  let gitInspections = 0;
  developerAgent.getSession = (...args) => {
    sessionLookups += 1;
    return originalGetSession(...args);
  };
  developerFiles.runGit = (...args) => {
    gitInspections += 1;
    return originalRunGit(...args);
  };
  try {
    const untrustedSender = { id: makeUntrustedSenderId(sender.id), getURL: () => sender.getURL() };
    await assert.rejects(
      invoke('developer:git-inspect', untrustedSender),
      /This action is only available from the main AI Help Agent window/,
    );
    assert.equal(sessionLookups, 0);
    assert.equal(gitInspections, 0);

    await assert.rejects(
      invokeFromFrame('developer:git-inspect', sender, `http://${randomUUID()}.invalid/`),
      /Unauthorized Coding Agent IPC origin/,
    );
    assert.equal(sessionLookups, 0);
    assert.equal(gitInspections, 0);

    if (process.platform === 'win32') {
      const result = await invoke('developer:git-inspect', sender);
      assert.deepEqual(result.args, ['status', '--short']);
      assert.match(result.stdout, /src\//);
    } else {
      await assert.rejects(
        invoke('developer:git-inspect', sender),
        /Project Git inspection was not started/,
      );
    }
    assert.equal(sessionLookups, 1);
    assert.equal(gitInspections, 1);
  } finally {
    developerAgent.getSession = originalGetSession;
    developerFiles.runGit = originalRunGit;
  }
  const missingProviderPreflight = await invoke('developer:acceptance-preflight', sender);
  assert.equal(missingProviderPreflight.projectAttached, true);
  assert.ok(missingProviderPreflight.blockers.some((item) => item.code === 'runtime_provider_missing'));
  providerListFixture = {
    activeProvider: activeProviderId,
    providers: [{
      id: activeProviderId,
      enabled: true,
      hasApiKey: true,
      assistantCapable: true,
      developerToolCalling: true,
    }],
  };
  const providerReadyPreflight = await invoke('developer:acceptance-preflight', sender);
  assert.equal(providerReadyPreflight.providerConfigured, true);
  assert.ok(providerReadyPreflight.blockers.some((item) => item.code === 'sandbox_unverified'));
  assert.equal(providerReadyPreflight.canRunProjectCommands, false);

  const initial = await createProposal(sender, patch(projectFiles.source, valueSource(initialValueSeed).trimEnd(), valueSource(nextValueSeed()).trimEnd()), {
    attemptNumber: makeForgedAttemptNumber(runtimeSettings.developer.maxVerificationAttempts),
    repairOf: makeForgedReference('renderer-forged'),
  });
  assert.equal(initial.attemptNumber, 1);
  assert.equal(initial.maxAttempts, runtimeSettings.developer.maxVerificationAttempts);
  assert.equal(initial.attemptLabel, `attempt 1 of ${runtimeSettings.developer.maxVerificationAttempts}`);

  const checkpointEscape = path.resolve(os.tmpdir(), `renderer-checkpoint-${randomUUID()}.json`);
  await invoke('developer:task-checkpoint-save-disk', sender, {
    taskId: initial.id,
    checkpointPath: checkpointEscape,
  });
  const ownedCheckpoint = path.join(userData, 'developer-checkpoints', `${initial.id}.json`);
  assert.equal(JSON.parse(await fs.readFile(ownedCheckpoint, 'utf8')).task.taskId, initial.id);
  await assert.rejects(() => fs.access(checkpointEscape), { code: 'ENOENT' });
  await invoke('developer:task-checkpoint-restore-disk', sender, {
    taskId: initial.id,
    checkpointPath: checkpointEscape,
  });
  await assert.rejects(
    () => invoke('developer:dev-server-manage', sender, {
      taskId: initial.id,
      action: 'status',
      projectRoot: path.dirname(projectRoot),
    }),
    /Renderer-supplied dev server root does not match the selected project/i,
  );

  const denied = await createProposal(sender, patch(projectFiles.source, valueSource(initialValueSeed).trimEnd(), valueSource(nextValueSeed()).trimEnd()));
  assert.ok(Array.isArray(developerAgent.getTaskForTest(denied.id).authorizationContext?.authorizedFeatures));
  assert.ok(Array.isArray(developerAgent.getTaskForTest(denied.id).requestedFeatures));
  await invoke('developer:proposal-approve', sender, denied.id);
  policyDecision = 'DENY';
  const deniedResult = await invoke('developer:proposal-apply', sender, denied.id);
  policyDecision = 'ALLOW';
  assert.equal(deniedResult.state, 'failed');
  assert.equal(await fs.readFile(projectFile(projectRoot, projectFiles.source), 'utf8'), valueSource(initialValueSeed));
  assert.ok(policyRequests.some((request) => request.operation === 'modify'));
  assert.ok(policyProofs.length > 0 && policyProofs.every((proof) => /^[a-f0-9]{64}$/.test(proof)));

  const autoInitialTarget = nextValueSeed();
  const autoInitial = await createProposal(sender, patch(projectFiles.source, valueSource(initialValueSeed).trimEnd(), valueSource(autoInitialTarget).trimEnd()));
  const autoApproval = await invoke('developer:proposal-approve', sender, autoInitial.id, { autoRepair: true });
  assert.equal(autoApproval.autoRepairEnabled, true);
  assert.equal(
    autoApproval.maxAttempts,
    runtimeSettings.developer.maxAutoRepairAttempts + 1,
    'Auto mode permits one initial attempt plus the configured number of repairs.',
  );
  const autoInitialFailure = await invoke('developer:proposal-apply', sender, autoInitial.id);
  assert.equal(autoInitialFailure.state, 'failed');
  assert.equal(autoInitialFailure.repairAvailable, true);
  const firstAttemptActivity = sender.sentMessages
    .filter((message) => message.channel === 'developer:activity')
    .map((message) => message.args[0])
    .filter((activity) => activity.taskId === autoInitial.id);
  assert.ok(firstAttemptActivity.some((activity) => activity.action.tool === 'proposal_apply' && activity.status === 'COMPLETED'));
  assert.ok(firstAttemptActivity.some((activity) => activity.action.tool === 'verification' && activity.status === 'FAILED'));
  assert.ok(firstAttemptActivity.some((activity) => activity.action.tool === 'rollback' && activity.status === 'COMPLETED'));
  assert.ok(firstAttemptActivity.some((activity) => activity.action.tool === 'proposal_transaction' && activity.status === 'FAILED'));
  assert.ok(firstAttemptActivity.every((activity) => activity.proposalId && activity.repairAttempt === 1));
  assert.equal(
    await fs.readFile(projectFile(projectRoot, projectFiles.source), 'utf8'),
    valueSource(initialValueSeed),
    'The failed initial Auto-mode attempt must be rolled back before repair creation.',
  );
  const autoRepairContext = await invoke('developer:verification-repair-context', sender, autoInitial.id);
  const autoRepairTarget = nextValueSeed();
  const autoRepairProposal = await createProposal(
    sender,
    patch(projectFiles.source, valueSource(initialValueSeed).trimEnd(), valueSource(autoRepairTarget).trimEnd()),
    { repairToken: autoRepairContext.repairToken },
  );
  assert.equal(autoRepairProposal.state, 'approved', 'An in-scope repair must be approved by the existing main-process chain.');
  assert.equal(autoRepairProposal.autoRepairAuthorized, true);
  assert.ok(developerAgent.getTaskForTest(autoRepairProposal.id).approval);
  verificationOutcome = 'pass';
  const autoRepairResult = await invoke('developer:proposal-apply', sender, autoRepairProposal.id);
  verificationOutcome = 'failure';
  assert.equal(autoRepairResult.state, 'completed');
  assert.equal(autoRepairResult.verification.status, 'PASS');
  const repairActivity = sender.sentMessages
    .filter((message) => message.channel === 'developer:activity')
    .map((message) => message.args[0])
    .filter((activity) => activity.taskId === autoRepairProposal.id);
  assert.ok(repairActivity.some((activity) => activity.action.tool === 'verification' && activity.status === 'COMPLETED'));
  assert.ok(repairActivity.some((activity) => activity.action.tool === 'proposal_transaction' && activity.status === 'COMPLETED'));
  assert.ok(repairActivity.every((activity) => activity.repairAttempt === 2));
  assert.ok(policyRequests.some((request) => request.operation === 'modify' && request.paths.includes(projectFiles.source)));

  const autoExpansionTarget = nextValueSeed();
  const autoExpansionInitial = await createProposal(
    sender,
    patch(projectFiles.source, valueSource(autoRepairTarget).trimEnd(), valueSource(autoExpansionTarget).trimEnd()),
  );
  await invoke('developer:proposal-approve', sender, autoExpansionInitial.id, { autoRepair: true });
  const autoExpansionFailure = await invoke('developer:proposal-apply', sender, autoExpansionInitial.id);
  assert.equal(autoExpansionFailure.state, 'failed');
  const autoExpansionContext = await invoke('developer:verification-repair-context', sender, autoExpansionInitial.id);
  const autoExpandedProposal = await createProposal(
    sender,
    patch(projectFiles.test, sampleTestSource(sampleTestName).trimEnd(), sampleTestSource(expandedTestName).trimEnd()),
    { repairToken: autoExpansionContext.repairToken },
  );
  assert.equal(autoExpandedProposal.state, 'awaiting_approval');
  assert.equal(autoExpandedProposal.autoRepairAuthorized, false);
  assert.equal(autoExpandedProposal.autoRepairEnabled, false);
  assert.match(autoExpandedProposal.autoRepairBlockedReason, /outside the initial approval|test or verification configuration/i);
  await invoke('developer:verification-repair-cancel', sender, autoExpandedProposal.id);
  await fs.writeFile(projectFile(projectRoot, projectFiles.source), valueSource(initialValueSeed));

  const meetingFile = projectFile(projectRoot, projectFiles.meeting);
  const meetingDirectory = path.dirname(meetingFile);
  const meetingExportName = `fixture${randomUUID().replaceAll('-', '')}`;
  const meetingBefore = `export const ${meetingExportName} = true;`;
  const meetingAfter = `export const ${meetingExportName} = false;`;
  await fs.mkdir(meetingDirectory, { recursive: true });
  await fs.writeFile(meetingFile, `${meetingBefore}\n`);
  const crossFeature = await createProposal(
    sender,
    patch(projectFiles.meeting, meetingBefore, meetingAfter),
  );
  dialogResponses.push(1);
  await assert.rejects(
    () => invoke('developer:proposal-approve', sender, crossFeature.id),
    /Cross-feature authorization was not granted/,
  );
  assert.equal(developerAgent.getTaskForTest(crossFeature.id).state, 'awaiting_approval');
  dialogResponses.push(0);
  await invoke('developer:proposal-approve', sender, crossFeature.id);
  assert.ok(developerAgent.getTaskForTest(crossFeature.id).approval.authorizedFeatures.includes('meeting'));

  const createdRollbackPath = projectFile(projectRoot, projectFiles.rollbackCreated);
  const rollbackContent = `created-${randomUUID()}\n`;
  await multiRepoCoordinator.captureBaselineSnapshot(initial.id, projectRoot, [createdRollbackPath]);
  await fs.writeFile(createdRollbackPath, rollbackContent);
  await multiRepoCoordinator.recordRepoModification(initial.id, projectRoot, [createdRollbackPath]);
  dialogResponses.push(0, 1);
  await assert.rejects(
    () => invoke('developer:task-multi-repo-rollback', sender, { taskId: initial.id }),
    /deletion was not confirmed/i,
  );
  assert.equal(await fs.readFile(createdRollbackPath, 'utf8'), rollbackContent);
  assert.equal(dialogRequests.at(-1).title, 'Confirm rollback deletion');
  assert.equal(dialogRequests.at(-1).detail, createdRollbackPath);
  policyDecision = 'DENY';
  dialogResponses.push(0, 0);
  await assert.rejects(
    () => invoke('developer:task-multi-repo-rollback', sender, { taskId: initial.id }),
    /Policy Gate denied/i,
  );
  policyDecision = 'ALLOW';
  assert.equal(await fs.readFile(createdRollbackPath, 'utf8'), rollbackContent);
  dialogResponses.push(0, 0);
  const rollbackResult = await invoke('developer:task-multi-repo-rollback', sender, { taskId: initial.id });
  assert.equal(rollbackResult.ok, true);
  await assert.rejects(() => fs.access(createdRollbackPath), { code: 'ENOENT' });
  const rollbackPolicy = policyRequests.at(-1);
  assert.equal(rollbackPolicy.operation, 'delete');
  assert.deepEqual(rollbackPolicy.paths, [projectFiles.rollbackCreated]);

  const proposalDeletePath = projectFile(projectRoot, projectFiles.deleteTarget);
  const deleteContent = `delete-${randomUUID()}\n`;
  await fs.writeFile(proposalDeletePath, deleteContent);
  const deletionDiff = [
    `--- a/${projectFiles.deleteTarget}`,
    '+++ /dev/null',
    '@@ -1 +0,0 @@',
    `-${deleteContent.trimEnd()}`,
    '',
  ].join('\n');
  const cancelledDelete = await createProposal(sender, deletionDiff);
  await invoke('developer:proposal-approve', sender, cancelledDelete.id);
  const policyCountBeforeDeleteCancel = policyRequests.length;
  dialogResponses.push(1);
  const deleteCancelResult = await invoke('developer:proposal-apply', sender, cancelledDelete.id);
  assert.equal(deleteCancelResult.state, 'failed');
  assert.equal(await fs.readFile(proposalDeletePath, 'utf8'), deleteContent);
  assert.equal(policyRequests.slice(policyCountBeforeDeleteCancel).some((request) => request.operation === 'delete'), false);
  assert.equal(dialogRequests.at(-1).title, 'Confirm file deletion');

  const approvedDelete = await createProposal(sender, deletionDiff);
  await invoke('developer:proposal-approve', sender, approvedDelete.id);
  verificationOutcome = 'pass';
  const approvedDeleteResult = await invoke('developer:proposal-apply', sender, approvedDelete.id);
  verificationOutcome = 'failure';
  assert.equal(approvedDeleteResult.state, 'completed');
  await assert.rejects(() => fs.access(proposalDeletePath), { code: 'ENOENT' });
  const proposalDeletePolicy = policyRequests.at(-1);
  assert.equal(proposalDeletePolicy.operation, 'delete');
  assert.deepEqual(proposalDeletePolicy.paths, [projectFiles.deleteTarget]);
  assert.equal(proposalDeletePolicy.deleteConfirmed, true);

  const generatedUndoPath = projectFile(projectRoot, projectFiles.generatedUndo);
  const generatedContent = `generated-${randomUUID()}`;
  const createForUndoDiff = [
    '--- /dev/null',
    `+++ b/${projectFiles.generatedUndo}`,
    '@@ -0,0 +1 @@',
    `+${generatedContent}`,
    '',
  ].join('\n');
  const generatedProposal = await createProposal(sender, createForUndoDiff);
  await invoke('developer:proposal-approve', sender, generatedProposal.id);
  verificationOutcome = 'pass';
  const generatedResult = await invoke('developer:proposal-apply', sender, generatedProposal.id);
  verificationOutcome = 'failure';
  assert.equal(generatedResult.state, 'completed');
  assert.equal(await fs.readFile(generatedUndoPath, 'utf8'), `${generatedContent}\n`);
  dialogResponses.push(0, 1);
  await assert.rejects(
    () => invoke('developer:proposal-undo', sender, generatedProposal.id),
    /deletion was not confirmed/i,
  );
  assert.equal(await fs.readFile(generatedUndoPath, 'utf8'), `${generatedContent}\n`);
  dialogResponses.push(0, 0);
  await invoke('developer:proposal-undo', sender, generatedProposal.id);
  await assert.rejects(() => fs.access(generatedUndoPath), { code: 'ENOENT' });
  assert.equal(policyRequests.at(-1).operation, 'delete');
  assert.equal(policyRequests.at(-1).deleteConfirmed, true);

  // A competing proposal on the same project replaces the single active chain.
  const failure = await failProposal(sender, patchValue(initialValueSeed));
  assert.equal(typeof developerAgent.getTaskForTest(failure.proposal.id)?.root, 'string');
  const context = await invoke('developer:verification-repair-context', sender, failure.proposal.id);
  const competing = await createProposal(sender, patchValue(initialValueSeed));
  await assert.rejects(
    () => createProposal(sender, patchValue(initialValueSeed), { repairToken: context.repairToken }),
    /invalid|expired|active/i,
    'A repair token must not authorize a proposal after another chain replaces it.',
  );
  await invoke('developer:proposal-reject', sender, competing.id);

  // Expiry is exercised through the context IPC, with the chain expiry clock advanced.
  const expiryFailure = await failProposal(sender, patchValue(initialValueSeed));
  realNow = Date.now;
  const expiresAt = Date.parse(expiryFailure.proposal.chainExpiresAt);
  assert.ok(Number.isFinite(expiresAt), 'Repair proposal must expose its chain expiry for the boundary test.');
  Date.now = () => expiresAt + 1;
  await assert.rejects(
    () => invoke('developer:verification-repair-context', sender, expiryFailure.proposal.id),
    /verified rollback|remaining repair attempt/i,
  );
  Date.now = realNow;

  // Exhaustion reports the final failed check and restored file state, not success.
  let lastFailure = await failProposal(sender, patchValue(initialValueSeed));
  for (let attempt = 2; attempt <= runtimeSettings.developer.maxVerificationAttempts; attempt += 1) {
    const repairContext = await invoke('developer:verification-repair-context', sender, lastFailure.proposal.id);
    const repair = await createProposal(sender, patchValue(initialValueSeed), {
      repairToken: repairContext.repairToken,
      attemptNumber: -runtimeSettings.developer.maxVerificationAttempts,
      repairOf: makeForgedReference('renderer-forged-parent'),
    });
    assert.equal(repair.attemptNumber, attempt);
    assert.equal(repair.attemptLabel, `attempt ${attempt} of ${runtimeSettings.developer.maxVerificationAttempts}`);
    await assert.rejects(
      () => createProposal(sender, patchValue(initialValueSeed), {
        repairToken: repairContext.repairToken,
      }),
      /invalid|expired/i,
      'A used repair token must not authorize another proposal.',
    );
    await invoke('developer:proposal-approve', sender, repair.id);
    lastFailure = {
      proposal: repair,
      result: await invoke('developer:proposal-apply', sender, repair.id, {
        attemptNumber: repair.attemptNumber - 1,
        repairOf: makeForgedReference('untrusted-renderer-value'),
      }),
    };
    assert.equal(lastFailure.result.attemptNumber, attempt);
    assert.equal(lastFailure.result.verification.status, 'CODE_FAILURE');
  }
  assert.equal(lastFailure.result.chainStatus, 'exhausted');
  assert.equal(lastFailure.result.repairAvailable, false);
  assert.equal(lastFailure.result.attemptLabel, `attempt ${runtimeSettings.developer.maxVerificationAttempts} of ${runtimeSettings.developer.maxVerificationAttempts}`);
  assert.equal(lastFailure.result.verification.status, 'CODE_FAILURE');
  assert.match(lastFailure.result.verification.attempts[0].stderr, /assertion failed/);
  assert.match(lastFailure.result.fileState, /current project files|pre-attempt snapshot/i);
  assert.doesNotMatch(lastFailure.result.state, /success|completed/i);
  await assert.rejects(
    () => invoke('developer:verification-repair-context', sender, lastFailure.proposal.id),
    /verified rollback and remaining repair attempt/i,
  );
  assert.equal(await fs.readFile(projectFile(projectRoot, projectFiles.source), 'utf8'), valueSource(initialValueSeed));

  // Repair edits to tests/build configuration are flagged; pinned verification scripts remain authoritative.
  const reviewFailure = await failProposal(sender, patchValue(initialValueSeed));
  const reviewContext = await invoke('developer:verification-repair-context', sender, reviewFailure.proposal.id);
  const packageBefore = await fs.readFile(path.join(projectRoot, 'package.json'), 'utf8');
  const oldScriptLine = packageBefore.split('\n').find((line) => line.includes('"test":'));
  const scriptLineNumber = packageBefore.split('\n').indexOf(oldScriptLine) + 1;
  const newScriptLine = oldScriptLine.replace(
    processExitCall(0),
    processExitCall(1),
  );
  const packagePatch = [
    '--- a/package.json',
    '+++ b/package.json',
    `@@ -${scriptLineNumber},1 +${scriptLineNumber},1 @@`,
    `-${oldScriptLine}`,
    `+${newScriptLine}`,
    '',
  ].join('\n');
  const multiPatch = [
    patch(projectFiles.test, sampleTestSource(sampleTestName).trimEnd(), sampleTestSource(expandedTestName).trimEnd()),
    patch(projectFiles.verification, verificationSource(0).trimEnd(), verificationSource(1).trimEnd()),
    patch(projectFiles.buildConfig, buildConfigSource(true).trimEnd(), buildConfigSource(false).trimEnd()),
    packagePatch,
  ].join('');
  const tamperedRepair = await createProposal(sender, multiPatch, { repairToken: reviewContext.repairToken });
  assert.ok(tamperedRepair.reviewFlags.includes('test-file'));
  assert.ok(tamperedRepair.reviewFlags.includes('verification-or-build-configuration'));
  assert.ok(tamperedRepair.reviewFlags.includes('package-script-or-dependency-manifest'));
  assert.deepEqual(tamperedRepair.verificationScripts, ['test']);
  await invoke('developer:proposal-approve', sender, tamperedRepair.id);
  const verificationCallsBeforeTamperApply = verificationCalls;
  const tamperResult = await invoke('developer:proposal-apply', sender, tamperedRepair.id);
  assert.equal(tamperResult.verification.status, 'UNVERIFIED');
  assert.equal(verificationCalls, verificationCallsBeforeTamperApply, 'The pinned allow-listed command must not run after its config is modified.');
  assert.equal(await fs.readFile(path.join(projectRoot, 'package.json'), 'utf8'), packageBefore);

  // No available verification script can never be surfaced as a successful apply.
  const noScriptSender = senderFor(2);
  const noScriptRoot = await createProject(noScriptSender, false);
  projectRootBySender.set(noScriptSender.id, noScriptRoot);
  await assert.rejects(
    () => invoke('developer:task-checkpoint-restore-disk', noScriptSender, { taskId: initial.id }),
    /different Coding Agent (session|project)/i,
  );
  const noScriptProposal = await createProposal(
    noScriptSender,
    patchValue(initialValueSeed),
  );
  await invoke('developer:proposal-approve', noScriptSender, noScriptProposal.id);
  const noScriptResult = await invoke('developer:proposal-apply', noScriptSender, noScriptProposal.id);
  assert.equal(noScriptResult.state, 'failed');
  assert.equal(noScriptResult.verification.status, 'UNVERIFIED');
  assert.notEqual(noScriptResult.chainStatus, 'completed');
  assert.equal(await fs.readFile(projectFile(noScriptRoot, projectFiles.source), 'utf8'), valueSource(initialValueSeed));

  const alternateProjectRoot = await createProject(sender);
  await assert.rejects(
    () => invoke('developer:task-checkpoint-restore-disk', sender, { taskId: initial.id }),
    /different Coding Agent project/i,
  );
  await invoke('developer:project-attach', sender, { projectRoot });
  projectRootBySender.set(sender.id, projectRoot);
  assert.equal(alternateProjectRoot !== projectRoot, true);

  // MCP canonical git status adapter tests
  const { mcpToolAdapter } = require('../electron/coding-pipeline/mcpAdapter.cjs');
  const mcpTool = mcpToolAdapter.getTool('mcp_git_status');
  assert.ok(mcpTool, 'mcp_git_status tool must be registered');
  assert.equal(mcpTool.category, 'git');

  // 1. Missing read permission must reject call
  const noPerm = await mcpToolAdapter.callTool('mcp_git_status', { repoPath: projectRoot }, {
    permissions: ['execute:allowlisted'],
    projectRoot,
    ownerWebContentsId: sender.id,
  });
  assert.equal(noPerm.ok, false);
  assert.match(noPerm.error, /missing permissions \[read\]/);

  // 2. Unauthorized repoPath must be rejected
  const unauthorizedRepoPath = path.resolve(os.tmpdir(), `unauthorized-repo-${randomUUID()}`);
  const fakeRepo = await mcpToolAdapter.callTool('mcp_git_status', { repoPath: unauthorizedRepoPath }, {
    projectRoot,
    ownerWebContentsId: sender.id,
  });
  assert.equal(fakeRepo.ok, false);
  assert.match(fakeRepo.error, /Unauthorized repository path/);

  // 3. Parent traversal attempt in repoPath must be rejected
  const parentTraversal = await mcpToolAdapter.callTool('mcp_git_status', { repoPath: path.join(projectRoot, '..') }, {
    projectRoot,
    ownerWebContentsId: sender.id,
  });
  assert.equal(parentTraversal.ok, false);
  assert.match(parentTraversal.error, /Unauthorized repository path/);

  // 4. Windows equivalent casing and slash format must be accepted
  if (process.platform === 'win32') {
    const origRunGit = developerFiles.runGit;
    let gitInvokedWith = null;
    developerFiles.runGit = async (args) => {
      gitInvokedWith = args;
      return { args, stdout: ` M ${projectFiles.source}\n`, stderr: '' };
    };
    try {
      const altCasing = projectRoot.toLowerCase().replace(/\\/g, '/');
      const caseInsensitiveRes = await mcpToolAdapter.callTool('mcp_git_status', { repoPath: altCasing }, {
        projectRoot,
        ownerWebContentsId: sender.id,
      });
      assert.equal(caseInsensitiveRes.ok, true);
      assert.equal(caseInsensitiveRes.result.changedFilesCount, 1);
      assert.deepEqual(gitInvokedWith, ['status', '--short']);
    } finally {
      developerFiles.runGit = origRunGit;
    }
  }

  // 5. Missing session must fail closed
  const missingSession = await mcpToolAdapter.callTool('mcp_git_status', { repoPath: projectRoot }, {});
  assert.equal(missingSession.ok, false);
  assert.match(missingSession.error, /No attached project root/);

  // 6. Audit log entry recorded
  const auditEntries = mcpToolAdapter.getAuditLog(10);
  const gitAudit = auditEntries.find((e) => e.toolName === 'mcp_git_status');
  assert.ok(gitAudit, 'mcp_git_status must be present in audit log');
  assert.equal(gitAudit.category, 'git');

  console.log('Main-process repair IPC integration tests passed.');
} finally {
  if (realNow) Date.now = realNow;
  Module._load = originalLoad;
  developerFiles.runVerification = originalRunVerification;
  globalThis.fetch = originalFetch;
  for (const window of windows) window.destroy();
  if (mainLoaded) {
    const closeHandler = electronMock.app.listeners('before-quit')[0];
    closeHandler?.({ preventDefault() {} });
  }
  await developerAgent.flushDurability();
  for (const root of projectRoots) await fs.rm(root, { recursive: true, force: true });
  await fs.rm(userData, { recursive: true, force: true });
}
