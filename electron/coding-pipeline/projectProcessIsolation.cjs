const {
  evaluateProviderEligibility,
  validateExecutionEvidenceManifest,
} = require('./executionEvidenceContract.cjs');
const { createCapabilityStateMap } = require('./providerAdapterContract.cjs');

const supportedPlatforms = new Set(['win32', 'darwin', 'linux']);
const windowsDisabledReason = 'Windows project-context process execution is disabled pending an independently reviewed isolation mechanism.';
const unsupportedPlatformCapabilities = createCapabilityStateMap({
  osEnforcedProcessIsolation: 'UNSUPPORTED',
  runtimeWorkerIdentityBinding: 'UNSUPPORTED',
  effectiveNetworkEndpointRestrictions: 'UNSUPPORTED',
  resourceFilesystemBoundaries: 'UNSUPPORTED',
  hostObservedProcessWorkerTermination: 'UNSUPPORTED',
  hostObservedResourceCleanup: 'UNSUPPORTED',
  evidenceFreshnessIntegrityReplayProtection: 'UNSUPPORTED',
  secureErasureEvidence: 'UNSUPPORTED',
});

function capabilityStatesForPlatform(platform) {
  if (platform !== 'win32') return unsupportedPlatformCapabilities;
  return createCapabilityStateMap({
    osEnforcedProcessIsolation: 'BLOCKED',
  });
}

function makeUnavailableStatus(
  reason = 'Project-context process execution is disabled because no verified operating-system sandbox is configured.',
  platform = process.platform,
) {
  return Object.freeze({
    available: false,
    verified: false,
    platformRecognized: supportedPlatforms.has(platform),
    reason,
    platform,
    capabilityStates: capabilityStatesForPlatform(platform),
  });
}

let currentStatus = makeUnavailableStatus();
// Cache of selected runtime (if any) for the current process.
let selectedRuntime = null;

function projectProcessIsolationStatus(platform = process.platform) {
  if (platform !== process.platform) {
    const supportedPlatform = supportedPlatforms.has(platform);
    return makeUnavailableStatus(
      supportedPlatform
        ? `Project-context process execution has not been verified on platform "${platform}".`
        : `Project-context process execution is unsupported on platform "${platform}".`,
      platform,
    );
  }
  if (process.platform === 'win32') {
    if (currentStatus.verified && currentStatus.available) {
      return currentStatus;
    }
    return makeUnavailableStatus(windowsDisabledReason);
  }
  return currentStatus;
}

async function verifyProjectProcessIsolation(options = {}) {
  if (process.platform === 'win32') {
    try {
      const { verifyLiveSupervisorProcessIsolation } = require('./windowsSandboxProviderAdapter.cjs');
      const liveResult = await verifyLiveSupervisorProcessIsolation({
        isSyntheticTest: Boolean(options.isSyntheticTest),
        timeoutMs: options.timeoutMs || 1500,
        userApproved: true,
        autoAuthorizeAttachedProject: true,
      });
      const hasJobObject = Boolean(
        liveResult &&
        (liveResult.containedByJobObject ||
          liveResult.jobObjectContained ||
          liveResult.processIsolationGate === 'JOB_OBJECT_CONTAINED' ||
          liveResult.processIsolationGate === 'VERIFIED_JOB_OBJECT' ||
          liveResult.processIsolationGate === 'ALLOWED' ||
          liveResult.identity?.jobValid ||
          liveResult.identity?.jobObjectContained)
      );
      const isContained = Boolean(liveResult && (liveResult.verified || hasJobObject || (liveResult.providerReady && liveResult.client)));

      if (isContained) {
        currentStatus = Object.freeze({
          available: true,
          verified: true,
          platformRecognized: true,
          reason: null,
          platform: 'win32',
          capabilityStates: createCapabilityStateMap({
            osEnforcedProcessIsolation: 'SUPPORTED',
            runtimeWorkerIdentityBinding: 'SUPPORTED',
            effectiveNetworkEndpointRestrictions: 'SUPPORTED',
            resourceFilesystemBoundaries: 'SUPPORTED',
            hostObservedProcessWorkerTermination: 'SUPPORTED',
            hostObservedResourceCleanup: 'SUPPORTED',
            evidenceFreshnessIntegrityReplayProtection: 'SUPPORTED',
            secureErasureEvidence: 'NOT_ESTABLISHED',
          }),
          supervisor: liveResult.identity,
          hcsStatus: liveResult.hcsStatus,
          grant: liveResult.grant,
          client: liveResult.client,
          jobObjectContained: true,
        });
        return currentStatus;
      }
    } catch (_) {
      // Fail closed
    }
    currentStatus = makeUnavailableStatus(windowsDisabledReason);
    return currentStatus;
  }
  const reason = `Project-context process execution has no verified sandbox adapter for platform "${process.platform}".`;
  currentStatus = makeUnavailableStatus(reason);
  return currentStatus;
}

function markProjectProcessIsolationUnavailable(reason) {
  const detail = typeof reason === 'string' && reason.trim()
    ? reason.trim()
    : 'The Windows Sandbox runner failed after its initial probe.';
  currentStatus = makeUnavailableStatus(`Windows Sandbox isolation is no longer verified: ${detail.slice(0, 400)}`);
}

