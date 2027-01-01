import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import agent from '../electron/developerAgent.cjs';
import { ArtifactEngine, ARTIFACT_TYPES } from '../electron/coding-pipeline/artifacts.cjs';
import { multiRepoCoordinator } from '../electron/coding-pipeline/multiRepo.cjs';
import { taskOrchestrator } from '../electron/coding-pipeline/orchestrator.cjs';
import { routeTaskMode } from '../electron/coding-pipeline/modes.cjs';
const runtimeSettings = JSON.parse(await fs.readFile(new URL('../src/config/runtimeSettings.json', import.meta.url), 'utf8'));

const createUnboundProposal = agent.createProposal;
agent.createProposal = async (input) => {
  if (input.conversationTurnId) return createUnboundProposal(input);
  const owner = { sessionId: input.sessionId, ownerWebContentsId: input.ownerWebContentsId };
  const turn = agent.beginConversationTurn({
    root: input.root,
    scope: input.scope || '.',
    request: input.request || 'Create the requested test proposal.',
    ...owner,
  });
  agent.advanceConversationTurn(turn.turnId, 'understanding', owner);
  return createUnboundProposal({ ...input, conversationTurnId: turn.turnId });
};

const root = await fs.mkdtemp(path.join(process.cwd(), '.developer-test-'));
const passingVerification = async () => ({
  ok: true,
  status: 'PASS',
  executed: true,
  exitCode: 0,
  attempts: [{ check: 'test', ok: true, executed: true, exitCode: 0 }],
});
try {
  const ownerWebContentsId = 11;
  const sessionId = agent.getSession(ownerWebContentsId);
  const conversation = agent.beginConversationTurn({
    root,
    request: 'is fix ka proposal banao',
    sessionId,
    ownerWebContentsId,
  });
  assert.equal(conversation.state, 'reading', 'A normal follow-up request must pass conversation-start validation.');
  const conversationContext = agent.getConversationTurn(conversation.turnId, { sessionId, ownerWebContentsId }).authorizationContext;
  assert.throws(
    () => agent.beginConversationTurn({
      root,
      request: 'Retry an expired authorization.',
      sessionId,
      ownerWebContentsId,
      parentAuthorizationContext: {
        ...conversationContext,
        expiresAt: new Date(Date.now() - 1000).toISOString(),
      },
    }),
    /authorization has expired/,
  );
  assert.throws(
    () => agent.beginConversationTurn({
      root: path.join(root, 'different-project'),
      request: 'Do not borrow another project authorization.',
      sessionId,
      ownerWebContentsId,
      parentAuthorizationContext: conversationContext,
    }),
    /does not match this project session/,
  );
  await assert.rejects(
    () => createUnboundProposal({
      root,
      ownerWebContentsId,
      sessionId,
      raw: '--- a/unbound.txt\n+++ b/unbound.txt\n@@ -1 +1 @@\n-before\n+after\n',
    }),
    /request-bound Coding conversation turn is required/,
    'Direct proposal helpers must reject proposals without a trusted request turn.',
  );
  assert.throws(
    () => agent.beginConversationTurn({
      root,
      request: 'x'.repeat(runtimeSettings.developer.maxRequestChars + 1),
      sessionId,
      ownerWebContentsId,
    }),
    new RegExp(`Coding request is too long \\(${runtimeSettings.developer.maxRequestChars + 1} characters; maximum ${runtimeSettings.developer.maxRequestChars}\\)`),
    'Only an oversized current request should hit the character limit, with an actionable message.',
  );
  assert.throws(
    () => agent.beginConversationTurn({ root, request: '   ', sessionId, ownerWebContentsId }),
    /Coding request must be a non-empty string/,
    'An empty request should report a specific validation error.',
  );
  const file = path.join(root, 'sample.txt');
  await fs.writeFile(file, 'one\ntwo\n', 'utf8');
  const proposal = await agent.createProposal({
    root,
    ownerWebContentsId,
    sessionId,
    raw: '--- a/sample.txt\n+++ b/sample.txt\n@@ -1,2 +1,2 @@\n one\n-two\n+three\n',
  });
  assert.equal(proposal.state, 'awaiting_approval');
  const owner = { ownerWebContentsId, sessionId };
  const objectives = [
    'Separate request parsing from transport handling while preserving observable behavior.',
    'Investigate why a delayed background operation can leave its owning task in an inconsistent state.',
    'Add a documented read-only report of the current project configuration without changing files.',
    `Design a repository-wide update that preserves existing behavior. Constraints: ${'Retain caller compatibility, do not change public APIs, and use repository conventions. '.repeat(10)}Acceptance criteria: document assumptions and include relevant verification evidence.`,
  ];
  for (const [index, request] of objectives.entries()) {
    const objectiveProposal = await agent.createProposal({
      root,
      ownerWebContentsId,
      sessionId,
      request,
      raw: `--- a/sample.txt\n+++ b/sample.txt\n@@ -1,2 +1,2 @@\n one\n-two\n+objective-${index}\n`,
    });
    const conversationTurn = agent.getConversationTurn(
      agent.getTaskForTest(objectiveProposal.taskId).conversationTurnId,
      owner,
    );
    const orchestratedTask = taskOrchestrator.getTask(objectiveProposal.taskId);
    assert.equal(conversationTurn.request, request, 'The conversation must retain the complete original objective.');
    if (request.length > 512) {
      assert.equal(conversationTurn.requestSummary.length, 512, 'The bounded authorization summary must remain separate from the full task objective.');
    }
    assert.equal(objectiveProposal.runtime.plan.goal, request, 'Proposal task state must carry the original objective.');
    assert.equal(objectiveProposal.runtime.taskMemory.goal, request, 'Task memory must retain the original objective.');
    assert.equal(orchestratedTask.goal, request, 'The real orchestrator must receive the objective used for routing and skill selection.');
    assert.equal(orchestratedTask.intent, '', 'Generic task creation must not inject a bug-investigation intent.');
    assert.equal(orchestratedTask.mode, routeTaskMode({ goal: request }).mode, 'The orchestrator must use the request-derived mode rather than an implicit bug-investigation intent.');
  }
  const genericObjective = 'Document the available project settings without changing any files.';
  const genericObjectiveProposal = await agent.createProposal({
    root,
    ownerWebContentsId,
    sessionId,
    request: genericObjective,
    raw: '--- a/sample.txt\n+++ b/sample.txt\n@@ -1,2 +1,2 @@\n one\n-two\n+read-only-objective\n',
  });
  assert.equal(
    taskOrchestrator.getTask(genericObjectiveProposal.taskId).activeSkill,
    null,
    'Unmatched objectives must not be assigned a specialized bug-investigation playbook.',
  );
  const performanceObjectiveProposal = await agent.createProposal({
    root,
    ownerWebContentsId,
    sessionId,
    request: 'Optimize memory usage and reduce request latency.',
    raw: '--- a/sample.txt\n+++ b/sample.txt\n@@ -1,2 +1,2 @@\n one\n-two\n+performance-objective\n',
  });
  assert.equal(
    taskOrchestrator.getTask(performanceObjectiveProposal.taskId).activeSkill,
    'performance_analysis',
    'A relevant objective signal must select its matching specialized playbook.',
  );
  const authorizedMutations = [];
  const authorizeTestMutation = async (request) => {
    authorizedMutations.push(request);
    return { allowed: true };
  };
  await assert.rejects(() => agent.apply(proposal.taskId, owner), /approved/);
  assert.throws(() => agent.approve(proposal.taskId, { ownerWebContentsId: 12, sessionId: agent.getSession(12) }), /not owned/);
  const rejectedProposal = await agent.createProposal({
    root, ownerWebContentsId, sessionId,
    raw: '--- a/sample.txt\n+++ b/sample.txt\n@@ -1,2 +1,2 @@\n one\n-two\n+three\n',
  });
  assert.equal(agent.reject(rejectedProposal.taskId, owner).state, 'cancelled');
  assert.throws(() => agent.approve(rejectedProposal.taskId, owner), /awaiting approval/);
  assert.equal(agent.getTaskForTest(rejectedProposal.taskId).approval, undefined);
  await assert.rejects(() => agent.apply(rejectedProposal.taskId, owner), /approved/);
  assert.equal(agent.getTaskForTest(rejectedProposal.taskId).state, 'cancelled');
  assert.equal(await fs.readFile(file, 'utf8'), 'one\ntwo\n', 'Rejecting a proposal must leave project files unchanged.');
  const directApplyProposal = await agent.createProposal({
    root, ownerWebContentsId, sessionId,
    raw: '--- a/sample.txt\n+++ b/sample.txt\n@@ -1,2 +1,2 @@\n one\n-two\n+direct-write\n',
  });
  agent.approve(directApplyProposal.taskId, owner);
  await assert.rejects(
    () => agent.apply(directApplyProposal.taskId, owner, passingVerification),
    /authoritative file mutation policy is unavailable/,
    'A direct low-level apply call must fail closed without PolicyGate authorization.',
  );
  assert.equal(await fs.readFile(file, 'utf8'), 'one\ntwo\n');
  agent.approve(proposal.taskId, owner);
  assert.match(agent.getTaskForTest(proposal.taskId).approval.manifestHash, /^[a-f0-9]{64}$/);
  assert.ok(Date.parse(agent.getTaskForTest(proposal.taskId).approval.expiresAt) > Date.now());
  assert.equal(agent.getTaskForTest(proposal.taskId).approval.provenance, 'human-approval-only');
  assert.equal(agent.getTaskForTest(proposal.taskId).approval.trustClass, 'UNTRUSTED');
  await agent.apply(proposal.taskId, owner, passingVerification, null, authorizeTestMutation);
  assert.equal(await fs.readFile(file, 'utf8'), 'one\nthree\n');
  assert.equal(agent.getTaskForTest(proposal.taskId).verification.status, 'PASS');
  await assert.rejects(() => agent.apply(proposal.taskId, owner, undefined, null, authorizeTestMutation), /already been used/);
  await assert.rejects(() => agent.undo(proposal.taskId, owner, authorizeTestMutation), /separate explicit user approval/);
  await agent.undo(proposal.taskId, owner, authorizeTestMutation, true);
  assert.equal(await fs.readFile(file, 'utf8'), 'one\ntwo\n');
  assert.ok(authorizedMutations.some((request) => request.operation === 'modify'));
  assert.ok(authorizedMutations.some((request) => request.operation === 'undo'));
  assert.ok(authorizedMutations.every((request) => (
    request.requestBinding?.taskId
    && request.requestBinding?.turnId
    && /^[a-f0-9]{64}$/.test(request.requestBinding?.requestHash || '')
    && request.requestBinding.authorizedFeatures.includes('shared')
  )), 'Every direct apply and undo authorization must carry its original request binding.');

  const baselineFailureProposal = await agent.createProposal({
    root,
    ownerWebContentsId,
    sessionId,
    raw: '--- a/sample.txt\n+++ b/sample.txt\n@@ -1,2 +1,2 @@\n one\n-two\n+baseline-failure\n',
  });
  agent.approve(baselineFailureProposal.taskId, owner);
  const originalCaptureBaselineSnapshot = multiRepoCoordinator.captureBaselineSnapshot;
  multiRepoCoordinator.captureBaselineSnapshot = async () => {
    throw new Error('simulated baseline snapshot failure');
  };
  try {
    await assert.rejects(
      () => agent.apply(baselineFailureProposal.taskId, owner, passingVerification, null, authorizeTestMutation),
      (error) => {
        assert.equal(error.taskSnapshot.state, 'failed');
        assert.equal(
          agent.getConversationTurn(
            agent.getTaskForTest(baselineFailureProposal.taskId).conversationTurnId,
            owner,
          ).state,
          'failed',
          'A pre-mutation failure must terminalize both proposal and conversation lifecycle state.',
        );
        return true;
      },
    );
  } finally {
    multiRepoCoordinator.captureBaselineSnapshot = originalCaptureBaselineSnapshot;
  }
  assert.equal(await fs.readFile(file, 'utf8'), 'one\ntwo\n', 'A failed baseline snapshot must not mutate project files.');

  const assertCancellationRollsBack = async ({ cancelDuringVerification }) => {
    const proposal = await agent.createProposal({
      root,
      ownerWebContentsId,
      sessionId,
      raw: '--- a/sample.txt\n+++ b/sample.txt\n@@ -1,2 +1,2 @@\n one\n-two\n+cancellation-attempt\n',
    });
    agent.approve(proposal.taskId, owner);
    let cancellationRequested = false;
    const authorizeCancellation = async () => {
      if (!cancelDuringVerification && !cancellationRequested) {
        cancellationRequested = true;
        agent.cancelTask(proposal.taskId, owner);
      }
      return { allowed: true };
    };
    const verifyCancellation = async () => {
      if (cancelDuringVerification) {
        cancellationRequested = true;
        agent.cancelTask(proposal.taskId, owner);
      }
      return passingVerification();
    };
    await assert.rejects(
      () => agent.apply(
        proposal.taskId,
        owner,
        verifyCancellation,
        null,
        authorizeCancellation,
      ),
      (error) => {
        assert.equal(error.taskSnapshot?.state, 'cancelled');
        const task = agent.getTaskForTest(proposal.taskId);
        const turn = agent.getConversationTurn(task.conversationTurnId, owner);
        assert.equal(task.state, 'cancelled');
        assert.equal(turn.state, 'cancelled');
        assert.equal(task.runtime.phase, 'CANCELLED');
        assert.equal(task.runtime.taskState, 'CANCELLED');
        assert.ok(task.approval.consumedAt, 'Cancellation must not make a consumed approval reusable.');
        return true;
      },
    );
    assert.equal(
      await fs.readFile(file, 'utf8'),
      'one\ntwo\n',
      'Cancellation must leave the project at its original snapshot.',
    );
    assert.equal(cancellationRequested, true);
  };
  await assertCancellationRollsBack({ cancelDuringVerification: false });
  await assertCancellationRollsBack({ cancelDuringVerification: true });

  const meetingDirectory = path.join(root, 'src', 'features', 'meeting');
  await fs.mkdir(meetingDirectory, { recursive: true });
  await fs.writeFile(path.join(meetingDirectory, 'transcript.ts'), 'export const current = true;\n', 'utf8');
  const meetingProposal = await agent.createProposal({
    root,
    ownerWebContentsId,
    sessionId,
    raw: '--- a/src/features/meeting/transcript.ts\n+++ b/src/features/meeting/transcript.ts\n@@ -1 +1 @@\n-export const current = true;\n+export const current = false;\n',
  });
  assert.deepEqual(agent.getTaskForTest(meetingProposal.id).requestedFeatures, ['meeting']);
  assert.throws(
    () => agent.approve(meetingProposal.id, owner),
    /explicit main-process confirmation is required/,
    'A Coding request must not implicitly approve a Meeting feature mutation.',
  );
  agent.approve(meetingProposal.id, owner, {
    source: 'main-process-feature-confirmation',
    proposalId: agent.getTaskForTest(meetingProposal.id).proposalId,
    authorizedFeatures: ['coding', 'meeting', 'shared'],
  });
  await agent.apply(meetingProposal.id, owner, passingVerification, null, authorizeTestMutation);
  assert.equal(await fs.readFile(path.join(meetingDirectory, 'transcript.ts'), 'utf8'), 'export const current = false;\n');
  assert.ok(authorizedMutations.at(-1).requestBinding.authorizedFeatures.includes('meeting'));
  await agent.undo(meetingProposal.id, owner, authorizeTestMutation, true);
  assert.equal(await fs.readFile(path.join(meetingDirectory, 'transcript.ts'), 'utf8'), 'export const current = true;\n');

  const artifactRoot = path.join(root, 'application-artifacts');
  const attackerRoot = path.join(root, 'unapproved-artifact-destination');
  const artifacts = new ArtifactEngine();
  artifacts.setStorageDir(artifactRoot);
  artifacts.createArtifact({
    taskId: 'artifact-boundary-test',
    type: ARTIFACT_TYPES.INVESTIGATION_REPORT,
    content: 'Evidence-backed report',
  });
  await assert.rejects(
    () => artifacts.persistArtifacts('artifact-boundary-test', attackerRoot),
    /configured application-owned storage directory/,
  );
  await assert.rejects(() => fs.access(attackerRoot), { code: 'ENOENT' });
  const persistedArtifacts = await artifacts.persistArtifacts('artifact-boundary-test');
  assert.equal(persistedArtifacts.length, 1);
  assert.equal(await fs.readFile(persistedArtifacts[0].path, 'utf8'), 'Evidence-backed report');

  const unverifiedProposal = await agent.createProposal({
    root, ownerWebContentsId, sessionId,
    raw: '--- a/sample.txt\n+++ b/sample.txt\n@@ -1,2 +1,2 @@\n one\n-two\n+unverified\n',
  });
  agent.approve(unverifiedProposal.taskId, owner);
  await assert.rejects(
    () => agent.apply(unverifiedProposal.taskId, owner, undefined, null, authorizeTestMutation),
    /executed passing result with exit code 0/,
  );
  assert.equal(agent.getTaskForTest(unverifiedProposal.taskId).verification.status, 'UNVERIFIED');
  assert.equal(await fs.readFile(file, 'utf8'), 'one\ntwo\n', 'A missing verifier must roll back rather than claim success.');

  const malformedVerificationProposal = await agent.createProposal({
    root, ownerWebContentsId, sessionId,
    raw: '--- a/sample.txt\n+++ b/sample.txt\n@@ -1,2 +1,2 @@\n one\n-two\n+malformed-status\n',
  });
  agent.approve(malformedVerificationProposal.taskId, owner);
  const malformedVerification = await agent.apply(
    malformedVerificationProposal.taskId,
    owner,
    async () => ({
      ok: false,
      status: 'PASS',
      executed: false,
      exitCode: null,
      attempts: [],
    }),
    root,
    authorizeTestMutation,
  ).catch((error) => error);
  assert.equal(malformedVerification.taskSnapshot.verification.status, 'UNVERIFIED');
  assert.notEqual(malformedVerification.taskSnapshot.verification.ok, true);
  assert.equal(
    malformedVerification.taskSnapshot.evidence.find((item) => item.kind === 'VERIFICATION').status,
    'UNVERIFIED',
  );
  assert.equal(await fs.readFile(file, 'utf8'), 'one\ntwo\n', 'A failed PASS-shaped verification result must roll back.');

  const adversarialVerificationResults = [
    ['PASS without execution', { ok: true, status: 'PASS', exitCode: 0, attempts: [] }],
    ['null verification result', null],
    ['unknown verification status', {
      ok: true, status: 'VERIFIED', executed: true, exitCode: 0,
      attempts: [{ check: 'test', ok: true, executed: true, exitCode: 0 }],
    }],
    ['PASS with failed attempt', {
      ok: true, status: 'PASS', executed: true, exitCode: 0,
      attempts: [{ check: 'test', ok: false, executed: true, exitCode: 1 }],
    }],
    ['PASS with mismatched checks', {
      ok: true, status: 'PASS', executed: true, exitCode: 0, checks: ['lint'],
      attempts: [{ check: 'test', ok: true, executed: true, exitCode: 0 }],
    }],
    ['PASS with malformed attempt', {
      ok: true, status: 'PASS', executed: true, exitCode: 0, attempts: [null],
    }],
    ['PASS contradicted by success flag', {
      ok: true, status: 'PASS', success: false, executed: true, exitCode: 0,
      attempts: [{ check: 'test', ok: true, executed: true, exitCode: 0 }],
    }],
    ['PASS with untrusted evidence state', {
      ok: true, status: 'PASS', evidenceState: 'VERIFIED', executed: true, exitCode: 0,
      attempts: [{ check: 'test', ok: true, executed: true, exitCode: 0 }],
    }],
    ['PASS with malformed success flag', {
      ok: true, status: 'PASS', success: 'true', executed: true, exitCode: 0,
      attempts: [{ check: 'test', ok: true, executed: true, exitCode: 0 }],
    }],
    ['execution blocked with stale unverified status', {
      ok: false, status: 'UNVERIFIED', executionBlocked: true, evidenceState: 'NOT_ESTABLISHED',
      executed: false, exitCode: null, attempts: [],
    }, 'BLOCKED'],
    ['untrusted verified and authorized flags', {
      verified: true, authorized: true, success: true,
    }],
  ];
  for (const [label, result, expectedStatus = 'UNVERIFIED'] of adversarialVerificationResults) {
    const proposal = await agent.createProposal({
      root, ownerWebContentsId, sessionId,
      raw: `--- a/sample.txt\n+++ b/sample.txt\n@@ -1,2 +1,2 @@\n one\n-two\n+${label.replaceAll(' ', '-')}\n`,
    });
    agent.approve(proposal.taskId, owner);
    const failedResult = await agent.apply(
      proposal.taskId,
      owner,
      async () => result,
      root,
      authorizeTestMutation,
    ).catch((error) => error);
    assert.equal(failedResult.taskSnapshot.verification.status, expectedStatus, label);
    assert.notEqual(failedResult.taskSnapshot.verification.status, 'PASS', label);
    assert.equal(failedResult.taskSnapshot.verification.authorized, undefined, label);
    assert.equal(failedResult.taskSnapshot.verification.verified, undefined, label);
    assert.equal(await fs.readFile(file, 'utf8'), 'one\ntwo\n', `${label} must roll back.`);
  }

  const throwingVerificationProposal = await agent.createProposal({
    root, ownerWebContentsId, sessionId,
    raw: '--- a/sample.txt\n+++ b/sample.txt\n@@ -1,2 +1,2 @@\n one\n-two\n+throwing-verifier\n',
  });
  agent.approve(throwingVerificationProposal.taskId, owner);
  const thrownVerification = await agent.apply(
    throwingVerificationProposal.taskId,
    owner,
    async () => { throw new Error('Verification runner failed after an earlier check.'); },
    root,
    authorizeTestMutation,
  ).catch((error) => error);
  assert.equal(thrownVerification.taskSnapshot.verification.status, 'UNVERIFIED');
  assert.equal(thrownVerification.taskSnapshot.verification.ok, false);
  assert.equal(thrownVerification.taskSnapshot.verification.reason, 'Verification runner failed after an earlier check.');
  assert.equal(await fs.readFile(file, 'utf8'), 'one\ntwo\n', 'A thrown verifier must roll back.');

  const createdProposal = await agent.createProposal({
    root, ownerWebContentsId, sessionId,
    raw: '--- /dev/null\n+++ b/new.txt\n@@ -0,0 +1,1 @@\n+created\n',
  });
  assert.equal(createdProposal.files[0].operation, 'create');
  agent.approve(createdProposal.taskId, owner);
  await agent.apply(createdProposal.taskId, owner, passingVerification, null, authorizeTestMutation);
  assert.equal(await fs.readFile(path.join(root, 'new.txt'), 'utf8'), 'created\n');
  await agent.undo(createdProposal.taskId, owner, authorizeTestMutation, true);
  await assert.rejects(() => fs.access(path.join(root, 'new.txt')), { code: 'ENOENT' });

  const deletedProposal = await agent.createProposal({
    root, ownerWebContentsId, sessionId,
    raw: '--- a/sample.txt\n+++ /dev/null\n@@ -1,2 +0,0 @@\n-one\n-two\n',
  });
  assert.equal(deletedProposal.files[0].operation, 'delete');
  agent.approve(deletedProposal.taskId, owner);
  await agent.apply(deletedProposal.taskId, owner, passingVerification, null, authorizeTestMutation);
  await assert.rejects(() => fs.access(file), { code: 'ENOENT' });
  assert.ok(authorizedMutations.some((request) => request.operation === 'delete'
    && request.paths.length === 1 && request.paths[0] === 'sample.txt'
    && request.deleteConfirmationRequired === true));
  await agent.undo(deletedProposal.taskId, owner, authorizeTestMutation, true);
  assert.equal(await fs.readFile(file, 'utf8'), 'one\ntwo\n');

  const renamedProposal = await agent.createProposal({
    root, ownerWebContentsId, sessionId,
    raw: 'diff --git a/sample.txt b/renamed.txt\nsimilarity index 100%\nrename from sample.txt\nrename to renamed.txt\n',
  });
  assert.equal(renamedProposal.files[0].operation, 'rename');
  agent.approve(renamedProposal.taskId, owner);
  await agent.apply(renamedProposal.taskId, owner, passingVerification, null, authorizeTestMutation);
  assert.equal(await fs.readFile(path.join(root, 'renamed.txt'), 'utf8'), 'one\ntwo\n');
  assert.ok(authorizedMutations.some((request) => request.operation === 'delete'
    && request.paths.length === 1 && request.paths[0] === 'sample.txt'
    && request.deleteConfirmationRequired === true),
  'A rename must separately authorize and confirm deletion of its source.');
  await agent.undo(renamedProposal.taskId, owner, authorizeTestMutation, true);
  assert.equal(await fs.readFile(file, 'utf8'), 'one\ntwo\n');
  await assert.rejects(() => fs.access(path.join(root, 'renamed.txt')), { code: 'ENOENT' });

  await fs.mkdir(path.join(root, 'folder'));
  await fs.writeFile(path.join(root, 'folder', 'nested.txt'), 'nested\n', 'utf8');
  const directoryDeleteProposal = await agent.createProposal({
    root, ownerWebContentsId, sessionId,
    raw: '*** Delete Directory: folder\n',
  });
  assert.equal(directoryDeleteProposal.files[0].operation, 'delete_directory');
  agent.approve(directoryDeleteProposal.taskId, owner);
  await agent.apply(directoryDeleteProposal.taskId, owner, passingVerification, null, authorizeTestMutation);
  await assert.rejects(() => fs.access(path.join(root, 'folder')), { code: 'ENOENT' });
  assert.ok(authorizedMutations.some((request) => request.operation === 'delete_directory'
    && request.paths.length === 1 && request.paths[0] === 'folder'
    && request.deleteConfirmationRequired === true),
  'Directory deletion must request confirmation for the exact directory target.');
  await agent.undo(directoryDeleteProposal.taskId, owner, authorizeTestMutation, true);
  assert.equal(await fs.readFile(path.join(root, 'folder', 'nested.txt'), 'utf8'), 'nested\n');
  assert.ok(authorizedMutations.some((request) => request.operation === 'delete_directory'
    && request.paths.length === 1 && request.paths[0] === 'folder'
    && request.deleteConfirmationRequired === true),
  'Undoing a directory deletion must separately confirm any current directory removal.');

  const deniedCreate = await agent.createProposal({
    root, ownerWebContentsId, sessionId,
    raw: '--- /dev/null\n+++ b/denied.txt\n@@ -0,0 +1,1 @@\n+nope\n',
  });
  agent.approve(deniedCreate.taskId, owner);
  await assert.rejects(
    () => agent.apply(deniedCreate.taskId, owner, undefined, null, async () => ({ allowed: false, reason: 'policy denial' })),
    /policy denial/,
  );
  await assert.rejects(() => fs.access(path.join(root, 'denied.txt')), { code: 'ENOENT' });
  const multiCreate = await agent.createProposal({
    root, ownerWebContentsId, sessionId,
    raw: '--- /dev/null\n+++ b/first.txt\n@@ -0,0 +1,1 @@\n+first\n'
      + '--- /dev/null\n+++ b/second.txt\n@@ -0,0 +1,1 @@\n+second\n',
  });
  agent.approve(multiCreate.taskId, owner);
  let policyCallCount = 0;
  await assert.rejects(() => agent.apply(multiCreate.taskId, owner, undefined, null, async () => {
    policyCallCount += 1;
    return policyCallCount === 1 ? { allowed: true } : { allowed: false, reason: 'second target denied' };
  }), /second target denied/);
  assert.equal(policyCallCount, 2, 'Each target must reach PolicyGate before any file is written.');
  await assert.rejects(() => fs.access(path.join(root, 'first.txt')), { code: 'ENOENT' });
  await assert.rejects(() => fs.access(path.join(root, 'second.txt')), { code: 'ENOENT' });
  const failedCreate = await agent.createProposal({
    root, ownerWebContentsId, sessionId,
    raw: '--- /dev/null\n+++ b/failed-create.txt\n@@ -0,0 +1,1 @@\n+temporary\n',
  });
  agent.approve(failedCreate.taskId, owner);
  await assert.rejects(
    () => agent.apply(failedCreate.taskId, owner, async () => ({
      ok: false, status: 'CODE_FAILURE', executed: true, exitCode: 1, failure: 'verification',
      attempts: [{ check: 'test', ok: false, executed: true, exitCode: 1 }],
    }), null, authorizeTestMutation),
    /Verification failed/,
  );
  await assert.rejects(() => fs.access(path.join(root, 'failed-create.txt')), { code: 'ENOENT' });

  await fs.writeFile(path.join(root, 'second.txt'), 'alpha\nbeta\n', 'utf8');
  const rollbackProposal = await agent.createProposal({
    root, ownerWebContentsId, sessionId,
    raw: '--- a/sample.txt\n+++ b/sample.txt\n@@ -1 +1 @@\n-one\n+ONE\n'
      + '--- a/second.txt\n+++ b/second.txt\n@@ -1 +1 @@\n-alpha\n+ALPHA\n',
  });
  agent.approve(rollbackProposal.taskId, owner);
  await assert.rejects(
    () => agent.apply(rollbackProposal.taskId, owner, async () => ({
      ok: false, status: 'CODE_FAILURE', executed: true, exitCode: 1, failure: 'test',
      attempts: [{ check: 'test', ok: false, executed: true, exitCode: 1 }],
    }), null, authorizeTestMutation),
    /Verification failed/,
  );
  assert.equal(await fs.readFile(file, 'utf8'), 'one\ntwo\n');
  assert.equal(await fs.readFile(path.join(root, 'second.txt'), 'utf8'), 'alpha\nbeta\n');

  const mismatchedRoot = path.join(root, 'different-project');
  await fs.mkdir(mismatchedRoot);
  const rootMismatchProposal = await agent.createProposal({
    root, ownerWebContentsId, sessionId,
    raw: '--- a/sample.txt\n+++ b/sample.txt\n@@ -1 +1 @@\n-one\n+ONE\n',
  });
  agent.approve(rootMismatchProposal.taskId, owner);
  await assert.rejects(
    () => agent.apply(rootMismatchProposal.taskId, owner, undefined, mismatchedRoot, authorizeTestMutation),
    /project changed/,
  );
  assert.equal(await fs.readFile(file, 'utf8'), 'one\ntwo\n');
  const staleProposal = await agent.createProposal({
    root, ownerWebContentsId, sessionId,
    raw: '--- a/sample.txt\n+++ b/sample.txt\n@@ -1,2 +1,2 @@\n-one\n+changed\n two\n',
  });
  agent.approve(staleProposal.taskId, owner);
  await fs.writeFile(file, 'external change\n', 'utf8');
  await assert.rejects(
    () => agent.apply(staleProposal.taskId, owner, undefined, null, authorizeTestMutation),
    /Files changed after approval\./,
  );
  assert.equal(await fs.readFile(file, 'utf8'), 'external change\n', 'A stale proposal must not overwrite external changes.');
  await fs.writeFile(file, 'one\ntwo\n', 'utf8');
  const racedProposal = await agent.createProposal({
    root, ownerWebContentsId, sessionId,
    raw: '--- a/sample.txt\n+++ b/sample.txt\n@@ -1 +1 @@\n-one\n+must-not-overwrite-race\n',
  });
  agent.approve(racedProposal.taskId, owner);
  const originalOpen = fs.open;
  let injectedConcurrentWrite = false;
  fs.open = async (...args) => {
    const handle = await originalOpen(...args);
    if (!injectedConcurrentWrite && String(args[0]).includes(`.developer-${racedProposal.taskId}.tmp`)) {
      injectedConcurrentWrite = true;
      await fs.writeFile(file, 'concurrent external update\n', 'utf8');
    }
    return handle;
  };
  try {
    await assert.rejects(
      () => agent.apply(racedProposal.taskId, owner, undefined, null, authorizeTestMutation),
      /changed|stale|concurrent/i,
      'A source change during temporary-file staging must abort apply.',
    );
  } finally {
    fs.open = originalOpen;
  }
  assert.equal(injectedConcurrentWrite, true, 'The race must occur after the pre-write snapshot check.');
  assert.equal(
    await fs.readFile(file, 'utf8'),
    'one\ntwo\n',
    'A raced apply must not overwrite the concurrent change and must restore its original snapshot.',
  );
  await fs.writeFile(file, 'one\ntwo\n', 'utf8');
  const tamperedProposal = await agent.createProposal({
    root, ownerWebContentsId, sessionId,
    raw: '--- a/sample.txt\n+++ b/sample.txt\n@@ -1 +1 @@\n-one\n+tampered\n',
  });
  agent.approve(tamperedProposal.taskId, owner);
  const tamperedChange = agent.getTaskForTest(tamperedProposal.taskId);
  tamperedChange.files[0].content = 'unapproved content\n';
  tamperedChange.files[0].path = 'unapproved.txt';
  tamperedChange.raw += '\n';
  await assert.rejects(
    () => agent.apply(tamperedProposal.taskId, owner, undefined, null, authorizeTestMutation),
    /manifest changed after approval/,
  );
  assert.equal(await fs.readFile(file, 'utf8'), 'one\ntwo\n');
  await assert.rejects(() => fs.access(path.join(root, 'unapproved.txt')), { code: 'ENOENT' });
  const expiredProposal = await agent.createProposal({
    root, ownerWebContentsId, sessionId,
    raw: '--- a/sample.txt\n+++ b/sample.txt\n@@ -1 +1 @@\n-one\n+expired\n',
  });
  agent.approve(expiredProposal.taskId, owner);
  agent.getTaskForTest(expiredProposal.taskId).approval.expiresAt = new Date(Date.now() - 1000).toISOString();
  await assert.rejects(
    () => agent.apply(expiredProposal.taskId, owner, undefined, null, authorizeTestMutation),
    /approval has expired/,
  );
  assert.equal(await fs.readFile(file, 'utf8'), 'one\ntwo\n');
  await fs.writeFile(file, 'one\ntwo\n', 'utf8');
  const lineEndingFile = path.join(root, 'crlf.txt');
  await fs.writeFile(lineEndingFile, 'first\r\nsecond\r\n', 'utf8');
  const crlfProposal = await agent.createProposal({
    root, ownerWebContentsId, sessionId,
    raw: '--- a/crlf.txt\n+++ b/crlf.txt\n@@ -1,2 +1,2 @@\n first\n-second\n+updated\n',
  });
  agent.approve(crlfProposal.taskId, owner);
  await agent.apply(crlfProposal.taskId, owner, passingVerification, null, authorizeTestMutation);
  assert.equal(await fs.readFile(lineEndingFile, 'utf8'), 'first\r\nupdated\r\n');
  await agent.undo(crlfProposal.taskId, owner, authorizeTestMutation, true);
  assert.equal(await fs.readFile(lineEndingFile, 'utf8'), 'first\r\nsecond\r\n');
  const binaryFile = path.join(root, 'binary.bin');
  await fs.writeFile(binaryFile, Buffer.from([0x41, 0x00, 0x42]));
  await assert.rejects(() => agent.createProposal({
    root, ownerWebContentsId, sessionId,
    raw: '--- a/binary.bin\n+++ b/binary.bin\n@@ -1 +1 @@\n-old\n+new\n',
  }), /Binary or invalid UTF-8/);
  const largeFile = path.join(root, 'large.txt');
  await fs.writeFile(largeFile, Buffer.alloc(2 * 1024 * 1024 + 1, 0x61));
  await assert.rejects(() => agent.createProposal({
    root, ownerWebContentsId, sessionId,
    raw: '--- a/large.txt\n+++ b/large.txt\n@@ -1 +1 @@\n-old\n+new\n',
  }), /exceeds the 2 MiB/);
  await assert.rejects(() => agent.createProposal({
    root, ownerWebContentsId, sessionId,
    raw: '--- /dev/null\n+++ b/CON.txt\n@@ -0,0 +1,1 @@\n+blocked\n',
  }), /traversal/);
  const externalRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'developer-external-'));
  const externalFile = path.join(externalRoot, 'outside.txt');
  await fs.writeFile(externalFile, 'outside\n', 'utf8');
  const linkedDirectory = path.join(root, 'linked');
  try {
    await fs.symlink(externalRoot, linkedDirectory, process.platform === 'win32' ? 'junction' : 'dir');
    await assert.rejects(() => agent.createProposal({
      root, ownerWebContentsId, sessionId,
      raw: '--- a/linked/outside.txt\n+++ b/linked/outside.txt\n@@ -1 +1 @@\n-outside\n+changed\n',
    }), /Symlink|outside the selected project/);
  } catch (err) {
    if (process.platform === 'win32' && err.code === 'EPERM') {
      // Unprivileged Windows environment cannot create symlink/junction
    } else {
      throw err;
    }
  } finally {
    await fs.rm(externalRoot, { recursive: true, force: true });
  }
  if (process.platform === 'win32') {
    const caseVariantProposal = await agent.createProposal({
      root, ownerWebContentsId, sessionId,
      raw: '--- a/SAMPLE.TXT\n+++ b/SAMPLE.TXT\n@@ -1 +1 @@\n-one\n+ONE\n',
    });
    agent.approve(caseVariantProposal.taskId, owner);
    await agent.apply(caseVariantProposal.taskId, owner, passingVerification, root.toUpperCase(), authorizeTestMutation);
    assert.equal(await fs.readFile(file, 'utf8'), 'ONE\ntwo\n');
    await agent.undo(caseVariantProposal.taskId, owner, authorizeTestMutation, true);
  }
  await fs.writeFile(file, 'one\ntwo\n', 'utf8');
  await assert.rejects(() => agent.createProposal({
    root, ownerWebContentsId, sessionId,
    raw: '--- /dev/null\n+++ b/.env\n@@ -0,0 +1,1 @@\n+blocked\n',
  }), /Sensitive files/);
  await assert.rejects(() => agent.createProposal({
    root, ownerWebContentsId, sessionId,
    raw: '--- /dev/null\n+++ b/.aws/credentials\n@@ -0,0 +1,1 @@\n+blocked\n',
  }), /Sensitive files/);
  await assert.rejects(() => agent.createProposal({
    root, ownerWebContentsId, sessionId, scope: 'subdir',
    raw: '--- a/sample.txt\n+++ b/sample.txt\n@@ -1 +1 @@\n-one\n+outside\n',
  }), /outside the approved scope/);

  await assert.rejects(() => agent.createProposal({ root, ownerWebContentsId, sessionId, raw: '--- a/../escape\n+++ b/../escape\n@@ -1 +1 @@\n-x\n+y\n' }), /traversal|exist|scope/);
  assert.equal(agent.classifyFailure({ timedOut: true }), 'timeout');
  assert.equal(agent.classifyFailure({ exitCode: 1, stderr: 'Access denied' }), 'permission');
  assert.equal(agent.classifyFailure({ exitCode: 1, stderr: 'Syntax error' }), 'compile');
  assert.equal(agent.classifyFailure({ exitCode: 1, stderr: 'module missing' }), 'missing_dependency');
  assert.equal(agent.classifyFailure({ cancelled: true }), 'cancelled');
  assert.equal(agent.STATE_ALIASES.awaiting_approval, 'WAITING_FOR_APPROVAL');
  assert.equal(agent.normalizeCommandResult({ ok: false, script: 'lint', exitCode: 1 }).failure, 'exit');
  assert.equal(agent.normalizeCommandResult({
    ok: true, status: 'BLOCKED', executed: true, exitCode: 0,
  }).ok, false, 'A blocked status cannot be normalized as a successful command result.');
  assert.equal(agent.normalizeCommandResult({
    ok: true, status: 'PASS', executed: false, exitCode: 0,
  }).ok, false, 'A PASS without execution cannot be normalized as success.');
  assert.equal(agent.normalizeCommandResult({
    ok: 'true', status: 'PASS', executed: true, exitCode: 0,
  }).ok, false, 'A truthy non-boolean ok value is malformed.');
  assert.equal(agent.normalizeCommandResult({
    ok: true, status: 'PASS', executed: true, exitCode: 0, success: 'true',
  }).ok, false, 'A malformed success flag cannot establish a passing command.');
  assert.equal(agent.normalizeCommandResult({
    ok: true, status: 'PASS', executed: true, exitCode: 0, evidenceState: 'VERIFIED',
  }).ok, false, 'A caller-supplied evidence state cannot establish a passing command.');
  const staleBlockedStatus = agent.normalizeCommandResult({
    ok: false, status: 'UNVERIFIED', executionBlocked: true, evidenceState: 'NOT_ESTABLISHED',
    executed: false, exitCode: null,
  });
  assert.equal(staleBlockedStatus.status, 'BLOCKED');
  assert.equal(staleBlockedStatus.evidenceState, 'NOT_ESTABLISHED');
  const malformedBlockedError = agent.verificationFailureFromError(
    Object.assign(new Error('Gate denied execution.'), {
      executionBlocked: true,
      executionStatus: 'UNVERIFIED',
      evidenceState: 'NOT_ESTABLISHED',
    }),
    'test',
  );
  assert.equal(malformedBlockedError.status, 'BLOCKED');
  assert.equal(malformedBlockedError.evidenceState, 'NOT_ESTABLISHED');
  const untrustedEvidenceError = agent.verificationFailureFromError(
    Object.assign(new Error('Untrusted failure.'), { evidenceState: 'NOT_ESTABLISHED' }),
    'test',
  );
  assert.equal(untrustedEvidenceError.status, 'UNVERIFIED');
  assert.equal(untrustedEvidenceError.evidenceState, undefined);
  assert.throws(() => agent.commandPolicy('install'), /not permitted/);
  const loop = await agent.executeVerificationLoop({
    run: async () => ({ ok: false, script: 'test', executed: true, exitCode: 1 }),
    diagnose: () => ({ retryable: true, kind: 'transient' }),
  });
  assert.equal(loop.attempts.length, 2);
  const blockedExecutionLoop = await agent.executeVerificationLoop({
    run: async () => ({
      ok: true, status: 'BLOCKED', executionBlocked: true, evidenceState: 'NOT_ESTABLISHED',
      executed: true, exitCode: 0,
    }),
    diagnose: () => ({ retryable: true }),
  });
  assert.equal(blockedExecutionLoop.ok, false);
  assert.equal(blockedExecutionLoop.status, 'BLOCKED');
  assert.equal(blockedExecutionLoop.evidenceState, 'NOT_ESTABLISHED');
  assert.equal(blockedExecutionLoop.attempts.length, 1, 'A blocked result must not retry as if it were a code failure.');
  assert.deepEqual(agent.selectVerificationChecks({ scripts: { test: 'vitest', lint: 'eslint .', deploy: 'echo deploy' } }), ['test', 'lint']);
  assert.deepEqual(agent.extractFailure({ stderr: 'src/app.ts:12:4 test should pass' }), {
    file: 'src/app.ts', line: 12, column: 4, test: null, message: 'src/app.ts:12:4 test should pass',
  });
  const owner2 = { ownerWebContentsId: 21, sessionId: agent.getSession(21) };
  const progress = [];
  let checkRuns = 0;
  let proposalRuns = 0;
  const loopResult = await agent.runEngineeringLoop({
    owner: owner2, checks: ['test'], maxAttempts: 2,
    runCheck: async () => (++checkRuns === 1
      ? { ok: false, script: 'test', exitCode: 1, executed: true, stderr: 'src/app.ts:2:1 expected true' }
      : { ok: true, script: 'test', executed: true, exitCode: 0 }),
    proposeFix: async () => {
      proposalRuns += 1;
      return agent.createProposal({ root, sessionId: owner2.sessionId, ownerWebContentsId: owner2.ownerWebContentsId,
        raw: '--- a/sample.txt\n+++ b/sample.txt\n@@ -1,2 +1,2 @@\n one\n-two\n+three\n' });
    },
    approveFix: (id, owner) => agent.approve(id, owner),
    applyFix: (id, owner) => agent.apply(id, owner, passingVerification, null, authorizeTestMutation),
    onProgress: (event) => progress.push(event.phase),
  });
  assert.equal(loopResult.status, 'PASS');
  assert.equal(proposalRuns, 1);
  assert.ok(progress.includes('diagnosing') && progress.includes('retesting'));
  await fs.writeFile(file, 'one\ntwo\n', 'utf8');
  const noProgress = await agent.runEngineeringLoop({
    owner: owner2, checks: ['test'], maxAttempts: 3,
    runCheck: async () => ({ ok: false, script: 'test', executed: true, exitCode: 1, stderr: 'same failure' }),
    proposeFix: async () => agent.createProposal({ root, sessionId: owner2.sessionId, ownerWebContentsId: owner2.ownerWebContentsId,
      raw: '--- a/sample.txt\n+++ b/sample.txt\n@@ -1,2 +1,2 @@\n one\n-two\n+three\n' }),
    approveFix: (id, owner) => agent.approve(id, owner), applyFix: (id, owner) => agent.apply(id, owner, passingVerification, null, authorizeTestMutation),
  });
  assert.equal(noProgress.status, 'NO_PROGRESS');
  await fs.writeFile(file, 'one\ntwo\n', 'utf8');
  const lifecycleTask = await agent.createProposal({
    root, sessionId: owner2.sessionId, ownerWebContentsId: owner2.ownerWebContentsId,
    raw: '--- a/sample.txt\n+++ b/sample.txt\n@@ -1,2 +1,2 @@\n one\n-two\n+three\n',
  });
  const lifecycleProgress = [];
  let lifecycleRuns = 0;
  const lifecycleResult = await agent.runEngineeringLoop({
    taskId: lifecycleTask.taskId, owner: owner2, checks: ['test'], maxAttempts: 2,
    runCheck: async () => (++lifecycleRuns === 1
      ? { ok: false, script: 'test', exitCode: 1, executed: true, stderr: 'same lifecycle failure' }
      : { ok: true, script: 'test', executed: true, exitCode: 0 }),
    proposeFix: async () => agent.createProposal({
      root, sessionId: owner2.sessionId, ownerWebContentsId: owner2.ownerWebContentsId,
      raw: '--- a/sample.txt\n+++ b/sample.txt\n@@ -1,2 +1,2 @@\n one\n-two\n+three\n',
    }),
    approveFix: (id, owner) => agent.approve(id, owner),
    applyFix: (id, owner) => agent.apply(id, owner, passingVerification, null, authorizeTestMutation),
    onProgress: (event) => lifecycleProgress.push(event.phase),
  });
  assert.equal(lifecycleResult.status, 'PASS');
  const lifecycleSnapshot = agent.getTaskForTest(lifecycleTask.taskId);
  assert.equal(lifecycleSnapshot.state, 'completed');
  assert.equal(lifecycleSnapshot.outcome, 'PASS');
  assert.ok(['verifying', 'retesting', 'complete'].some((phase) => lifecycleProgress.includes(phase)));
  const environmentFailure = await agent.runEngineeringLoop({
    owner: owner2, checks: ['test'], runCheck: async () => ({ ok: false, script: 'test', error: 'spawn failed' }),
    proposeFix: async () => { throw new Error('should not propose'); }, approveFix: async () => {}, applyFix: async () => {},
  });
  assert.equal(environmentFailure.status, 'ENVIRONMENT_FAILURE');
  let blockedFixProposals = 0;
  const blockedEngineeringLoop = await agent.runEngineeringLoop({
    owner: owner2,
    checks: ['test'],
    runCheck: async () => ({
      ok: true, status: 'BLOCKED', executionBlocked: true, evidenceState: 'NOT_ESTABLISHED',
      executed: true, exitCode: 0,
    }),
    proposeFix: async () => {
      blockedFixProposals += 1;
      throw new Error('A blocked check must not lead to a repair proposal.');
    },
    approveFix: async () => {},
    applyFix: async () => {},
  });
  assert.equal(blockedEngineeringLoop.status, 'BLOCKED');
  assert.equal(blockedEngineeringLoop.evidenceState, 'NOT_ESTABLISHED');
  assert.equal(blockedFixProposals, 0);
  const journalRoot = await fs.mkdtemp(path.join(process.cwd(), '.developer-journal-'));
  const journalFile = path.join(journalRoot, 'journal.json');
  const auditFile = path.join(journalRoot, 'audit.jsonl');
  agent.configureDurability({ journalFile, auditFile });
  await fs.writeFile(file, 'one\ntwo\n', 'utf8');
  const durableTask = await agent.createProposal({
    root, sessionId: owner2.sessionId, ownerWebContentsId: owner2.ownerWebContentsId,
    raw: '--- a/sample.txt\n+++ b/sample.txt\n@@ -1,2 +1,2 @@\n one\n-two\n+three\n',
  });
  await agent.flushDurability();
  const eventLines = (await fs.readFile(auditFile, 'utf8')).trim().split(/\r?\n/).map((line) => JSON.parse(line));
  assert.ok(eventLines.length >= 2);
  assert.deepEqual(eventLines.map((event) => event.sequence), [...eventLines.map((event) => event.sequence)].sort((a, b) => a - b));
  assert.ok(!JSON.stringify(eventLines).match(/sk-[A-Za-z0-9]/));
  agent.resetForTest();
  agent.configureDurability({ journalFile, auditFile });
  const restored = await agent.loadJournal();
  assert.ok(restored.loaded >= 1);
  assert.throws(() => agent.getTask(durableTask.taskId, owner2), /not owned/);
  agent.resumeSession(21, owner2.sessionId);
  assert.equal(agent.getTask(durableTask.taskId, owner2).state, 'awaiting_approval');
  assert.throws(
    () => agent.approve(durableTask.taskId, owner2),
    /Request-bound (?:Coding )?authorization is (?:missing or no longer matches|invalid, stale, or mismatched\.)/,
    'A restored task must not reuse request authorization after its in-memory turn context is gone.',
  );
  const interrupted = await agent.createProposal({
    root, sessionId: owner2.sessionId, ownerWebContentsId: owner2.ownerWebContentsId,
    raw: '--- a/sample.txt\n+++ b/sample.txt\n@@ -1,2 +1,2 @@\n one\n-two\n+three\n',
  });
  agent.getTaskForTest(interrupted.taskId).state = 'applying';
  await agent.flushDurability();
  agent.resetForTest();
  agent.configureDurability({ journalFile, auditFile });
  await agent.loadJournal();
  assert.equal(agent.getTaskForTest(interrupted.taskId).state, 'failed');
  agent.resumeSession(21, owner2.sessionId);
  const concurrentTask = await agent.createProposal({
    root, sessionId: owner2.sessionId, ownerWebContentsId: owner2.ownerWebContentsId,
    raw: '--- a/sample.txt\n+++ b/sample.txt\n@@ -1,2 +1,2 @@\n one\n-two\n+three\n',
  });
  agent.approve(concurrentTask.taskId, owner2);
  const applyResults = await Promise.allSettled([
    agent.apply(concurrentTask.taskId, owner2, passingVerification, null, authorizeTestMutation),
    agent.apply(concurrentTask.taskId, owner2, passingVerification, null, authorizeTestMutation),
  ]);
  assert.equal(applyResults.filter((result) => result.status === 'fulfilled').length, 1);
  assert.equal(applyResults.filter((result) => result.status === 'rejected').length, 1);
  const failedAuditPath = path.join(journalRoot, 'audit-directory');
  await fs.mkdir(failedAuditPath);
  agent.configureDurability({ journalFile: null, auditFile: failedAuditPath });
  agent.resetForTest();
  agent.configureDurability({ journalFile: null, auditFile: failedAuditPath });
  const failureTask = await agent.createProposal({
    root, sessionId: owner2.sessionId, ownerWebContentsId: owner2.ownerWebContentsId,
    raw: '--- a/sample.txt\n+++ b/sample.txt\n@@ -1,2 +1,2 @@\n one\n-three\n+four\n',
  });
  await assert.rejects(() => agent.flushDurability(), /audit write failed/);
  await new Promise((resolve) => setTimeout(resolve, 20));
  await fs.rm(journalRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });

  // Phase 1: Structured compiler/linter/LSP diagnostics contract
  const parsedDiags = agent.parseStructuredDiagnostics([
    'src/app.ts(14,7): error TS2322: Type string is not assignable to number.',
    'src/util.rs:8:3: warning: unused variable x',
    '  File "server/src/example.py", line 42',
    '    raise ValueError("bad input")',
    'Parse error: syntax error, unexpected end of file in /app/index.php on line 19',
  ].join('\n'), { source: 'typecheck' });
  assert.equal(parsedDiags.length, 4);
  assert.deepEqual(
    { path: parsedDiags[0].path, line: parsedDiags[0].line, col: parsedDiags[0].col, severity: parsedDiags[0].severity, source: parsedDiags[0].source },
    { path: 'src/app.ts', line: 14, col: 7, severity: 'error', source: 'typecheck' },
  );
  assert.equal(parsedDiags[1].severity, 'warning');
  assert.equal(parsedDiags[2].path, 'server/src/example.py');
  assert.equal(parsedDiags[2].line, 42);
  assert.equal(parsedDiags[3].path, '/app/index.php');
  assert.equal(parsedDiags[3].line, 19);

  const lspDiags = agent.normalizeLspDiagnostics({
    uri: 'file:///workspace/src/main.ts',
    diagnostics: [
      { range: { start: { line: 4, character: 9 } }, severity: 2, source: 'tsserver', message: 'Unused import' },
    ],
  });
  assert.deepEqual(lspDiags, [{
    path: 'workspace/src/main.ts',
    line: 5,
    col: 10,
    severity: 'warning',
    message: 'Unused import',
    source: 'tsserver',
  }]);
  assert.deepEqual(agent.normalizeLspDiagnostics(null), []);

  const failedCheck = await agent.runVerificationChecks({
    checks: ['typecheck'],
    runCheck: async () => ({
      ok: false,
      executed: true,
      exitCode: 2,
      stderr: 'src/app.ts(14,7): error TS2322: Type string is not assignable to number.',
      stdout: '',
    }),
  });
  assert.equal(failedCheck.ok, false);
  assert.equal(failedCheck.structuredDiagnostics.length, 1);
  assert.equal(failedCheck.structuredDiagnostics[0].path, 'src/app.ts');
  assert.equal(failedCheck.diagnosis.structuredDiagnostics.length, 1);
  assert.match(failedCheck.diagnosticsSummary, /src\/app\.ts:14:7 \[error\] TS2322:/);
  assert.equal(failedCheck.diagnosticsSummary, failedCheck.diagnosis.diagnosticsSummary);

  // Optional allow-listed LSP adapter fails closed when unlisted, absent, or throwing
  assert.deepEqual(await agent.collectOptionalLspDiagnostics({ command: 'rm -rf /', lspParams: { uri: 'file:///a.ts', diagnostics: [{ range: { start: { line: 0, character: 0 } }, message: 'nope' }] } }), []);
  assert.deepEqual(await agent.collectOptionalLspDiagnostics({ command: 'pylsp' }), []);
  assert.deepEqual(await agent.collectOptionalLspDiagnostics({ command: 'pylsp', queryFn: async () => { throw new Error('missing'); } }), []);
  const lspAdapterDiags = await agent.collectOptionalLspDiagnostics({
    command: 'typescript-language-server',
    queryFn: async () => ({
      uri: 'file:///workspace/src/b.ts',
      diagnostics: [{ range: { start: { line: 1, character: 2 } }, severity: 1, message: 'Bad type' }],
    }),
  });
  assert.equal(lspAdapterDiags.length, 1);
  assert.equal(lspAdapterDiags[0].line, 2);
  assert.equal(lspAdapterDiags[0].col, 3);
  assert.equal(lspAdapterDiags[0].source, 'typescript-language-server');

  // Bounded live stdio JSON-RPC LSP probe with mock script
  const mockLspScript = path.join(root, 'mock-lsp.cjs');
  await fs.writeFile(mockLspScript, [
    'const send = (obj) => {',
    '  const body = Buffer.from(JSON.stringify(obj), "utf8");',
    '  process.stdout.write(Buffer.concat([Buffer.from(`Content-Length: ${body.length}\\r\\n\\r\\n`, "ascii"), body]));',
    '};',
    'let buf = Buffer.alloc(0);',
    'process.stdin.on("data", (chunk) => {',
    '  buf = Buffer.concat([buf, chunk]);',
    '  while (buf.length > 0) {',
    '    const idx = buf.indexOf("\\r\\n\\r\\n");',
    '    if (idx < 0) break;',
    '    const hdr = buf.slice(0, idx).toString("ascii");',
    '    const m = hdr.match(/Content-Length:\\s*(\\d+)/i);',
    '    if (!m) { buf = buf.slice(idx + 4); continue; }',
    '    const len = Number(m[1]);',
    '    if (buf.length < idx + 4 + len) break;',
    '    const msg = JSON.parse(buf.slice(idx + 4, idx + 4 + len).toString("utf8"));',
    '    buf = buf.slice(idx + 4 + len);',
    '    if (msg.method === "initialize") send({ jsonrpc: "2.0", id: msg.id, result: { capabilities: {} } });',
    '    if (msg.method === "textDocument/didOpen") send({ jsonrpc: "2.0", method: "textDocument/publishDiagnostics", params: { uri: msg.params.textDocument.uri, diagnostics: [{ range: { start: { line: 0, character: 4 } }, severity: 1, message: "Mock syntax error" }] } });',
    '    if (msg.method === "shutdown") send({ jsonrpc: "2.0", id: msg.id, result: null });',
    '    if (msg.method === "exit") process.exit(0);',
    '  }',
    '});',
  ].join('\n'), 'utf8');
  const probedDiags = await agent.collectOptionalLspDiagnostics(root, ['sample.txt'], {
    timeoutMs: 2000,
    _testSpawnSpec: { command: process.execPath, args: [mockLspScript] },
  });
  assert.equal(probedDiags.length, 1);
  assert.equal(probedDiags[0].line, 1);
  assert.equal(probedDiags[0].col, 5);
  assert.equal(probedDiags[0].severity, 'error');
  assert.equal(probedDiags[0].message, 'Mock syntax error');

  // Missing binary fails closed cleanly
  assert.deepEqual(await agent.collectOptionalLspDiagnostics(root, ['sample.txt'], {
    timeoutMs: 500,
    _testSpawnSpec: { command: 'definitely-missing-lsp-bin-xyz', args: [] },
  }), []);

  // Hanging LSP process times out cleanly and kills child
  const hangLspScript = path.join(root, 'hang-lsp.cjs');
  await fs.writeFile(hangLspScript, 'setTimeout(() => {}, 10000);', 'utf8');
  const timedOutDiags = await agent.collectOptionalLspDiagnostics(root, ['sample.txt'], {
    timeoutMs: 200,
    _testSpawnSpec: { command: process.execPath, args: [hangLspScript] },
  });
  assert.deepEqual(timedOutDiags, []);

  // runVerificationChecks merges optional LSP diagnostics into diagnosticsSummary
  const mergedCheck = await agent.runVerificationChecks({
    checks: ['typecheck'],
    workspaceRoot: root,
    changedFilePaths: ['sample.txt'],
    lspOptions: {
      timeoutMs: 2000,
      _testSpawnSpec: { command: process.execPath, args: [mockLspScript] },
    },
    runCheck: async () => ({
      ok: false,
      executed: true,
      exitCode: 2,
      stderr: 'src/app.ts(14,7): error TS2322: Type string is not assignable to number.',
      stdout: '',
    }),
  });
  assert.equal(mergedCheck.ok, false);
  assert.equal(mergedCheck.structuredDiagnostics.length, 2);
  assert.match(mergedCheck.diagnosticsSummary, /src\/app\.ts:14:7 \[error\] TS2322:/);
  assert.match(mergedCheck.diagnosticsSummary, /Mock syntax error/);

  console.log('developer-agent tests passed');
} finally {
  await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
}
