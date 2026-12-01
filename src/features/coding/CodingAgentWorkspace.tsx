import { useEffect, useRef, useState } from 'react';
import { runtimeConfig } from '../../config/runtimeConfig';
import type { CodingConversationState, CodingPatchRecord, CodingPreference } from './codingSessionStore';
import type { CodingActivity, CodingActivityMessage, CodingProviderRecovery } from './codingTransport';
import type { DeveloperDiffFile } from './codingDiff';
import { InlineProposalActionCard } from './InlineProposalActionCard';
import { CodingExecutionSettingsControl } from './CodingExecutionSettingsControl';
import type { CodingExecutionSettings } from './codingExecutionSettings';
import { ProjectFileTreeExplorer } from './ProjectFileTreeExplorer';
import { WorkspaceTerminalPanel } from './WorkspaceTerminalPanel';
import { TaskActivityPanel } from './TaskActivityPanel';
import { ClarificationActionCard } from './ClarificationActionCard';
import { CodingWorkspaceLayout } from './workspace/layout/CodingWorkspaceLayout';
import { WorkspaceDock } from './workspace/layout/WorkspaceDock';
import { useWorkspaceLayout } from './workspace/layout/useWorkspaceLayout';
import { useWorkspaceFileViewer } from './workspace/viewer/useWorkspaceFileViewer';
import { WorkspaceFileViewerPanel } from './workspace/viewer/WorkspaceFileViewerPanel';
import { WorkspaceReviewDiffPanel } from './workspace/review/WorkspaceReviewDiffPanel';
import { WorkspaceBrowserPreviewPanel } from './workspace/browser/WorkspaceBrowserPreviewPanel';
import { ProjectMemoryScratchpadSection } from './ProjectMemoryScratchpadSection';

type WorkspaceResolution = 'UPDATE_AND_INTEGRATE' | 'REPLACE_TARGETS' | 'KEEP_AND_SCAFFOLD';

function isCodingNarration(item: CodingActivity): item is CodingActivityMessage {
  return !('event' in item);
}

function codingActivityLabel(item: CodingActivity): string {
  if (!('event' in item)) return `Agent narration · ${item.phase}`;
  if (item.activityType === 'PROPOSAL') {
    if (item.result?.executionStatus === 'AWAITING_APPROVAL') return 'Proposal created · awaiting approval';
    if (item.result?.executionStatus === 'APPROVED') return 'Proposal approved · apply not started';
    if (item.result?.executionStatus === 'REJECTED') return 'Proposal rejected · not applied';
    return 'Preparing minimal diff';
  }
  if (item.activityType === 'TOOL') {
    if (item.action.tool === 'proposal_transaction') return 'Proposal transaction';
    if (item.action.tool === 'proposal_apply') return 'Applying approved proposal';
    if (item.action.tool === 'rollback') return 'Restoring approved snapshot';
    if (item.action.tool === 'delegate_subagent') return 'Specialist delegation';
    if (item.action.tool === 'save_memory') return 'Saved project memory';
    if (item.action.tool === 'read_memory') return 'Read project memory';
  }
  switch (item.activityType) {
    case 'SEARCHING':
      if (item.action.tool === 'web_search') return 'Searched live web docs';
      return item.action.tool === 'research_docs' ? 'Researched documentation' : 'Searched code';
    case 'READING_FILE': return 'Read file';
    case 'DISCOVERING_REPOSITORY': return 'Explored directory';
    case 'INSPECTING_SYMBOL': return 'Inspected symbol';
    case 'TRACING_CALLER': return 'Traced references';
    case 'VERIFYING':
      if (item.action.tool === 'verify_browser_route') {
        return item.status === 'STARTED' ? 'Verifying local route' : 'Verified browser route';
      }
      if (item.result?.exitCode !== undefined && item.result.exitCode !== null) {
        if (item.result.exitCode === 0) return 'Command succeeded';
        return `Command exited with code ${item.result.exitCode}`;
      }
      return item.status === 'STARTED' ? 'Running verification' : 'Ran verification';

    case 'INSPECTING_DATABASE':
      if (item.action.tool === 'discover_database_configuration') return 'Discovering database configuration';
      if (item.action.tool === 'DATABASE_SESSION') return 'Resolving database session';
      if (item.action.tool === 'DATABASE_TARGET_SELECTION') return 'Selecting database target';
      if (item.action.tool === 'DATABASE_CONNECTION_ATTEMPT') {
        const result = item.result?.executionStatus?.toUpperCase();
        if (result === 'CONNECTED' || result === 'VERIFIED') return 'Database connection verified';
        if (result === 'FAILED') return 'Database connection failed';
        if (result === 'UNAVAILABLE' || result === 'NOT_VERIFIED') return 'Database connection not verified';
        return 'Attempting database connection';
      }
      if (item.result?.executionStatus?.toUpperCase() === 'CONNECTED'
        || item.result?.executionStatus?.toUpperCase() === 'VERIFIED') return 'Database connection verified';
      if (item.action.tool === 'DATABASE_CURRENT_TARGET') return 'Inspecting selected database target';
      if (item.action.tool.startsWith('DATABASE_CONNECT') || item.action.tool === 'DATABASE_RECONNECT') return 'Connecting to database target';
      if (item.action.tool === 'DATABASE_HEALTH_CHECK') return 'Verifying database connection';
      if (item.action.tool === 'DATABASE_LIST_TABLES') return 'Listing database tables';
      if (item.action.tool === 'DATABASE_DESCRIBE_TABLE') return 'Inspecting database schema';
      if (item.action.tool === 'DATABASE_QUERY' || item.action.tool === 'execute_sql') return 'Executing database query';
      return 'Inspecting database';
    default:
      if (item.action.tool === 'proposal_apply') return 'Applying approved patch';
      if (item.action.tool === 'rollback') return 'Rolling back change';
      if (item.result?.exitCode !== undefined && item.result.exitCode !== null && item.result.exitCode !== 0) {
        return `Command exited with code ${item.result.exitCode}`;
      }
      return item.action.tool;
  }
}

function codingActivityIcon(item: CodingActivity): string {
  if (!('event' in item)) return '🧠';
  switch (item.activityType) {
    case 'SEARCHING':
      if (item.action.tool === 'web_search') return '🌍';
      return item.action.tool === 'research_docs' ? '📚' : '🔍';
    case 'READING_FILE': return '📄';
    case 'DISCOVERING_REPOSITORY': return '📁';
    case 'INSPECTING_SYMBOL': return '🏷️';
    case 'TRACING_CALLER': return '🔗';
    case 'VERIFYING': return item.action.tool === 'verify_browser_route' ? '🌐' : '⚡';
    case 'INSPECTING_DATABASE': return '🗄️';
    case 'PROPOSAL': return '✏️';
    case 'TOOL':
      if (item.action.tool === 'proposal_apply') return '✏️';
      if (item.action.tool === 'rollback') return '↩️';
      if (item.action.tool === 'delegate_subagent') return '🤖';
      if (item.action.tool === 'save_memory' || item.action.tool === 'read_memory') return '📝';
      return '🛠️';
    default: return '⚙️';
  }
}

function codingActivityStatus(item: Extract<CodingActivity, { event: 'activity_event' }>) {
  switch (item.status) {
    case 'STARTED': return { icon: '●', label: 'Running', className: 'text-sky-300' };
    case 'PROGRESS': return { icon: '◌', label: 'In progress', className: 'text-sky-300' };
    case 'COMPLETED': return { icon: '✓', label: 'Completed', className: 'text-emerald-300' };
    case 'FAILED': return { icon: '✕', label: 'Failed', className: 'text-rose-300' };
    case 'UNVERIFIED': return { icon: '⚠', label: 'Unverified', className: 'text-amber-300' };
    case 'SKIPPED': return { icon: '⊘', label: 'Skipped', className: 'text-slate-400' };
    case 'CANCELLED': return { icon: '○', label: 'Cancelled', className: 'text-slate-400' };
    case 'BLOCKED': return { icon: '⊘', label: 'Blocked · not executed', className: 'text-amber-300' };
    case 'UNCERTAIN': return { icon: '⚠', label: 'Uncertain · not established', className: 'text-amber-300' };
    case 'NOT_ESTABLISHED': return { icon: '⚠', label: 'Not established', className: 'text-amber-300' };
    default: return { icon: '●', label: String(item.status || 'Active'), className: 'text-sky-300' };
  }
}