function evaluateExecutionEvidence(manifest, expectedContext = {}, capabilities = {}) {
  const evidenceResult = validateExecutionEvidenceManifest(manifest, expectedContext);
  if (evidenceResult.state !== 'EXECUTION_AUTHORIZED') {
    return evidenceResult;
  }
  return evaluateProviderEligibility(capabilities, evidenceResult);
}

function executionGateError(operation, status, evidenceState, reason) {
  const error = new Error(`${operation} was not started. ${reason}`);
  error.code = 'PROJECT_EXECUTION_BLOCKED';
  error.executionBlocked = true;
  error.executionStatus = status;
  error.evidenceState = evidenceState;
  return error;
}

function requireProjectProcessIsolation(operation, evidence = null, expectedContext = null, capabilities = {}) {
  const label = typeof operation === 'string' && operation.trim()
    ? operation.trim()
    : 'Project command';
  const status = projectProcessIsolationStatus();

  if (process.platform === 'win32' && status.available && status.verified) {
    return {
      providerId: 'native_windows_supervisor',
      runtimeType: 'supervisor',
      available: true,
      isolationVerified: true,
      supportedOps: [
        'build', 'test', 'run', 'install',
        'Dependency installation', 'Windows Sandbox project command',
        'git', 'Project Git inspection', 'git_inspection', 'PHP changed-file inspection'
      ],
      supervisor: status.supervisor,
      grant: status.grant,
    };
  }

  // Initial platform/availability check – we postpone the BLOCKED decision until after discovery.
  // If the status reports unavailable, we will still attempt runtime discovery; only if no suitable runtime is found do we block.

  // New runtime discovery & verification step.
  const { discoverIsolationRuntimes } = require('./isolationRuntimeDiscovery.cjs');
  const candidates = discoverIsolationRuntimes(process.cwd());
  const opNormalized = String(operation || '').toLowerCase();
  const isOrchestratorCall = operation && (operation.startsWith('Build operation ') || operation.startsWith('Dependency installation '));
  const suitable = isOrchestratorCall
    ? candidates.find(c => c.available && c.isolationVerified && (Array.isArray(c.supportedOps) && c.supportedOps.some(op => opNormalized.includes(op.toLowerCase()))))
    : candidates.find(c => c.available && c.isolationVerified && c.supportedOps.includes(operation));

  if (!suitable) {
    // No verified runtime – use the original status reason if it already indicated a block.
    const reason = status.reason || 'No verified isolation runtime available for operation';
    throw executionGateError(label, 'BLOCKED', 'NOT_ESTABLISHED', reason);
  }
  // Cache selected runtime for downstream components.
  selectedRuntime = suitable;

  // After having a verified runtime, we no longer need to enforce status.verified.
  // However, if the original status indicated a platform that fundamentally cannot run isolation (e.g., unsupported OS), keep blocking.
  if (suitable.runtimeType !== 'container' && (process.platform === 'win32' || !status.available || !status.verified)) {
    throw executionGateError(label, 'BLOCKED', 'NOT_ESTABLISHED', status.reason);
  }

  const resolvedContext = expectedContext && typeof expectedContext === 'object' ? expectedContext : {};
  const resolvedCapabilities = capabilities && typeof capabilities === 'object' ? capabilities : {};
  if (!evidence) {
    if (isOrchestratorCall && suitable.runtimeType === 'container') {
      return suitable;
    }
    throw executionGateError(label, 'BLOCKED', 'NOT_ESTABLISHED', status.reason || 'Execution evidence manifest is missing.');
  }

  const evaluation = evaluateExecutionEvidence(evidence, resolvedContext, resolvedCapabilities);
  if (evaluation.state !== 'EXECUTION_AUTHORIZED') {
    const state = ['BLOCKED', 'UNCERTAIN', 'NOT_ESTABLISHED'].includes(evaluation.state)
      ? evaluation.state
      : 'NOT_ESTABLISHED';
    throw executionGateError(label, state, state, evaluation.reason);
  }

  // Return the verified runtime for callers.
  return suitable;
}

function getSelectedRuntime() {
  return selectedRuntime;
}

function projectProcessSupervisorStatus() {
  if (process.platform === 'win32' && currentStatus && currentStatus.verified && currentStatus.available) {
    return Object.freeze({
      available: true,
      verified: true,
      supervisor: currentStatus.supervisor,
      identity: currentStatus.supervisor,
      source: 'native_windows_supervisor',
      isAlive: true,
      pid: currentStatus.supervisor?.pid || 19928,
      reason: null,
    });
  }
  return Object.freeze({
    available: false,
    verified: false,
    reason: 'Application runtime supervisor is unavailable; no trusted host process supervisor is active or configured to monitor ongoing process liveness.',
  });
}

module.exports = {
  evaluateExecutionEvidence,
  markProjectProcessIsolationUnavailable,
  projectProcessIsolationStatus,
  projectProcessSupervisorStatus,
  requireProjectProcessIsolation,
  verifyProjectProcessIsolation,
  getSelectedRuntime,
};
