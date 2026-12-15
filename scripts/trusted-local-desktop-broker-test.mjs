import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import brokerModule from '../electron/coding-pipeline/trustedLocalDesktopBroker.cjs';

const { TrustedLocalDesktopBroker } = brokerModule;
const { verifyIntegrationReachability } = await import('../electron/coding-pipeline/modularArchitectureEngine.cjs');

async function reservePort() {
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address();
  await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  return port;
}

function hash(value) {
  return createHash('sha256').update(value).digest('hex');
}

function createBarrier() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return {
    wait: () => promise,
    release: resolve,
    abort: reject,
  };
}

function makeProposal(scope = '.') {
  const taskId = randomUUID();
  const firstPath = `${randomBytes(5).toString('hex')}/${randomBytes(5).toString('hex')}.mjs`;
  const secondPath = `${randomBytes(5).toString('hex')}.mjs`;
  const files = [
    { path: firstPath, operation: 'create', sourcePath: null, content: `export const value = '${randomUUID()}';\n` },
    { path: secondPath, operation: 'create', sourcePath: null, content: `export { value } from './${firstPath.replace(/\\/g, '/')}';\n` },
  ].map((file) => ({ ...file, hash: hash(file.content) }));
  return {
    taskId,
    proposalId: randomUUID(),
    manifestHash: randomBytes(32).toString('hex'),
    scope,
    files,
    before: files.map((file) => ({
      path: file.path,
      exists: false,
      type: 'missing',
      hash: hash('MISSING'),
    })),
  };
}

