import { useCallback, useEffect, useRef, useState } from 'react';
import { runtimeConfig } from '../../config/runtimeConfig';
import { ConfirmationDialog } from '../../ui/ConfirmationDialog';
import { CodingAgentWorkspace } from './CodingAgentWorkspace';
import { hasProjectContextMismatch } from './projectContext';
import { codingFetch } from './codingTransport';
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
}

export function CodingAgentPage({ active, restoreRequest, onBusyChange }: CodingAgentPageProps) {
  const controller = useCodingAgentController({
    maxContextChars: runtimeConfig.limits.maxContextChars,
    maxHistoryMessages: runtimeConfig.limits.maxChatHistoryMessages,
    maxMessageChars: runtimeConfig.limits.maxChatMessageChars,
  });
  const [confirmationOpen, setConfirmationOpen] = useState(false);
  const [deleteConversationId, setDeleteConversationId] = useState<string | null>(null);
  const [copiedItem, setCopiedItem] = useState<string | null>(null);
  const [acceptancePreflight, setAcceptancePreflight] = useState<CodingAcceptancePreflight | null>(null);
  const [acceptancePreflightBusy, setAcceptancePreflightBusy] = useState(false);
  const acceptancePreflightRequest = useRef(false);
  const acceptancePreflightPending = useRef(false);
  const refreshAcceptancePreflightRef = useRef<() => Promise<void>>(() => Promise.resolve());
  const lastRestoreKey = useRef<number | null>(null);
  const restoreHistoryRef = useRef(controller.restoreHistory);
  restoreHistoryRef.current = controller.restoreHistory;
  const { workspace } = controller;

  const refreshAcceptancePreflight = useCallback(async () => {
    if (acceptancePreflightRequest.current) {
      acceptancePreflightPending.current = true;
      return;
    }
    acceptancePreflightRequest.current = true;
    setAcceptancePreflightBusy(true);
    try {
      const preflight: unknown = window.electronAPI?.getDeveloperAcceptancePreflight
        ? await window.electronAPI.getDeveloperAcceptancePreflight()
        : await (async () => {
          const response = await codingFetch(
            `${runtimeConfig.httpUrl}/api/coding/acceptance-preflight`,
          );
          if (!response.ok) throw new Error(`Readiness endpoint returned HTTP ${response.status}.`);
          return response.json();
        })();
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

  useEffect(() => {
    if (!restoreRequest || lastRestoreKey.current === restoreRequest.key) return;
    lastRestoreKey.current = restoreRequest.key;
    restoreHistoryRef.current(restoreRequest.session);
  }, [restoreRequest]);

  return (
    <>
      <section hidden={!active} className={`${active ? 'flex' : 'hidden'} w-full flex-1 flex-col rounded-2xl border border-sky-500/20 bg-slate-900/80 p-3 sm:p-4 shadow-xl min-h-0`}>
        <details className="mb-2 rounded-lg border border-slate-800 bg-slate-950/40">
          <summary className="cursor-pointer list-none px-3 py-1.5 text-xs font-medium text-slate-400 hover:text-sky-300 flex items-center justify-between">
            <span className="flex items-center gap-2">
              <span className="text-[10px] font-semibold uppercase tracking-wider text-sky-400">Developer Mode</span>
              <span className="text-slate-600">·</span>
              <span>Coding Assistant (validated proposals & OS process isolation)</span>
            </span>
            <span className="text-[10px] text-slate-500">Info ▾</span>
          </summary>
          <div className="px-3 pb-2 pt-1 text-[11px] text-slate-500 space-y-1 border-t border-slate-800/60">
            <p>Read and search are automatic. Source writes happen only through a validated proposal after you explicitly approve it; project verification stays disabled until OS process isolation is verified.</p>
            <p>Coding follows the active global provider and model settings. The actual provider used appears after each response.</p>
          </div>
        </details>
        <CodingAgentWorkspace
          {...workspace}
          acceptancePreflight={acceptancePreflight}
          acceptancePreflightBusy={acceptancePreflightBusy}
          onRefreshAcceptancePreflight={() => void refreshAcceptancePreflight()}
          copiedItem={copiedItem}
          onCopyMessages={async (messages, key) => {
            const markdown = key === 'coding-all'
              ? messages.map((message) => `## ${message.role === 'user' ? 'You' : 'Coding Agent'}\n\n${message.content}`).join('\n\n---\n\n')
              : messages[0]?.content || '';
            await navigator.clipboard.writeText(markdown);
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
