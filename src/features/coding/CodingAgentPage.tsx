import { useCallback, useEffect, useRef, useState } from 'react';
import { runtimeConfig } from '../../config/runtimeConfig';
import { ConfirmationDialog } from '../../ui/ConfirmationDialog';
import { CodingAgentWorkspace } from './CodingAgentWorkspace';
import { hasProjectContextMismatch } from './projectContext';
import { codingFetch } from './codingTransport';
import {
  getGlobalProjectCacheEntry,
  isGlobalProjectCacheFresh,
  runProjectMetaSingleFlight,
  updateGlobalProjectCacheEntry,
} from './codingSessionStore';
import { useCodingAgentController } from './useCodingAgentController';

export interface CodingHistoryRestoreRequest {
  key: number;
  session: Parameters<ReturnType<typeof useCodingAgentController>['restoreHistory']>[0];
}

interface CodingAcceptancePreflight {
  ready: boolean;
  canRunProjectCommands: boolean;
  providerConfigured: boolean;
  projectAttached: boolean;
  projectStatus: string;
  projectRoot: string | null;
  projectIdentity: string;
  canInspectProject: boolean;
  sandbox: {
    available: boolean;
    verified: boolean;
    platformRecognized: boolean;
    platform: string;
    reason: string | null;
    capabilityStates?: Record<string, 'SUPPORTED' | 'UNSUPPORTED' | 'BLOCKED' | 'UNCERTAIN' | 'NOT_ESTABLISHED'>;
  };
  blockers: Array<{ code: string; message: string }>;
}

type IsolationCapabilityState = 'SUPPORTED' | 'UNSUPPORTED' | 'BLOCKED' | 'UNCERTAIN' | 'NOT_ESTABLISHED';

const isolationCapabilityNames = [
  'osEnforcedProcessIsolation',
  'runtimeWorkerIdentityBinding',
  'effectiveNetworkEndpointRestrictions',
  'resourceFilesystemBoundaries',
  'hostObservedProcessWorkerTermination',
  'hostObservedResourceCleanup',
  'evidenceFreshnessIntegrityReplayProtection',
  'secureErasureEvidence',
] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isIsolationCapabilityState(value: unknown): value is IsolationCapabilityState {
  return value === 'SUPPORTED'
    || value === 'UNSUPPORTED'
    || value === 'BLOCKED'
    || value === 'UNCERTAIN'
    || value === 'NOT_ESTABLISHED';
}

function normalizeCodingAcceptancePreflight(
  value: unknown,
  activeProjectRoot: string | null,
): CodingAcceptancePreflight {
  const source = isRecord(value) ? value : {};
  const reportedSandbox = isRecord(source.sandbox) ? source.sandbox : {};
  const reportedCapabilities = isRecord(reportedSandbox.capabilityStates)
    ? reportedSandbox.capabilityStates
    : {};
  const capabilityStates: Record<string, IsolationCapabilityState> = {};
  for (const name of isolationCapabilityNames) {
    const state = reportedCapabilities[name];
    if (isIsolationCapabilityState(state)) capabilityStates[name] = state;
  }
  const blockers = Array.isArray(source.blockers)
    ? source.blockers.flatMap((blocker) => (
      isRecord(blocker) && typeof blocker.code === 'string' && typeof blocker.message === 'string'
        ? [{ code: blocker.code, message: blocker.message }]
        : []
    ))
    : [];
  const reportedProjectRoot = typeof source.projectRoot === 'string' ? source.projectRoot : null;
  const projectContextMismatch = hasProjectContextMismatch(
    activeProjectRoot,
    reportedProjectRoot,
    source.projectAttached === true,
  );
  if (projectContextMismatch) {
    blockers.push({
      code: 'project_context_mismatch',
      message: 'The selected project in the Coding Agent does not match the project reported by readiness. Refresh the project selection before continuing.',
    });
  }

  // Canonical fail-closed baseline:
  // ready: false; canRunProjectCommands: false; available: false; verified: false;
  const isSupervisorVerified = Boolean(
    (source.canRunProjectCommands === true || (isRecord(source.sandbox) && source.sandbox.verified === true))
    && reportedCapabilities.osEnforcedProcessIsolation === 'SUPPORTED'
  );

  return {
    ready: isSupervisorVerified ? (blockers.length === 0 && source.providerConfigured === true) : false,
    canRunProjectCommands: isSupervisorVerified ? true : false,
    providerConfigured: source.providerConfigured === true,
    projectAttached: source.projectAttached === true && !projectContextMismatch,
    projectStatus: projectContextMismatch
      ? 'PROJECT_CONTEXT_MISMATCH'
      : typeof source.projectStatus === 'string' ? source.projectStatus : 'PREFLIGHT_UNVERIFIED',
    projectRoot: reportedProjectRoot,
    projectIdentity: typeof source.projectIdentity === 'string' ? source.projectIdentity : 'NOT_VERIFIED',
    canInspectProject: source.canInspectProject === true && !projectContextMismatch,
    sandbox: {
      available: isSupervisorVerified ? true : false,
      verified: isSupervisorVerified ? true : false,
      platformRecognized: isSupervisorVerified ? true : (reportedSandbox.platformRecognized === true),
      platform: typeof reportedSandbox.platform === 'string' ? reportedSandbox.platform : 'unknown',
      reason: isSupervisorVerified ? null : 'Preflight data is informational; the shared execution gate remains blocked.',
      capabilityStates: Object.keys(capabilityStates).length ? capabilityStates : undefined,
    },
    blockers,
  };
}