async function post(endpoint, origin, route, body) {
  return fetch(new URL(route, endpoint), {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

async function assertNoFiles(root) {
  assert.deepEqual(await fs.readdir(root), []);
}

const fixtureRoot = await fs.mkdtemp(path.join(os.tmpdir(), `trusted-broker-${randomBytes(5).toString('hex')}-`));
const workspaceA = path.join(fixtureRoot, randomBytes(5).toString('hex'));
const workspaceB = path.join(fixtureRoot, randomBytes(5).toString('hex'));
await Promise.all([fs.mkdir(workspaceA), fs.mkdir(workspaceB)]);
const origin = `http://127.0.0.1:${await reservePort()}`;
let approvalMode = 'approve';
let currentProposal = null;
let capturedApproval = null;
let mutationRoot = null;
let driftPath = null;
let notifyWorkflowStarted = () => {};
let workflowStarted = Promise.resolve();
const broker = new TrustedLocalDesktopBroker({
  allowedOrigins: [origin],
  sessionTtlMs: 1200,
  onLeaseCreated: async () => {},
  onLeaseReleased: async () => {},
  getTask: (taskId) => currentProposal?.taskId === taskId ? currentProposal : null,
  validateSnapshots: async (taskId) => {
    if (currentProposal?.taskId !== taskId) throw new Error('No task is available for snapshot validation.');
    for (const snapshot of currentProposal.before) {
      if (!snapshot.exists) {
        try {
          await fs.stat(path.join(mutationRoot, snapshot.path));
          const error = new Error('Fixture disk state changed after approval.');
          error.code = 'STALE_PROPOSAL_DRIFT';
          throw error;
        } catch (error) {
          if (error?.code !== 'ENOENT' && error?.code !== 'ENOTDIR') throw error;
        }
      }
    }
  },
  requestApproval: async (approval) => {
    capturedApproval = approval;
    assert.equal(approval.proposalDigest.length, 64);
    await assertNoFiles(mutationRoot);
    return !['reject', 'malformed', 'invalid-path'].includes(approvalMode);
  },
  executeWorkflow: async (input) => {
    if (approvalMode === 'cancel') {
      notifyWorkflowStarted();
      await new Promise((resolve) => {
        const timer = setInterval(() => {
          if (input.isCancelled()) {
            clearInterval(timer);
            resolve();
          }
        }, 5);
      });
      return { outcome: 'CANCELLED', filesModified: [] };
    }
    currentProposal = makeProposal(input.scope);
    const proposal = currentProposal;
    if (approvalMode === 'malformed') {
      proposal.manifestHash = '';
    }
    if (approvalMode === 'invalid-path') {
      proposal.files[0].path = `../${proposal.files[0].path}`;
    }
    const approved = await input.requestApproval({
      taskId: proposal.taskId,
      proposal,
      proposalContract: { isGreenfield: true },
      diff: proposal.files.map((file) => `+++ ${file.path}\n+${file.content}`).join('\n'),
    });
    if (!approved) return { outcome: 'APPROVAL_REJECTED', filesModified: [] };
    const preApprovalManifestHash = proposal.manifestHash;
    proposal.manifestHash = randomBytes(32).toString('hex');
    proposal.approval = {
      proposalId: proposal.proposalId,
      manifestHash: proposal.manifestHash,
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      consumedAt: new Date().toISOString(),
    };
    proposal.state = 'applying';
    assert.notEqual(proposal.manifestHash, preApprovalManifestHash);
    if (approvalMode === 'tamper') {
      currentProposal.files[0].content += 'tampered\n';
    }
    if (approvalMode === 'drift') {
      driftPath = path.join(input.root, proposal.files[0].path);
      await fs.mkdir(path.dirname(driftPath), { recursive: true });
      await fs.writeFile(driftPath, 'external change\n', { flag: 'wx' });
    }
    const authorizationRoot = approvalMode === 'cross-project' ? workspaceB : input.root;
    await input.authorizeMutation({
      taskId: proposal.taskId,
      operation: 'create',
      paths: proposal.files.map((file) => file.path),
      proposalApproved: true,
      requestBinding: { root: authorizationRoot, scope: input.scope },
    });
    for (const file of proposal.files) {
      const target = path.resolve(input.root, file.path);
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(target, file.content, { flag: 'wx' });
    }
    return { outcome: 'SUCCESS', filesModified: proposal.files.map((file) => file.path) };
  },
});

try {
  const endpoint = await broker.start();
  const health = await fetch(new URL('/v1/health', endpoint), {
    headers: { Origin: origin },
  });
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { ready: true });
  const registrationA = await broker.registerProject({ root: workspaceA, registrationOwnerId: 11001 });
  assert.deepEqual(
    await broker.registerProject({ root: workspaceA, registrationOwnerId: 11001 }),
    registrationA,
    'Synchronizing an unchanged project must preserve its opaque authorization identity.',
  );
  const registrationB = await broker.registerProject({ root: workspaceB, registrationOwnerId: 11002 });

  const forgedProject = await post(endpoint, origin, '/v1/sessions', {
    projectId: randomUUID(),
  });
  assert.equal(forgedProject.status, 403);
  const rawPathRegistration = await post(endpoint, origin, '/v1/sessions', {
    projectId: registrationA.projectId,
    root: workspaceA,
  });
  assert.equal(rawPathRegistration.status, 400);

  const leaseResponse = await post(endpoint, origin, '/v1/sessions', { projectId: registrationA.projectId });
  assert.equal(leaseResponse.status, 201);
  const lease = await leaseResponse.json();
  assert.equal('approvalGrant' in lease, false);
  assert.equal('approvalNonce' in lease, false);
  assert.equal('masterToken' in lease, false);

  const forgedApproval = await post(endpoint, origin, '/v1/workflows', {
    ...lease,
    userRequest: 'Create a generic multi-module project.',
    scope: '.',
    approved: true,
  });
  assert.equal(forgedApproval.status, 400);
  assert.equal(capturedApproval, null);

  mutationRoot = workspaceA;
  approvalMode = 'approve';
  const successResponse = await post(endpoint, origin, '/v1/workflows', {
    brokerSessionId: lease.brokerSessionId,
    sessionLeaseToken: lease.sessionLeaseToken,
    userRequest: 'Create a generic multi-module project.',
    scope: '.',
  });
  assert.equal(successResponse.status, 200);
  const success = await successResponse.json();
  assert.equal(success.outcome, 'SUCCESS');
  assert.equal(success.filesModified.length, 2);
  assert.equal(capturedApproval.fileOperations.length, 2);
  for (const file of success.filesModified) {
    assert.ok((await fs.readFile(path.join(workspaceA, file), 'utf8')).length > 0);
  }
  const reachability = await verifyIntegrationReachability(workspaceA, {
    modulesToCreate: success.filesModified.map((file) => ({ path: file })),
    integrationPoints: [{
      targetFile: success.filesModified[1],
      integrationSnippet: success.filesModified[0],
    }],
  });
  assert.equal(reachability.isValid, true, JSON.stringify(reachability));
  assert.deepEqual(await fs.readdir(workspaceB), []);
  await broker.releaseSession({ ...lease, origin });

  await fs.rm(workspaceA, { recursive: true, force: true });
  await fs.mkdir(workspaceA);
  broker.browserApproval = true;
  approvalMode = 'approve';
  mutationRoot = workspaceA;
  const browserApprovalLease = await (await post(endpoint, origin, '/v1/sessions', {
    projectId: registrationA.projectId,
  })).json();
  const browserWorkflowResponse = await post(endpoint, origin, '/v1/workflows', {
    brokerSessionId: browserApprovalLease.brokerSessionId,
    sessionLeaseToken: browserApprovalLease.sessionLeaseToken,
    userRequest: 'Create a generic multi-module project.',
    scope: '.',
  });
  assert.equal(browserWorkflowResponse.status, 200);
  const stagedWorkflow = await browserWorkflowResponse.json();
  assert.equal(stagedWorkflow.outcome, 'AWAITING_APPROVAL');
  const pendingApproval = stagedWorkflow.approval;
  assert.ok(pendingApproval, 'Standalone broker should return its staged browser proposal in the workflow response.');
  assert.equal(pendingApproval.fileOperations.length, 2);
  assert.equal(pendingApproval.proposalDigest.length, 64);
  assert.ok(pendingApproval.approvalNonce.length > 20);
  assert.match(pendingApproval.diff, /trusted|[+]/i);
  await assertNoFiles(workspaceA);
  const unboundApproval = await post(endpoint, origin, '/v1/workflows/approval/decision', {
    brokerSessionId: browserApprovalLease.brokerSessionId,
    sessionLeaseToken: browserApprovalLease.sessionLeaseToken,
    proposalId: pendingApproval.proposalId,
    proposalDigest: pendingApproval.proposalDigest,
    approved: true,
    deleteConfirmed: false,
  });
  assert.equal(unboundApproval.status, 403, 'A bare approval flag without the issued nonce must fail closed.');
  await assertNoFiles(workspaceA);
  const browserDecision = await post(endpoint, origin, '/v1/workflows/approval/decision', {
    brokerSessionId: browserApprovalLease.brokerSessionId,
    sessionLeaseToken: browserApprovalLease.sessionLeaseToken,
    proposalId: pendingApproval.proposalId,
    proposalDigest: pendingApproval.proposalDigest,
    approvalNonce: pendingApproval.approvalNonce,
    approved: true,
    deleteConfirmed: false,
  });
  assert.equal(browserDecision.status, 200);
  const browserDecisionResult = await browserDecision.json();
  assert.equal(browserDecisionResult.decisionAccepted, true);
  const browserWorkflow = browserDecisionResult.result;
  assert.equal(browserWorkflow.outcome, 'SUCCESS');
  for (const file of browserWorkflow.filesModified) {
    assert.ok((await fs.readFile(path.join(workspaceA, file), 'utf8')).trim().length > 0);
  }
  const browserReachability = await verifyIntegrationReachability(workspaceA, {
    modulesToCreate: browserWorkflow.filesModified.map((filePath) => ({ path: filePath })),
    integrationPoints: [{ targetFile: browserWorkflow.filesModified[1], integrationSnippet: browserWorkflow.filesModified[0] }],
  });
  assert.equal(browserReachability.isValid, true, JSON.stringify(browserReachability));
  await broker.releaseSession({ ...browserApprovalLease, origin });
  broker.browserApproval = false;

  const runBlockedScenario = async (mode, expectedCode, expectedStatus = 403) => {
    await fs.rm(workspaceA, { recursive: true, force: true });
    await fs.mkdir(workspaceA);
    approvalMode = mode;
    mutationRoot = workspaceA;
    const nextLeaseResponse = await post(endpoint, origin, '/v1/sessions', { projectId: registrationA.projectId });
    const nextLease = await nextLeaseResponse.json();
    const resultResponse = await post(endpoint, origin, '/v1/workflows', {
      brokerSessionId: nextLease.brokerSessionId,
      sessionLeaseToken: nextLease.sessionLeaseToken,
      userRequest: 'Create a generic multi-module project.',
      scope: '.',
    });
    if (expectedCode) {
      assert.equal(resultResponse.status, expectedStatus);
      assert.equal((await resultResponse.json()).error.code, expectedCode);
    } else {
      assert.equal(resultResponse.status, 200);
      assert.equal((await resultResponse.json()).outcome, 'APPROVAL_REJECTED');
    }
    if (mode === 'drift') {
      assert.equal(await fs.readFile(driftPath, 'utf8'), 'external change\n');
      await fs.rm(driftPath, { force: true });
      let parent = path.dirname(driftPath);
      while (parent !== workspaceA) {
        await fs.rmdir(parent).catch(() => {});
        parent = path.dirname(parent);
      }
      driftPath = null;
    } else {
      await assertNoFiles(workspaceA);
    }
    await broker.releaseSession({ ...nextLease, origin }).catch(() => {});
  };

  await runBlockedScenario('reject', null);
  await runBlockedScenario('tamper', 'BROKER_APPROVAL_DIGEST_MISMATCH');
  await runBlockedScenario('cross-project', 'BROKER_APPROVAL_REQUIRED');
  await runBlockedScenario('drift', 'STALE_PROPOSAL_DRIFT', 409);
  await runBlockedScenario('malformed', 'BROKER_PROPOSAL_INVALID', 422);
  await runBlockedScenario('invalid-path', 'BROKER_PROPOSAL_INVALID', 422);

  approvalMode = 'cancel';
  workflowStarted = new Promise((resolve) => { notifyWorkflowStarted = resolve; });
  const cancellationLease = await (await post(endpoint, origin, '/v1/sessions', {
    projectId: registrationA.projectId,
  })).json();
  const activeWorkflowResponse = post(endpoint, origin, '/v1/workflows', {
    brokerSessionId: cancellationLease.brokerSessionId,
    sessionLeaseToken: cancellationLease.sessionLeaseToken,
    userRequest: 'Create a generic multi-module project.',
    scope: '.',
  });
  await workflowStarted;
  const cancellationResponse = await post(endpoint, origin, '/v1/workflows/cancel', {
    brokerSessionId: cancellationLease.brokerSessionId,
    sessionLeaseToken: cancellationLease.sessionLeaseToken,
  });
  assert.equal(cancellationResponse.status, 200);
  assert.equal((await cancellationResponse.json()).cancellationAccepted, true);
  assert.equal((await (await activeWorkflowResponse).json()).outcome, 'CANCELLED');
  await assertNoFiles(workspaceA);
  await broker.releaseSession({ ...cancellationLease, origin });

  const traversalLeaseResponse = await post(endpoint, origin, '/v1/sessions', { projectId: registrationA.projectId });
  const traversalLease = await traversalLeaseResponse.json();
  const traversalResponse = await post(endpoint, origin, '/v1/workflows', {
    brokerSessionId: traversalLease.brokerSessionId,
    sessionLeaseToken: traversalLease.sessionLeaseToken,
    userRequest: 'Create a generic multi-module project.',
    scope: '../',
  });
  assert.equal(traversalResponse.status, 400);
  await assertNoFiles(workspaceA);
  await broker.releaseSession({ ...traversalLease, origin });

  const shortLivedResponse = await post(endpoint, origin, '/v1/sessions', { projectId: registrationB.projectId });
  const shortLivedLease = await shortLivedResponse.json();
  await new Promise((resolve) => setTimeout(resolve, 1300));
  const expiredResponse = await post(endpoint, origin, '/v1/workflows', {
    brokerSessionId: shortLivedLease.brokerSessionId,
    sessionLeaseToken: shortLivedLease.sessionLeaseToken,
    userRequest: 'Create a generic multi-module project.',
    scope: '.',
  });
  assert.equal(expiredResponse.status, 403);
  await assertNoFiles(workspaceB);

  const renewableLease = await (await post(endpoint, origin, '/v1/sessions', {
    projectId: registrationB.projectId,
  })).json();
  const renewableBinding = {
    brokerSessionId: renewableLease.brokerSessionId,
    sessionLeaseToken: renewableLease.sessionLeaseToken,
  };
  await new Promise((resolve) => setTimeout(resolve, 700));
  const firstHeartbeat = await post(endpoint, origin, '/v1/sessions/heartbeat', renewableBinding);
  assert.equal(firstHeartbeat.status, 200);
  const firstHeartbeatExpiry = (await firstHeartbeat.json()).expiresAt;
  await new Promise((resolve) => setTimeout(resolve, 700));
  const secondHeartbeat = await post(endpoint, origin, '/v1/sessions/heartbeat', renewableBinding);
  assert.equal(secondHeartbeat.status, 200, 'Heartbeat should extend the real broker lease beyond its original TTL.');
  assert.ok(Date.parse((await secondHeartbeat.json()).expiresAt) > Date.parse(firstHeartbeatExpiry));
  await broker.releaseSession({ ...renewableBinding, origin });

  const malformedTokenResponse = await post(endpoint, origin, '/v1/workflows', {
    brokerSessionId: lease.brokerSessionId,
    sessionLeaseToken: 'x',
    userRequest: 'Create a generic multi-module project.',
    scope: '.',
  });
  assert.equal(malformedTokenResponse.status, 403);
  assert.equal((await malformedTokenResponse.json()).error.code, 'BROKER_SESSION_UNAUTHORIZED');

  // --- DETERMINISTIC CONCURRENCY & REGISTRATION RACE SUITE ---
  // 1. A starts, B starts, B completes, A resumes: B remains registered
  {
    const owner = 30001;
    const barrierA = createBarrier();
    const regPromiseA = broker.registerProject({
      root: workspaceA,
      registrationOwnerId: owner,
      barrier: barrierA.wait,
    });

    const regResultB = await broker.registerProject({
      root: workspaceB,
      registrationOwnerId: owner,
    });
    assert.equal(typeof regResultB.projectId, 'string');
    assert.equal(broker.projectsByOwner.get(owner)?.projectId, regResultB.projectId);

    barrierA.release();
    const regResultA = await regPromiseA;

    assert.equal(regResultA?.stale, true, 'A must be detected as stale after B completes');
    assert.equal(broker.projectsByOwner.get(owner)?.projectId, regResultB.projectId, 'B must remain registered');
    assert.equal(broker.projects.has(regResultB.projectId), true, 'B must remain in projects map');
    if (regResultA.projectId) {
      assert.equal(broker.projects.has(regResultA.projectId), false, 'Stale A must not be in projects map');
    }
    await broker.unregisterProject(owner);
  }

  // 2. A starts, B starts, A resumes first: A must not overwrite B once B has become newer generation
  {
    const owner = 30002;
    const barrierA = createBarrier();
    const barrierB = createBarrier();

    const regPromiseA = broker.registerProject({
      root: workspaceA,
      registrationOwnerId: owner,
      barrier: barrierA.wait,
    });

    const regPromiseB = broker.registerProject({
      root: workspaceB,
      registrationOwnerId: owner,
      barrier: barrierB.wait,
    });

    // A resumes before B completes
    barrierA.release();
    const regResultA = await regPromiseA;

    assert.equal(regResultA?.stale, true, 'A must detect newer generation and return stale');
    assert.equal(broker.projectsByOwner.has(owner), false, 'A must not have committed to projectsByOwner');

    // B resumes and completes
    barrierB.release();
    const regResultB = await regPromiseB;
    assert.equal(regResultB?.stale, undefined);
    assert.equal(typeof regResultB.projectId, 'string');
    assert.equal(broker.projectsByOwner.get(owner)?.projectId, regResultB.projectId);
    assert.equal(broker.projects.has(regResultB.projectId), true);

    await broker.unregisterProject(owner);
  }

  // 3. Stale cleanup/unregister runs after B succeeds: B remains registered
  {
    const owner = 30003;
    const regResultA = await broker.registerProject({
      root: workspaceA,
      registrationOwnerId: owner,
    });
    const projectAId = regResultA.projectId;

    const regResultB = await broker.registerProject({
      root: workspaceB,
      registrationOwnerId: owner,
    });
    assert.notEqual(regResultB.projectId, projectAId);

    // Stale unregister targeted at project A
    const unregisterA = await broker.unregisterProject(owner, { projectId: projectAId });
    assert.equal(unregisterA, false, 'Unregistering project A when B is active must return false');
    assert.equal(broker.projectsByOwner.get(owner)?.projectId, regResultB.projectId, 'B must remain in projectsByOwner');
    assert.equal(broker.projects.has(regResultB.projectId), true, 'B must remain in projects map');

    // Stale unregister targeted at old generation
    const unregisterOldGen = await broker.unregisterProject(owner, { generation: 1 });
    assert.equal(unregisterOldGen, false, 'Unregistering old generation must return false');
    assert.equal(broker.projectsByOwner.get(owner)?.projectId, regResultB.projectId);

    await broker.unregisterProject(owner);
  }

  // 4. A and B belong to different owners: both registrations remain independent
  {
    const owner1 = 30004;
    const owner2 = 30005;
    const barrier1 = createBarrier();

    const regPromise1 = broker.registerProject({
      root: workspaceA,
      registrationOwnerId: owner1,
      barrier: barrier1.wait,
    });

    const regResult2 = await broker.registerProject({
      root: workspaceB,
      registrationOwnerId: owner2,
    });

    barrier1.release();
    const regResult1 = await regPromise1;

    assert.equal(regResult1?.stale, undefined);
    assert.equal(regResult2?.stale, undefined);
    assert.equal(broker.projectsByOwner.get(owner1)?.projectId, regResult1.projectId);
    assert.equal(broker.projectsByOwner.get(owner2)?.projectId, regResult2.projectId);
    assert.equal(broker.projects.has(regResult1.projectId), true);
    assert.equal(broker.projects.has(regResult2.projectId), true);

    await broker.unregisterProject(owner1);
    assert.equal(broker.projectsByOwner.has(owner1), false);
    assert.equal(broker.projectsByOwner.get(owner2)?.projectId, regResult2.projectId, 'Owner 2 untouched by owner 1 unregister');
    assert.equal(broker.projects.has(regResult2.projectId), true);

    await broker.unregisterProject(owner2);
    assert.equal(broker.projectsByOwner.has(owner2), false);
    assert.equal(broker.projects.has(regResult2.projectId), false);
  }

  // 5. Registration fails during filesystem validation: existing valid registration is preserved
  {
    const owner = 30006;
    const regResultA = await broker.registerProject({
      root: workspaceA,
      registrationOwnerId: owner,
    });
    assert.equal(broker.projectsByOwner.get(owner)?.projectId, regResultA.projectId);

    const nonExistentPath = path.join(fixtureRoot, `missing-${randomBytes(6).toString('hex')}`);
    await assert.rejects(
      async () => {
        await broker.registerProject({
          root: nonExistentPath,
          registrationOwnerId: owner,
        });
      },
      (err) => err?.code === 'ENOENT' || err?.code === 'BROKER_PROJECT_UNAUTHORIZED',
    );

    // Existing project A must remain intact and valid
    assert.equal(broker.projectsByOwner.get(owner)?.projectId, regResultA.projectId);
    assert.equal(broker.projects.get(regResultA.projectId)?.projectId, regResultA.projectId);

    await broker.unregisterProject(owner);
  }

  // 6. Concurrent registry publication never publishes stale A after B becomes authoritative
  {
    const owner = 30007;
    const barrierA = createBarrier();

    const regPromiseA = broker.registerProject({
      root: workspaceA,
      registrationOwnerId: owner,
      barrier: barrierA.wait,
    });

    const regResultB = await broker.registerProject({
      root: workspaceB,
      registrationOwnerId: owner,
    });

    let published = broker.registeredProjects();
    assert.equal(published.some((p) => p.projectId === regResultB.projectId), true);

    barrierA.release();
    const regResultA = await regPromiseA;
    assert.equal(regResultA?.stale, true);

    published = broker.registeredProjects();
    assert.equal(published.some((p) => p.projectId === regResultB.projectId), true);
    if (regResultA.projectId) {
      assert.equal(published.some((p) => p.projectId === regResultA.projectId), false);
    }
    const matchingEntries = published.filter((p) => p.projectId === regResultB.projectId);
    assert.equal(matchingEntries.length, 1, 'Exactly one entry must exist for project B');

    await broker.unregisterProject(owner);
    assert.equal(broker.registeredProjects().some((p) => p.projectId === regResultB.projectId), false);
  }

  // 7. Post-await deferred-promise shutdown race tests for Main and Host
  {
    const Module = (await import('node:module')).default;
    const originalLoad = Module._load;
    Module._load = function (request, parent, isMain) {
      if (request === 'electron') {
        return {
          app: {
            whenReady: () => new Promise(() => {}),
            on: () => {},
            getPath: () => os.tmpdir(),
            quit: () => {},
          },
          BrowserWindow: class {},
          desktopCapturer: {},
          session: {},
          ipcMain: { handle: () => {}, on: () => {} },
          dialog: {},
          globalShortcut: { register: () => {}, unregisterAll: () => {} },
          screen: { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }) },
          safeStorage: { isEncryptionAvailable: () => false },
          shell: { openExternal: async () => {} },
        };
      }
      return originalLoad.call(this, request, parent, isMain);
    };

    const main = (await import('../electron/main.cjs')).default;
    const host = (await import('../electron/trustedLocalDesktopBrokerHost.cjs')).default;
    const originalFetch = globalThis.fetch;

    try {
      // Main Scenario A: Deferred fetch resolved after shutdown -> status remains IDLE, epoch null, no heartbeat
      {
        let deferredResolve;
        const deferredPromise = new Promise((resolve) => { deferredResolve = resolve; });
        globalThis.fetch = async (url, options) => {
          if (String(url).includes('/api/coding/broker/epoch')) return deferredPromise;
          return originalFetch(url, options);
        };
        main.setBrokerStateForTest({
          trustedBroker: { endpoint: 'http://127.0.0.1:19999', registeredProjects: () => [], stop: async () => {} },
          brokerShutdownStarted: false,
          brokerPublisherStatus: 'IDLE',
          brokerPublisherEpoch: null,
        });

        const acqPromise = main.acquireBrokerPublisherEpoch('acquire');
        await main.disableTrustedBroker();
        deferredResolve({
          ok: true,
          status: 200,
          json: async () => ({ status: 'ACTIVE', epoch: 101 }),
        });

        const result = await acqPromise;
        assert.equal(result, null, 'Post-await revalidation must return null after shutdown');
        assert.equal(main.getBrokerPublisherStatus(), 'IDLE', 'Status must remain IDLE');
        assert.equal(main.getBrokerPublisherEpoch(), null, 'Epoch must not be restored');
        assert.equal(main.getBrokerHeartbeatTimer(), null, 'No heartbeat timer must be running');
      }

      // Main Scenario B: Resolved before shutdown -> transitions to ACTIVE normally
      {
        globalThis.fetch = async (url, options) => {
          if (String(url).includes('/api/coding/broker/epoch')) {
            return {
              ok: true,
              status: 200,
              json: async () => ({ status: 'ACTIVE', epoch: 102 }),
            };
          }
          return originalFetch(url, options);
        };
        main.setBrokerStateForTest({
          trustedBroker: { endpoint: 'http://127.0.0.1:19999', registeredProjects: () => [], stop: async () => {} },
          brokerShutdownStarted: false,
          brokerPublisherStatus: 'IDLE',
          brokerPublisherEpoch: null,
        });

        const epoch = await main.acquireBrokerPublisherEpoch('acquire');
        assert.equal(epoch, 102);
        assert.equal(main.getBrokerPublisherStatus(), 'ACTIVE');
        assert.equal(main.getBrokerPublisherEpoch(), 102);
        assert.notEqual(main.getBrokerHeartbeatTimer(), null);

        await main.disableTrustedBroker();
        assert.equal(main.getBrokerPublisherStatus(), 'IDLE');
        assert.equal(main.getBrokerPublisherEpoch(), null);
        assert.equal(main.getBrokerHeartbeatTimer(), null);
      }

      // Main Scenario C: Rejected fetch during shutdown -> no unhandled rejection or state corruption
      {
        let deferredReject;
        const deferredRejectPromise = new Promise((_, reject) => { deferredReject = reject; });
        globalThis.fetch = async (url, options) => {
          if (String(url).includes('/api/coding/broker/epoch')) return deferredRejectPromise;
          return originalFetch(url, options);
        };
        main.setBrokerStateForTest({
          trustedBroker: { endpoint: 'http://127.0.0.1:19999', registeredProjects: () => [], stop: async () => {} },
          brokerShutdownStarted: false,
          brokerPublisherStatus: 'IDLE',
          brokerPublisherEpoch: null,
        });

        const acqRejectPromise = main.acquireBrokerPublisherEpoch('acquire');
        await main.disableTrustedBroker();
        deferredReject(new Error('Network offline during shutdown'));

        const rejectResult = await acqRejectPromise;
        assert.equal(rejectResult, null, 'Rejected fetch after shutdown must be handled safely');
        assert.equal(main.getBrokerPublisherStatus(), 'IDLE');
        assert.equal(main.getBrokerPublisherEpoch(), null);
        assert.equal(main.getBrokerHeartbeatTimer(), null);
      }

      // Host Scenario A: Deferred fetch resolved after shutdown -> status remains IDLE, epoch null, no heartbeat
      {
        let hostDeferredResolve;
        const hostDeferredPromise = new Promise((resolve) => { hostDeferredResolve = resolve; });
        globalThis.fetch = async (url, options) => {
          if (String(url).includes('/api/coding/broker/epoch')) return hostDeferredPromise;
          return originalFetch(url, options);
        };
        host.setHostStateForTest({
          broker: { endpoint: 'http://127.0.0.1:19999', registeredProjects: () => [], stop: async () => {}, unregisterProject: async () => {} },
          stopping: false,
          hostPublisherStatus: 'IDLE',
          hostPublisherEpoch: null,
        });

        const hostAcqPromise = host.acquireHostPublisherEpoch('acquire');
        await host.shutdown();
        hostDeferredResolve({
          ok: true,
          status: 200,
          json: async () => ({ status: 'ACTIVE', epoch: 201 }),
        });

        const hostResult = await hostAcqPromise;
        assert.equal(hostResult, null, 'Post-await revalidation must return null after host shutdown');
        assert.equal(host.getHostPublisherStatus(), 'IDLE');
        assert.equal(host.getHostPublisherEpoch(), null);
        assert.equal(host.getHostHeartbeatTimer(), null);
      }

      // Host Scenario B: Resolved before shutdown -> transitions to ACTIVE normally
      {
        globalThis.fetch = async (url, options) => {
          if (String(url).includes('/api/coding/broker/epoch')) {
            return {
              ok: true,
              status: 200,
              json: async () => ({ status: 'ACTIVE', epoch: 202 }),
            };
          }
          return originalFetch(url, options);
        };
        host.setHostStateForTest({
          broker: { endpoint: 'http://127.0.0.1:19999', registeredProjects: () => [], stop: async () => {}, unregisterProject: async () => {} },
          stopping: false,
          hostPublisherStatus: 'IDLE',
          hostPublisherEpoch: null,
        });

        const hostEpoch = await host.acquireHostPublisherEpoch('acquire');
        assert.equal(hostEpoch, 202);
        assert.equal(host.getHostPublisherStatus(), 'ACTIVE');
        assert.equal(host.getHostPublisherEpoch(), 202);
        assert.notEqual(host.getHostHeartbeatTimer(), null);

        await host.shutdown();
        assert.equal(host.getHostPublisherStatus(), 'IDLE');
        assert.equal(host.getHostPublisherEpoch(), null);
        assert.equal(host.getHostHeartbeatTimer(), null);
      }

      // Host Scenario C: Rejected fetch during shutdown -> no unhandled rejection or state corruption
      {
        let hostDeferredReject;
        const hostDeferredRejectPromise = new Promise((_, reject) => { hostDeferredReject = reject; });
        globalThis.fetch = async (url, options) => {
          if (String(url).includes('/api/coding/broker/epoch')) return hostDeferredRejectPromise;
          return originalFetch(url, options);
        };
        host.setHostStateForTest({
          broker: { endpoint: 'http://127.0.0.1:19999', registeredProjects: () => [], stop: async () => {}, unregisterProject: async () => {} },
          stopping: false,
          hostPublisherStatus: 'IDLE',
          hostPublisherEpoch: null,
        });

        const hostAcqRejectPromise = host.acquireHostPublisherEpoch('acquire');
        await host.shutdown();
        hostDeferredReject(new Error('Network offline during host shutdown'));

        const hostRejectResult = await hostAcqRejectPromise;
        assert.equal(hostRejectResult, null, 'Rejected fetch after host shutdown must be handled safely');
        assert.equal(host.getHostPublisherStatus(), 'IDLE');
        assert.equal(host.getHostPublisherEpoch(), null);
        assert.equal(host.getHostHeartbeatTimer(), null);
      }

      // Heartbeat resilience: transient TimeoutError (code 23) retries up to 2 times without noisy logs
      {
        assert.ok(main.BROKER_HEARTBEAT_TIMEOUT_MS >= 8000, 'Main broker heartbeat timeout must be >= 8000ms');
        assert.ok(host.HOST_HEARTBEAT_TIMEOUT_MS >= 8000, 'Host broker heartbeat timeout must be >= 8000ms');
        assert.ok(main.BROKER_HEARTBEAT_INTERVAL_MS >= 3000, 'Heartbeat interval stays bounded');

        let mainAttempts = 0;
        const warnings = [];
        const origWarn = console.warn;
        console.warn = (...args) => warnings.push(args.join(' '));
        try {
          globalThis.fetch = async (url, options) => {
            if (String(url).includes('/api/coding/broker/epoch')) {
              mainAttempts += 1;
              if (mainAttempts <= 2) {
                const err = new Error('The operation was aborted due to timeout');
                err.name = 'TimeoutError';
                err.code = 23;
                throw err;
              }
              return { ok: true, status: 200, json: async () => ({ status: 'ACTIVE', epoch: 301 }) };
            }
            return originalFetch(url, options);
          };
          main.setBrokerStateForTest({
            trustedBroker: { endpoint: 'http://127.0.0.1:19999', registeredProjects: () => [], stop: async () => {} },
            brokerShutdownStarted: false,
            brokerPublisherStatus: 'ACTIVE',
            brokerPublisherEpoch: 301,
          });
          const res = await main.renewBrokerHeartbeatOnce('http://127.0.0.1:3001', 301);
          assert.equal(res?.ok, true, 'Main heartbeat must recover after 2 transient timeout retries');
          assert.equal(mainAttempts, 3, 'Main heartbeat must retry twice before succeeding');
          assert.equal(warnings.length, 0, 'Recovered heartbeat retry must not log a warning');

          let hostAttempts = 0;
          globalThis.fetch = async (url, options) => {
            if (String(url).includes('/api/coding/broker/epoch')) {
              hostAttempts += 1;
              if (hostAttempts <= 2) {
                const err = new Error('The operation was aborted due to timeout');
                err.name = 'TimeoutError';
                err.code = 23;
                throw err;
              }
              return { ok: true, status: 200, json: async () => ({ status: 'ACTIVE', epoch: 302 }) };
            }
            return originalFetch(url, options);
          };
          host.setHostStateForTest({
            broker: { endpoint: 'http://127.0.0.1:19999', registeredProjects: () => [], stop: async () => {}, unregisterProject: async () => {} },
            stopping: false,
            hostPublisherStatus: 'ACTIVE',
            hostPublisherEpoch: 302,
          });
          const hostRes = await host.renewHostHeartbeatOnce(302);
          assert.equal(hostRes?.ok, true, 'Standalone host heartbeat must recover after 2 transient timeout retries');
          assert.equal(hostAttempts, 3);
        } finally {
          console.warn = origWarn;
          await main.disableTrustedBroker();
          await host.shutdown();
        }
      }
    } finally {
      globalThis.fetch = originalFetch;
      Module._load = originalLoad;
    }
  }

  // Multi-project desktop authorization retention & scoped revocation
  {
    const multiOwner = 30010;
    const secondWindowOwner = 30011;
    const workspaceC = await fs.mkdtemp(path.join(fixtureRoot, 'workspace-c-'));

    const regA = await broker.registerProject({ root: workspaceA, registrationOwnerId: multiOwner });
    assert.ok(broker.registeredProjects().some((p) => p.projectId === regA.projectId));

    const regB = await broker.registerProject({ root: workspaceB, registrationOwnerId: multiOwner });
    assert.notEqual(regB.projectId, regA.projectId);
    const afterB = broker.registeredProjects();
    assert.equal(afterB.some((p) => p.projectId === regA.projectId), true, 'Project A must remain registered after authorizing B');
    assert.equal(afterB.some((p) => p.projectId === regB.projectId), true, 'Project B must be registered');

    // Duplicate registration of A is idempotent (no duplicate entry)
    const rootRegistrationCount = broker.registeredProjects().filter((p) => p.rootHash === regA.rootHash).length;
    const regADup = await broker.registerProject({ root: workspaceA, registrationOwnerId: multiOwner });
    assert.equal(regADup.projectId, regA.projectId);
    assert.equal(
      broker.registeredProjects().filter((p) => p.rootHash === regA.rootHash).length,
      rootRegistrationCount,
      'Duplicate A registration must not create duplicate entries',
    );

    // Retained project A can still issue a browser lease even when B was previously active
    const retainedLease = await broker.issueLease({ projectId: regA.projectId, origin });
    const retainedLeaseState = broker.leases.get(retainedLease.brokerSessionId);
    assert.equal(retainedLeaseState.rootHash, regA.rootHash);
    await broker.releaseLease(retainedLeaseState);

    // Multiple Electron windows maintain isolated owner registries
    const regOtherWindow = await broker.registerProject({ root: workspaceC, registrationOwnerId: secondWindowOwner });
    assert.equal(broker.registeredProjects().some((p) => p.projectId === regOtherWindow.projectId), true);

    // Explicit revocation of A removes only A; B and secondWindowOwner's C remain registered
    const revokedA = await broker.unregisterProject(multiOwner, { root: workspaceA, revoke: true });
    assert.equal(revokedA, true);
    const afterRevokeA = broker.registeredProjects();
    assert.equal(afterRevokeA.some((p) => p.projectId === regA.projectId), false, 'Revoked A must be removed');
    assert.equal(afterRevokeA.some((p) => p.projectId === regB.projectId), true, 'B must remain registered after revoking A');
    assert.equal(afterRevokeA.some((p) => p.projectId === regOtherWindow.projectId), true, 'Other window project C must remain registered');

    // Revoked A cannot issue a lease
    await assert.rejects(
      () => broker.issueLease({ projectId: regA.projectId, origin }),
      /not registered/i,
    );

    // Clean up remaining test projects
    await broker.unregisterProject(multiOwner, { root: workspaceB, revoke: true });
    await broker.unregisterProject(secondWindowOwner, { root: workspaceC, revoke: true });
  }

  // Explicit revocation invalidates in-flight registerProject paused at barrier
  {
    const raceOwner = 30012;
    const safeOwner = 30013;
    const raceBarrier = createBarrier();

    // Seed safeOwner project B to verify unrelated owner isolation
    const safeRegB = await broker.registerProject({ root: workspaceB, registrationOwnerId: safeOwner });
    // Seed raceOwner with workspaceA, then start an in-flight re-registration paused at barrier
    const initialRegA = await broker.registerProject({ root: workspaceA, registrationOwnerId: raceOwner });
    const inFlightRegA = broker.registerProject({
      root: workspaceA,
      registrationOwnerId: raceOwner,
      barrier: raceBarrier.wait,
    });

    // Explicitly revoke workspaceA while in-flight registration is paused at barrier
    const revoked = await broker.unregisterProject(raceOwner, { root: workspaceA, revoke: true });
    assert.equal(revoked, true);
    assert.equal(broker.registeredProjects().some((p) => p.projectId === initialRegA.projectId), false);

    // Resume the pending registration: it must return STALE and NOT resurrect workspaceA
    raceBarrier.release();
    const raceResult = await inFlightRegA;
    assert.equal(raceResult?.stale, true);
    assert.equal(raceResult?.status, 'STALE');
    assert.equal(
      broker.authorizedProjectsByOwner.get(raceOwner)?.has(initialRegA.rootHash) ?? false,
      false,
      'Revoked A must not be resurrected by stale registration',
    );
    assert.equal(broker.registeredProjects().some((p) => p.projectId === safeRegB.projectId), true, 'Unrelated owner B must remain unaffected');

    // Also verify first-time in-flight registration paused at barrier is invalidated by revoke:true
    const firstBarrier = createBarrier();
    const firstInFlight = broker.registerProject({
      root: workspaceA,
      registrationOwnerId: raceOwner,
      barrier: firstBarrier.wait,
    });
    await broker.unregisterProject(raceOwner, { root: workspaceA, revoke: true });
    firstBarrier.release();
    const firstRaceResult = await firstInFlight;
    assert.equal(firstRaceResult?.stale, true);
    assert.equal(
      broker.authorizedProjectsByOwner.get(raceOwner)?.has(initialRegA.rootHash) ?? false,
      false,
      'First-time in-flight registration must not resurrect after revoke',
    );

    await broker.unregisterProject(safeOwner, { root: workspaceB, revoke: true });
  }

  // Per-project revocation isolation: revoking A or nonexistent root must not invalidate in-flight B for same owner
  {
    const sameOwner = 30014;
    const otherOwner = 30015;
    const seedOther = await broker.registerProject({ root: workspaceA, registrationOwnerId: otherOwner });
    const seedA = await broker.registerProject({ root: workspaceA, registrationOwnerId: sameOwner });

    // Case 2: B registration paused; revoke A for same owner -> B succeeds, A stays revoked
    const barrierB = createBarrier();
    const inFlightB = broker.registerProject({
      root: workspaceB,
      registrationOwnerId: sameOwner,
      barrier: barrierB.wait,
    });
    const revokedA = await broker.unregisterProject(sameOwner, { root: workspaceA, revoke: true });
    assert.equal(revokedA, true);
    barrierB.release();
    const resultB = await inFlightB;
    assert.equal(resultB?.stale, undefined, 'Revoking A must not invalidate in-flight B for same owner');
    assert.ok(resultB?.projectId);
    assert.equal(broker.registeredProjects().some((p) => p.projectId === resultB.projectId), true);
    assert.equal(broker.registeredProjects().some((p) => p.projectId === seedA.projectId), false);
    assert.equal(broker.registeredProjects().some((p) => p.projectId === seedOther.projectId), true, 'Different owner remains unaffected');

    // Case 3: B registration paused; revoke nonexistent/invalid root -> B succeeds
    const nonexistentRoot = path.join(fixtureRoot, `nonexistent-${randomBytes(4).toString('hex')}`);
    const barrierB2 = createBarrier();
    const inFlightB2 = broker.registerProject({
      root: workspaceB,
      registrationOwnerId: sameOwner,
      barrier: barrierB2.wait,
    });
    const revokedMissing = await broker.unregisterProject(sameOwner, { root: nonexistentRoot, revoke: true });
    assert.equal(revokedMissing, false);
    barrierB2.release();
    const resultB2 = await inFlightB2;
    assert.equal(resultB2?.stale, undefined, 'Revoking nonexistent root must not invalidate in-flight B');
    assert.equal(resultB2.projectId, resultB.projectId);

    await broker.unregisterProject(sameOwner, { root: workspaceB, revoke: true });
    await broker.unregisterProject(otherOwner, { root: workspaceA, revoke: true });
  }

  console.log('Trusted desktop broker threat tests passed (deterministic test delegate; no provider call).');
} finally {
  await broker.stop();
  await fs.rm(fixtureRoot, { recursive: true, force: true });
}