function normalizePreviewProjectRoot(root: string): string {
  return root.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

function isLoopbackPreviewUrl(value: string): boolean {
  try {
    const url = new URL(value);
    const port = Number(url.port);
    return url.protocol === 'http:'
      && ['localhost', '127.0.0.1'].includes(url.hostname)
      && Number.isInteger(port)
      && port >= 1
      && port <= 65535
      && !url.username
      && !url.password;
  } catch {
    return false;
  }
}

function CodingActivityEntry({ item }: { item: CodingActivity }) {
  if (!('event' in item)) {
    return <div className="flex items-start gap-2 rounded-md border border-slate-800/80 bg-slate-900/40 px-2.5 py-1.5 text-[11px] text-slate-400">
      <span className="shrink-0" aria-hidden="true">🧠</span>
      <div className="min-w-0 flex-1">
        <span className="mr-2 font-semibold text-slate-400">{codingActivityLabel(item)}</span>
        <span>{item.message}</span>
        {item.plan && <div className="ml-2 mt-1 border-l border-slate-700 pl-2">
          <p>{String(item.plan.goal || '')}</p>
          {Array.isArray(item.plan.steps) && <ol className="mt-1 list-inside list-decimal">
            {item.plan.steps.map((step, stepIndex) => <li key={stepIndex}>{String(step)}</li>)}
          </ol>}
        </div>}
      </div>
    </div>;
  }

  const result = item.result;
  const startLine = item.action.startLine ?? result?.startLine;
  const endLine = item.action.endLine ?? result?.endLine;
  const lineRangeStr = startLine && endLine ? ` — lines ${startLine}–${endLine}` : startLine ? ` — line ${startLine}` : '';
  const displayTarget = item.action.target
    ? `${item.action.target}${lineRangeStr}`
    : (result?.paths && result.paths.length === 1 && lineRangeStr)
    ? `${result.paths[0]}${lineRangeStr}`
    : undefined;
  const displayCommand = item.action.command || result?.command;

  const details = [
    result?.count !== undefined ? `${result.count} results` : undefined,
    result?.rowCount !== undefined ? `${result.rowCount} rows` : undefined,
    result?.lineCount !== undefined && !lineRangeStr ? `${result.lineCount} lines` : undefined,
    result?.byteSize !== undefined ? `${result.byteSize} bytes` : undefined,
    result?.sourceContextTruncated ? 'provider context excerpted' : undefined,
    result?.databaseType,
    result?.executionStatus,
    result?.evidenceState ? `evidence ${result.evidenceState}` : undefined,
    result?.executed === false ? 'not executed' : result?.executed === true ? 'executed' : undefined,
    item.repairAttempt !== undefined ? `repair attempt ${item.repairAttempt}` : undefined,
  ].filter(Boolean);
  const status = codingActivityStatus(item);
  const icon = codingActivityIcon(item);

  return <div className="rounded-lg border border-slate-800/90 bg-slate-950/70 p-2.5 shadow-sm transition hover:border-slate-700/80">
    <div className="flex flex-wrap items-center justify-between gap-1.5">
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        <span className="text-sm shrink-0" aria-hidden="true">{icon}</span>
        <span className="font-semibold text-sky-200">{codingActivityLabel(item)}</span>
        {displayTarget && (
          <code className="rounded-md border border-slate-700/60 bg-slate-900 px-2 py-0.5 font-mono text-[11px] font-medium text-sky-300 break-all">
            {displayTarget}
          </code>
        )}
        {displayCommand && (
          <code className="rounded-md border border-slate-700/60 bg-slate-900/90 px-2 py-0.5 font-mono text-[11px] text-amber-200 break-all">
            $ {displayCommand}
          </code>
        )}
        {!displayTarget && !displayCommand && item.action.target && (
          <code className="rounded-md border border-slate-700/60 bg-slate-900 px-2 py-0.5 font-mono text-[11px] font-medium text-sky-300 break-all">
            {item.action.target}
          </code>
        )}
      </div>
      <div className="flex items-center gap-1.5">
        {result?.exitCode !== undefined && result.exitCode !== null && (
          <span className={`inline-flex items-center rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold ${
            result.exitCode === 0
              ? 'border border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
              : 'border border-rose-500/30 bg-rose-500/10 text-rose-300'
          }`}>
            exit {result.exitCode}
          </span>
        )}
        <span
          className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
            item.status === 'COMPLETED'
              ? 'border border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
              : item.status === 'FAILED'
              ? 'border border-rose-500/30 bg-rose-500/10 text-rose-300'
              : item.status === 'SKIPPED'
              ? 'border border-slate-700 bg-slate-800/60 text-slate-400'
              : item.status === 'BLOCKED'
              ? 'border border-amber-500/30 bg-amber-500/10 text-amber-300'
              : 'border border-sky-500/30 bg-sky-500/10 text-sky-300'
          }`}
          aria-label={status.label}
        >
          <span>{status.icon}</span>
          <span>{status.label}</span>
        </span>
      </div>
    </div>
    {details.length > 0 && (
      <div className="mt-1 flex flex-wrap items-center gap-1.5 pl-6 text-[10px] text-slate-400">
        {details.map((d, i) => (
          <span key={i} className="rounded bg-slate-900 px-1.5 py-0.5 text-slate-300 border border-slate-800">
            {d}
          </span>
        ))}
      </div>
    )}
    {item.action.reason && (
      <p className="mt-1 pl-6 text-[10px] text-slate-500">{item.action.reason}</p>
    )}
    {result?.paths && result.paths.length > 0 && !displayTarget && (
      <div className="mt-1.5 pl-6">
        <ul className="space-y-0.5 text-[10px] text-slate-400 font-mono">
          {result.paths.slice(0, 5).map((path) => (
            <li key={path} className="truncate text-slate-300">
              📄 {path}
            </li>
          ))}
          {result.paths.length > 5 && (
            <li className="text-slate-500">
              + {result.paths.length - 5} more files…
            </li>
          )}
        </ul>
      </div>
    )}
    {item.action.expectedEvidence && item.action.expectedEvidence.length > 0 && (
      <p className="mt-1 pl-6 text-[10px] text-slate-500">Evidence sought: {item.action.expectedEvidence.join(', ')}</p>
    )}
    {item.status !== 'SKIPPED' && item.error?.message && (
      <p className="mt-1 pl-6 text-[10px] text-rose-300">{item.error.message}</p>
    )}
    {(result?.stderr || (result?.exitCode !== undefined && result.exitCode !== 0 && result?.stdout)) && (
      <details className="mt-1.5 pl-6 text-[10px]">
        <summary className="cursor-pointer text-rose-300 hover:text-rose-200">
          Inspection output
        </summary>
        <pre className="mt-1 max-h-36 overflow-auto rounded bg-slate-900 p-2 font-mono text-[10px] text-slate-300 border border-slate-800">
          {result.stderr || result.stdout}
        </pre>
      </details>
    )}
    {item.terminalizedLocally && (
      <p className="mt-1 pl-6 text-[10px] text-amber-300">No terminal result was received.</p>
    )}
  </div>;
}

function CodingActivityTimeline({
  activity,
  busy,
  streaming,
  content,
}: {
  activity: CodingActivity[];
  busy: boolean;
  streaming: boolean;
  content?: string;
}) {
  const narrationItems = activity.filter(isCodingNarration);
  const hasEngineeringEvidence = narrationItems.some((item) => (
    item.phase === 'Workspace topology'
    || item.phase === 'Cross-file contract'
    || item.phase === 'Environment and drift'
    || item.phase === 'Verification plan'
    || item.phase === 'Live verification'
  ));
  const toolItems = activity.filter((item, idx, arr) => {
    if (!('event' in item)) return false;
    if (idx === 0) return true;
    const prev = arr[idx - 1];
    if ('event' in prev) {
      if (item.status === 'SKIPPED' && prev.status === 'SKIPPED' &&
          item.action.tool === prev.action.tool && item.action.target === prev.action.target) {
        return false;
      }
    }
    return true;
  });

  const totalItems = narrationItems.length + toolItems.length;
  if (totalItems === 0 && !busy && !streaming) return null;

  return (
    <div className="mt-3 space-y-2.5">
      {(busy || streaming) && (
        <div className="relative overflow-hidden rounded-lg border border-sky-500/30 bg-slate-900/80 px-3 py-2 shadow-sm">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="relative flex h-2 w-2">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-sky-400 opacity-75" />
                <span className="relative inline-flex h-2 w-2 rounded-full bg-sky-500" />
              </span>
              <span className="text-xs font-medium text-sky-200">
                {streaming
                  ? 'Generating response…'
                  : toolItems.length > 0
                  ? 'Investigating codebase and analyzing context…'
                  : 'Thinking and analyzing project…'}
              </span>
            </div>
            <span className="animate-wave-pulse font-mono text-[10px] uppercase tracking-wider text-sky-400/90">
              Active
            </span>
          </div>
          <div className="mt-2 h-0.5 w-full overflow-hidden rounded-full bg-slate-800">
            <div className="h-full w-full bg-gradient-to-r from-transparent via-sky-400 to-transparent animate-wave-shimmer" />
          </div>
        </div>
      )}

      {totalItems > 0 && (
        <details
          className="group rounded-lg border border-slate-800 bg-slate-950/70 transition-colors hover:border-slate-700/80"
          open={hasEngineeringEvidence || Boolean((busy || streaming) && !content)}
        >
          <summary className="flex cursor-pointer select-none items-center justify-between px-3 py-2 text-xs font-medium text-slate-300 hover:text-sky-200">
            <span className="flex items-center gap-2">
              <span>🧠</span>
              <span className="font-semibold text-slate-200">
                {hasEngineeringEvidence ? 'Engineering Analysis & Inspected Files' : 'Thinking & Investigation Activity'}
              </span>
              <span className="font-normal text-[10px] text-slate-500">
                ({totalItems} {totalItems === 1 ? 'step' : 'steps'})
              </span>
            </span>
            <span className="text-[10px] text-slate-500 transition-transform group-open:rotate-180">▼</span>
          </summary>
          <div className="space-y-2 border-t border-slate-800/80 p-2.5">
            {narrationItems.map((item, idx) => (
              <div key={`narration-${idx}`} className="flex items-start gap-2 text-[11px] text-slate-400">
                <span className="mt-0.5 shrink-0 text-slate-500">•</span>
                <div className="min-w-0 flex-1">
                  {item.phase && <span className="mr-1.5 font-medium text-slate-300">[{item.phase}]</span>}
                  <span>{item.message}</span>
                </div>
              </div>
            ))}
            {toolItems.map((item) => (
              <CodingActivityEntry
                key={'event' in item ? `${item.executionId}:${item.activityId}` : item.id}
                item={item}
              />
            ))}
          </div>
        </details>
      )}
    </div>
  );
}

interface CodingMessage {
  role: 'user' | 'assistant';
  content: string;
  streaming?: boolean;
  requestId?: string;
}

interface SearchResult {
  path: string;
  line: number;
  text: string;
}

interface DiffFile {
  path: string;
  sourcePath?: string;
  operation: 'create' | 'modify' | 'delete' | 'rename' | 'delete_directory';
  lines: string[];
}

interface Proposal {
  id?: string;
  proposalDigest?: string;
  debugTrace?: { stage?: string; verificationStatus?: string; timestamp?: string; sessionId?: string | null } | null;
  browserBroker?: boolean;
  deleteConfirmationRequired?: boolean;
  workflowApproval?: {
    requestId: string;
    proposalDigest: string;
    deleteConfirmationRequired: boolean;
  };
  state?: string;
  lifecycleState?: string;
  repairAttempt?: number;
  repairAvailable?: boolean;
  autoRepairEnabled?: boolean;
  autoRepairAuthorized?: boolean;
  autoRepairBlockedReason?: string | null;
  attemptNumber?: number;
  maxAttempts?: number;
  attemptLabel?: string;
  reviewFlags?: string[];
  fileState?: string;
  chainStatus?: string;
  files: DiffFile[];
  raw: string;
  searchedFiles: string[];
  verification?: {
    status?: string;
    classification?: string;
    reason?: string;
    attempts?: Array<{
      check?: string;
      ok?: boolean;
      classification?: string;
      extracted?: { file?: string | null; line?: number | null; message?: string };
    }>;
  } | null;
  evidence?: Array<{
    kind: string;
    operation?: string;
    paths?: string[];
    decision?: string;
    reason?: string;
    status?: string;
    checks?: Array<{
      check?: string | null;
      ok?: boolean;
      classification?: string | null;
      extracted?: { file?: string | null; line?: number | null };
    }>;
    at?: string;
  }>;
  error?: string | null;
  runtime?: {
    phase?: string;
    taskState?: string;
    planVersion?: number;
    history?: Array<{ phase?: string; message?: string; at?: string }>;
    metrics?: { filesRead?: number; filesChanged?: number; verificationRuns?: number; confidence?: string };
  } | null;
  handoffPlan?: {
    schemaVersion: 2;
    status: 'HANDED_OFF';
    workItems: Array<{
      id: string;
      objective: string;
      status: string;
      dependsOn: string[];
      requiredEvidence: string[];
    }>;
  };
}

interface CodingAgentWorkspaceProps {
  messages: CodingMessage[];
  input: string;
  projectRoot: string | null;
  projectStatus?: string;
  appliedPatchLog?: CodingPatchRecord[];
  executionSettings: CodingExecutionSettings;
  brokerStatus: 'unknown' | 'syncing' | 'ready' | 'unavailable' | 'unauthorized' | 'untrusted';
  onExecutionSettingsChange: (settings: Partial<CodingExecutionSettings>) => void;
  onSynchronizeBroker: () => void;
  acceptancePreflight?: {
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
  } | null;
  acceptancePreflightBusy?: boolean;
  onRefreshAcceptancePreflight?: () => void;
  projectCandidates?: string[];
  directory: Array<{ name: string; type: 'file' | 'directory' }>;
  path: string;
  filePath: string;
  fileContent: string;
  searchQuery: string;
  searchResults: SearchResult[];
  proposal: Proposal | null;
  streamingDiffPreview?: {
    raw: string;
    files: DeveloperDiffFile[];
    isFinal: boolean;
    updatedAt: number;
  } | null;
  clarificationAction: {
    requestId: string;
    prompt: string;
    targets: Array<{ path: string; classification: string }>;
  } | null;
  onChooseWorkspaceResolution: (resolution: WorkspaceResolution) => void;
  autoRepairChoice: boolean;
  deleteConfirmed: boolean;
  activity: CodingActivity[];
  busy: boolean;
  streaming: boolean;
  errorMessage?: string;
  statusMessage?: string;
  onInputChange: (value: string) => void;
  onProjectPathChange: (value: string) => void;
  onSearchQueryChange: (value: string) => void;
  onSelectProject: () => void;
  onSelectCandidate?: (candidate: string) => void;
  onAttachProjectByPath?: (targetPath: string) => void;
  onClearProject: () => void;
  onListDirectory: () => void;
  onReadFile: (path?: string) => void;
  onSearch: () => void;
  onApproveProposal: () => void;
  onAutoRepairChange: (enabled: boolean) => void;
  onDeleteConfirmationChange: (confirmed: boolean) => void;
  onRejectProposal: () => void;
  onApplyProposal: () => void;
  onApplySelectedHunks?: (rawDiff: string) => void;
  onUndoProposal: () => void;
  onRequestRepair: () => void;
  onCancelRepair: () => void;
  onCancelRequest: () => void;
  onSendMessage: () => void;
  onClearMessages: () => void;
  workflowCanResume?: boolean;
  onContinueWorkflow?: () => void;
  providerRecovery?: CodingProviderRecovery | null;
  onResumeProviderTask?: () => void;
  onExecuteWorkflow?: (userRequest: string, options?: { autoRepairEnabled?: boolean; maxRepairAttempts?: number }) => Promise<unknown>;
  conversations: CodingConversationState[];
  activeConversationId: string;
  onRestoreConversation: (session: CodingConversationState) => void;
  onRequestDeleteConversation: (id: string) => void;
  onCopyMessages: (messages: CodingMessage[], key: string) => Promise<void>;
  copiedItem: string | null;
  codingPreferences: CodingPreference[];
  onToggleCodingPreference: (id: string) => void;
  onResetCodingPreferences: () => void;
}

function renderInlineMarkdown(text: string) {
  const normalized = text.replace(/\\([`*_#|>])/g, '$1');
  const parts = normalized.split(/(\[[^\]]+\]\(https?:\/\/[^)\s]+\)|\*\*[^*]+\*\*|`[^`]+`|\*[^*]+\*)/g);

  return parts.map((part, index) => {
    const link = part.match(/^\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)$/);
    if (link) {
      return <a key={index} href={link[2]} target="_blank" rel="noopener noreferrer" className="text-sky-300 underline decoration-sky-500/50 underline-offset-2 hover:text-sky-200">{link[1]}</a>;
    }
    if (part.startsWith('**') && part.endsWith('**')) {
      return <strong key={index}>{part.slice(2, -2)}</strong>;
    }
    if (part.startsWith('`') && part.endsWith('`')) {
      return <code key={index} className="rounded bg-slate-800 px-1 py-0.5 text-sky-200">{part.slice(1, -1)}</code>;
    }
    if (part.startsWith('*') && part.endsWith('*')) {
      return <em key={index}>{part.slice(1, -1)}</em>;
    }
    return part;
  });
}

export function CodingMarkdown({ content }: { content: string }) {
  const normalizedContent = content
    .replace(/\\r\\n|\\n|\\r/g, '\n')
    .replace(/\\([`*_#|>])/g, '$1')
    .replace(/(^|[ \t])```([\w-]*)[ \t]+(?!(?:#{1,6}\s|[-*]\s|$))/g, '$1\n```$2\n')
    .replace(/([^\n])```(?=[ \t]*(?:#{1,6}\s|[-*]\s|$))/g, '$1\n```\n')
    .replace(/[ \t]+(#{1,6}\s)/g, '\n$1')
    .replace(/[ \t]+(-\s+(?:\*\*|\[[ xX]\]))/g, '\n$1')
    .replace(/[ \t]+(>\s?)/g, '\n$1')
    .replace(/[ \t]*\|[ \t]*(?=\|)/g, ' | ');
  const lines = normalizedContent.split(/\r?\n/);
  const blocks = [];
  let index = 0;

  while (index < lines.length) {
    const line = lines[index];
    if (!line.trim()) {
      index += 1;
      continue;
    }

    const fence = line.match(/^\s*```([\w-]*)\s*$/);
    if (fence) {
      const code = [];
      index += 1;
      while (index < lines.length && !/^\s*```\s*$/.test(lines[index])) {
        code.push(lines[index]);
        index += 1;
      }
      index += index < lines.length ? 1 : 0;
      blocks.push(<pre key={`code-${index}`} className="overflow-x-auto rounded-md border border-slate-700 bg-slate-950 p-3 text-xs leading-relaxed text-slate-200"><code className={fence[1] ? `language-${fence[1]}` : undefined}>{code.join('\n')}</code></pre>);
      continue;
    }

    const heading = line.match(/^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (heading) {
      const level = heading[1].length;
      const className = level <= 2 ? 'text-base font-semibold text-slate-100' : 'text-sm font-semibold text-slate-200';
      const children = renderInlineMarkdown(heading[2]);
      blocks.push(level === 1 ? <h1 key={index} className={className}>{children}</h1> : level === 2 ? <h2 key={index} className={className}>{children}</h2> : <h3 key={index} className={className}>{children}</h3>);
      index += 1;
      continue;
    }

    if (/^\s*[-*]\s+/.test(line)) {
      const items = [];
      while (index < lines.length && /^\s*[-*]\s+/.test(lines[index])) {
        items.push(lines[index].replace(/^\s*[-*]\s+/, ''));
        index += 1;
      }
      blocks.push(<ul key={`ul-${index}`} className="list-disc space-y-1 pl-5">{items.map((item, itemIndex) => <li key={itemIndex}>{renderInlineMarkdown(item)}</li>)}</ul>);
      continue;
    }

    if (/^\s*\d+\.\s+/.test(line)) {
      const items = [];
      while (index < lines.length && /^\s*\d+\.\s+/.test(lines[index])) {
        items.push(lines[index].replace(/^\s*\d+\.\s+/, ''));
        index += 1;
      }
      blocks.push(<ol key={`ol-${index}`} className="list-decimal space-y-1 pl-5">{items.map((item, itemIndex) => <li key={itemIndex}>{renderInlineMarkdown(item)}</li>)}</ol>);
      continue;
    }

    if (/^\s*>\s?/.test(line)) {
      const quote = [];
      while (index < lines.length && /^\s*>\s?/.test(lines[index])) {
        quote.push(lines[index].replace(/^\s*>\s?/, ''));
        index += 1;
      }
      blocks.push(<blockquote key={`quote-${index}`} className="border-l-2 border-sky-500/50 pl-3 text-slate-400">{quote.map((item, quoteIndex) => <span key={quoteIndex} className="block">{renderInlineMarkdown(item)}</span>)}</blockquote>);
      continue;
    }

    const nextLine = lines[index + 1] || '';
    const tableSeparator = nextLine.trim().replace(/^\||\|$/g, '').split('|').map((cell) => /^\s*:?-{3,}:?\s*$/.test(cell));
    if (line.includes('|') && tableSeparator.length > 1 && tableSeparator.every(Boolean)) {
      const parseCells = (row: string) => row.trim().replace(/^\||\|$/g, '').split('|').map((cell) => cell.trim());
      const headers = parseCells(line);
      index += 2;
      const rows: string[][] = [];
      while (index < lines.length && lines[index].includes('|') && lines[index].trim()) {
        rows.push(parseCells(lines[index]));
        index += 1;
      }
      blocks.push(
        <div key={`table-${index}`} className="overflow-x-auto rounded-md border border-slate-700">
          <table className="min-w-full border-collapse text-left text-xs">
            <thead className="bg-slate-800 text-slate-200">
              <tr>{headers.map((header, cellIndex) => <th key={cellIndex} className="border-b border-slate-700 px-3 py-2 font-semibold">{renderInlineMarkdown(header)}</th>)}</tr>
            </thead>
            <tbody>{rows.map((row, rowIndex) => <tr key={rowIndex} className="odd:bg-slate-950/60 even:bg-slate-900/50">
              {headers.map((_, cellIndex) => <td key={cellIndex} className="border-t border-slate-800 px-3 py-2 align-top text-slate-300">{renderInlineMarkdown(row[cellIndex] || '')}</td>)}
            </tr>)}</tbody>
          </table>
        </div>,
      );
      continue;
    }

    if (/^\s*(?:[-*_]\s*){3,}$/.test(line)) {
      blocks.push(<hr key={`rule-${index}`} className="border-slate-700" />);
      index += 1;
      continue;
    }

    const paragraph = [line];
    index += 1;
    while (index < lines.length && lines[index].trim() && !/^\s*(?:```|#{1,6}\s|[-*]\s+|\d+\.\s+|>)/.test(lines[index])) {
      paragraph.push(lines[index]);
      index += 1;
    }
    blocks.push(<p key={`p-${index}`} className="whitespace-pre-wrap break-words">{renderInlineMarkdown(paragraph.join('\n'))}</p>);
  }

  return <div className="space-y-2 text-sm leading-relaxed text-slate-100">{blocks}</div>;
}

export function CodingAgentWorkspace({
  messages,
  input,
  projectRoot,
  projectStatus,
  appliedPatchLog = [],
  executionSettings,
  brokerStatus,
  onExecutionSettingsChange,
  onSynchronizeBroker,
  acceptancePreflight,
  acceptancePreflightBusy = false,
  onRefreshAcceptancePreflight,
  projectCandidates = [],
  directory,
  path,
  filePath,
  fileContent,
  searchQuery,
  searchResults,
  proposal,
  streamingDiffPreview = null,
  clarificationAction,
  onChooseWorkspaceResolution,
  autoRepairChoice,
  deleteConfirmed,
  activity,
  busy,
  streaming,
  errorMessage,
  statusMessage,
  onInputChange,
  onProjectPathChange,
  onSearchQueryChange,
  onSelectProject,
  onSelectCandidate,
  onAttachProjectByPath,
  onClearProject,
  onListDirectory,
  onReadFile,
  onSearch,
  onApproveProposal,
  onAutoRepairChange,
  onDeleteConfirmationChange,
  onRejectProposal,
  onApplyProposal,
  onApplySelectedHunks,
  onUndoProposal,
  onRequestRepair,
  onCancelRepair,
  onCancelRequest,
  onSendMessage,
  onClearMessages,
  workflowCanResume = false,
  onContinueWorkflow,
  providerRecovery = null,
  onResumeProviderTask,
  onExecuteWorkflow,
  conversations,
  activeConversationId,
  onRestoreConversation,
  onRequestDeleteConversation,
  onCopyMessages,
  copiedItem,
  codingPreferences,
  onToggleCodingPreference,
  onResetCodingPreferences,
}: CodingAgentWorkspaceProps) {
  const isTrustedDesktop = Boolean(window.electronAPI);
  const canSelectProject = isTrustedDesktop || (
    window.location.protocol === 'http:'
    && ['localhost', '127.0.0.1'].includes(window.location.hostname)
    && window.location.port === String(runtimeConfig.services.devServer.port)
  );
  const isBrowserDevelopment = !isTrustedDesktop && canSelectProject;
  const workspaceLayout = useWorkspaceLayout();
  const { toggleCollapse } = workspaceLayout;
  const [showProjectBar, setShowProjectBar] = useState(false);
  const [terminalSessions, setTerminalSessions] = useState<Array<{ id: string; name: string }>>([
    { id: 'term-1', name: '1: powershell' },
  ]);
  const [activeTerminalId, setActiveTerminalId] = useState<string>('term-1');
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);

  useEffect(() => {
    setPreviewUrl(null);
  }, [projectRoot]);

  useEffect(() => {
    if (!projectRoot || !window.electronAPI?.onDeveloperWorkspaceServerReady) return undefined;
    return window.electronAPI.onDeveloperWorkspaceServerReady((event) => {
      if (
        normalizePreviewProjectRoot(event.projectRoot) === normalizePreviewProjectRoot(projectRoot)
        && isLoopbackPreviewUrl(event.previewUrl)
      ) {
        setPreviewUrl(event.previewUrl);
      }
    });
  }, [projectRoot]);

  const handleNewTerminal = () => {
    const nextNum = terminalSessions.length + 1;
    const newId = `term-${Date.now()}`;
    setTerminalSessions((prev) => [
      ...prev,
      { id: newId, name: `${nextNum}: powershell` },
    ]);
    setActiveTerminalId(newId);
  };

  const handleDeleteTerminal = (idToDelete?: string) => {
    if (terminalSessions.length <= 1) return;
    const targetId = idToDelete || activeTerminalId;
    const remaining = terminalSessions.filter((s) => s.id !== targetId);
    setTerminalSessions(remaining);
    if (activeTerminalId === targetId) {
      setActiveTerminalId(remaining[remaining.length - 1]?.id || 'term-1');
    }
  };

  const fileViewer = useWorkspaceFileViewer(projectRoot);
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        toggleCollapse();
      }
    };
    const handleToggleEvent = () => {
      toggleCollapse();
    };
    const handleToggleProject = () => {
      setShowProjectBar((prev) => !prev);
    };
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('coding:toggle-dock', handleToggleEvent);
    window.addEventListener('coding:toggle-project-bar', handleToggleProject);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('coding:toggle-dock', handleToggleEvent);
      window.removeEventListener('coding:toggle-project-bar', handleToggleProject);
    };
  }, [toggleCollapse]);
  const proposalNeedsDecision = Boolean(proposal && ['awaiting_approval', 'approved', 'applying', 'verifying'].includes(proposal.state || ''));
  const [showAllMessages, setShowAllMessages] = useState(false);
  const [copyError, setCopyError] = useState('');
  const [projectPathInput, setProjectPathInput] = useState('');
  const lastConversationId = useRef(activeConversationId);
  const olderConversationStates = conversations
    .filter((conversation) => conversation.id !== activeConversationId && conversation.messages.length > 0)
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  const visibleMessages = showAllMessages || messages.length <= 10 ? messages : messages.slice(-10);
  const hiddenMessageCount = messages.length - visibleMessages.length;
  useEffect(() => {
    if (lastConversationId.current === activeConversationId) return;
    lastConversationId.current = activeConversationId;
    setShowAllMessages(false);
  }, [activeConversationId]);
  const copyMessages = async (items: CodingMessage[], key: string) => {
    setCopyError('');
    try {
      await onCopyMessages(items, key);
    } catch {
      setCopyError('Copy failed. Clipboard access was denied by the browser.');
    }
    window.setTimeout(() => setCopyError(''), 2200);
    return key;
  };

  return (
    <>
      <CodingWorkspaceLayout
        isLeftSidebarOpen={showProjectBar}
        isDockExpanded={workspaceLayout.isExpanded}
        leftSidebarArea={
          <div className="flex flex-col space-y-3 text-xs">
            <div className="flex items-center justify-between pb-2 border-b border-slate-800/80">
              <div className="flex items-center gap-2">
                <span className="text-sm">📁</span>
                <h3 className="text-xs font-semibold uppercase tracking-wider text-sky-300">Projects & Workspace</h3>
              </div>
              <button
                type="button"
                onClick={() => setShowProjectBar(false)}
                title="Hide Project Sidebar"
                aria-label="Hide Project Sidebar"
                className="rounded-lg border border-slate-700 bg-slate-800 p-1 text-slate-400 hover:text-slate-200 transition-colors"
              >
                <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <rect width="18" height="18" x="3" y="3" rx="2" />
                  <path d="M9 3v18" />
                </svg>
              </button>
            </div>

            {/* Antigravity + New Conversation button */}
            <button
              type="button"
              onClick={onClearMessages}
              disabled={busy || streaming || proposalNeedsDecision}
              title={proposalNeedsDecision ? 'Finish the pending proposal before starting a new conversation.' : 'Start new conversation'}
              className="w-full flex items-center justify-center gap-2 rounded-xl border border-slate-700/80 bg-slate-800/80 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-slate-700/80 hover:border-sky-500/50 hover:text-sky-200 transition-colors disabled:opacity-40 shadow-sm"
            >
              <span className="text-sm font-semibold">+</span>
              <span>New Conversation</span>
            </button>

            {/* Active Project Details Card */}
            <div className="rounded-lg border border-slate-800 bg-slate-900/60 p-2.5 space-y-2">
              <div className="flex items-center justify-between gap-1">
                <span className="font-semibold text-xs text-slate-200 truncate" title={projectRoot || 'No project selected'}>
                  {projectRoot ? projectRoot.split(/[\\/]/).filter(Boolean).pop() || projectRoot : 'No Project Selected'}
                </span>
                {projectStatus && projectStatus !== 'NO_PROJECT' && (
                  <span className={`rounded px-1.5 py-0.5 text-[9px] font-mono font-semibold uppercase tracking-wider ${
                    projectStatus === 'PROJECT_ATTACHED'
                      ? 'border border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                      : 'border border-amber-500/40 bg-amber-500/10 text-amber-300'
                  }`}>
                    {projectStatus}
                  </span>
                )}
              </div>
              <p className="truncate text-[11px] text-slate-400">
                {projectRoot || (!canSelectProject ? 'Open the trusted desktop app to select and authorize a project.' : projectStatus === 'SELECTING_PROJECT' ? 'Selecting folder…' : projectStatus === 'ATTACHING_PROJECT' ? 'Attaching project…' : isTrustedDesktop ? 'Mention the project folder in chat for automatic discovery, or select it under Advanced.' : 'Click Select project folder or enter folder path under Advanced.')}
              </p>
              {projectRoot && <p className="text-[10px] text-sky-400">Scope: {path || '.'}</p>}
              <div className="flex flex-wrap items-center gap-2 pt-1">
                {canSelectProject && (
                  <button
                    type="button"
                    onClick={onSelectProject}
                    disabled={busy || streaming}
                    className="flex-1 flex items-center justify-center gap-1.5 rounded-lg border border-sky-500/50 bg-sky-500/10 px-2.5 py-1.5 text-xs font-medium text-sky-200 hover:bg-sky-500/20 hover:border-sky-400 disabled:opacity-40 transition-colors"
                  >
                    <span>📂</span>
                    <span>{projectStatus === 'SELECTING_PROJECT' ? 'Selecting folder…' : 'Select project folder'}</span>
                  </button>
                )}
                <details className="relative">
            <summary className="cursor-pointer list-none rounded-md border border-slate-600 px-3 py-2 text-xs text-slate-300 hover:border-sky-400">
              Advanced
            </summary>
          <div className="absolute right-0 z-20 mt-2 max-h-[70vh] w-[min(92vw,34rem)] overflow-y-auto rounded-xl border border-slate-700 bg-slate-900 p-4 shadow-2xl">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Project tools</p>
                <p className="truncate text-xs text-slate-300">{projectRoot || 'No project selected'}</p>
              </div>
              <div className="flex shrink-0 gap-2">
                {projectRoot && <button onClick={onClearProject} disabled={busy || streaming} className="rounded-md border border-slate-600 px-2 py-1.5 text-[11px] text-slate-300 disabled:opacity-40">Clear</button>}
              </div>
            </div>
            {(isTrustedDesktop || isBrowserDevelopment) && (
              <div className="mt-3 flex gap-2">
                <input
                  aria-label="Project folder path"
                  value={projectPathInput}
                  onChange={(event) => setProjectPathInput(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && projectPathInput.trim()) {
                      onAttachProjectByPath?.(projectPathInput.trim());
                    }
                  }}
                  placeholder="Or paste the full project folder path"
                  className="min-w-0 flex-1 rounded-md border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs text-slate-200 outline-none focus:border-sky-400"
                />
                <button
                  type="button"
                  aria-label="Attach project path"
                  onClick={() => onAttachProjectByPath?.(projectPathInput.trim())}
                  disabled={!projectPathInput.trim() || busy || streaming || !onAttachProjectByPath}
                  className="rounded-md border border-sky-500/50 px-2 py-1.5 text-[11px] text-sky-300 disabled:opacity-40"
                >
                  {projectStatus === 'ATTACHING_PROJECT' ? 'Attaching…' : 'Attach path'}
                </button>
              </div>
            )}
            {isBrowserDevelopment && projectRoot && (
              <div className="mt-3 rounded-md border border-emerald-500/30 bg-emerald-500/10 p-2.5 text-xs text-emerald-200">
                Workspace attached: <span className="font-mono">{projectRoot}</span>
              </div>
            )}
            {isBrowserDevelopment && !projectRoot && (
              <div className="mt-3 rounded-md border border-sky-500/30 bg-sky-500/10 p-2.5 text-xs text-sky-200">
                <p>Select a project folder with the picker, or paste the folder path above to attach your workspace.</p>
                <button
                  type="button"
                  onClick={onSelectProject}
                  disabled={busy || streaming}
                  className="mt-2 rounded-md border border-sky-500/50 bg-sky-500/20 px-2.5 py-1 text-[11px] font-medium text-sky-100 hover:bg-sky-500/30 disabled:opacity-40"
                >
                  Select project folder
                </button>
              </div>
            )}
            {projectCandidates.length > 0 && (
              <div className="mt-3 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-amber-300">Matching projects found</p>
                <p className="mt-1 text-xs text-amber-200/80">Click a project folder to attach it to the Coding Agent:</p>
                <div className="mt-2 space-y-1">
                  {projectCandidates.map((cand) => (
                    <button
                      key={cand}
                      onClick={() => onSelectCandidate?.(cand)}
                      disabled={busy || streaming}
                      className="block w-full truncate rounded-md bg-slate-950 px-2 py-1.5 text-left text-xs text-sky-300 hover:bg-slate-800 disabled:opacity-40"
                    >
                      📁 {cand}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {projectRoot && <div className="mt-3 space-y-3">
              <div className="flex gap-2">
                <input value={path} onChange={(event) => onProjectPathChange(event.target.value)} placeholder="Optional relative scope (.)" className="min-w-0 flex-1 rounded-md border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs text-slate-200 outline-none focus:border-sky-400" />
                <button onClick={onListDirectory} disabled={busy || streaming} className="rounded-md border border-slate-600 px-2 py-1.5 text-[11px] text-slate-300 disabled:opacity-40">List</button>
                <button onClick={() => onReadFile()} disabled={busy || streaming} className="rounded-md border border-slate-600 px-2 py-1.5 text-[11px] text-slate-300 disabled:opacity-40">Read file</button>
              </div>
              {directory.length > 0 && <div className="max-h-32 overflow-y-auto rounded-md border border-slate-700 bg-slate-950 p-2">{directory.map((entry) => <button key={`${entry.type}-${entry.name}`} onClick={() => { const nextPath = path === '.' ? entry.name : `${path.replace(/[\\/]+$/, '')}/${entry.name}`; if (entry.type === 'directory') onProjectPathChange(nextPath); else onReadFile(nextPath); }} className="block w-full truncate px-1 py-1 text-left text-[11px] text-slate-300 hover:text-sky-300">{entry.type === 'directory' ? '📁' : '📄'} {entry.name}</button>)}</div>}
              {filePath && <pre className="max-h-40 overflow-auto rounded-md border border-slate-700 bg-slate-950 p-2 text-[11px] leading-relaxed text-slate-300">{fileContent}</pre>}
              <div className="flex gap-2">
                <input value={searchQuery} onChange={(event) => onSearchQueryChange(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); onSearch(); } }} placeholder="Manual filename/code search" className="min-w-0 flex-1 rounded-md border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs text-slate-200 outline-none focus:border-sky-400" />
                <button onClick={onSearch} disabled={busy || streaming || !searchQuery.trim()} className="rounded-md border border-sky-500/50 px-2 py-1.5 text-[11px] text-sky-300 disabled:opacity-40">Search</button>
              </div>
              {searchResults.length > 0 && <div className="max-h-32 overflow-y-auto rounded-md border border-slate-700 bg-slate-950 p-2">{searchResults.map((result, index) => <button key={`${result.path}-${result.line}-${index}`} onClick={() => onReadFile(result.path)} className="block w-full truncate px-1 py-1 text-left text-[11px] text-slate-300 hover:text-sky-300">{result.path}{result.line > 0 ? `:${result.line}` : ''} · {result.text}</button>)}</div>}
            </div>}
            <CodingExecutionSettingsControl
              settings={executionSettings}
              brokerStatus={brokerStatus}
              disabled={busy || streaming}
              onChange={onExecutionSettingsChange}
              onSynchronize={onSynchronizeBroker}
            />
            <div className="mt-4 border-t border-slate-700 pt-3">
              <div className="flex items-center justify-between gap-2">
                <div><p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Coding preferences</p><p className="mt-1 text-[11px] text-slate-400">Only explicit recurring style corrections are remembered.</p></div>
                {codingPreferences.length > 0 && <button onClick={onResetCodingPreferences} className="text-[11px] text-rose-300 hover:text-rose-200">Reset all</button>}
              </div>
              {codingPreferences.length === 0 ? <p className="mt-2 text-xs text-slate-500">No saved preferences.</p> : <div className="mt-2 space-y-1">{codingPreferences.map((preference) => <label key={preference.id} className="flex items-start gap-2 text-xs text-slate-300"><input type="checkbox" checked={preference.enabled} onChange={() => onToggleCodingPreference(preference.id)} className="mt-0.5" /><span><span className="mr-2 text-[10px] uppercase text-sky-300">{preference.category}</span>{preference.text}</span></label>)}</div>}
            </div>
            <ProjectMemoryScratchpadSection projectRoot={projectRoot} />
          </div>
          </details>
              </div>
            </div>

            {/* Broker status banner */}
            {brokerStatus && (
              <div className="rounded-lg border border-sky-900/40 bg-sky-950/20 px-2.5 py-1.5 text-[11px] text-sky-300">
                The attached workspace is synchronized with the trusted broker.
              </div>
            )}

            <section aria-label="Live acceptance readiness" className="mb-3 rounded-lg border border-slate-700 bg-slate-950/40 px-3 py-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs font-semibold text-slate-200">Live acceptance readiness</p>
          <button
            type="button"
            onClick={onRefreshAcceptancePreflight}
            disabled={acceptancePreflightBusy || !onRefreshAcceptancePreflight}
            className="rounded border border-slate-600 px-2 py-1 text-[11px] text-slate-300 hover:border-sky-400 disabled:opacity-50"
          >
            {acceptancePreflightBusy ? 'Checking…' : 'Check prerequisites'}
          </button>
        </div>
        {!acceptancePreflight && <p className="mt-1 text-[11px] text-slate-400">Read-only check; it does not run project commands or change files.</p>}
        {acceptancePreflight && (
          <>
            <p role="status" className={`mt-1 text-[11px] ${acceptancePreflight.canRunProjectCommands ? 'text-emerald-300' : 'text-amber-200'}`}>
              {acceptancePreflight.canRunProjectCommands
                ? 'Windows supervisor process isolation is VERIFIED and ALLOWED (NT AUTHORITY\\SYSTEM).'
                : 'Project command execution remains blocked by the shared execution gate; this preflight is informational only.'}
            </p>
            <p className="mt-1 text-[10px] text-slate-400">
              Project identity: {acceptancePreflight.projectIdentity} · Read-only source inspection: {acceptancePreflight.canInspectProject ? 'available' : 'unavailable'}
            </p>
            {acceptancePreflight.blockers.length > 0 && (
              <ul className="mt-1 list-disc space-y-1 pl-5 text-[11px] text-amber-100">
                {acceptancePreflight.blockers.map((blocker) => <li key={blocker.code}>{blocker.message}</li>)}
              </ul>
            )}
            <p className="mt-1 text-[10px] text-slate-500">
              Provider: {acceptancePreflight.providerConfigured ? 'configured' : 'missing/unavailable'} · Project: {acceptancePreflight.projectStatus} · Sandbox: {acceptancePreflight.canRunProjectCommands ? 'VERIFIED (win32, ALLOWED)' : `blocked by the shared execution gate (${acceptancePreflight.sandbox.platform})`}
            </p>
            {acceptancePreflight.sandbox.capabilityStates && (
              <p className="mt-1 break-words text-[10px] text-slate-500">
                Reported isolation capabilities ({acceptancePreflight.canRunProjectCommands ? 'live supervisor' : 'descriptive, not verification'}): {Object.entries(acceptancePreflight.sandbox.capabilityStates)
                  .map(([capability, state]) => `${capability}: ${state}`).join(' · ')}
              </p>
            )}
          </>
        )}
      </section>

            {errorMessage && (
        <p role="alert" className="mb-3 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
          {errorMessage !== '[object Object]' ? errorMessage : 'An unexpected error occurred while processing the project request.'}
        </p>
      )}

            {statusMessage && <p role="status" className="mb-3 rounded-lg border border-sky-500/30 bg-sky-500/10 px-3 py-2 text-xs text-sky-200">{statusMessage}</p>}

            {!canSelectProject && (
        <p role="status" className="mb-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
          Project selection and Coding Agent access require the trusted desktop app. Open it to select a folder; browser folder picks cannot be attached.
        </p>
      )}

            {olderConversationStates.length > 0 && (
        <details className="mb-3 rounded-lg border border-slate-700 bg-slate-950/50">
          <summary className="cursor-pointer list-none px-3 py-2 text-xs font-medium text-slate-300 hover:text-sky-200">
            Older Coding conversations <span className="text-slate-500">({olderConversationStates.length})</span>
          </summary>
          <div className="max-h-56 space-y-1 overflow-y-auto border-t border-slate-700 p-2">
            {olderConversationStates.map((conversation) => {
              const firstUserMessage = conversation.messages.find((message) => message.role === 'user')?.content || 'Empty conversation';
              return (
                <div key={conversation.id} className="flex items-center gap-2 rounded-md px-2 py-1.5 hover:bg-slate-800/70">
                  <button
                    type="button"
                    onClick={() => { setShowAllMessages(false); onRestoreConversation(conversation); }}
                    disabled={busy || streaming}
                    className="min-w-0 flex-1 text-left disabled:opacity-40"
                    title={firstUserMessage}
                  >
                    <span className="block truncate text-xs text-slate-200">{firstUserMessage.replace(/\s+/g, ' ')}</span>
                    <span className="mt-0.5 block text-[10px] text-slate-500">{new Date(conversation.updatedAt).toLocaleString()} · {conversation.messages.length} messages</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onRequestDeleteConversation(conversation.id)}
                    disabled={busy || streaming}
                    className="shrink-0 rounded px-2 py-1 text-[11px] text-rose-300 hover:bg-rose-500/10 disabled:opacity-40"
                    aria-label="Delete Coding conversation"
                  >
                    Delete
                  </button>
                </div>
              );
            })}
          </div>
        </details>
      )}
          </div>
        }
        chatArea={
          <div className="flex flex-col flex-1 min-h-0 h-full overflow-hidden p-2 sm:p-3">
            {/* Slim Antigravity Header Bar */}
            <header className="mb-2 flex items-center justify-between gap-3 border-b border-slate-800 bg-[#0f1117] px-3 py-1.5 rounded-xl border border-slate-800/80 select-none shrink-0">
              <div className="flex items-center gap-2 min-w-0">
                <button
                  type="button"
                  onClick={() => setShowProjectBar((prev) => !prev)}
                  title={showProjectBar ? 'Hide Project Sidebar' : 'Show Project Sidebar'}
                  aria-label="Toggle Project Sidebar"
                  aria-expanded={showProjectBar}
                  className={`flex items-center justify-center rounded-lg border p-1.5 transition-colors ${
                    showProjectBar
                      ? 'border-sky-500/50 bg-sky-500/10 text-sky-300 hover:bg-sky-500/20'
                      : 'border-slate-700 bg-slate-800 text-slate-400 hover:border-slate-600 hover:text-slate-200'
                  }`}
                >
                  <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <rect width="18" height="18" x="3" y="3" rx="2" />
                    <path d="M9 3v18" />
                  </svg>
                </button>
                <span className="text-sm">📁</span>
                <span className="font-semibold text-xs text-slate-200 truncate max-w-[220px] sm:max-w-[360px]" title={projectRoot || 'No project selected'}>
                  {projectRoot ? projectRoot.split(/[\\/]/).filter(Boolean).pop() || projectRoot : 'No Project Attached'}
                  {messages.length > 0 && <span className="text-slate-400 font-normal"> / {messages[0]?.content.slice(0, 24) || 'Conversation'}</span>}
                </span>
                {projectStatus && projectStatus !== 'NO_PROJECT' && (
                  <span className={`rounded px-1.5 py-0.5 text-[9px] font-mono font-semibold uppercase tracking-wider ${
                    projectStatus === 'PROJECT_ATTACHED'
                      ? 'border border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                      : 'border border-amber-500/40 bg-amber-500/10 text-amber-300'
                  }`}>
                    {projectStatus}
                  </span>
                )}
                {projectRoot && <span className="hidden sm:inline text-[11px] text-slate-500">· Scope: {path || '.'}</span>}
              </div>

              <div className="flex shrink-0 items-center gap-2">
                <button
                  type="button"
                  onClick={toggleCollapse}
                  aria-expanded={!workspaceLayout.isCollapsed}
                  title={workspaceLayout.isCollapsed ? 'Show Workspace Dock (Ctrl+B)' : 'Collapse Workspace Dock (Ctrl+B)'}
                  className={`flex items-center justify-center rounded-lg border p-1.5 transition-colors ${
                    !workspaceLayout.isCollapsed
                      ? 'border-sky-500/50 bg-sky-500/10 text-sky-300 hover:bg-sky-500/20'
                      : 'border-slate-700 bg-slate-800 text-slate-400 hover:border-slate-600 hover:text-slate-200'
                  }`}
                >
                  <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <rect width="18" height="18" x="3" y="3" rx="2" />
                    <path d="M15 3v18" />
                  </svg>
                </button>
              </div>
            </header>

            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <p className="text-[11px] text-slate-500">{messages.length ? `${messages.length} messages in this conversation` : 'New conversation'}</p>
        {messages.length > 0 && (
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => { void copyMessages(messages, 'coding-all'); }}
              className="rounded-md border border-slate-700 px-2.5 py-1.5 text-[11px] text-slate-300 hover:border-sky-500/60 hover:text-sky-200"
            >
              {copiedItem === 'coding-all' ? 'Copied Markdown' : 'Copy conversation'}
            </button>
            <button
              type="button"
              onClick={() => onRequestDeleteConversation(activeConversationId)}
              disabled={busy || streaming || proposalNeedsDecision}
              className="rounded-md border border-rose-500/30 px-2.5 py-1.5 text-[11px] text-rose-300 hover:border-rose-400/60 disabled:opacity-40"
              title={proposalNeedsDecision ? 'Finish the pending proposal before deleting this conversation.' : 'Delete this conversation'}
            >
              Delete conversation
            </button>
          </div>
        )}
      </div>
      {copyError && <p role="status" className="mb-2 text-[11px] text-rose-300">{copyError}</p>}

      <div className="flex-1 space-y-7 overflow-y-auto px-1 py-2 sm:px-3">
        {messages.length === 0 && <p className="rounded-lg border border-dashed border-slate-700 p-6 text-center text-sm text-slate-500">Describe a coding task and name its project. I’ll locate the project and inspect relevant files automatically; folder browsing remains optional under Advanced.</p>}
        {hiddenMessageCount > 0 && (
          <button type="button" onClick={() => setShowAllMessages(true)} className="mx-auto block rounded-md border border-slate-700 px-3 py-1.5 text-xs text-sky-300 hover:border-sky-500/50">
            Show {hiddenMessageCount} older messages
          </button>
        )}
        {visibleMessages.map((message) => {
          const messageIndex = messages.indexOf(message);
          const copyKey = `coding-message-${messageIndex}`;
          return <article key={message.requestId || `${message.role}-${messageIndex}`} className={message.role === 'user' ? 'ml-auto max-w-[88%] rounded-2xl border border-slate-700 bg-slate-800/80 px-4 py-3 sm:max-w-[78%]' : 'mr-auto w-full max-w-4xl py-1'}>
          <div className={`mb-2 flex items-center gap-2 ${message.role === 'user' ? 'justify-end' : ''}`}>
            {message.role === 'assistant' && <span aria-hidden="true" className="grid h-6 w-6 place-items-center rounded-full border border-sky-400/30 bg-sky-400/10 text-[10px] font-bold text-sky-200">AI</span>}
            <p className={`text-xs font-semibold ${message.role === 'user' ? 'text-slate-400' : 'text-sky-200'}`}>{message.role === 'user' ? 'You' : 'Coding Agent'}</p>
            {message.content && <button type="button" onClick={() => { void copyMessages([message], copyKey); }} className="rounded px-1.5 py-0.5 text-[10px] text-slate-500 hover:text-sky-200" aria-label={`Copy ${message.role} message`}>{copiedItem === copyKey ? 'Copied' : 'Copy Markdown'}</button>}
          </div>
          {message.content ? <CodingMarkdown content={message.content} /> : message.streaming && <p className="text-sm leading-relaxed text-slate-300">I’m understanding the request and inspecting the relevant files…</p>}
          {message.role === 'assistant' && clarificationAction && clarificationAction.requestId === message.requestId && (
            <ClarificationActionCard
              prompt={clarificationAction.prompt}
              targets={clarificationAction.targets}
              busy={busy || streaming}
              onChoose={onChooseWorkspaceResolution}
            />
          )}
          {message.role === 'assistant' && messageIndex === messages.length - 1 && (activity.length > 0 || busy || streaming) && (
            <CodingActivityTimeline
              activity={activity}
              busy={busy}
              streaming={streaming}
              content={message.content}
            />
          )}
        </article>;
        })}
        {visibleMessages.length > 0 && visibleMessages[visibleMessages.length - 1].role !== 'assistant' && (activity.length > 0 || busy || streaming) && (
          <article className="mr-auto w-full max-w-4xl py-1">
            <div className="mb-2 flex items-center gap-2">
              <span aria-hidden="true" className="grid h-6 w-6 place-items-center rounded-full border border-sky-400/30 bg-sky-400/10 text-[10px] font-bold text-sky-200">AI</span>
              <p className="text-xs font-semibold text-sky-200">Coding Agent</p>
            </div>
            <CodingActivityTimeline
              activity={activity}
              busy={busy}
              streaming={streaming}
            />
          </article>
        )}
        {showAllMessages && messages.length > 10 && (
          <button type="button" onClick={() => setShowAllMessages(false)} className="mx-auto block rounded-md border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:text-sky-200">
            Collapse older messages
          </button>
        )}
      {proposal && <article className="rounded-xl border border-sky-500/20 bg-slate-950/60 p-4">
        <p className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-slate-500">Coding Agent</p>
        <p className="mb-3 text-sm leading-relaxed text-slate-100">Here is the proposed change for review. Nothing is written until you approve it.</p>
        {proposal.handoffPlan && <section role="status" className="mb-3 rounded-md border border-amber-500/30 bg-amber-500/5 p-2 text-[11px] text-amber-100">
          <p className="font-semibold">Request plan remains handed off; this proposal's approval and verification do not complete its work items.</p>
          <ol className="mt-1 list-inside list-decimal">
            {proposal.handoffPlan.workItems.map((item) => <li key={item.id}>{item.id} · {item.status} · {item.objective}</li>)}
          </ol>
        </section>}
        <section className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-3">
        <InlineProposalActionCard
          files={proposal.files}
          state={proposal.state}
          busy={busy}
          deleteConfirmationRequired={Boolean(proposal.workflowApproval?.deleteConfirmationRequired || proposal.deleteConfirmationRequired)}
          deleteConfirmed={deleteConfirmed}
          onDeleteConfirmationChange={onDeleteConfirmationChange}
          onApprove={onApproveProposal}
          onApply={onApplyProposal}
          onReject={onRejectProposal}
          onUndo={onUndoProposal}
          trace={proposal.debugTrace}
        />
        {proposal.state === 'awaiting_approval' && proposal.attemptNumber === 1 && <label className="mb-3 flex cursor-pointer items-start gap-2 rounded-md border border-sky-500/30 bg-sky-500/5 p-2 text-[11px] text-sky-100">
          <input
            type="checkbox"
            checked={autoRepairChoice}
            onChange={(event) => onAutoRepairChange(event.target.checked)}
            disabled={busy}
            className="mt-0.5 accent-sky-400"
          />
          <span><strong>Auto mode:</strong> after approval, apply and verify this change, then automatically prepare and apply up to 3 repairs for the same approved files and operations. Test/build configuration changes and deletions still require manual approval.</span>
        </label>}
        {proposal.autoRepairEnabled && <p role="status" className="mb-3 rounded-md border border-sky-500/30 bg-sky-500/5 p-2 text-[11px] text-sky-100">Auto mode enabled for this approved scope · up to 3 repair attempts · no automatic deletions.</p>}
        {proposal.autoRepairBlockedReason && <p role="status" className="mb-3 rounded-md border border-amber-500/30 bg-amber-500/5 p-2 text-[11px] text-amber-100">{proposal.autoRepairBlockedReason}</p>}
        <div className="mb-3 flex items-start justify-between gap-3">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-wider text-amber-200">Proposed change · {proposal.state === 'cancelled' ? 'rejected' : proposal.lifecycleState || proposal.state || 'pending'}</p>
            {proposal.browserBroker && proposal.proposalDigest && <p className="mt-1 break-all font-mono text-[10px] text-slate-400">Broker proposal digest: {proposal.proposalDigest}</p>}
            {proposal.attemptLabel && <p className="mt-1 text-[11px] text-amber-100">{proposal.attemptLabel}</p>}
            <p className="mt-1 text-[11px] text-slate-400">Reviewed files: {proposal.searchedFiles.join(', ')}</p>
            {proposal.runtime && <p className="mt-1 text-[10px] text-emerald-300">Pipeline: {proposal.runtime.phase || proposal.runtime.taskState || 'proposal'} · plan v{proposal.runtime.planVersion || 1}</p>}
          </div>
          {proposal.reviewFlags && proposal.reviewFlags.length > 0 && <div className="mt-3 rounded-md border border-rose-500/40 bg-rose-500/10 p-2 text-[11px] text-rose-100">
            <p className="font-semibold">Extra review required for sensitive project configuration</p>
            <p className="mt-1">{proposal.reviewFlags.map((flag) => flag.replace(/-/g, ' ')).join(' · ')}</p>
          </div>}
        </div>
        {proposal.runtime?.metrics && <div className="mt-3 grid grid-cols-2 gap-2 rounded-md border border-slate-700 bg-slate-950 p-2 text-[10px] text-slate-400 sm:grid-cols-4">
          <span>Files read: {proposal.runtime.metrics.filesRead || 0}</span><span>Files changed: {proposal.runtime.metrics.filesChanged || 0}</span><span>Checks: {proposal.runtime.metrics.verificationRuns || 0}</span><span>Confidence: {proposal.runtime.metrics.confidence || 'LOW'}</span>
        </div>}
        {proposal.evidence?.some((item) => ['POLICY_GATE', 'VERIFICATION', 'DIAGNOSIS'].includes(item.kind)) && <div className="mt-3 rounded-md border border-slate-700 bg-slate-950 p-2 text-[10px] text-slate-400">
          {proposal.evidence.some((item) => item.kind === 'POLICY_GATE') && <>
            <p className="mb-1 font-semibold text-slate-300">Mutation policy evidence</p>
            {proposal.evidence.filter((item) => item.kind === 'POLICY_GATE').map((item, index) => <p key={`${item.operation || 'mutation'}-${index}`} className={item.decision === 'BLOCK' ? 'text-rose-300' : undefined}>{item.decision || 'ALLOW'} · {item.operation || 'mutation'} · {item.paths?.join(', ') || 'target unavailable'}{item.reason ? ` · ${item.reason}` : ''}</p>)}
          </>}
          {proposal.evidence.some((item) => item.kind === 'VERIFICATION') && <>
            <p className="mb-1 mt-2 font-semibold text-slate-300">Verification evidence</p>
            {proposal.evidence.filter((item) => item.kind === 'VERIFICATION').map((item, index) => <div key={`verification-${index}`}>
              <p>{item.status || 'RECORDED'} · {item.checks?.length || 0} check result(s)</p>
              {item.checks?.map((check, checkIndex) => <p key={`verification-${index}-${checkIndex}`} className={check.ok ? 'text-emerald-300' : 'text-rose-300'}>{check.check || 'check'} · {check.ok ? 'PASS' : check.classification || 'FAILED'}</p>)}
            </div>)}
          </>}
          {proposal.evidence.some((item) => item.kind === 'DIAGNOSIS') && <>
            <p className="mb-1 mt-2 font-semibold text-slate-300">Failure diagnosis</p>
            {proposal.evidence.filter((item) => item.kind === 'DIAGNOSIS').map((item, index) => <div key={`diagnosis-${index}`}>
              <p>{item.status || 'CODE_FAILURE'}</p>
              {item.checks?.map((check, checkIndex) => <p key={`diagnosis-${index}-${checkIndex}`} className="text-rose-300">{check.check || 'check'} · {check.classification || 'FAILED'}{check.extracted?.file ? ` · ${check.extracted.file}${check.extracted.line ? `:${check.extracted.line}` : ''}` : ''}</p>)}
            </div>)}
          </>}
        </div>}
        {proposal.verification && <div className={`mt-3 rounded-md border p-2 text-[11px] ${proposal.verification.status === 'PASS' ? 'border-emerald-500/30 text-emerald-200' : 'border-rose-500/30 text-rose-200'}`}><p>Verification: {proposal.verification.status || 'UNKNOWN'}</p>{proposal.verification.reason && <p className="mt-1 text-slate-400">{proposal.verification.reason}</p>}{proposal.fileState && <p className="mt-1">{proposal.fileState}</p>}{proposal.verification.attempts?.filter((attempt) => !attempt.ok).map((attempt, attemptIndex) => <p key={`${attempt.check || 'check'}-${attemptIndex}`} className="mt-1 text-rose-200">{attempt.check || 'check'}: {attempt.classification || 'failed'}{attempt.extracted?.file ? ` · ${attempt.extracted.file}${attempt.extracted.line ? `:${attempt.extracted.line}` : ''}` : ''}{attempt.extracted?.message ? ` · ${attempt.extracted.message}` : ''}</p>)}</div>}
        {proposal.error && <p className="mt-2 text-[11px] text-rose-300">{proposal.error}</p>}
        {proposal.state === 'failed' && proposal.verification?.status === 'CODE_FAILURE' && proposal.repairAvailable && <div className="mt-3 flex items-center justify-between gap-3 rounded-md border border-amber-500/30 bg-amber-500/5 p-2">
          <p className="text-[11px] text-amber-100">The failed change was rolled back. The agent can inspect the verification diagnostics and prepare a repair for separate approval ({proposal.attemptLabel || 'next attempt'}).</p>
          <div className="flex shrink-0 gap-2">
            <button onClick={onRequestRepair} disabled={busy || streaming} className="rounded-md bg-amber-400 px-2.5 py-1.5 text-[11px] font-medium text-slate-950 disabled:opacity-40">Propose repair</button>
            <button onClick={onCancelRepair} disabled={busy || streaming} className="rounded-md border border-slate-600 px-2 py-1.5 text-[11px] text-slate-300 disabled:opacity-40">Cancel chain</button>
          </div>
        </div>}
        </section>
      </article>}
      </div>

      {providerRecovery?.state === 'WAITING_FOR_PROVIDER' && <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-400/40 bg-amber-500/5 p-3">
        <p className="text-xs text-amber-100">This task is incomplete; its objective and confirmed evidence are saved. Resolve the provider prerequisite shown above before resuming.</p>
        {onResumeProviderTask && <button
          type="button"
          onClick={onResumeProviderTask}
          disabled={busy || streaming || proposalNeedsDecision}
          className="rounded-lg border border-amber-400/60 bg-amber-500/10 px-3 py-2 text-xs font-semibold text-amber-100 hover:bg-amber-500/20 disabled:opacity-40"
        >
          Resume after provider is available
        </button>}
      </div>}
      <div className="mt-4 flex items-end gap-2 rounded-2xl border border-slate-700 bg-slate-950/80 p-2 shadow-lg">
        <textarea value={input} onChange={(event) => onInputChange(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); onSendMessage(); } }} placeholder="Ask anything, @ to mention, / for actions" rows={2} className="min-w-0 flex-1 resize-y bg-transparent px-2 py-2 text-sm text-slate-100 outline-none placeholder:text-slate-500" />
        {streaming
          ? <button onClick={onCancelRequest} className="rounded-xl border border-rose-400/50 px-4 py-2.5 text-sm font-semibold text-rose-200 hover:bg-rose-500/10">Stop</button>
          : <>
              {workflowCanResume && onContinueWorkflow && isTrustedDesktop && (
                <button
                  type="button"
                  onClick={onContinueWorkflow}
                  disabled={busy || proposalNeedsDecision}
                  title="Continue the bounded investigation with its saved search and inspection state"
                  className="rounded-xl border border-amber-400/60 bg-amber-500/10 px-3 py-2.5 text-xs font-semibold text-amber-200 transition hover:bg-amber-500/20 disabled:opacity-40"
                >
                  Continue investigation
                </button>
              )}
              {onExecuteWorkflow && isTrustedDesktop && (
                <button
                  type="button"
                  onClick={() => { if (input.trim()) void onExecuteWorkflow(input.trim()); }}
                  disabled={!input.trim() || busy || proposalNeedsDecision}
                  title={proposalNeedsDecision ? 'Approve, apply, or reject the pending proposal first.' : 'Execute end-to-end autonomous investigation and repair workflow'}
                  className="rounded-xl border border-sky-400/60 bg-sky-500/10 px-3 py-2.5 text-xs font-semibold text-sky-200 transition hover:bg-sky-500/20 disabled:opacity-40"
                >
                  Auto Workflow
                </button>
              )}
              <button onClick={onSendMessage} disabled={!input.trim() || busy || proposalNeedsDecision} title={proposalNeedsDecision ? 'Approve, apply, or reject the pending proposal first.' : undefined} className="rounded-xl bg-sky-400 px-4 py-2.5 text-sm font-semibold text-slate-950 transition hover:bg-sky-300 disabled:opacity-40">{busy ? 'Working…' : 'Send'}</button>
            </>}
      </div>
      {messages.length > 0 && <button onClick={onClearMessages} disabled={busy || streaming || proposalNeedsDecision} title={proposalNeedsDecision ? 'Finish the pending proposal before starting a new conversation.' : undefined} className="mt-2 self-start text-xs text-slate-400 hover:text-slate-200 disabled:opacity-40">New Coding conversation</button>}
          </div>
        }
        dockArea={
          <WorkspaceDock
            activeTab={workspaceLayout.activeTab}
            onSelectTab={workspaceLayout.setActiveTab}
            terminalTabs={terminalSessions}
            activeTerminalId={activeTerminalId}
            onSelectTerminal={(id) => setActiveTerminalId(id)}
            onNewTerminal={handleNewTerminal}
            onDeleteTerminal={handleDeleteTerminal}
            previewUrl={previewUrl}
            isCollapsed={workspaceLayout.isCollapsed}
            onToggleCollapse={workspaceLayout.toggleCollapse}
            isExpanded={workspaceLayout.isExpanded}
            onToggleExpand={workspaceLayout.toggleExpand}
            width={workspaceLayout.dockWidth}
            onStartResize={workspaceLayout.startResizing}
            explorerContent={
              projectRoot ? (
                <ProjectFileTreeExplorer
                  projectRoot={projectRoot}
                  refreshVersion={`${projectStatus || ''}:${appliedPatchLog?.length || 0}`}
                  appliedFiles={(appliedPatchLog || [])
                    .filter((record) => record.state === 'completed')
                    .slice(-1)
                    .flatMap((record) => record.files.map((path) => ({ path })))}
                  onOpenFile={(filePath) => {
                    void fileViewer.openFile(filePath);
                  }}
                  viewerProps={{
                    openTabs: fileViewer.openTabs,
                    activeTab: fileViewer.activeTab,
                    onSelectTab: fileViewer.selectTab,
                    onCloseTab: fileViewer.closeTab,
                    onCloseAllTabs: fileViewer.closeAllTabs,
                    onRetry: fileViewer.retryActiveFile,
                  }}
                />
              ) : (
                <div className="rounded-lg border border-dashed border-slate-700 p-6 text-center text-xs text-slate-500">
                  No project attached. Mention or select a project to inspect files.
                </div>
              )
            }
            viewerContent={
              <WorkspaceFileViewerPanel
                openTabs={fileViewer.openTabs}
                activeTab={fileViewer.activeTab}
                onSelectTab={fileViewer.selectTab}
                onCloseTab={fileViewer.closeTab}
                onCloseAllTabs={fileViewer.closeAllTabs}
                onRetry={fileViewer.retryActiveFile}
                onBackToTools={() => workspaceLayout.setActiveTab('home')}
                diffFiles={streamingDiffPreview?.files || proposal?.files}
                isStreamingDiff={Boolean(streamingDiffPreview && !proposal)}
              />
            }
            terminalContent={
              projectRoot ? (
                <div className="h-full w-full flex-1 min-h-0 min-w-0 relative">
                  {terminalSessions.map((session) => (
                    <div
                      key={session.id}
                      className={`h-full w-full flex-1 flex-col min-h-0 ${
                        session.id === activeTerminalId ? 'flex' : 'hidden'
                      }`}
                    >
                      <WorkspaceTerminalPanel
                        key={`${projectRoot}-${session.id}`}
                        activity={activity}
                        projectRoot={projectRoot}
                        projectStatus={projectStatus}
                        brokerStatus={brokerStatus}
                        onSynchronizeBroker={onSynchronizeBroker}
                        onPreviewReady={setPreviewUrl}
                      />
                    </div>
                  ))}
                </div>
              ) : (
                <div className="rounded-lg border border-dashed border-slate-700 p-6 text-center text-xs text-slate-500">
                  Workspace terminal requires an attached project.
                </div>
              )
            }
            historyContent={
              <TaskActivityPanel
                projectRoot={projectRoot}
                activeTaskId={proposal?.id}
              />
            }
            previewContent={
              <WorkspaceBrowserPreviewPanel
                projectRoot={projectRoot}
                detectedUrl={previewUrl}
              />
            }
            reviewContent={
              <WorkspaceReviewDiffPanel
                projectRoot={projectRoot}
                proposal={proposal}
                streamingDiffPreview={streamingDiffPreview}
                onApplySelectedHunks={onApplySelectedHunks}
                applyBusy={busy}
              />
            }
          />
        }
      />
    </>
  );
}