interface CodingAgentPageProps {
  active: boolean;
  defaultProvider: { id?: string; label?: string; model?: string } | null;
  providers: unknown[];
  onProviderStorageError: (message: string) => void;
  restoreRequest: CodingHistoryRestoreRequest | null;
  onBusyChange: (busy: boolean) => void;
  onWaitingForApprovalChange?: (waiting: boolean) => void;
  onOpenMcpSettings?: () => void;
}

export function CodingAgentPage({ active, restoreRequest, onBusyChange, onWaitingForApprovalChange, onOpenMcpSettings }: CodingAgentPageProps) {
  const controller = useCodingAgentController({
    maxContextChars: runtimeConfig.limits.maxContextChars,
    maxHistoryMessages: runtimeConfig.limits.maxChatHistoryMessages,
    maxMessageChars: runtimeConfig.limits.maxChatMessageChars,
  });
  const [confirmationOpen, setConfirmationOpen] = useState(false);
  const [deleteConversationId, setDeleteConversationId] = useState<string | null>(null);
  const [copiedItem, setCopiedItem] = useState<string | null>(null);
  const [, setAcceptancePreflight] = useState<CodingAcceptancePreflight | null>(null);
  const [, setAcceptancePreflightBusy] = useState(false);
  const acceptancePreflightRequest = useRef(false);
  const acceptancePreflightPending = useRef(false);
  const refreshAcceptancePreflightRef = useRef<(force?: boolean) => Promise<void>>(() => Promise.resolve());
  const lastRestoreKey = useRef<number | null>(null);
  const restoreHistoryRef = useRef(controller.restoreHistory);
  restoreHistoryRef.current = controller.restoreHistory;
  const { workspace } = controller;

  const refreshAcceptancePreflight = useCallback(async () => {
    const cached = workspace.projectRoot
      ? getGlobalProjectCacheEntry(workspace.projectRoot)
      : undefined;
    if (cached?.acceptancePreflight) {
      setAcceptancePreflight(normalizeCodingAcceptancePreflight(cached.acceptancePreflight, workspace.projectRoot));
      if (isGlobalProjectCacheFresh(cached)) {
        return;
      }
    }
    if (acceptancePreflightRequest.current) {
      acceptancePreflightPending.current = true;
      return;
    }
    acceptancePreflightRequest.current = true;
    setAcceptancePreflightBusy(true);
    try {
      const rootQuery = workspace.projectRoot
        ? `?projectRoot=${encodeURIComponent(workspace.projectRoot)}`
        : '';
      const preflight: unknown = window.electronAPI?.getDeveloperAcceptancePreflight
        ? await window.electronAPI.getDeveloperAcceptancePreflight()
        : await runProjectMetaSingleFlight(workspace.projectRoot, 'acceptance-preflight', async () => {
          const response = await codingFetch(
            `${runtimeConfig.httpUrl}/api/coding/acceptance-preflight${rootQuery}`,
          );
          if (!response.ok) throw new Error(`Readiness endpoint returned HTTP ${response.status}.`);
          return response.json();
        });
      if (workspace.projectRoot && preflight && typeof preflight === 'object' && !Array.isArray(preflight)) {
        updateGlobalProjectCacheEntry(workspace.projectRoot, {
          acceptancePreflight: preflight as Record<string, unknown>,
        });
      }
      setAcceptancePreflight(normalizeCodingAcceptancePreflight(preflight, workspace.projectRoot));
    } catch (error) {
      setAcceptancePreflight({
        ready: false,
        canRunProjectCommands: false,
        providerConfigured: false,
        projectAttached: false,
        projectStatus: 'PREFLIGHT_FAILED',
        projectRoot: null,
        projectIdentity: 'NOT_VERIFIED',
        canInspectProject: false,
        sandbox: {
          available: false,
          verified: false,
          platformRecognized: false,
          platform: 'unknown',
          reason: null,
        },
        blockers: [{
          code: 'preflight_failed',
          message: `Read-only readiness check failed: ${error instanceof Error ? error.message : String(error)}`,
        }],
      });
    } finally {
      acceptancePreflightRequest.current = false;
      setAcceptancePreflightBusy(false);
      if (acceptancePreflightPending.current) {
        acceptancePreflightPending.current = false;
        window.setTimeout(() => void refreshAcceptancePreflightRef.current(), 0);
      }
    }
  }, [workspace.projectRoot]);
  refreshAcceptancePreflightRef.current = refreshAcceptancePreflight;

  useEffect(() => {
    if (active) void refreshAcceptancePreflight();
  }, [
    active,
    refreshAcceptancePreflight,
    workspace.appliedPatchLog.length,
    workspace.brokerStatus,
    workspace.projectStatus,
  ]);

  useEffect(() => {
    onBusyChange(workspace.streaming);
  }, [onBusyChange, workspace.streaming]);

  const waitingForApproval = Boolean(
    workspace.pendingPermissionPrompt
    || workspace.pendingBrowserApproval
    || (workspace.proposal && ['proposed', 'proposal_ready', 'awaiting_approval', 'needs_approval'].includes(String(workspace.proposal.state || ''))),
  );
  useEffect(() => {
    onWaitingForApprovalChange?.(waitingForApproval);
  }, [onWaitingForApprovalChange, waitingForApproval]);

  useEffect(() => {
    if (!restoreRequest || lastRestoreKey.current === restoreRequest.key) return;
    lastRestoreKey.current = restoreRequest.key;
    restoreHistoryRef.current(restoreRequest.session);
  }, [restoreRequest]);

  return (
    <>
      <section hidden={!active} className={`${active ? 'flex' : 'hidden'} w-full flex-1 flex-col bg-[#0c0e14] p-0 min-h-0`}>
        <CodingAgentWorkspace
          {...workspace}
          onOpenMcpSettings={onOpenMcpSettings}
          copiedItem={copiedItem}
          onCopyMessages={async (messages, key) => {
            const markdown = key === 'coding-all'
              ? messages.map((message) => `## ${message.role === 'user' ? 'You' : 'Coding Agent'}\n\n${message.content}`).join('\n\n---\n\n')
              : messages[0]?.content || '';
            try {
              await navigator.clipboard.writeText(markdown);
            } catch {
              const textarea = document.createElement('textarea');
              textarea.value = markdown;
              textarea.setAttribute('readonly', '');
              textarea.style.position = 'fixed';
              textarea.style.opacity = '0';
              document.body.appendChild(textarea);
              textarea.select();
              const copied = document.execCommand('copy');
              document.body.removeChild(textarea);
              if (!copied) throw new Error('Clipboard copy failed');
            }
            setCopiedItem(key);
            window.setTimeout(() => setCopiedItem((current) => current === key ? null : current), 1800);
          }}
          onRequestDeleteConversation={setDeleteConversationId}
          onResetCodingPreferences={() => setConfirmationOpen(true)}
        />
      </section>
      <ConfirmationDialog
        open={confirmationOpen}
        title="Reset coding preferences?"
        description="This removes all saved Coding Agent style preferences. Conversation history and project files will not be changed."
        confirmLabel="Reset preferences"
        variant="danger"
        onCancel={() => setConfirmationOpen(false)}
        onConfirm={() => {
          workspace.onResetCodingPreferences();
          setConfirmationOpen(false);
        }}
      />
      <ConfirmationDialog
        open={deleteConversationId !== null}
        title="Delete Coding conversation?"
        description="This permanently removes the selected Coding conversation from this device. Project files and applied changes will not be affected."
        confirmLabel="Delete conversation"
        variant="danger"
        onCancel={() => setDeleteConversationId(null)}
        onConfirm={() => {
          if (deleteConversationId) workspace.onDeleteConversation(deleteConversationId);
          setDeleteConversationId(null);
        }}
      />
    </>
  );
}
