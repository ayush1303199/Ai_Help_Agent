import { Fragment, lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, AtSign, Check, ChevronDown, ChevronRight, Copy, Folder, FolderPlus, Globe, GripVertical, ListFilter, Loader2, Maximize2, Minimize2, MoreVertical, Paperclip, Pencil, Plug, Plus, Search, ShieldCheck, Terminal, ThumbsDown, ThumbsUp, Trash2, Undo2, X } from 'lucide-react';
import { runtimeConfig } from '../../config/runtimeConfig';
import { authenticatedBackendFetch } from '../../config/backendAuth';
import {
  extractProjectName,
  formatAntigravityTaskTitle,
  getGlobalProjectCacheEntry,
  isGlobalProjectCacheFresh,
  normalizeProjectRoot,
  runProjectMetaSingleFlight,
  sameProjectRoot,
  searchSharedConversations,
  updateGlobalProjectCacheEntry,
  type CodingConversationState,
  type CodingConversationSummary,
  type CodingImageAttachment,
  type CodingPatchRecord,
  type CodingPreference,
  type CodingProjectRunStatus,
  type SavedCodingProject,
} from './codingSessionStore';
import { codingFetch, type AgentTerminalEntry, type BrowserApprovalDecision, type BrowserApprovalRequestEvent, type BrowserSubagentFrameEvent, type BrowserSubagentStatusEvent, type ChecklistStepItem, type CodingActivity, type CodingActivityMessage, type CodingProviderRecovery, type TeamworkIntegrityMode, type WaitStatusEvent } from './codingTransport';
import type { DeveloperDiffFile } from './codingDiff';
import type { TeamworkRunUiState } from './TeamworkProgressPanel';
import type { ClarificationCardsEventPayload, SwarmBoardEventPayload } from './codingTransport';
import type { CodingExecutionSettings } from './codingExecutionSettings';
import { evictProjectFileTreeCache, ProjectFileTreeExplorer, prewarmWorkspaceFileTrees } from './ProjectFileTreeExplorer';
import { openProjectInExplorer } from './workspaceProjectApi';
import { ClarificationActionCard } from './ClarificationActionCard';
import { CodingWorkspaceLayout } from './workspace/layout/CodingWorkspaceLayout';
import { useWorkspaceLayout } from './workspace/layout/useWorkspaceLayout';
import { ChatTurnMinimapRail, type ChatTurnMarker, type ChatTurnStatus } from './workspace/chat/ChatTurnMinimapRail';
import { QueuedMessagesBar, type QueuedChatMessage } from './workspace/chat/QueuedMessagesBar';
import { useWorkspaceFileViewer } from './workspace/viewer/useWorkspaceFileViewer';
import type { CodingInboxTaskItem } from './useCodingAgentController';
import type {
  CodingArtifact,
  InlineReviewComment,
} from './workspace/artifacts/WorkspaceArtifactsPanel';

const InlineProposalActionCard = lazy(() =>
  import('./InlineProposalActionCard').then((mod) => ({ default: mod.InlineProposalActionCard })),
);
const TaskActivityPanel = lazy(() =>
  import('./TaskActivityPanel').then((mod) => ({ default: mod.TaskActivityPanel })),
);
const WorkspaceDock = lazy(() =>
  import('./workspace/layout/WorkspaceDock').then((mod) => ({ default: mod.WorkspaceDock })),
);
const WorkspaceArtifactsPanel = lazy(() =>
  import('./workspace/artifacts/WorkspaceArtifactsPanel').then((mod) => ({ default: mod.WorkspaceArtifactsPanel })),
);

const TeamworkProgressPanel = lazy(() =>
  import('./TeamworkProgressPanel').then((mod) => ({ default: mod.TeamworkProgressPanel })),
);
const SwarmBoardPanel = lazy(() =>
  import('./SwarmBoardPanel').then((mod) => ({ default: mod.SwarmBoardPanel })),
);
const WorkspaceBrowserPreviewPanel = lazy(() =>
  import('./workspace/browser/WorkspaceBrowserPreviewPanel').then((mod) => ({ default: mod.WorkspaceBrowserPreviewPanel })),
);
const CodingAgentInbox = lazy(() =>
  import('./CodingAgentInbox').then((mod) => ({ default: mod.CodingAgentInbox })),
);

const WorkspaceTerminalPanel = lazy(() =>
  import('./WorkspaceTerminalPanel').then((mod) => ({ default: mod.WorkspaceTerminalPanel })),
);
const WorkspaceFileViewerPanel = lazy(() =>
  import('./workspace/viewer/WorkspaceFileViewerPanel').then((mod) => ({ default: mod.WorkspaceFileViewerPanel })),
);
const WorkspaceReviewDiffPanel = lazy(() =>
  import('./workspace/review/WorkspaceReviewDiffPanel').then((mod) => ({ default: mod.WorkspaceReviewDiffPanel })),
);
const WorkspaceProblemsPanel = lazy(() =>
  import('./workspace/problems/WorkspaceProblemsPanel').then((mod) => ({ default: mod.WorkspaceProblemsPanel })),
);
const WorkspaceDebugPanel = lazy(() =>
  import('./workspace/debug/WorkspaceDebugPanel').then((mod) => ({ default: mod.WorkspaceDebugPanel })),
);
const WorkspaceMemoryPanel = lazy(() =>
  import('./WorkspaceMemoryPanel').then((mod) => ({ default: mod.WorkspaceMemoryPanel })),
);

const DOCK_PANEL_FALLBACK = (
  <div className="flex h-full min-h-[120px] w-full items-center justify-center bg-[#08080a] text-[11px] text-slate-400">
    Loading panel...
  </div>
);

type WorkspaceResolution = 'UPDATE_AND_INTEGRATE' | 'REPLACE_TARGETS' | 'KEEP_AND_SCAFFOLD';

interface CodingMentionCandidate {
  id: string;
  kind: 'file' | 'symbol';
  label: string;
  detail?: string;
  insertText: string;
}

interface SlashWorkflowOption {
  command: string;
  title: string;
  description: string;
  template: string;
  source?: string;
}

interface DiskCheckpointItem {
  id: string;
  createdAt: string;
  turnIndex: number;
  label: string;
  fileCount: number;
}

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
    if (item.action.tool === 'call_mcp_tool') return 'MCP';
    if (item.action.tool === 'list_mcp_tools') return 'Listed MCP tools';
    if (item.action.tool === 'delegate_subagent') return 'Specialist delegation';
    if (item.action.tool === 'save_memory') return 'Saved project memory';
    if (item.action.tool === 'read_memory') return 'Read project memory';
    if (item.action.tool === 'git_status') return 'Checked Git status';
    if (item.action.tool === 'git_log') return 'Checked Git log';
    if (item.action.tool === 'git_blame') return 'Checked Git blame';
    if (item.action.tool === 'git_stage_commit') return 'Ran Git action';
    if (item.action.tool === 'git_pull') return 'Pulled from remote';
    if (item.action.tool === 'git_push') return 'Pushed to remote';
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
      if (item.action.tool === 'verify_in_browser') {
        if (item.status === 'STARTED') return 'Verifying browser';
        const cCount = Number((item.result as { consoleErrorCount?: unknown } | undefined)?.consoleErrorCount ?? 0);
        const hCount = Number((item.result as { httpErrorCount?: unknown } | undefined)?.httpErrorCount ?? 0);
        return `Verified browser (${cCount} console errors, ${hCount} HTTP errors)`;
      }
      if (item.action.tool === 'verify_browser_route') {
        return item.status === 'STARTED' ? 'Verifying local route' : 'Verified browser route';
      }
      if (item.action.tool === 'start_local_preview_server') {
        return item.status === 'STARTED' ? 'Starting local preview server' : 'Start local preview server';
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
      if (item.action.tool === 'DATABASE_QUERY' || item.action.tool === 'execute_sql') return 'SQL Query (Read-Only)';
      return 'Inspecting database';
    default:
      if (item.action.tool === 'proposal_apply') return 'Applying approved patch';
      if (item.action.tool === 'rollback') return 'Rolling back change';
      if (item.action.tool === 'start_local_preview_server') {
        return item.status === 'STARTED' ? 'Starting local preview server' : 'Start local preview server';
      }
      if (item.result?.exitCode !== undefined && item.result.exitCode !== null && item.result.exitCode !== 0) {
        return `Command exited with code ${item.result.exitCode}`;
      }
      return item.action.tool;
  }
}

function codingActivityStatus(item: Extract<CodingActivity, { event: 'activity_event' }>) {
  switch (item.status) {
    case 'STARTED': return { icon: '●', label: 'Running', className: 'text-sky-300' };
    case 'PROGRESS': return { icon: '◌', label: 'In progress', className: 'text-sky-300' };
    case 'COMPLETED': return { icon: '✓', label: 'Completed', className: 'text-emerald-300' };
    case 'PASSED': return { icon: '✓', label: 'Passed', className: 'text-emerald-400' };
    case 'FAILED': return { icon: '✕', label: 'Failed', className: 'text-rose-300' };
    case 'UNVERIFIED': return { icon: '⚠', label: 'Unverified', className: 'text-amber-300' };
    case 'SKIPPED': {
      const isPreflight = Boolean((item.result as { preflightBlocked?: boolean } | undefined)?.preflightBlocked);
      return {
        icon: '⊘',
        label: isPreflight ? 'Paused · Inspecting first' : 'Skipped',
        className: isPreflight ? 'text-amber-300' : 'text-slate-400',
      };
    }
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

function getFileExtensionBadge(filePath?: string): string | null {
  if (!filePath || filePath === '.' || filePath.endsWith('/')) return null;
  const base = filePath.split(/[\\/]/).pop() || '';
  const dotIdx = base.lastIndexOf('.');
  if (dotIdx <= 0 || dotIdx === base.length - 1) return null;
  return base.slice(dotIdx + 1).toUpperCase().slice(0, 5);
}

function getExtBadgeClass(ext: string | null): string {
  switch (ext) {
    case 'TSX':
    case 'TS':
      return 'border border-sky-500/30 bg-sky-500/15 text-sky-300';
    case 'JS':
    case 'JSX':
      return 'border border-amber-500/30 bg-amber-500/15 text-amber-300';
    case 'PY':
      return 'border border-emerald-500/30 bg-emerald-500/15 text-emerald-300';
    case 'JSON':
      return 'border border-yellow-500/30 bg-yellow-500/15 text-yellow-300';
    case 'MD':
      return 'border border-violet-500/30 bg-violet-500/15 text-violet-300';
    case 'CSS':
    case 'SCSS':
      return 'border border-pink-500/30 bg-pink-500/15 text-pink-300';
    default:
      return 'border border-slate-700/60 bg-slate-800 text-sky-300';
  }
}

function formatWorkedDuration(ms: number): string {
  const totalSec = Math.max(1, Math.round(ms / 1000));
  if (totalSec < 60) return `${totalSec}s`;
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}m ${secs}s`;
}

const COMMAND_ANSI_RE = new RegExp(`${String.fromCharCode(27)}\\[[0-9;?]*[ -/]*[@-~]`, 'g');
const CLI_TOKEN_RE = /("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\|\||&&|[|;]|(?:^|\s)--?[A-Za-z0-9_-]+(?:=[^\s"']+)?|\b\d+\b)/g;

function renderHighlightedCliCommand(command: string) {
  const parts: Array<{ text: string; cls: string }> = [];
  let lastIndex = 0;
  CLI_TOKEN_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = CLI_TOKEN_RE.exec(command)) !== null) {
    if (match.index > lastIndex) {
      parts.push({ text: command.slice(lastIndex, match.index), cls: 'text-amber-200' });
    }
    const raw = match[0];
    const leadWs = raw.match(/^\s+/)?.[0] || '';
    const tok = leadWs ? raw.slice(leadWs.length) : raw;
    if (leadWs) {
      parts.push({ text: leadWs, cls: 'text-amber-200' });
    }
    let cls = 'text-amber-200';
    if ((tok.startsWith('"') && tok.endsWith('"')) || (tok.startsWith("'") && tok.endsWith("'"))) {
      cls = 'text-emerald-400';
    } else if (tok === '|' || tok === '&&' || tok === '||' || tok === ';') {
      cls = 'text-slate-400';
    } else if (tok.startsWith('-')) {
      cls = 'text-sky-300';
    } else if (/^\d+$/.test(tok)) {
      cls = 'text-violet-400';
    }
    parts.push({ text: tok, cls });
    lastIndex = match.index + raw.length;
  }
  if (lastIndex < command.length) {
    parts.push({ text: command.slice(lastIndex), cls: 'text-amber-200' });
  }
  return parts.map((p, idx) => (
    <span key={`${idx}:${p.cls}`} className={p.cls}>
      {p.text}
    </span>
  ));
}

function InlineCommandPanelCard({
  item,
  displayCommand,
  projectName,
  terminalEntry,
  onOpenInTerminal,
}: {
  item: Extract<CodingActivity, { event: 'activity_event' }>;
  displayCommand?: string;
  projectName: string;
  terminalEntry?: AgentTerminalEntry;
  onOpenInTerminal?: () => void;
}) {
  const [cardCollapsed, setCardCollapsed] = useState(false);
  const [expandedOutput, setExpandedOutput] = useState(false);
  const [copiedOutput, setCopiedOutput] = useState(false);
  const outputRef = useRef<HTMLPreElement | null>(null);
  const result = item.result;
  const isSkipped = item.status === 'SKIPPED' || result?.executionStatus === 'SKIPPED';
  const hasTerminalStatus = item.status === 'FAILED' || item.status === 'PASSED' || item.status === 'UNVERIFIED' || item.status === 'CANCELLED';
  const isRunning = !isSkipped && !hasTerminalStatus && (item.status === 'STARTED' || item.status === 'PROGRESS' || terminalEntry?.status === 'running');
  const exitCode = result?.exitCode ?? terminalEntry?.exitCode;
  const isFailed = !isSkipped && (item.status === 'FAILED' || terminalEntry?.status === 'failed' || (typeof exitCode === 'number' && exitCode !== 0));
  const isPassed = !isRunning && !isFailed && (
    item.status === 'PASSED'
    || terminalEntry?.status === 'passed'
    || exitCode === 0
    || result?.executionStatus === 'PASS'
    || Boolean(result?.detectedUrls?.length)
  );
  const commandText = displayCommand || terminalEntry?.commands.join(' && ') || 'workspace command';
  const shortAction = commandText.length > 48 ? `${commandText.slice(0, 45)}...` : commandText;
  const actionMeta = item.action as { summary?: string; description?: string; title?: string };
  const rawSummary = (actionMeta.summary || actionMeta.description || actionMeta.title || '').trim();
  const headerLabelText = rawSummary && !/^(?:execute_workspace_commands|run_verification|workspace commands?)$/i.test(rawSummary)
    ? (rawSummary.length > 56 ? `${rawSummary.slice(0, 53)}...` : rawSummary)
    : shortAction;
  const rawCombinedOutput = [
    terminalEntry?.stdout || result?.outputPreview || result?.stdout || '',
    terminalEntry?.stderr || result?.stderr || '',
  ]
    .filter((s) => s.trim().length > 0)
    .join('\n');
  const cleanOutput = rawCombinedOutput.replace(COMMAND_ANSI_RE, '').trim();
  const outputLines = cleanOutput ? cleanOutput.split(/\r?\n/) : [];
  const hasLongOutput = outputLines.length > 5;
  const durationLabel = typeof terminalEntry?.durationMs === 'number'
    ? formatWorkedDuration(terminalEntry.durationMs)
    : null;
  const detectedUrls = Array.from(
    new Set([
      ...(result?.detectedUrls || []),
      ...(terminalEntry?.detectedUrls || []),
    ]),
  ).filter((u) => /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/.*)?$/i.test(u));

  useEffect(() => {
    if (isRunning && outputRef.current) {
      outputRef.current.scrollTop = outputRef.current.scrollHeight;
    }
  }, [isRunning, cleanOutput]);

  return (
    <div
      data-testid="timeline-command-card"
      className={`coding-step-enter overflow-hidden rounded-lg border text-[11px] transition-colors duration-150 ${
        isRunning
          ? 'border-sky-500/45 bg-slate-950/90 shadow-[0_0_12px_rgba(56,189,248,0.12)]'
          : isFailed
            ? 'border-rose-500/40 bg-slate-950/85'
            : 'border-slate-800/90 bg-slate-950/85'
      }`}
    >
      <div className={`flex flex-wrap items-center justify-between gap-2 bg-slate-900/70 px-2.5 py-1.5 ${cardCollapsed ? '' : 'border-b border-slate-800/80'}`}>
        <div className="flex min-w-0 items-center gap-1.5">
          <button
            type="button"
            aria-expanded={!cardCollapsed}
            aria-label={cardCollapsed ? 'Expand command details' : 'Collapse command details'}
            onClick={(e) => {
              e.stopPropagation();
              setCardCollapsed((prev) => !prev);
            }}
            className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded text-slate-400 hover:bg-slate-800 hover:text-slate-200 cursor-pointer"
          >
            {cardCollapsed ? <ChevronRight className="h-3 w-3" aria-hidden="true" /> : <ChevronDown className="h-3 w-3" aria-hidden="true" />}
          </button>
          <span className={`truncate font-medium ${isRunning ? 'coding-live-shimmer text-sky-300' : isSkipped ? 'text-amber-300' : 'text-slate-200'}`}>
            {isRunning ? `Running ${headerLabelText}` : isSkipped ? `Skipped ${headerLabelText}` : `Ran ${headerLabelText}`}
          </span>
          <span
            title="APPCONTAINER_JOB_CONTAINED · hostFallback: ZERO"
            aria-label="APPCONTAINER_JOB_CONTAINED · hostFallback: ZERO"
            className="inline-flex shrink-0 items-center text-emerald-400/90"
          >
            <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
          </span>
        </div>
        <div className="flex items-center gap-2">
          {isRunning ? (
            <span className="inline-flex items-center gap-1 rounded-full border border-sky-500/40 bg-sky-500/15 px-2 py-0.5 text-[10px] font-medium text-sky-300 animate-pulse">
              Running
            </span>
          ) : isFailed ? (
            <span
              aria-label="Failed"
              className="inline-flex items-center gap-1 rounded-full border border-rose-500/40 bg-rose-500/15 px-2 py-0.5 font-mono text-[10px] font-medium text-rose-300"
            >
              {typeof exitCode === 'number' ? `exit ${exitCode} · Failed` : 'Failed'}
            </span>
          ) : isPassed ? (
            <span
              aria-label="Passed"
              className="inline-flex items-center gap-1 rounded-full border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 font-mono text-[10px] font-medium text-emerald-300"
            >
              {typeof exitCode === 'number' ? `exit ${exitCode} · Passed` : 'exit 0 · Passed'}
            </span>
          ) : null}
          {durationLabel && (
            <span className="font-mono text-[10px] text-slate-500">{durationLabel}</span>
          )}
          {onOpenInTerminal && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onOpenInTerminal();
              }}
              title="View in Terminal"
              className="inline-flex items-center gap-1 rounded border border-slate-700/80 bg-slate-800/80 px-1.5 py-0.5 text-[10px] text-sky-300 transition-colors hover:border-sky-500/50 hover:text-sky-200 cursor-pointer"
            >
              <Terminal className="h-3 w-3" aria-hidden="true" />
              <span>View in Terminal</span>
            </button>
          )}
        </div>
      </div>

      {!cardCollapsed && (
      <div className="group/cmdbox relative px-2.5 py-2 font-mono text-[10.5px]">
        <div className="flex items-baseline gap-1.5 break-all">
          <span className="shrink-0 text-slate-500">..\{projectName} $</span>
          <span>{renderHighlightedCliCommand(commandText)}</span>
        </div>

        {cleanOutput ? (
          <div className="relative mt-1.5">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                void navigator.clipboard?.writeText(cleanOutput);
                setCopiedOutput(true);
                window.setTimeout(() => setCopiedOutput(false), 1500);
              }}
              title="Copy output"
              className="absolute right-1.5 top-1.5 z-10 inline-flex items-center gap-1 rounded border border-slate-700/80 bg-slate-900/90 px-1.5 py-0.5 text-[10px] text-slate-300 opacity-0 transition-opacity group-hover/cmdbox:opacity-100 hover:border-slate-500 hover:text-white cursor-pointer"
            >
              {copiedOutput ? <Check className="h-2.5 w-2.5 text-emerald-400" /> : <Copy className="h-2.5 w-2.5" />}
              <span>{copiedOutput ? 'Copied' : 'Copy'}</span>
            </button>
            <pre
              ref={outputRef}
              className={`whitespace-pre-wrap break-words rounded border border-slate-800/80 bg-slate-950 p-2 text-[10px] leading-relaxed text-slate-300 ${
                expandedOutput ? 'max-h-72 overflow-y-auto' : 'max-h-28 overflow-y-auto'
              }`}
            >
              {cleanOutput}
            </pre>
            {hasLongOutput && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setExpandedOutput((prev) => !prev);
                }}
                className="mt-1 text-[10px] text-slate-400 hover:text-sky-300 cursor-pointer"
              >
                {expandedOutput ? 'Collapse' : `Expand (${outputLines.length} lines)`}
              </button>
            )}
          </div>
        ) : isSkipped ? (
          <p data-testid="timeline-skipped-search-note" className="mt-1.5 inline-flex items-center gap-1.5 text-[10px] text-amber-300/90">
            <span className="rounded border border-amber-500/35 bg-amber-950/40 px-1.5 py-0.5 font-mono text-[10px] font-semibold">
              Skipped · use search_code
            </span>
          </p>
        ) : !isRunning && !isFailed ? (
          <p data-testid="timeline-empty-stdout-note" className="mt-1.5 text-[10px] text-slate-500">
            Started in isolated supervisor · no stdout captured
          </p>
        ) : null}

        {item.status !== 'SKIPPED' && item.error?.message && (
          <p className="mt-1.5 font-sans text-[10px] text-rose-300">{item.error.message}</p>
        )}
      </div>
      )}

      {detectedUrls.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 border-t border-slate-800/70 bg-slate-900/40 px-2.5 py-1.5 text-[10px]">
          {detectedUrls.map((url) => (
            <a
              key={url}
              data-testid="timeline-detected-url"
              href={url}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(e) => e.stopPropagation()}
              className="inline-flex items-center gap-1 rounded-full border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 font-mono text-[10px] font-medium text-emerald-300 hover:bg-emerald-500/25"
            >
              <span>↗</span>
              <span>{url}</span>
            </a>
          ))}
        </div>
      )}
    </div>
  );
}

function renderHighlightedSnippet(snippet: string, query?: string) {
  const cleanQuery = String(query || '').replace(/^\*+|\*+$/g, '').trim();
  if (!cleanQuery || cleanQuery.length < 2) return snippet;
  const idx = snippet.toLowerCase().indexOf(cleanQuery.toLowerCase());
  if (idx < 0) return snippet;
  const before = snippet.slice(0, idx);
  const hit = snippet.slice(idx, idx + cleanQuery.length);
  const after = snippet.slice(idx + cleanQuery.length);
  return (
    <>
      {before}
      <mark className="rounded bg-amber-400/25 px-0.5 text-amber-200">{hit}</mark>
      {after}
    </>
  );
}

function CodingActivityEntry({
  item,
  projectName = 'workspace',
  agentTerminalEntries = [],
  onOpenFileAtLine,
  onOpenInTerminal,
}: {
  item: CodingActivity;
  projectName?: string;
  agentTerminalEntries?: AgentTerminalEntry[];
  onOpenFileAtLine?: (filePath: string, line?: number) => void | Promise<void>;
  onOpenInTerminal?: () => void;
}) {
  const [matchesExpandedOverride, setMatchesExpandedOverride] = useState<boolean | null>(null);
  const [selectedReplayIndex, setSelectedReplayIndex] = useState<number | null>(null);
  if (!('event' in item)) {
    return <div className="coding-step-enter flex items-start gap-2 py-1 pl-1 text-[11px] text-slate-400">
      <span className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-slate-600" aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <span className="mr-1.5 font-medium text-slate-300">{codingActivityLabel(item)}</span>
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
  const isReadFileTool = ['read_file', 'repo_browser.read_file', 'repo_browser.open_file', 'open_file'].includes(item.action.tool);
  const isListTool = ['list_directory', 'repo_browser.list_directory'].includes(item.action.tool);
  const isSearchTool = ['search_code', 'repo_browser.search_code', 'grep_search', 'search_symbols', 'repo_browser.search_symbols', 'find_files', 'find_by_name'].includes(item.action.tool);
  const startLine = item.action.startLine ?? result?.startLine ?? (isReadFileTool && result?.lineCount ? 1 : undefined);
  const endLine = item.action.endLine ?? result?.endLine ?? (isReadFileTool && result?.lineCount ? result.lineCount : undefined);
  const lineTag = startLine && endLine ? `#L${startLine}-${endLine}` : startLine ? `#L${startLine}` : '';
  const targetFile = item.action.target || (result?.paths && result.paths.length === 1 ? result.paths[0] : undefined);
  const extBadge = getFileExtensionBadge(targetFile);
  const isCommandTool = ['execute_workspace_commands', 'run_verification', 'terminal.run_command'].includes(item.action.tool);
  const actionCommands = (item.action as { commands?: unknown }).commands;
  const displayCommand = item.action.command
    || result?.command
    || (Array.isArray(actionCommands) && actionCommands.length > 0 ? actionCommands.map(String).join(' && ') : undefined)
    || (isCommandTool && targetFile && targetFile !== 'workspace commands' ? targetFile : undefined);
  if (isCommandTool) {
    const matchedTerminalEntry = agentTerminalEntries.find((entry) => entry.runId === item.activityId)
      || [...agentTerminalEntries].reverse().find((entry) => {
        const joined = entry.commands.join(' && ');
        return Boolean(displayCommand && (joined === displayCommand || joined.includes(displayCommand) || displayCommand.includes(joined)));
      });
    return (
      <InlineCommandPanelCard
        item={item}
        displayCommand={displayCommand}
        projectName={projectName}
        terminalEntry={matchedTerminalEntry}
        onOpenInTerminal={onOpenInTerminal}
      />
    );
  }
  const isRunning = item.status === 'STARTED' || item.status === 'PROGRESS';
  const isFileTool = Boolean(
    targetFile
    && targetFile !== '.'
    && !targetFile.endsWith('/')
    && ['read_file', 'repo_browser.read_file', 'repo_browser.open_file', 'open_file', 'edit_file', 'write_file', 'proposal_create'].includes(item.action.tool),
  );
  const matchCount = result?.matchCount ?? (isSearchTool ? result?.count : undefined);
  const fileCount = result?.fileCount ?? (isSearchTool ? result?.paths?.length : undefined);
  const matchPreviews = result?.matchPreviews;
  const hasMatchPreviews = Boolean(isSearchTool && matchPreviews && matchPreviews.length > 0);
  const matchesExpanded = matchesExpandedOverride ?? hasMatchPreviews;
  const searchDurationMs = isSearchTool && typeof result?.durationMs === 'number' ? result.durationMs : undefined;
  const listCount = isListTool && typeof result?.count === 'number' ? result.count : undefined;
  const additions = result?.additions;
  const deletions = result?.deletions;
  const hasDiffStats = typeof additions === 'number' || typeof deletions === 'number';
  const status = codingActivityStatus(item);
  const rawActivityLabel = codingActivityLabel(item);
  const actionVerb = isRunning
    ? (
        isCommandTool
          ? 'Running'
          : /^(?:Running|Starting|Verifying|Analyzing|Listing|Searching|Editing|Applying|Rolling|Discovering|Resolving|Selecting|Attempting|Inspecting|Connecting|Executing)\b/i.test(rawActivityLabel)
            ? rawActivityLabel
            : `Running ${rawActivityLabel}`
      )
    : isReadFileTool
      ? 'Analyzed'
      : isListTool
        ? 'Listed'
        : isSearchTool
          ? 'Searched'
          : ['edit_file', 'write_file', 'proposal_create'].includes(item.action.tool)
            ? 'Edited'
            : isCommandTool
              ? 'Ran'
              : item.action.tool === 'call_mcp_tool'
                ? 'MCP ·'
                : rawActivityLabel;
  const formattedTarget = isCommandTool
    ? ''
    : isListTool && (!targetFile || targetFile === '.' || targetFile === './' || targetFile === '.\\')
      ? (projectName || 'project root')
      : (!targetFile || targetFile === item.action.tool || targetFile === actionVerb || targetFile === rawActivityLabel)
        ? ''
        : item.action.tool === 'browser_test_url' && (!targetFile || targetFile === 'browser_test_url')
          ? '· browser_test_url'
          : isSearchTool && targetFile
            ? `"${targetFile.replace(/^"+|"+$/g, '')}"`
            : targetFile;

  return (
    <div
      onClick={
        isFileTool && targetFile && onOpenFileAtLine
          ? () => { void onOpenFileAtLine(targetFile, typeof startLine === 'number' ? startLine : undefined); }
          : isSearchTool && !isRunning && hasMatchPreviews
            ? () => setMatchesExpandedOverride((prev) => !(prev ?? hasMatchPreviews))
            : undefined
      }
      role={(isFileTool && onOpenFileAtLine) || (isSearchTool && !isRunning && hasMatchPreviews) ? 'button' : undefined}
      tabIndex={(isFileTool && onOpenFileAtLine) || (isSearchTool && !isRunning && hasMatchPreviews) ? 0 : undefined}
      onKeyDown={
        isFileTool && targetFile && onOpenFileAtLine
          ? (event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                void onOpenFileAtLine(targetFile, typeof startLine === 'number' ? startLine : undefined);
              }
            }
          : isSearchTool && !isRunning && hasMatchPreviews
            ? (event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault();
                  setMatchesExpandedOverride((prev) => !(prev ?? hasMatchPreviews));
                }
              }
            : undefined
      }
      className={`coding-step-enter rounded-md px-2.5 py-1.5 text-[11px] transition-colors duration-150 ${
        isRunning
          ? 'border border-sky-500/40 bg-sky-950/20'
          : (isFileTool && onOpenFileAtLine) || (isSearchTool && hasMatchPreviews)
            ? 'cursor-pointer border border-transparent hover:border-slate-700/80 hover:bg-slate-900/60'
            : 'border border-transparent'
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span className={`font-medium ${isRunning ? 'text-sky-300' : 'text-slate-300'}`}>
            {isSearchTool && isRunning && (
              <span className="mr-1.5 inline-block h-1.5 w-1.5 animate-ping rounded-full bg-sky-400 align-middle" aria-hidden="true" />
            )}
            {actionVerb}
          </span>
          {extBadge && (
            <span className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold tracking-wider ${getExtBadgeClass(extBadge)}`}>
              {extBadge}
            </span>
          )}
          {formattedTarget && (
            <code className="font-mono text-[11px] text-slate-200 break-all">
              {formattedTarget}
            </code>
          )}
          {lineTag && (
            <span className="font-mono text-[10px] text-slate-400">
              {lineTag}
            </span>
          )}
          {listCount !== undefined && !isRunning && (
            <span className="text-[10px] text-slate-500">
              ({listCount} {listCount === 1 ? 'item' : 'items'})
            </span>
          )}
          {isSearchTool && result?.isRegex && (
            <span className="rounded border border-violet-500/30 bg-violet-950/40 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-violet-300">
              REGEX
            </span>
          )}
          {isSearchTool && result?.caseSensitive && (
            <span className="rounded border border-amber-500/30 bg-amber-950/40 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-amber-300" title="Case sensitive">
              Aa
            </span>
          )}
          {isSearchTool && result?.includes && result.includes.length > 0 && (
            <span className="rounded border border-cyan-500/30 bg-cyan-950/40 px-1.5 py-0.5 font-mono text-[10px] text-cyan-200">
              {result.includes.join(', ')}
            </span>
          )}
          {isSearchTool && !isRunning && typeof matchCount === 'number' && (
            <button
              type="button"
              data-testid="timeline-search-matches-toggle"
              aria-expanded={hasMatchPreviews ? matchesExpanded : undefined}
              onClick={(e) => {
                e.stopPropagation();
                if (hasMatchPreviews) setMatchesExpandedOverride((prev) => !(prev ?? hasMatchPreviews));
              }}
              className={`rounded-full border border-slate-700/80 bg-slate-900/80 px-2 py-0.5 text-[10px] text-slate-300 transition-colors ${
                hasMatchPreviews ? 'cursor-pointer hover:border-sky-500/50 hover:text-sky-200' : 'cursor-default'
              }`}
            >
              {matchCount} {matchCount === 1 ? 'match' : 'matches'}
              {typeof fileCount === 'number' && fileCount > 0 ? ` · ${fileCount} ${fileCount === 1 ? 'file' : 'files'}` : ''}
              {searchDurationMs !== undefined ? ` · ${searchDurationMs}ms` : ''}
              {hasMatchPreviews ? (matchesExpanded ? ' ▾' : ' ▸') : ''}
            </button>
          )}
          {hasDiffStats && (
            <span className="inline-flex items-center gap-1 font-mono text-[10px] font-semibold">
              <span className="text-emerald-400">+{additions ?? 0}</span>
              <span className="text-rose-400">-{deletions ?? 0}</span>
            </span>
          )}
          {displayCommand && (
            <code className="rounded bg-slate-900/90 px-1.5 py-0.5 font-mono text-[10px] text-amber-200 break-all">
              $ {displayCommand}
            </code>
          )}
          {isRunning && <span className="text-sky-400" aria-hidden="true">&gt;</span>}
        </div>
        <div className="flex items-center gap-1.5">
          {result?.exitCode !== undefined && result.exitCode !== null && (
            <span className={`font-mono text-[10px] font-semibold ${result.exitCode === 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
              exit {result.exitCode}
            </span>
          )}
          {item.status !== 'COMPLETED' && (() => {
            const isZeroExitCommand = ['execute_workspace_commands', 'run_verification', 'terminal.run_command'].includes(item.action.tool)
              && item.status !== 'STARTED'
              && item.status !== 'FAILED'
              && (item.status === 'PASSED' || result?.exitCode === 0 || result?.executionStatus === 'PASS' || Boolean(result?.detectedUrls?.length));
            const effectiveLabel = isZeroExitCommand ? 'Passed' : status.label;
            return (
              <span
                className={`text-[10px] font-medium ${
                  isZeroExitCommand
                    ? 'text-emerald-400'
                    : item.status === 'FAILED'
                      ? 'text-rose-400'
                      : item.status === 'BLOCKED'
                        ? 'text-amber-300'
                        : isRunning
                          ? 'text-sky-300'
                          : 'text-slate-500'
                }`}
                aria-label={effectiveLabel}
              >
                {effectiveLabel}
              </span>
            );
          })()}
        </div>
      </div>
      {item.status !== 'SKIPPED' && item.error?.message && (
        <p className="mt-1 pl-2 text-[10px] text-rose-300">{item.error.message}</p>
      )}
      {(result?.stderr || (result?.exitCode !== undefined && result.exitCode !== 0 && result?.stdout)) && (
        <details className="mt-1 pl-2 text-[10px]">
          <summary className="cursor-pointer text-rose-300 hover:text-rose-200">
            Inspection output
          </summary>
          <pre className="mt-1 max-h-36 overflow-auto rounded bg-slate-900 p-2 font-mono text-[10px] text-slate-300 border border-slate-800">
            {result.stderr || result.stdout}
          </pre>
        </details>
      )}
      {hasMatchPreviews && matchesExpanded && (
        <div data-testid="timeline-search-match-chips" className="mt-1.5 flex flex-wrap gap-1.5 pl-2">
          {matchPreviews!.map((match, idx) => (
            <button
              key={`${match.file}:${match.line ?? idx}`}
              type="button"
              data-testid="timeline-search-match-chip"
              onClick={(e) => {
                e.stopPropagation();
                if (onOpenFileAtLine) void onOpenFileAtLine(match.file, match.line);
              }}
              title={match.snippet || match.file}
              className="inline-flex max-w-full items-center gap-1.5 rounded border border-slate-700/80 bg-slate-900/90 px-2 py-0.5 font-mono text-[10px] text-sky-300 transition-colors hover:border-sky-500/50 hover:bg-slate-800 hover:text-sky-200 cursor-pointer"
            >
              <span className="shrink-0">{match.file}{match.line ? `:${match.line}` : ''}</span>
              {match.snippet && (
                <span className="truncate text-[10px] text-slate-400">
                  {renderHighlightedSnippet(match.snippet, targetFile)}
                </span>
              )}
            </button>
          ))}
        </div>
      )}
      {['execute_workspace_commands', 'run_verification', 'terminal.run_command'].includes(item.action.tool)
        && item.status !== 'STARTED'
        && ((result?.detectedUrls && result.detectedUrls.length > 0) || result?.outputPreview || (result?.exitCode === 0 && result?.stdout)) && (
        <div className="mt-1 flex flex-wrap items-center gap-2 pl-2 text-[10px]">
          {(result?.detectedUrls || [])
            .filter((u) => /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/.*)?$/i.test(u))
            .map((url) => (
              <a
                key={url}
                data-testid="timeline-detected-url"
                href={url}
                target="_blank"
                rel="noopener noreferrer"
                onClick={(e) => e.stopPropagation()}
                className="inline-flex items-center gap-1 rounded-full border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 font-mono text-[10px] font-medium text-emerald-300 hover:bg-emerald-500/25"
              >
                <span>↗</span>
                <span>{url}</span>
              </a>
            ))}
          {(result?.outputPreview || result?.stdout) && (
            <details className="w-full">
              <summary className="cursor-pointer text-slate-400 hover:text-slate-200">
                Output
              </summary>
              <pre className="mt-1 max-h-36 overflow-auto rounded border border-slate-800 bg-slate-950/90 p-2 font-mono text-[10px] text-slate-300">
                {result.outputPreview || result.stdout}
              </pre>
            </details>
          )}
        </div>
      )}
      {['execute_workspace_commands', 'run_verification', 'terminal.run_command'].includes(item.action.tool)
        && item.status !== 'STARTED'
        && item.status !== 'FAILED'
        && (item.status === 'PASSED' || result?.exitCode === 0 || result?.executionStatus === 'PASS')
        && !(result?.detectedUrls && result.detectedUrls.length > 0)
        && !(result?.outputPreview || result?.stdout) && (
        <p
          data-testid="timeline-empty-stdout-note"
          className="mt-1 pl-2 text-[10px] text-slate-500"
        >
          Started in isolated supervisor (no stdout captured · use Host PS 1 terminal for live localhost preview)
        </p>
      )}
      {(item.action.tool === 'browser_test_url' || item.action.tool === 'verify_in_browser')
        && item.status !== 'STARTED'
        && ((result?.subSteps && result.subSteps.length > 0) || (result?.checkpointScreenshots && result.checkpointScreenshots.length > 0)) && (
        <div className="mt-1.5 space-y-1.5 pl-2" data-testid="browser-substeps-panel">
          {result?.subSteps && result.subSteps.length > 0 && (
            <ul className="space-y-0.5 border-l border-slate-800/90 pl-2 text-[10px] text-slate-400">
              {result.subSteps.map((stepText, idx) => (
                <li key={idx} className="leading-snug text-slate-300">
                  {stepText}
                </li>
              ))}
            </ul>
          )}
          {result?.checkpointScreenshots && result.checkpointScreenshots.length > 0 && (
            <div className="space-y-1.5" data-testid="browser-checkpoint-thumbnails">
              <div className="flex flex-wrap gap-1.5">
                {result.checkpointScreenshots.map((shot, idx) => {
                  const isSelected = selectedReplayIndex === idx;
                  return (
                    <button
                      key={idx}
                      type="button"
                      data-testid="browser-replay-thumb"
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedReplayIndex(isSelected ? null : idx);
                      }}
                      className={`overflow-hidden rounded border text-left transition-colors cursor-pointer ${
                        isSelected
                          ? 'border-sky-400 bg-sky-950/50 ring-1 ring-sky-400/50'
                          : 'border-slate-700/80 bg-slate-950/80 hover:border-slate-500'
                      }`}
                    >
                      <img
                        src={shot.dataUrl}
                        alt={shot.label}
                        className="h-14 w-20 object-cover object-top"
                      />
                      <div className="px-1.5 py-0.5.5 text-[10px] text-slate-300 truncate max-w-[80px]">{shot.label}</div>
                    </button>
                  );
                })}
              </div>
              {selectedReplayIndex !== null && result.checkpointScreenshots[selectedReplayIndex] && (
                <div
                  data-testid="browser-replay-preview"
                  className="rounded-lg border border-slate-700/90 bg-slate-950/95 p-2 space-y-1.5"
                >
                  <div className="flex items-center justify-between gap-2 text-[10px] text-slate-300">
                    <span className="font-medium truncate">
                      Step {selectedReplayIndex + 1}/{result.checkpointScreenshots.length} · {result.checkpointScreenshots[selectedReplayIndex].label}
                    </span>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        disabled={selectedReplayIndex <= 0}
                        onClick={(e) => {
                          e.stopPropagation();
                          setSelectedReplayIndex((i) => (i !== null && i > 0 ? i - 1 : i));
                        }}
                        className="rounded border border-slate-700 px-1.5 py-0.5 text-[10px] hover:bg-slate-800 disabled:opacity-40 cursor-pointer"
                      >
                        Prev
                      </button>
                      <button
                        type="button"
                        disabled={selectedReplayIndex >= result.checkpointScreenshots.length - 1}
                        onClick={(e) => {
                          e.stopPropagation();
                          setSelectedReplayIndex((i) => (i !== null && i < (result.checkpointScreenshots?.length || 1) - 1 ? i + 1 : i));
                        }}
                        className="rounded border border-slate-700 px-1.5 py-0.5 text-[10px] hover:bg-slate-800 disabled:opacity-40 cursor-pointer"
                      >
                        Next
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setSelectedReplayIndex(null);
                        }}
                        className="rounded border border-slate-700 px-1.5 py-0.5 text-[10px] hover:bg-slate-800 cursor-pointer"
                      >
                        ×
                      </button>
                    </div>
                  </div>
                  <img
                    src={result.checkpointScreenshots[selectedReplayIndex].dataUrl}
                    alt={result.checkpointScreenshots[selectedReplayIndex].label}
                    className="max-h-48 w-full rounded border border-slate-800 object-contain bg-slate-900"
                  />
                  {result.checkpointScreenshots.length > 1 && (
                    <input
                      type="range"
                      min={0}
                      max={result.checkpointScreenshots.length - 1}
                      value={selectedReplayIndex}
                      onChange={(e) => {
                        e.stopPropagation();
                        setSelectedReplayIndex(Number(e.target.value));
                      }}
                      onClick={(e) => e.stopPropagation()}
                      aria-label="Replay step scrubber"
                      data-testid="browser-replay-scrubber"
                      className="w-full accent-sky-400 cursor-pointer h-1.5"
                    />
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}
      {isCommandTool && onOpenInTerminal && (
        <div className="mt-1 flex items-center gap-2 pl-2">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onOpenInTerminal();
            }}
            className="text-[10px] text-sky-400 hover:text-sky-300 hover:underline cursor-pointer"
          >
            View in Terminal
          </button>
        </div>
      )}
    </div>
  );
}

function isBoilerplateNarration(item: CodingActivityMessage): boolean {
  const msg = String(item.message || '').trim();
  if (!msg) return true;
  if (/^\d+\.\s+(?:Identify|Read|Prepare|Inspect|Verify)\b/i.test(msg)) return true;
  if (/^(?:Starting the Coding Agent task|Inspecting project evidence|Thinking|Understanding|Planning|Writing response\.{0,3}|Compacted context to fit model window|Listed directory|Read\s+)/i.test(msg)) return true;
  if (['reading', 'understanding', 'planning', 'writing', 'provider_failover', 'launch_verified'].includes(String(item.phase || '').toLowerCase())) return true;
  return false;
}

function CodingActivityTimeline({
  activity,
  busy,
  streaming,
  content,
  isWaitingForApproval = false,
  waitStatus = null,
  turnStartedAt = null,
  turnDurationMs = null,
  approvalWaitMs = 0,
  approvalWaitStartedAt = null,
  projectName = 'workspace',
  agentTerminalEntries = [],
  onOpenFileAtLine,
  onOpenInTerminal,
}: {
  activity: CodingActivity[];
  busy: boolean;
  streaming: boolean;
  content?: string;
  isWaitingForApproval?: boolean;
  waitStatus?: WaitStatusEvent | null;
  turnStartedAt?: number | null;
  turnDurationMs?: number | null;
  approvalWaitMs?: number;
  approvalWaitStartedAt?: number | null;
  projectName?: string;
  agentTerminalEntries?: AgentTerminalEntry[];
  onOpenFileAtLine?: (filePath: string, line?: number) => void | Promise<void>;
  onOpenInTerminal?: () => void;
}) {
  const [nowMs, setNowMs] = useState(() => Date.now());
  const isTurnActive = Boolean(busy || streaming);
  const isRunning = Boolean(isTurnActive && !content?.trim());
  const [isExpanded, setIsExpanded] = useState<boolean>(isRunning);
  const userToggledRef = useRef(false);
  const prevRunningRef = useRef(isRunning);

  useEffect(() => {
    if (isRunning && !prevRunningRef.current) {
      userToggledRef.current = false;
      setIsExpanded(true);
    } else if (!isRunning && prevRunningRef.current && !userToggledRef.current) {
      setIsExpanded(false);
    }
    prevRunningRef.current = isRunning;
  }, [isRunning]);

  useEffect(() => {
    if (!isTurnActive) return undefined;
    const tick = () => {
      if (document.visibilityState === 'visible') setNowMs(Date.now());
    };
    const timer = window.setInterval(tick, isRunning ? 1000 : 30000);
    return () => window.clearInterval(timer);
  }, [isRunning, isTurnActive]);

  const narrationItems = activity.filter(isCodingNarration).filter((item) => !isBoilerplateNarration(item));
  const seenCommandKeys = new Set<string>();
  const toolItems = [...activity].reverse().filter((item, idx, revArr) => {
    if (!('event' in item)) return false;
    if (item.status === 'SKIPPED') {
      const hasOtherMatch = revArr.some(
        (other, oIdx) => oIdx !== idx && 'event' in other && other.action.tool === item.action.tool && other.action.target === item.action.target,
      );
      if (hasOtherMatch) return false;
    }
    if (['execute_workspace_commands', 'run_verification', 'terminal.run_command'].includes(item.action.tool)) {
      const actionCmds = (item.action as { commands?: unknown }).commands;
      const rawCmd = (
        item.action.command
        || item.result?.command
        || (Array.isArray(actionCmds) && actionCmds.length > 0 ? actionCmds.map(String).join(' && ') : '')
        || (item.action.target && item.action.target !== 'workspace commands' ? item.action.target : '')
      ).trim();
      const isPendingCmd = item.status === 'STARTED' || item.status === 'PROGRESS';
      if (isPendingCmd && (isWaitingForApproval || !rawCmd)) {
        return false;
      }
      const cmdKey = `${item.executionId}:${item.action.tool}:${rawCmd}`;
      if (seenCommandKeys.has(cmdKey)) return false;
      seenCommandKeys.add(cmdKey);
    }
    return true;
  }).reverse();

  const browserSubStepsCount = toolItems.reduce((acc, item) => {
    const subs = 'event' in item ? item.result?.subSteps : undefined;
    return acc + (Array.isArray(subs) && subs.length > 0 ? subs.length : 0);
  }, 0);
  const totalItems = narrationItems.length + toolItems.length + browserSubStepsCount;
  if (!isRunning && totalItems === 0) return null;

  const timestamps = activity
    .map((item) => (item.timestamp ? Date.parse(item.timestamp) : NaN))
    .filter((ms) => Number.isFinite(ms));
  const minTs = turnStartedAt ?? (timestamps.length > 0 ? Math.min(...timestamps) : nowMs);
  const maxTs = isTurnActive ? nowMs : (timestamps.length > 0 ? Math.max(...timestamps) : minTs);
  const activeApprovalPauseMs = approvalWaitStartedAt ? Math.max(0, nowMs - approvalWaitStartedAt) : 0;
  const totalApprovalPauseMs = Math.max(0, approvalWaitMs + activeApprovalPauseMs);
  const effectiveElapsedMs = !isRunning && typeof turnDurationMs === 'number' && turnDurationMs > 0
    ? turnDurationMs
    : Math.max(1000, (maxTs - minTs) - totalApprovalPauseMs);
  const durationLabel = formatWorkedDuration(effectiveElapsedMs);

  const latestTool = toolItems[toolItems.length - 1];
  const latestToolLabel = latestTool && 'event' in latestTool && latestTool.status === 'STARTED'
    ? (
        latestTool.action.tool === 'read_file'
          ? `Reading ${latestTool.action.target || 'file'}`
          : latestTool.action.tool === 'list_directory'
            ? `Listing ${latestTool.action.target === '.' || !latestTool.action.target ? 'workspace' : latestTool.action.target}`
            : ['search_code', 'repo_browser.search_code', 'grep_search', 'search_symbols', 'repo_browser.search_symbols', 'find_files', 'find_by_name'].includes(latestTool.action.tool)
              ? `Searching "${String(latestTool.action.target || '').replace(/^"+|"+$/g, '')}"`
              : latestTool.action.tool === 'execute_workspace_commands'
                ? `Running ${latestTool.action.command || latestTool.action.target || 'command'}`
                : `Running ${latestTool.action.tool}`
      )
    : '';
  const waitSecs = waitStatus?.startedAt ? Math.max(0, Math.floor((nowMs - waitStatus.startedAt) / 1000)) : 0;
  const waitDisplayLabel = waitStatus?.label
    ? `${waitStatus.label}${waitSecs >= 2 && !/\(\d+s\)/.test(waitStatus.label) ? ` (${waitSecs}s)` : ''}`
    : '';
  const liveHeaderLabel = isRunning
    ? (isWaitingForApproval
        ? `Waiting for user input... · ${durationLabel}`
        : waitDisplayLabel
          ? `${waitDisplayLabel} · ${durationLabel}`
          : latestToolLabel
            ? `${latestToolLabel} · ${durationLabel}`
            : `Thinking... · ${durationLabel}`)
    : `Worked for ${durationLabel}`;

  return (
    <div className="mt-2.5" data-testid="coding-activity-timeline">
      <div className="group">
        <button
          type="button"
          data-testid="coding-timeline-header"
          aria-expanded={isExpanded}
          onClick={() => {
            userToggledRef.current = true;
            setIsExpanded((prev) => !prev);
          }}
          className="inline-flex max-w-full min-w-0 cursor-pointer select-none items-center gap-2 rounded py-1 text-xs font-medium text-slate-400 transition-colors hover:text-slate-200 focus:outline-none focus-visible:ring-1 focus-visible:ring-slate-500/40"
        >
          {isRunning && (
            isWaitingForApproval ? (
              <span aria-hidden="true" className="inline-block h-2 w-2 shrink-0 rounded-full bg-amber-400" />
            ) : (
              <span className="relative inline-flex h-4 w-4 shrink-0 items-center justify-center">
                <span aria-hidden="true" className="grid h-4 w-4 place-items-center rounded-full border border-sky-400/30 bg-sky-400/10 text-[8px] font-bold text-sky-200">AI</span>
                <span aria-hidden="true" className="agent-thinking-ring" />
              </span>
            )
          )}
          <span className={`min-w-0 truncate ${isRunning ? 'coding-live-shimmer text-slate-200' : ''}`}>{liveHeaderLabel}</span>
          {totalItems > 0 && (
            <>
              <span className={`text-[11px] text-slate-500 transition-transform duration-200 ${isExpanded ? 'rotate-90' : ''}`} aria-hidden="true">&gt;</span>
              <span className="text-[10px] text-slate-600">({totalItems} {totalItems === 1 ? 'step' : 'steps'})</span>
            </>
          )}
        </button>
        {totalItems > 0 && (
          <div className="coding-timeline-collapse" data-expanded={isExpanded ? 'true' : 'false'}>
            <div>
              <div className="mt-1 space-y-1 border-l border-slate-800 pl-2.5">
                {narrationItems.map((item, idx) => (
                  <CodingActivityEntry
                    key={`narration-${idx}`}
                    item={item}
                    onOpenFileAtLine={onOpenFileAtLine}
                  />
                ))}
                {toolItems.map((item) => (
                  <CodingActivityEntry
                    key={'event' in item ? `${item.executionId}:${item.activityId}` : item.id}
                    item={item}
                    projectName={projectName}
                    agentTerminalEntries={agentTerminalEntries}
                    onOpenFileAtLine={onOpenFileAtLine}
                    onOpenInTerminal={onOpenInTerminal}
                  />
                ))}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

interface CodingMessage {
  role: 'user' | 'assistant';
  content: string;
  streaming?: boolean;
  requestId?: string;
  createdAt?: string;
  feedback?: 'up' | 'down' | null;
  changedFiles?: Array<{ path: string; additions: number; deletions: number; diffPreview?: string }>;
  attachments?: CodingImageAttachment[];
  thought?: string;
  thoughtDurationMs?: number;
  turnDurationMs?: number;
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
  requestId?: string;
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
  onOpenMcpSettings?: () => void;
  appliedPatchLog?: CodingPatchRecord[];
  executionSettings: CodingExecutionSettings;
  brokerStatus: 'unknown' | 'syncing' | 'ready' | 'unavailable' | 'unauthorized' | 'untrusted';
  onExecutionSettingsChange: (settings: Partial<CodingExecutionSettings>) => void;
  onSynchronizeBroker: () => void;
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
  clarificationCards?: ClarificationCardsEventPayload | null;
  onSubmitClarificationCards?: (answerText: string) => void;
  onDismissClarificationCards?: () => void;
  onChooseWorkspaceResolution: (resolution: WorkspaceResolution) => void;
  teamworkState?: TeamworkRunUiState | null;
  swarmBoardState?: SwarmBoardEventPayload | null;
  onDismissSwarmBoard?: () => void;
  onApproveTeamwork?: (runId: string, integrityMode: TeamworkIntegrityMode) => void;
  onCancelTeamwork?: (runId: string) => void;
  onDismissTeamwork?: () => void;
  pendingPermissionPrompt?: {
    requestId: string;
    command: string;
    commandPrefix?: string;
    tier?: 'SAFE_AUTO_RUN' | 'REQUIRES_APPROVAL' | 'BLOCKED_DESTRUCTIVE';
    sandboxMode?: string;
    reason: string;
    permissionRequest?: Record<string, unknown> | null;
  } | null;
  onRespondPermissionPrompt?: (choice: 'allow_once' | 'allow_conversation' | 'allow_workspace' | 'save_rule' | 'deny') => void;
  blockedExternalPathPrompt?: {
    path: string;
    blockedExternalPaths: string[];
    command: string;
    loading: boolean;
    error: string | null;
  } | null;
  onAllowExternalReadonlyPathAndRetry?: () => void | Promise<void>;
  onDismissExternalReadonlyPath?: () => void;
  browserSubagentStatus?: BrowserSubagentStatusEvent | null;
  browserSubagentFrame?: BrowserSubagentFrameEvent | null;
  pendingBrowserApproval?: BrowserApprovalRequestEvent | null;
  workflowChecklist?: ChecklistStepItem[];
  waitStatus?: WaitStatusEvent | null;
  turnStartedAt?: number | null;
  turnDurationMs?: number | null;
  approvalWaitMs?: number;
  approvalWaitStartedAt?: number | null;
  onRespondBrowserApproval?: (decision: BrowserApprovalDecision, note?: string) => void;
  onStopBrowserSubagent?: (runId?: string) => void | Promise<void>;
  autoRepairChoice: boolean;
  deleteConfirmed: boolean;
  activity: CodingActivity[];
  busy: boolean;
  attachingProjectRoot?: string | null;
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
  onSubmitInlineDiffProposal?: (filePath: string, rawDiff: string, summary?: string) => Promise<void>;
  onUndoProposal: () => void;
  onAcceptHunk?: (filePath: string, hunkIndex: number) => Promise<void>;
  onRejectHunk?: (filePath: string, hunkIndex: number) => void;
  onRequestRepair: () => void;
  onCancelRepair: () => void;
  onCancelRequest: () => void;
  onSendMessage: (
    attachments?: CodingImageAttachment[],
    extraPinned?: Array<{ kind: 'file' | 'symbol' | 'terminal' | 'document'; label: string; path?: string; line?: number; content?: string }>,
  ) => void;
  onClearMessages: () => void;
  onCompactConversation?: () => void;
  onRestoreCheckpointTurn?: (turnIndex: number) => void;
  onUndoToMessage?: (messageIndex: number, promptContent: string) => void;
  onRateMessage?: (messageIndex: number, rating: 'up' | 'down') => void;
  workflowCanResume?: boolean;
  onContinueWorkflow?: () => void;
  providerRecovery?: CodingProviderRecovery | null;
  onResumeProviderTask?: () => void;
  onExecuteWorkflow?: (userRequest: string, options?: { autoRepairEnabled?: boolean; maxRepairAttempts?: number }) => Promise<unknown>;
  conversations: CodingConversationState[];
  activeConversationId: string;
  savedProjects?: SavedCodingProject[];
  attachedProjects?: string[];
  projectRunStates?: Record<string, CodingProjectRunStatus>;
  authorizedBrowserRoots?: string[] | null;
  devBrowserAccess?: boolean;
  onAddProject?: (targetPath: string) => Promise<boolean | { ok: boolean; error?: string }> | void;
  onSwitchProject?: (targetRoot: string) => void;
  onRemoveSavedProject?: (targetRoot: string) => void;
  onReorderProjects?: (fromIndex: number, toIndex: number) => void;
  onMoveProject?: (projectIdOrRoot: string, direction: 'up' | 'down') => void;
  onStartNewConversationInProject?: (targetRoot?: string) => void;
  onRestoreConversation: (session: CodingConversationState) => void;
  onRequestDeleteConversation: (id: string) => void;
  onRenameConversation?: (id: string, nextTitle: string) => void;
  onMoveConversationToProject?: (id: string, targetRoot: string) => void;
  isGitRepo?: boolean;
  executionMode?: 'local' | 'worktree';
  sandboxPermissionPreset?: 'ask_every_time' | 'request_review' | 'auto_readonly';
  onSetSandboxPermissionPreset?: (preset: 'ask_every_time' | 'request_review' | 'auto_readonly') => void;
  worktreePath?: string;
  worktreeBranch?: string;
  onSetExecutionMode?: (mode: 'local' | 'worktree') => void;
  onRemoveWorktree?: () => void;
  onMergeWorktree?: (options?: { squash?: boolean; removeAfterMerge?: boolean }) => Promise<{ ok: boolean; error?: string; conflicts?: string[] }>;
  inboxTasks?: CodingInboxTaskItem[];
  inboxUnreadCount?: number;
  onFocusInboxTask?: (task: CodingInboxTaskItem) => void;
  onCancelRunByProjectKey?: (runKey: string) => void;
  onCopyMessages: (messages: CodingMessage[], key: string) => Promise<void>;
  copiedItem: string | null;
  codingPreferences: CodingPreference[];
  onToggleCodingPreference: (id: string) => void;
  onResetCodingPreferences: () => void;
  agentTerminalEntries?: AgentTerminalEntry[];
  agentTerminalRunSeq?: number;
  onClearAgentTerminalEntries?: () => void;
}

const WORKSPACE_FILE_REF_RE = /^([A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*\.[A-Za-z0-9]{1,8})(?::(\d+)|#L(\d+)(?:-L?\d+)?)?$/i;

function parseSafeWorkspaceFileRef(raw: string): { path: string; line?: number } | null {
  const trimmed = raw.trim().replace(/^['"`]|['"`]$/g, '');
  if (!trimmed || /^https?:\/\//i.test(trimmed) || /^(?:mailto|file):/i.test(trimmed) || trimmed.includes('..')) {
    return null;
  }
  const m = trimmed.match(WORKSPACE_FILE_REF_RE);
  if (!m) return null;
  const filePath = m[1];
  if (!/\.(?:tsx?|jsx?|py|php|phtml|json|md|css|scss|less|html?|sql|ya?ml|cjs|mjs|sh|ps1|txt|vue|svelte|go|rs|java|rb|cs|cpp|c|h|xml|ini|conf)$/i.test(filePath)) {
    return null;
  }
  const lineStr = m[2] || m[3];
  const line = lineStr ? Number.parseInt(lineStr, 10) : undefined;
  return { path: filePath, line: line && Number.isFinite(line) && line > 0 ? line : undefined };
}

function renderTextWithFileRefs(
  text: string,
  keyPrefix: string,
  onOpenFileAtLine?: (filePath: string, line?: number) => void,
) {
  if (!onOpenFileAtLine) return text;
  const tokenRe = /([A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*\.(?:tsx?|jsx?|py|php|phtml|json|md|css|scss|less|html?|sql|ya?ml|cjs|mjs|sh|ps1|txt|vue|svelte|go|rs|java|rb|cs|cpp|c|h|xml|ini|conf)(?::\d+|#L\d+(?:-L?\d+)?)?)/gi;
  const segments = text.split(tokenRe);
  if (segments.length <= 1) return text;
  return segments.map((seg, idx) => {
    if (idx % 2 === 1) {
      const ref = parseSafeWorkspaceFileRef(seg);
      if (ref) {
        return (
          <button
            key={`${keyPrefix}-f-${idx}`}
            type="button"
            onClick={() => onOpenFileAtLine(ref.path, ref.line)}
            title={`Open ${ref.path}${ref.line ? ` at line ${ref.line}` : ''}`}
            className="inline cursor-pointer rounded bg-slate-800/70 px-1.5 py-0.5.5 font-mono text-sky-300 underline decoration-sky-500/40 underline-offset-2 hover:bg-slate-700/80 hover:text-sky-200"
          >
            {seg}
          </button>
        );
      }
    }
    return seg;
  });
}

function renderInlineMarkdown(text: string, onOpenFileAtLine?: (filePath: string, line?: number) => void, depth = 0): React.ReactNode {
  const normalized = text
    .replace(/\s*【ev-[^】\n]+】/g, '')
    .replace(/\s*\((?:Evidence\s+)?ev-[^)\n]+\)/gi, '')
    .replace(/\\([`*_#|>])/g, '$1');
  const parts = normalized.split(/(\[[^\]]+\]\(https?:\/\/[^)\s]+\)|\*\*[^*]+\*\*|`[^`]+`|\*[^*]+\*)/g);

  return parts.map((part, index) => {
    const link = part.match(/^\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)$/);
    if (link) {
      return <a key={index} href={link[2]} target="_blank" rel="noopener noreferrer" className="text-sky-300 underline decoration-sky-500/50 underline-offset-2 hover:text-sky-200">{link[1]}</a>;
    }
    if (part.startsWith('**') && part.endsWith('**') && depth < 3) {
      return <strong key={index}>{renderInlineMarkdown(part.slice(2, -2), onOpenFileAtLine, depth + 1)}</strong>;
    }
    if (part.startsWith('`') && part.endsWith('`')) {
      const inner = part.slice(1, -1);
      const ref = onOpenFileAtLine ? parseSafeWorkspaceFileRef(inner) : null;
      if (ref && onOpenFileAtLine) {
        return (
          <button
            key={index}
            type="button"
            onClick={() => onOpenFileAtLine(ref.path, ref.line)}
            title={`Open ${ref.path}${ref.line ? ` at line ${ref.line}` : ''}`}
            className="inline cursor-pointer rounded bg-slate-800 px-1.5 py-0.5.5 font-mono text-sky-300 underline decoration-sky-500/40 underline-offset-2 hover:bg-slate-700 hover:text-sky-200"
          >
            {inner}
          </button>
        );
      }
      return <code key={index} className="rounded bg-slate-800 px-1.5 py-0.5.5 text-sky-200">{inner}</code>;
    }
    if (part.startsWith('*') && part.endsWith('*') && depth < 3) {
      return <em key={index}>{renderInlineMarkdown(part.slice(1, -1), onOpenFileAtLine, depth + 1)}</em>;
    }
    return renderTextWithFileRefs(part, `t-${index}`, onOpenFileAtLine);
  });
}

export function CodingMarkdown({
  content,
  onOpenFileAtLine,
}: {
  content: string;
  onOpenFileAtLine?: (filePath: string, line?: number) => void;
}) {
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
      const children = renderInlineMarkdown(heading[2], onOpenFileAtLine);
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
      blocks.push(<ul key={`ul-${index}`} className="list-disc space-y-1 pl-5">{items.map((item, itemIndex) => <li key={itemIndex}>{renderInlineMarkdown(item, onOpenFileAtLine)}</li>)}</ul>);
      continue;
    }

    if (/^\s*\d+\.\s+/.test(line)) {
      const items = [];
      while (index < lines.length && /^\s*\d+\.\s+/.test(lines[index])) {
        items.push(lines[index].replace(/^\s*\d+\.\s+/, ''));
        index += 1;
      }
      blocks.push(<ol key={`ol-${index}`} className="list-decimal space-y-1 pl-5">{items.map((item, itemIndex) => <li key={itemIndex}>{renderInlineMarkdown(item, onOpenFileAtLine)}</li>)}</ol>);
      continue;
    }

    if (/^\s*>\s?/.test(line)) {
      const quote = [];
      while (index < lines.length && /^\s*>\s?/.test(lines[index])) {
        quote.push(lines[index].replace(/^\s*>\s?/, ''));
        index += 1;
      }
      blocks.push(<blockquote key={`quote-${index}`} className="border-l-2 border-sky-500/50 pl-3 text-slate-400">{quote.map((item, quoteIndex) => <span key={quoteIndex} className="block">{renderInlineMarkdown(item, onOpenFileAtLine)}</span>)}</blockquote>);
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
              <tr>{headers.map((header, cellIndex) => <th key={cellIndex} className="border-b border-slate-700 px-3 py-2 font-semibold">{renderInlineMarkdown(header, onOpenFileAtLine)}</th>)}</tr>
            </thead>
            <tbody>{rows.map((row, rowIndex) => <tr key={rowIndex} className="odd:bg-slate-950/60 even:bg-slate-900/50">
              {headers.map((_, cellIndex) => <td key={cellIndex} className="border-t border-slate-800 px-3 py-2 align-top text-slate-300">{renderInlineMarkdown(row[cellIndex] || '', onOpenFileAtLine)}</td>)}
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
    blocks.push(<p key={`p-${index}`} className="whitespace-pre-wrap break-words">{renderInlineMarkdown(paragraph.join('\n'), onOpenFileAtLine)}</p>);
  }

  return <div className="space-y-2 text-sm leading-relaxed text-slate-100">{blocks}</div>;
}

export function CodingAgentWorkspace({
  messages,
  input,
  projectRoot,
  projectStatus,
  appliedPatchLog = [],
  brokerStatus,
  onSynchronizeBroker,
  directory,
  path,
  proposal,
  streamingDiffPreview = null,
  clarificationAction,
  clarificationCards = null,
  onSubmitClarificationCards,
  onDismissClarificationCards,
  onChooseWorkspaceResolution,
  teamworkState = null,
  swarmBoardState = null,
  onDismissSwarmBoard,
  onApproveTeamwork,
  onCancelTeamwork,
  onDismissTeamwork,
  pendingPermissionPrompt = null,
  onRespondPermissionPrompt,
  blockedExternalPathPrompt = null,
  onAllowExternalReadonlyPathAndRetry,
  onDismissExternalReadonlyPath,
  browserSubagentStatus = null,
  browserSubagentFrame = null,
  pendingBrowserApproval = null,
  workflowChecklist = [],
  waitStatus = null,
  turnStartedAt = null,
  turnDurationMs = null,
  approvalWaitMs = 0,
  approvalWaitStartedAt = null,
  onRespondBrowserApproval,
  onStopBrowserSubagent,
  autoRepairChoice,
  deleteConfirmed,
  activity,
  busy,
  attachingProjectRoot = null,
  streaming,
  errorMessage,
  statusMessage,
  onInputChange,
  onSelectProject,
  onAttachProjectByPath,
  onClearProject,
  onApproveProposal,
  onAutoRepairChange,
  onDeleteConfirmationChange,
  onRejectProposal,
  onApplyProposal,
  onApplySelectedHunks,
  onSubmitInlineDiffProposal,
  onUndoProposal,
  onAcceptHunk,
  onRejectHunk,
  onRequestRepair,
  onCancelRepair,
  onCancelRequest,
  onSendMessage,
  onClearMessages,
  onCompactConversation,
  onRestoreCheckpointTurn,
  onUndoToMessage,
  onRateMessage,
  workflowCanResume = false,
  onContinueWorkflow,
  providerRecovery = null,
  onResumeProviderTask,
  onExecuteWorkflow,
  conversations,
  activeConversationId,
  savedProjects = [],
  attachedProjects = [],
  projectRunStates = {},
  authorizedBrowserRoots = null,
  devBrowserAccess = false,
  onAddProject,
  onSwitchProject,
  onRemoveSavedProject,
  onReorderProjects,
  onMoveProject,
  onStartNewConversationInProject,
  onRestoreConversation,
  onRequestDeleteConversation,
  onRenameConversation,
  onMoveConversationToProject,
  isGitRepo = false,
  executionMode = 'local',
  worktreePath,
  worktreeBranch,
  sandboxPermissionPreset = 'ask_every_time',
  onSetSandboxPermissionPreset,
  onSetExecutionMode,
  onRemoveWorktree,
  onMergeWorktree,
  inboxTasks = [],
  inboxUnreadCount = 0,
  onFocusInboxTask,
  onCancelRunByProjectKey,
  onCopyMessages,
  copiedItem,
  onOpenMcpSettings,
  agentTerminalEntries = [],
  agentTerminalRunSeq = 0,
  onClearAgentTerminalEntries,
}: CodingAgentWorkspaceProps) {
  const [forceAgentTabSignal, setForceAgentTabSignal] = useState(0);
  const isTrustedDesktop = Boolean(window.electronAPI);
  const canSelectProject = isTrustedDesktop || (
    window.location.protocol === 'http:'
    && ['localhost', '127.0.0.1'].includes(window.location.hostname)
    && window.location.port === String(runtimeConfig.services.devServer.port)
  );
  const workspaceLayout = useWorkspaceLayout({ initialCollapsed: true });
  const setDockCollapsed = workspaceLayout.setIsCollapsed;
  const setDockActiveTab = workspaceLayout.setActiveTab;

  useEffect(() => {
    if (agentTerminalRunSeq > 0) {
      setDockCollapsed(false);
      setDockActiveTab('terminal');
    }
  }, [agentTerminalRunSeq, setDockCollapsed, setDockActiveTab]);
  const { toggleCollapse } = workspaceLayout;
  const [showProjectBar, setShowProjectBar] = useState(() => (typeof window !== 'undefined' ? window.innerWidth >= 1024 : true));
  const [inboxOpen, setInboxOpen] = useState(false);
  const [composerAttachments, setComposerAttachments] = useState<CodingImageAttachment[]>([]);
  const [docAttachments, setDocAttachments] = useState<Array<{ id: string; name: string; content: string; sizeBytes: number }>>([]);
  const [quickOpenOpen, setQuickOpenOpen] = useState(false);
  const [quickOpenQuery, setQuickOpenQuery] = useState('');
  const [quickOpenIndex, setQuickOpenIndex] = useState(0);
  const quickOpenInputRef = useRef<HTMLInputElement | null>(null);
  const [attachmentError, setAttachmentError] = useState<string | null>(null);
  const [previewImageSrc, setPreviewImageSrc] = useState<string | null>(null);
  const imageFileInputRef = useRef<HTMLInputElement | null>(null);
  const [mergeModalOpen, setMergeModalOpen] = useState(false);
  const [mergeRemoveAfter, setMergeRemoveAfter] = useState(true);
  const [mergeBusy, setMergeBusy] = useState(false);
  const [mergeError, setMergeError] = useState<string | null>(null);
  const [memoryCount, setMemoryCount] = useState<number>(0);
  const [livePreviewTasks, setLivePreviewTasks] = useState<Array<{
    id: string;
    projectRoot: string;
    command: string;
    port: number;
    status: 'running' | 'stopped';
  }>>([]);
  const refreshLivePreviewTasks = useCallback(async () => {
    try {
      const qs = projectRoot ? `?projectRoot=${encodeURIComponent(projectRoot)}` : '';
      const res = await codingFetch(`${runtimeConfig.services.http.baseUrl}/api/coding/background-tasks${qs}`);
      if (!res.ok) return;
      const data = (await res.json()) as { tasks?: Array<{ id: string; projectRoot: string; command: string; port: number; status: string }> };
      if (Array.isArray(data.tasks)) {
        setLivePreviewTasks(
          data.tasks.map((t) => ({
            id: String(t.id || ''),
            projectRoot: String(t.projectRoot || ''),
            command: String(t.command || 'Preview server'),
            port: Number(t.port || 0),
            status: t.status === 'running' ? 'running' : 'stopped',
          })),
        );
      }
    } catch {
      // Ignore transient offline/unauthenticated background poll
    }
  }, [projectRoot]);
  const stopLivePreviewTask = useCallback(async (targetRoot?: string) => {
    try {
      await codingFetch(`${runtimeConfig.services.http.baseUrl}/api/coding/background-tasks/stop`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ projectRoot: targetRoot || projectRoot || undefined }),
      });
    } catch {
      // Ignore stop error
    } finally {
      void refreshLivePreviewTasks();
    }
  }, [projectRoot, refreshLivePreviewTasks]);
  useEffect(() => {
    void refreshLivePreviewTasks();
    if (workspaceLayout.isCollapsed) return undefined;
    const timer = window.setInterval(() => {
      void refreshLivePreviewTasks();
    }, 5000);
    return () => window.clearInterval(timer);
  }, [refreshLivePreviewTasks, workspaceLayout.isCollapsed, busy, streaming]);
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

  const fileViewer = useWorkspaceFileViewer(projectRoot);
  const chatInputRef = useRef<HTMLTextAreaElement | null>(null);
  const chatScrollRef = useRef<HTMLDivElement | null>(null);
  const [activeTurnMessageIndex, setActiveTurnMessageIndex] = useState<number | null>(null);
  const userTurnMarkers = useMemo<ChatTurnMarker[]>(() => {
    const markers: ChatTurnMarker[] = [];
    for (let i = 0; i < messages.length; i += 1) {
      const msg = messages[i];
      if (msg.role !== 'user') continue;
      let nextAssistant: CodingMessage | null = null;
      for (let j = i + 1; j < messages.length; j += 1) {
        if (messages[j].role === 'user') break;
        if (messages[j].role === 'assistant') {
          nextAssistant = messages[j];
        }
      }
      const replyText = String(nextAssistant?.content || '');
      let status: ChatTurnStatus = 'completed';
      if (!nextAssistant) {
        status = streaming ? 'running' : 'incomplete';
      } else if (nextAssistant.streaming) {
        status = 'running';
      } else if (
        /(?:could not complete this request|saved as incomplete|provider request failed|\*\*Status:\*\*\s*Failed|Status:\s*Failed|timed out|request was cancelled)/i.test(replyText)
        || (i === messages.length - 2 && (workflowCanResume || providerRecovery?.state === 'WAITING_FOR_PROVIDER'))
      ) {
        status = 'incomplete';
      } else if (nextAssistant.changedFiles && nextAssistant.changedFiles.length > 0) {
        status = 'edited';
      }
      markers.push({
        messageIndex: i,
        label: typeof msg.content === 'string' ? msg.content : '',
        status,
        durationMs: nextAssistant?.turnDurationMs,
        changedFilesCount: nextAssistant?.changedFiles?.length || 0,
        replyLength: replyText.length,
        createdAt: msg.createdAt,
      });
    }
    return markers;
  }, [messages, streaming, workflowCanResume, providerRecovery?.state]);
  const handleContinueFromTurn = useCallback(
    (turn: ChatTurnMarker) => {
      const isLastTurn =
        userTurnMarkers.length > 0 &&
        userTurnMarkers[userTurnMarkers.length - 1].messageIndex === turn.messageIndex;
      if (isLastTurn && providerRecovery?.state === 'WAITING_FOR_PROVIDER' && onResumeProviderTask) {
        onResumeProviderTask();
        return;
      }
      if (isLastTurn && workflowCanResume && onContinueWorkflow) {
        onContinueWorkflow();
        return;
      }
      const compactPrompt = String(turn.label || '').replace(/\s+/g, ' ').trim().slice(0, 140);
      const continueDraft = compactPrompt
        ? `Continue from my previous incomplete task: "${compactPrompt}" — check what is already done and finish the remaining steps.`
        : 'Continue from my previous incomplete task — check what is already done and finish the remaining steps.';
      onInputChange(continueDraft);
      window.setTimeout(() => {
        chatInputRef.current?.focus();
      }, 40);
    },
    [
      userTurnMarkers,
      providerRecovery?.state,
      onResumeProviderTask,
      workflowCanResume,
      onContinueWorkflow,
      onInputChange,
    ],
  );
  const handleJumpToMessage = useCallback(
    (messageIndex: number) => {
      userScrolledUpRef.current = true;
      setActiveTurnMessageIndex(messageIndex);
      const existing = chatScrollRef.current?.querySelector(`[data-message-index="${messageIndex}"]`);
      if (existing) {
        existing.scrollIntoView({ behavior: 'smooth', block: 'center' });
        return;
      }
      setShowAllMessages(true);
      setPendingScrollMessageIndex(messageIndex);
    },
    [],
  );
  const userScrolledUpRef = useRef(false);
  const handleChatScroll = useCallback(() => {
    const el = chatScrollRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (distanceFromBottom > 80) {
      userScrolledUpRef.current = true;
    } else if (distanceFromBottom <= 48) {
      userScrolledUpRef.current = false;
    }
  }, []);
  useEffect(() => {
    if (userScrolledUpRef.current) return;
    const el = chatScrollRef.current;
    if (!el) return;
    const raf = window.requestAnimationFrame(() => {
      el.scrollTop = el.scrollHeight;
    });
    return () => window.cancelAnimationFrame(raf);
  }, [messages, activity, streaming]);
  const [indexedFileHints, setIndexedFileHints] = useState<string[]>([]);
  const [loadedMapRoot, setLoadedMapRoot] = useState<string>('');
  const [symbolHints, setSymbolHints] = useState<Array<{ name: string; kind?: string; path?: string; line?: number }>>([]);
  const [mentionCursorIndex, setMentionCursorIndex] = useState<number>(0);
  const [mentionDismissed, setMentionDismissed] = useState<boolean>(false);
  const [activeMentionIdx, setActiveMentionIdx] = useState<number>(0);
  const [slashWorkflows, setSlashWorkflows] = useState<SlashWorkflowOption[]>([]);
  const [activeSlashIdx, setActiveSlashIdx] = useState<number>(0);
  const [slashDismissed, setSlashDismissed] = useState<boolean>(false);
  const [contextBudget, setContextBudget] = useState<{
    estimatedTokens: number;
    maxTokens: number | null;
    usagePercent: number | null;
    matchedRuleCount: number;
    matchedRules: Array<{ source: string; matchReason: string }>;
  } | null>(null);
  const [contextBudgetRequestSeq, setContextBudgetRequestSeq] = useState(0);
  const contextBudgetFetchedAtRef = useRef(new Map<string, number>());
  const contextBudgetProjectKeyRef = useRef<string | null>(null);
  const forcedContextBudgetProjectKeyRef = useRef<string | null>(null);
  const [diskCheckpoints, setDiskCheckpoints] = useState<DiskCheckpointItem[]>([]);
  const [checkpointNotice, setCheckpointNotice] = useState<string>('');
  const [externalMcpSummary, setExternalMcpSummary] = useState<{
    configPath: string | null;
    serverCount: number;
    toolCount: number;
  } | null>(null);
  const [swarmWorktrees, setSwarmWorktrees] = useState<Array<{
    slug: string;
    worktreePath: string;
    relativePath: string;
    head: string;
    branch: string;
    changedCount: number;
    statusLines: string[];
  }>>([]);
  const [worktreeStatusNotice, setWorktreeStatusNotice] = useState<{
    worktreePath?: string;
    clean?: boolean;
    message: string;
    conflictedFiles?: string[];
    diff?: string;
  } | null>(null);
  const [viewerTargetLine, setViewerTargetLine] = useState<number | null>(null);
  const [gitPushNotice, setGitPushNotice] = useState<string>('');
  const [interruptedTask, setInterruptedTask] = useState<{ projectRoot: string; prompt: string; savedAt: string } | null>(() => {
    try {
      const raw = typeof window !== 'undefined' ? window.localStorage.getItem('aiha.coding.backgroundQueue.v1') : null;
      return raw ? (JSON.parse(raw) as { projectRoot: string; prompt: string; savedAt: string }) : null;
    } catch {
      return null;
    }
  });

  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      if (streaming && projectRoot && messages.length > 0) {
        const lastUser = [...messages].reverse().find((m) => m.role === 'user');
        if (lastUser?.content) {
          window.localStorage.setItem('aiha.coding.backgroundQueue.v1', JSON.stringify({
            projectRoot,
            prompt: lastUser.content.slice(0, 500),
            savedAt: new Date().toISOString(),
          }));
        }
      } else if (!streaming && !busy) {
        window.localStorage.removeItem('aiha.coding.backgroundQueue.v1');
      }
    } catch {
      // ignore storage quota errors
    }
  }, [busy, messages, projectRoot, streaming]);

  const handleGitPush = useCallback(async () => {
    if (!projectRoot || typeof window.electronAPI?.pushDeveloperGit !== 'function') return;
    setGitPushNotice('');
    try {
      const res = await window.electronAPI.pushDeveloperGit();
      if (res.cancelled) {
        setGitPushNotice(res.reason || 'Push cancelled.');
      } else if (res.ok) {
        setGitPushNotice(res.prUrl ? `Pushed ${res.branch} · PR: ${res.prUrl}` : `Pushed ${res.branch} to origin.`);
      }
    } catch (err) {
      setGitPushNotice(err instanceof Error ? err.message : String(err));
    }
  }, [projectRoot]);

  const isBrowserRunActiveOrPresent = useMemo(() => {
    if (browserSubagentStatus && ['started', 'blocked', 'using_browser', 'thinking'].includes(browserSubagentStatus.phase)) {
      return true;
    }
    return activity.some(
      (a) => 'event' in a && (a.action.tool === 'browser_test_url' || a.action.tool === 'start_local_preview_server'),
    );
  }, [activity, browserSubagentStatus]);

  const fileViewerOpenFileRef = useRef(fileViewer.openFile);
  fileViewerOpenFileRef.current = fileViewer.openFile;
  const setDockCollapsedRef = useRef(workspaceLayout.setIsCollapsed);
  setDockCollapsedRef.current = workspaceLayout.setIsCollapsed;
  const setDockActiveTabRef = useRef(workspaceLayout.setActiveTab);
  setDockActiveTabRef.current = workspaceLayout.setActiveTab;

  const handleOpenFileAtLine = useCallback(async (
    targetFilePath: string,
    targetLineNum?: number,
    forceReload = false,
    options?: { preserveBrowserDock?: boolean },
  ) => {
    setViewerTargetLine(typeof targetLineNum === 'number' && targetLineNum > 0 ? targetLineNum : null);
    await fileViewerOpenFileRef.current(targetFilePath, forceReload ? { forceReload: true } : undefined);
    if (options?.preserveBrowserDock) return;
    setDockCollapsedRef.current(false);
    setDockActiveTabRef.current('viewer');
  }, []);

  const autoOpenedActivityIdsRef = useRef<Set<string>>(new Set());
  const refreshedEditActivityIdsRef = useRef<Set<string>>(new Set());
  const autoOpenedProposalKeyRef = useRef<string>('');
  const prevProposalStateRef = useRef<string | null>(null);
  const prevProposalPathsRef = useRef<string[]>([]);

  useEffect(() => {
    autoOpenedActivityIdsRef.current.clear();
    refreshedEditActivityIdsRef.current.clear();
    autoOpenedProposalKeyRef.current = '';
    prevProposalStateRef.current = null;
    prevProposalPathsRef.current = [];
  }, [projectRoot, activeConversationId]);

  useEffect(() => {
    if (!projectRoot || !activity.length) return;
    const fileTools = new Set([
      'read_file',
      'repo_browser.read_file',
      'repo_browser.open_file',
      'open_file',
      'edit_file',
      'write_file',
    ]);
    for (let i = activity.length - 1; i >= 0; i -= 1) {
      const item = activity[i];
      if (!('event' in item)) continue;
      if (!fileTools.has(item.action.tool)) continue;
      const target = item.action.target || item.result?.paths?.[0];
      if (!target || target === '.' || target.endsWith('/')) continue;
      const startLine = item.action.startLine ?? item.result?.startLine ?? null;
      const isEditWrite = item.action.tool === 'edit_file' || item.action.tool === 'write_file';
      const preserveBrowserDock = workspaceLayout.activeTab === 'browser' && isBrowserRunActiveOrPresent;
      if (isEditWrite && item.status === 'COMPLETED' && !refreshedEditActivityIdsRef.current.has(item.activityId)) {
        refreshedEditActivityIdsRef.current.add(item.activityId);
        autoOpenedActivityIdsRef.current.add(item.activityId);
        void handleOpenFileAtLine(target, typeof startLine === 'number' ? startLine : undefined, true, { preserveBrowserDock });
        break;
      }
      if (autoOpenedActivityIdsRef.current.has(item.activityId)) break;
      autoOpenedActivityIdsRef.current.add(item.activityId);
      void handleOpenFileAtLine(target, typeof startLine === 'number' ? startLine : undefined, false, { preserveBrowserDock });
      break;
    }
  }, [activity, handleOpenFileAtLine, isBrowserRunActiveOrPresent, projectRoot, workspaceLayout.activeTab]);

  useEffect(() => {
    if (!projectRoot) return;
    // Wait until the diff proposal is finalized (never fetch mid-stream truncated paths)
    // and never call read-file for brand-new create operations that don't exist on disk yet.
    if (streamingDiffPreview && !proposal) return;
    const targetEntry = proposal?.files?.[0];
    const targetFile = targetEntry?.path;
    if (!targetFile) return;
    const isNewFile = targetEntry.operation === 'create'
      || targetEntry.lines.some((line) => /^@@ -0,0 \+/.test(line));
    if (isNewFile) return;
    const key = `${proposal?.id || 'proposal'}:${targetFile}`;
    if (autoOpenedProposalKeyRef.current === key) return;
    autoOpenedProposalKeyRef.current = key;
    void handleOpenFileAtLine(targetFile);
  }, [handleOpenFileAtLine, projectRoot, proposal, streamingDiffPreview]);

  const {
    refreshFile: refreshViewerFile,
  } = fileViewer;
  const {
    isCollapsed: dockIsCollapsed,
    activeTab: dockActiveTab,
    setIsCollapsed: setDockIsCollapsed,
  } = workspaceLayout;
  useEffect(() => {
    if (!projectRoot) return;
    const currentState = proposal?.state || null;
    const currentPaths = proposal?.files?.map((f) => f.path).filter(Boolean) || [];
    const prevState = prevProposalStateRef.current;
    const prevPaths = prevProposalPathsRef.current;

    const transitionedToAppliedOrUndone =
      (prevState !== currentState && (currentState === 'completed' || currentState === 'undone'))
      || (prevState === 'completed' && !currentState);

    if (transitionedToAppliedOrUndone) {
      const pathsToRefresh = currentPaths.length > 0 ? currentPaths : prevPaths;
      for (const filePath of pathsToRefresh) {
        void refreshViewerFile(filePath);
      }
      if (pathsToRefresh.length > 0 && !(dockActiveTab === 'browser' && isBrowserRunActiveOrPresent)) {
        if (dockIsCollapsed) setDockIsCollapsed(false);
        if (dockActiveTab !== 'viewer') setDockActiveTab('viewer');
      }
    }

    prevProposalStateRef.current = currentState;
    if (currentPaths.length > 0) {
      prevProposalPathsRef.current = currentPaths;
    }
  }, [dockActiveTab, dockIsCollapsed, isBrowserRunActiveOrPresent, projectRoot, proposal?.files, proposal?.state, refreshViewerFile, setDockActiveTab, setDockIsCollapsed]);

  useEffect(() => {
    setIndexedFileHints([]);
    setSymbolHints([]);
    setLoadedMapRoot('');
    setDiskCheckpoints([]);
    setExternalMcpSummary(null);
    setSwarmWorktrees([]);
    setWorktreeStatusNotice(null);
  }, [projectRoot]);

  const refreshSwarmWorktrees = useCallback(async () => {
    if (!projectRoot || typeof window.electronAPI?.listDeveloperWorktrees !== 'function') return;
    try {
      const res = await window.electronAPI.listDeveloperWorktrees();
      if (res && Array.isArray(res.worktrees)) {
        setSwarmWorktrees(res.worktrees);
      }
    } catch {
      // ignore non-git or offline worktree inspection failures
    }
  }, [projectRoot]);

  const handleCreateSwarmWorktree = useCallback(async () => {
    if (!projectRoot || typeof window.electronAPI?.createDeveloperWorktree !== 'function') return;
    try {
      const res = await window.electronAPI.createDeveloperWorktree({ workerId: 'swarm-worker' });
      setWorktreeStatusNotice({
        worktreePath: res.worktreePath || undefined,
        clean: res.ok,
        message: res.ok ? `Created isolated worktree ${res.slug}` : (res.reason || 'Could not create worktree.'),
      });
      await refreshSwarmWorktrees();
    } catch (err) {
      setWorktreeStatusNotice({
        clean: false,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }, [projectRoot, refreshSwarmWorktrees]);

  const handleCheckSwarmWorktree = useCallback(async (worktreePath: string) => {
    if (typeof window.electronAPI?.checkDeveloperWorktreeConflicts !== 'function') return;
    try {
      const res = await window.electronAPI.checkDeveloperWorktreeConflicts({ worktreePath });
      setWorktreeStatusNotice({
        worktreePath,
        clean: res.clean,
        message: res.message,
        conflictedFiles: res.conflictedFiles,
        diff: res.diff,
      });
    } catch (err) {
      setWorktreeStatusNotice({
        worktreePath,
        clean: false,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }, []);

  const handleStageSwarmWorktreeDiff = useCallback(async (worktreePath: string) => {
    if (typeof window.electronAPI?.checkDeveloperWorktreeConflicts !== 'function' || !onSubmitInlineDiffProposal) return;
    try {
      const res = await window.electronAPI.checkDeveloperWorktreeConflicts({ worktreePath });
      if (!res.clean || !res.diff.trim()) {
        setWorktreeStatusNotice({
          worktreePath,
          clean: res.clean,
          message: res.clean ? 'No tracked diff to stage for approval.' : res.message,
          conflictedFiles: res.conflictedFiles,
        });
        return;
      }
      await onSubmitInlineDiffProposal('worktree-merge', res.diff, `Stage clean swarm worktree patch (${res.statusLines.length} files)`);
      setWorktreeStatusNotice({
        worktreePath,
        clean: true,
        message: 'Worktree diff staged as proposal for user approval.',
      });
    } catch (err) {
      setWorktreeStatusNotice({
        worktreePath,
        clean: false,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }, [onSubmitInlineDiffProposal]);

  const handleRemoveSwarmWorktree = useCallback(async (worktreePath: string) => {
    if (typeof window.electronAPI?.removeDeveloperWorktree !== 'function') return;
    try {
      await window.electronAPI.removeDeveloperWorktree({ worktreePath });
      setWorktreeStatusNotice(null);
      await refreshSwarmWorktrees();
    } catch (err) {
      setWorktreeStatusNotice({
        worktreePath,
        clean: false,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }, [refreshSwarmWorktrees]);

  const refreshDiskCheckpoints = useCallback(async () => {
    if (!projectRoot || typeof window.electronAPI?.listDeveloperCheckpoints !== 'function') return;
    try {
      const list = await window.electronAPI.listDeveloperCheckpoints();
      if (Array.isArray(list)) setDiskCheckpoints(list);
    } catch {
      // ignore offline checkpoint list errors
    }
  }, [projectRoot]);

  const handleSaveCheckpoint = useCallback(async () => {
    if (!projectRoot || typeof window.electronAPI?.createDeveloperCheckpoint !== 'function') return;
    try {
      const cp = await window.electronAPI.createDeveloperCheckpoint({
        label: messages[messages.length - 1]?.content?.slice(0, 60) || `Turn ${messages.length} snapshot`,
        turnIndex: messages.length,
      });
      setCheckpointNotice(`Saved checkpoint (${cp.fileCount} files)`);
      window.setTimeout(() => setCheckpointNotice(''), 2500);
      void refreshDiskCheckpoints();
    } catch {
      // ignore
    }
  }, [messages, projectRoot, refreshDiskCheckpoints]);

  const handleRestoreCheckpoint = useCallback(async (checkpoint: DiskCheckpointItem) => {
    if (!projectRoot || typeof window.electronAPI?.restoreDeveloperCheckpoint !== 'function') return;
    try {
      const res = await window.electronAPI.restoreDeveloperCheckpoint(checkpoint.id);
      if (res.ok) {
        onRestoreCheckpointTurn?.(checkpoint.turnIndex);
        fileViewer.retryActiveFile();
        setCheckpointNotice(`Restored ${res.restoredCount} changed / removed ${res.removedCount} files`);
        window.setTimeout(() => setCheckpointNotice(''), 3000);
        void refreshDiskCheckpoints();
      }
    } catch {
      // ignore
    }
  }, [fileViewer, onRestoreCheckpointTurn, projectRoot, refreshDiskCheckpoints]);

  useEffect(() => {
    void refreshDiskCheckpoints();
    void refreshSwarmWorktrees();
    if (projectRoot && typeof window.electronAPI?.listExternalMcpTools === 'function') {
      void window.electronAPI.listExternalMcpTools().then((res) => {
        if (res && typeof res === 'object') {
          setExternalMcpSummary({
            configPath: res.configPath || null,
            serverCount: Number(res.serverCount) || 0,
            toolCount: Array.isArray(res.tools) ? res.tools.length : 0,
          });
        }
      }).catch(() => undefined);
    }
  }, [projectRoot, appliedPatchLog?.length, refreshDiskCheckpoints, refreshSwarmWorktrees]);

  const attachedProjectRoot = projectRoot && (!projectStatus || projectStatus === 'PROJECT_ATTACHED')
    ? projectRoot
    : null;

  useEffect(() => {
    if (typeof window === 'undefined' || !runtimeConfig?.services?.http?.baseUrl) return undefined;
    const cached = attachedProjectRoot ? getGlobalProjectCacheEntry(attachedProjectRoot) : undefined;
    if (cached && Array.isArray(cached.workflows)) {
      setSlashWorkflows(cached.workflows as SlashWorkflowOption[]);
      if (isGlobalProjectCacheFresh(cached)) {
        return undefined;
      }
    }
    let cancelled = false;
    const baseUrl = runtimeConfig.services.http.baseUrl;
    const rootParam = attachedProjectRoot ? `?projectRoot=${encodeURIComponent(attachedProjectRoot)}` : '';
    void runProjectMetaSingleFlight(attachedProjectRoot || null, 'workflows', async () => {
      const res = await codingFetch(`${baseUrl}/api/coding/workflows${rootParam}`);
      return res.ok ? res.json() : null;
    })
      .then((data: { workflows?: SlashWorkflowOption[] } | null) => {
        if (!cancelled && Array.isArray(data?.workflows)) {
          setSlashWorkflows(data.workflows);
          if (attachedProjectRoot) {
            updateGlobalProjectCacheEntry(attachedProjectRoot, { workflows: data.workflows });
          }
        }
      })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [attachedProjectRoot]);

  useEffect(() => {
    if (typeof window === 'undefined' || !runtimeConfig?.services?.http?.baseUrl) return undefined;
    const handlePromptSent = (event: Event) => {
      const detail = (event as CustomEvent<{ projectRoot?: string | null }>).detail;
      const promptProjectKey = normalizeProjectRoot(detail?.projectRoot || '') || '__unassigned__';
      const activeProjectKey = normalizeProjectRoot(attachedProjectRoot || '') || '__unassigned__';
      if (promptProjectKey === activeProjectKey) {
        forcedContextBudgetProjectKeyRef.current = activeProjectKey;
        setContextBudgetRequestSeq((previous) => previous + 1);
      }
    };
    window.addEventListener('coding:prompt-sent', handlePromptSent);
    return () => window.removeEventListener('coding:prompt-sent', handlePromptSent);
  }, [attachedProjectRoot]);

  useEffect(() => {
    if (typeof window === 'undefined' || !runtimeConfig?.services?.http?.baseUrl) return undefined;
    let cancelled = false;
    const projectKey = normalizeProjectRoot(attachedProjectRoot || '') || '__unassigned__';
    const projectSwitched = contextBudgetProjectKeyRef.current !== projectKey;
    contextBudgetProjectKeyRef.current = projectKey;
    const forcedByPrompt = forcedContextBudgetProjectKeyRef.current === projectKey;
    if (forcedByPrompt) forcedContextBudgetProjectKeyRef.current = null;
    const payloadMessages = messages.map(({ role, content }) => ({ role, content }));
    const payloadActiveFiles = fileViewer.openTabs.map((t) => t.path);
    const budgetSignature = attachedProjectRoot
      ? JSON.stringify({
          projectRoot: attachedProjectRoot,
          messages: payloadMessages,
          activeFiles: payloadActiveFiles,
          prompt: input,
        })
      : null;
    const cached = attachedProjectRoot ? getGlobalProjectCacheEntry(attachedProjectRoot) : undefined;
    const cachedBudget = cached?.contextBudget;
    if (
      cachedBudget
      && typeof cachedBudget.estimatedTokens === 'number'
      && Number.isFinite(cachedBudget.estimatedTokens)
      && (projectSwitched || cached.contextBudgetSignature === budgetSignature)
    ) {
      const validMaxTokens =
        typeof cachedBudget.maxTokens === 'number' && Number.isFinite(cachedBudget.maxTokens) && cachedBudget.maxTokens > 0
          ? cachedBudget.maxTokens
          : null;
      const validUsagePercent =
        validMaxTokens !== null && typeof cachedBudget.usagePercent === 'number' && Number.isFinite(cachedBudget.usagePercent)
          ? cachedBudget.usagePercent
          : null;
      setContextBudget({
        estimatedTokens: cachedBudget.estimatedTokens,
        maxTokens: validMaxTokens,
        usagePercent: validUsagePercent,
        matchedRuleCount: typeof cachedBudget.matchedRuleCount === 'number' ? cachedBudget.matchedRuleCount : 0,
        matchedRules: Array.isArray(cachedBudget.matchedRules) ? cachedBudget.matchedRules : [],
      });
      if (!forcedByPrompt && isGlobalProjectCacheFresh(cached) && cached.contextBudgetSignature === budgetSignature) {
        contextBudgetFetchedAtRef.current.set(projectKey, Date.now());
        return undefined;
      }
    }
    const lastFetchedAt = contextBudgetFetchedAtRef.current.get(projectKey) || 0;
    if (!projectSwitched && !forcedByPrompt && Date.now() - lastFetchedAt < 15_000) {
      return undefined;
    }
    contextBudgetFetchedAtRef.current.set(projectKey, Date.now());
    const budgetEndpointKey =
      payloadMessages.length === 0 && payloadActiveFiles.length === 0 && !input
        ? 'context-budget::empty'
        : `context-budget::${budgetSignature || ''}`;
    const timer = window.setTimeout(() => {
      void runProjectMetaSingleFlight(attachedProjectRoot || null, budgetEndpointKey, async () => {
        const res = await codingFetch(`${runtimeConfig.services.http.baseUrl}/api/coding/context-budget`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            projectRoot: attachedProjectRoot || undefined,
            messages: payloadMessages,
            activeFiles: payloadActiveFiles,
            prompt: input,
          }),
        });
        return res.ok ? res.json() : null;
      })
        .then((data) => {
          if (cancelled) return;
          if (data && typeof data.estimatedTokens === 'number' && Number.isFinite(data.estimatedTokens)) {
            if (attachedProjectRoot) {
              updateGlobalProjectCacheEntry(attachedProjectRoot, {
                contextBudget: data,
                contextBudgetSignature: budgetSignature,
              });
            }
            const validMaxTokens =
              typeof data.maxTokens === 'number' && Number.isFinite(data.maxTokens) && data.maxTokens > 0
                ? data.maxTokens
                : null;
            const validUsagePercent =
              validMaxTokens !== null && typeof data.usagePercent === 'number' && Number.isFinite(data.usagePercent)
                ? data.usagePercent
                : null;
            setContextBudget({
              estimatedTokens: data.estimatedTokens,
              maxTokens: validMaxTokens,
              usagePercent: validUsagePercent,
              matchedRuleCount: typeof data.matchedRuleCount === 'number' ? data.matchedRuleCount : 0,
              matchedRules: Array.isArray(data.matchedRules) ? data.matchedRules : [],
            });
          } else {
            setContextBudget(null);
          }
        })
        .catch(() => {
          if (!cancelled) setContextBudget(null);
        });
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [attachedProjectRoot, messages, input, fileViewer.openTabs, contextBudgetRequestSeq]);

  const activeSlashMatch = useMemo(() => {
    if (slashDismissed || mentionDismissed === false && input.includes('@')) {
      // let mention popup take precedence if cursor is inside @mention
    }
    const trimmed = input.trimStart();
    if (!trimmed.startsWith('/') || trimmed.includes('\n')) return null;
    const firstWord = trimmed.split(/\s+/)[0] || '/';
    if (trimmed.length > firstWord.length) return null;
    return firstWord.toLowerCase();
  }, [input, mentionDismissed, slashDismissed]);

  const slashCandidates = useMemo(() => {
    if (!activeSlashMatch) return [];
    const builtInCommands: SlashWorkflowOption[] = [
      { command: '/plan', title: 'Implementation Plan', description: 'Generate a structured Implementation Plan artifact before editing', template: '__ACTION_PLAN__' },
      { command: '/teamwork', title: 'Teamwork Orchestrator', description: 'Run 2-phase multi-agent /teamwork scoping, approval, and verified execution', template: '__ACTION_TEAMWORK__' },
      { command: '/swarm', title: 'Parallel Swarm', description: 'Dispatch concurrent worker subagents with a shared message board', template: '__ACTION_SWARM__' },
      { command: '/explain', title: 'Explain code or project', description: 'Summarize how the target file or project works', template: 'Explain how this project or the referenced file works:' },
      { command: '/fix', title: 'Fix bug or issue', description: 'Inspect, repair, and verify a bug', template: 'Inspect and fix the following issue:' },
      { command: '/test', title: 'Run or write tests', description: 'Run project tests or add test coverage', template: 'Run the existing tests and report or fix any failures:' },
      { command: '/review', title: 'Review changes', description: 'Perform a read-only code review for bugs and edge cases', template: 'Review the codebase or recent changes for bugs, security issues, and edge cases:' },
      { command: '/commit', title: 'Prepare commit summary', description: 'Summarize current git status and diff for a commit', template: '@git Summarize the current changes and suggest a concise commit message.' },
    ];
    const merged: SlashWorkflowOption[] = [];
    const seen = new Set<string>();
    for (const wf of [...builtInCommands, ...slashWorkflows]) {
      const key = wf.command.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(wf);
    }
    return merged.filter((wf) => wf.command.toLowerCase().startsWith(activeSlashMatch)).slice(0, 8);
  }, [activeSlashMatch, slashWorkflows]);

  const slashMenuOpen = Boolean(activeSlashMatch && slashCandidates.length > 0);

  const applySlashWorkflow = useCallback((wf: SlashWorkflowOption) => {
    setSlashDismissed(true);
    if (wf.template === '__ACTION_COMPACT__') {
      onInputChange('');
      onCompactConversation?.();
      return;
    }
    if (wf.template === '__ACTION_PLAN__' || wf.template === '__ACTION_TEAMWORK__' || wf.template === '__ACTION_SWARM__') {
      const prefix = wf.template === '__ACTION_TEAMWORK__' ? '/teamwork ' : wf.template === '__ACTION_SWARM__' ? '/swarm ' : '/plan ';
      onInputChange(prefix);
      window.requestAnimationFrame(() => {
        chatInputRef.current?.focus();
      });
      return;
    }
    onInputChange(`${wf.template} `);
    window.requestAnimationFrame(() => {
      chatInputRef.current?.focus();
    });
  }, [onCompactConversation, onInputChange]);

  const activeMentionMatch = useMemo(() => {
    if (mentionDismissed) return null;
    const cursor = Math.min(input.length, mentionCursorIndex > 0 ? mentionCursorIndex : input.length);
    const beforeCursor = input.slice(0, cursor);
    const match = beforeCursor.match(/(?:^|\s)@([^\s@]{0,80})$/);
    if (!match) return null;
    const prefixOffset = match[0].startsWith('@') ? 0 : 1;
    const start = (match.index || 0) + prefixOffset;
    return {
      query: match[1] || '',
      start,
      end: cursor,
    };
  }, [input, mentionCursorIndex, mentionDismissed]);

  useEffect(() => {
    if (!activeMentionMatch || !projectRoot || !isTrustedDesktop) return;
    if (loadedMapRoot === projectRoot) return;
    const getMap = window.electronAPI?.getDeveloperRepositoryMap;
    if (typeof getMap !== 'function') return;
    let cancelled = false;
    setLoadedMapRoot(projectRoot);
    void getMap().then((repoMap: unknown) => {
      if (cancelled || !repoMap || typeof repoMap !== 'object') return;
      const typed = repoMap as {
        directorySummary?: unknown;
        structure?: Array<{ path?: unknown; type?: unknown }>;
      };
      const nextPaths = new Set<string>();
      if (Array.isArray(typed.directorySummary)) {
        for (const item of typed.directorySummary) {
          if (typeof item === 'string' && item.trim()) nextPaths.add(item.replace(/\\/g, '/'));
        }
      }
      if (Array.isArray(typed.structure)) {
        for (const item of typed.structure) {
          if (item && typeof item.path === 'string' && item.path.trim()) {
            nextPaths.add(item.path.replace(/\\/g, '/'));
          }
        }
      }
      setIndexedFileHints(Array.from(nextPaths).slice(0, 200));
    }).catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [activeMentionMatch, isTrustedDesktop, loadedMapRoot, projectRoot]);

  useEffect(() => {
    if (!activeMentionMatch || activeMentionMatch.query.length < 2 || !projectRoot || !isTrustedDesktop) {
      setSymbolHints([]);
      return undefined;
    }
    const searchSyms = window.electronAPI?.searchDeveloperSymbols;
    if (typeof searchSyms !== 'function') return undefined;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void searchSyms(activeMentionMatch.query).then((results: unknown) => {
        if (cancelled || !Array.isArray(results)) return;
        setSymbolHints(
          results
            .filter((item): item is { name: string; kind?: string; path?: string; line?: number } => (
              Boolean(item && typeof item === 'object' && typeof (item as { name?: unknown }).name === 'string')
            ))
            .slice(0, 8),
        );
      }).catch(() => undefined);
    }, 120);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [activeMentionMatch, isTrustedDesktop, projectRoot]);

  const mentionCandidates = useMemo<CodingMentionCandidate[]>(() => {
    if (!activeMentionMatch) return [];
    const queryLow = activeMentionMatch.query.toLowerCase();
    const seen = new Set<string>();
    const results: CodingMentionCandidate[] = [];
    const specialMentions: Array<{ label: string; detail: string; insertText: string }> = [
      { label: 'codebase', detail: 'Inject top-K codebase symbol & file map', insertText: 'codebase' },
      { label: 'terminal', detail: 'Attach recent terminal output (last 80 lines)', insertText: 'terminal' },
      { label: 'git', detail: 'Attach git status & diff', insertText: 'git' },
    ];
    for (const special of specialMentions) {
      if (!queryLow || special.label.includes(queryLow)) {
        seen.add(`s:${special.label}`);
        results.push({
          id: `special:${special.label}`,
          kind: 'symbol',
          label: special.label,
          detail: special.detail,
          insertText: special.insertText,
        });
      }
    }
    const pushFile = (rawPath: string, sourceDetail?: string) => {
      const clean = String(rawPath || '').replace(/\\/g, '/').replace(/^\.\//, '');
      if (!clean || seen.has(`f:${clean}`)) return;
      if (queryLow && !clean.toLowerCase().includes(queryLow)) return;
      seen.add(`f:${clean}`);
      results.push({
        id: `file:${clean}`,
        kind: 'file',
        label: clean,
        detail: sourceDetail,
        insertText: clean,
      });
    };

    for (const tab of fileViewer.openTabs) {
      pushFile(tab.path, 'open tab');
    }
    for (const file of proposal?.files || []) {
      pushFile(file.path, 'proposal');
    }
    for (const patch of appliedPatchLog || []) {
      for (const p of patch.files || []) pushFile(p, 'applied');
    }
    const dirPrefix = path && path !== '.' ? `${path.replace(/\\/g, '/').replace(/\/$/, '')}/` : '';
    for (const entry of directory || []) {
      if (entry.type === 'file') pushFile(`${dirPrefix}${entry.name}`, 'workspace');
    }
    for (const hint of indexedFileHints) {
      pushFile(hint, 'repo index');
    }
    for (const sym of symbolHints) {
      const key = `s:${sym.name}:${sym.path || ''}:${sym.line || 0}`;
      if (seen.has(key)) continue;
      if (queryLow && !sym.name.toLowerCase().includes(queryLow) && !(sym.path || '').toLowerCase().includes(queryLow)) {
        continue;
      }
      seen.add(key);
      results.push({
        id: key,
        kind: 'symbol',
        label: sym.name,
        detail: sym.path ? `${sym.path}${sym.line ? `:${sym.line}` : ''}` : sym.kind,
        insertText: sym.path ? `${sym.path} (${sym.name})` : sym.name,
      });
    }
    return results.slice(0, 8);
  }, [activeMentionMatch, appliedPatchLog, directory, fileViewer.openTabs, indexedFileHints, path, proposal?.files, symbolHints]);

  const mentionMenuOpen = Boolean(activeMentionMatch);

  useEffect(() => {
    setActiveMentionIdx((prev) => {
      if (mentionCandidates.length === 0) return 0;
      return Math.max(0, Math.min(prev, mentionCandidates.length - 1));
    });
  }, [mentionCandidates.length]);

  const applyMentionCandidate = useCallback((candidate: CodingMentionCandidate) => {
    if (!activeMentionMatch) return;
    const before = input.slice(0, activeMentionMatch.start);
    const after = input.slice(activeMentionMatch.end);
    const inserted = `@${candidate.insertText} `;
    const nextValue = `${before}${inserted}${after}`;
    onInputChange(nextValue);
    setMentionCursorIndex(before.length + inserted.length);
    setMentionDismissed(true);
    window.requestAnimationFrame(() => {
      const el = chatInputRef.current;
      if (el) {
        const pos = before.length + inserted.length;
        el.focus();
        el.setSelectionRange(pos, pos);
      }
    });
  }, [activeMentionMatch, input, onInputChange]);

  const handleRequestFileEdit = useCallback((targetPath: string) => {
    const clean = String(targetPath || '').replace(/\\/g, '/').replace(/^\.\//, '');
    if (!clean) return;
    const token = `@${clean}`;
    const trimmed = input.trim();
    const nextInput = trimmed
      ? (trimmed.includes(token) ? input : `${token} ${input}`)
      : `Edit ${token}: `;
    onInputChange(nextInput);
    setMentionDismissed(true);
    setMentionCursorIndex(nextInput.length);
    window.requestAnimationFrame(() => {
      const el = chatInputRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(nextInput.length, nextInput.length);
      }
    });
  }, [input, onInputChange]);
  const [artifactsByConversation, setArtifactsByConversation] = useState<Record<string, CodingArtifact[]>>({});
  const [activeArtifactId, setActiveArtifactId] = useState<string | null>(null);
  const [reviewComments, setReviewComments] = useState<InlineReviewComment[]>([]);
  const [reviewCommentsOpen, setReviewCommentsOpen] = useState<boolean>(false);
  const lastCapturedPlanMsgRef = useRef<string>('');
  const lastCapturedWalkthroughIdRef = useRef<string>('');
  const capturedBrowserVerifsRef = useRef<Set<string>>(new Set());

  const conversationArtifacts = useMemo(
    () => artifactsByConversation[activeConversationId] || [],
    [activeConversationId, artifactsByConversation],
  );

  const handleAddReviewComment = useCallback((item: Omit<InlineReviewComment, 'id'>) => {
    setReviewComments((prev) => [
      ...prev,
      { ...item, id: `comment-${Date.now()}-${Math.random().toString(36).slice(2, 7)}` },
    ]);
  }, []);

    const handleAddImageFiles = useCallback(async (files: File[]) => {
    const allowedImageTypes = new Set(['image/png', 'image/jpeg', 'image/webp']);
    const allowedDocExts = ['.pdf', '.txt', '.md', '.json', '.log'];
    const maxCount = 3;
    const maxBytes = 4 * 1024 * 1024;
    const maxDocBytes = 5 * 1024 * 1024;
    setAttachmentError(null);

    const imageFiles = files.filter((f) => allowedImageTypes.has(f.type));
    const docFiles = files.filter((f) => {
      const low = (f.name || '').toLowerCase();
      return !allowedImageTypes.has(f.type) && allowedDocExts.some((ext) => low.endsWith(ext));
    });
    if (imageFiles.length === 0 && docFiles.length === 0) {
      setAttachmentError('Only PNG/JPEG/WebP images or PDF/TXT/MD/JSON/LOG files are supported.');
      return;
    }

    if (docFiles.length > 0) {
      const availDocs = maxCount - docAttachments.length;
      if (availDocs <= 0) {
        setAttachmentError(`Maximum ${maxCount} documents per message.`);
      } else {
        const nextDocs: Array<{ id: string; name: string; content: string; sizeBytes: number }> = [];
        for (const df of docFiles.slice(0, availDocs)) {
          try {
            if (df.size > maxDocBytes) {
              throw new Error(`${df.name} exceeds 5 MB document limit.`);
            }
            let text = '';
            if (df.name.toLowerCase().endsWith('.pdf') || df.type === 'application/pdf') {
              const fd = new FormData();
              fd.append('file', df);
              const res = await codingFetch(`${runtimeConfig.services.http.baseUrl}/api/extract-pdf`, {
                method: 'POST',
                body: fd,
              });
              const json = await res.json();
              if (!res.ok || !json?.text) {
                throw new Error(json?.detail || `Failed to extract text from ${df.name}`);
              }
              text = String(json.text).slice(0, 6000);
            } else {
              text = (await df.text()).slice(0, 6000);
            }
            nextDocs.push({
              id: `doc-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
              name: df.name,
              content: text,
              sizeBytes: df.size,
            });
          } catch (err) {
            setAttachmentError(err instanceof Error ? err.message : String(err));
          }
        }
        if (nextDocs.length > 0) {
          setDocAttachments((prev) => [...prev, ...nextDocs].slice(0, maxCount));
        }
      }
    }

    if (imageFiles.length === 0) return;
    const availableSlots = maxCount - composerAttachments.length;
    if (availableSlots <= 0) {
      setAttachmentError(`Maximum ${maxCount} images per message.`);
      return;
    }
    const selected = imageFiles.slice(0, availableSlots);
    if (imageFiles.length > availableSlots) {
      setAttachmentError(`Maximum ${maxCount} images per message (extra files skipped).`);
    }

    const readAsDataUrl = (file: File) =>
      new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error(`Failed to read ${file.name}`));
        reader.readAsDataURL(file);
      });

    const compressIfNeeded = async (file: File, dataUrl: string): Promise<{ mimeType: 'image/png' | 'image/jpeg' | 'image/webp'; dataBase64: string; sizeBytes: number }> => {
      const commaIdx = dataUrl.indexOf(',');
      const rawB64 = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl;
      if (file.size <= maxBytes) {
        return {
          mimeType: file.type as 'image/png' | 'image/jpeg' | 'image/webp',
          dataBase64: rawB64,
          sizeBytes: file.size,
        };
      }
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error(`Failed to decode ${file.name}`));
        el.src = dataUrl;
      });
      const scale = Math.min(1, 1600 / Math.max(img.width || 1, img.height || 1));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round((img.width || 1) * scale));
      canvas.height = Math.max(1, Math.round((img.height || 1) * scale));
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Canvas 2D context unavailable.');
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      const outDataUrl = canvas.toDataURL('image/jpeg', 0.85);
      const outB64 = outDataUrl.slice(outDataUrl.indexOf(',') + 1);
      const estBytes = Math.floor((outB64.length * 3) / 4);
      if (estBytes > maxBytes) {
        throw new Error(`${file.name} exceeds 4 MB limit even after compression.`);
      }
      return { mimeType: 'image/jpeg', dataBase64: outB64, sizeBytes: estBytes };
    };

    const nextItems: CodingImageAttachment[] = [];
    for (const file of selected) {
      try {
        const dataUrl = await readAsDataUrl(file);
        const processed = await compressIfNeeded(file, dataUrl);
        nextItems.push({
          id: `img-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          name: file.name || 'screenshot.png',
          mimeType: processed.mimeType,
          dataBase64: processed.dataBase64,
          sizeBytes: processed.sizeBytes,
        });
      } catch (err) {
        setAttachmentError(err instanceof Error ? err.message : String(err));
      }
    }
    if (nextItems.length > 0) {
      setComposerAttachments((prev) => [...prev, ...nextItems].slice(0, maxCount));
    }
  }, [composerAttachments.length, docAttachments.length]);

  const [queuedMessages, setQueuedMessages] = useState<QueuedChatMessage[]>([]);
  const dispatchingQueueRef = useRef(false);
  const sendNowIdRef = useRef<string | null>(null);
  const pendingQueuedSendRef = useRef<QueuedChatMessage | null>(null);
  const handleSendWithComments = useCallback(() => {
    if (!input.trim() && composerAttachments.length === 0 && docAttachments.length === 0) return;
    const outgoingAttachments = composerAttachments.length > 0 ? [...composerAttachments] : undefined;
    const outgoingDocs = docAttachments.length > 0
      ? docAttachments.map((d) => ({ kind: 'document' as const, label: d.name, content: d.content }))
      : undefined;
    if (outgoingAttachments) {
      setComposerAttachments([]);
      setAttachmentError(null);
    }
    if (outgoingDocs) {
      setDocAttachments([]);
      setAttachmentError(null);
    }
    const reviewPrefix = reviewComments.length > 0
      ? `[REVIEW COMMENTS]\n${reviewComments.map((c) => `- [${c.targetLabel}${c.lineNumber ? `:${c.lineNumber}` : ''}] ${c.comment}`).join('\n')}\n\n`
      : '';
    const finalText = `${reviewPrefix}${input.trim()}`;
    if (reviewComments.length > 0) {
      setReviewComments([]);
      setReviewCommentsOpen(false);
    }
    if (busy || streaming) {
      setQueuedMessages((prev) => [
        ...prev,
        {
          id: `queued-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          text: finalText,
          attachments: outgoingAttachments,
          docs: outgoingDocs,
          createdAt: Date.now(),
        },
      ]);
      onInputChange('');
      return;
    }
    if (reviewPrefix) {
      onInputChange(finalText);
      window.requestAnimationFrame(() => onSendMessage(outgoingAttachments, outgoingDocs));
      return;
    }
    onSendMessage(outgoingAttachments, outgoingDocs);
  }, [busy, composerAttachments, docAttachments, input, onInputChange, onSendMessage, reviewComments, streaming]);

  const handleProceedPlan = useCallback((artifact: CodingArtifact) => {
    const commentBlock = reviewComments.length > 0
      ? `[REVIEW COMMENTS]\n${reviewComments.map((c) => `- [${c.targetLabel}${c.lineNumber ? `:${c.lineNumber}` : ''}] ${c.comment}`).join('\n')}\n\n`
      : '';
    onInputChange(`${commentBlock}Proceed with implementing the approved plan (${artifact.title}).`);
    if (reviewComments.length > 0) {
      setReviewComments([]);
      setReviewCommentsOpen(false);
    }
    window.requestAnimationFrame(() => onSendMessage());
  }, [onInputChange, onSendMessage, reviewComments]);

  useEffect(() => {
    if (!activeConversationId || messages.length < 2 || streaming) return;
    const lastIdx = messages.length - 1;
    const lastAssistant = messages[lastIdx];
    const prevUser = messages[lastIdx - 1];
    if (
      lastAssistant?.role === 'assistant'
      && lastAssistant.content.trim()
      && prevUser?.role === 'user'
      && /^\/plan\b/i.test(prevUser.content.trim())
    ) {
      const sig = `${activeConversationId}:${lastIdx}:${lastAssistant.content.length}`;
      if (lastCapturedPlanMsgRef.current === sig) return;
      lastCapturedPlanMsgRef.current = sig;
      const newArtifact: CodingArtifact = {
        id: `plan-${Date.now()}`,
        kind: 'implementation_plan',
        title: 'Implementation Plan',
        content: lastAssistant.content,
        createdAt: new Date().toISOString(),
        conversationId: activeConversationId,
      };
      setArtifactsByConversation((prev) => ({
        ...prev,
        [activeConversationId]: [...(prev[activeConversationId] || []), newArtifact],
      }));
      setActiveArtifactId(newArtifact.id);
      if (dockIsCollapsed) setDockIsCollapsed(false);
      if (dockActiveTab !== 'artifacts') setDockActiveTab('artifacts');
    }
  }, [activeConversationId, dockActiveTab, dockIsCollapsed, messages, setDockActiveTab, setDockIsCollapsed, streaming]);

  useEffect(() => {
    if (!activeConversationId || proposal?.state !== 'completed') return;
    const wtKey = `${activeConversationId}:${proposal.id || proposal.files.map((f) => f.path).join(',')}`;
    if (lastCapturedWalkthroughIdRef.current === wtKey) return;
    lastCapturedWalkthroughIdRef.current = wtKey;
    const fileLines = proposal.files.map((f) => `- \`${f.path}\` (${f.operation})`).join('\n');
    const checksLines = proposal.verification?.status
      ? `- Verification status: **${proposal.verification.status}**`
      : '- Verification completed.';
    const walkthrough: CodingArtifact = {
      id: `walkthrough-${Date.now()}`,
      kind: 'walkthrough',
      title: 'Walkthrough',
      content: `# Walkthrough\n\n## Changes Applied\n${fileLines}\n\n## Verification\n${checksLines}\n`,
      createdAt: new Date().toISOString(),
      conversationId: activeConversationId,
    };
    setArtifactsByConversation((prev) => ({
      ...prev,
      [activeConversationId]: [...(prev[activeConversationId] || []), walkthrough],
    }));
    setActiveArtifactId(walkthrough.id);
  }, [activeConversationId, proposal]);

  useEffect(() => {
    if (!activeConversationId || !activity || activity.length === 0) return;
    for (const item of activity) {
      if (!('event' in item)) continue;
      if (item.action.tool !== 'verify_in_browser' || item.status === 'STARTED') continue;
      const key = `${activeConversationId}:${item.timestamp || item.action.target}:${item.status}`;
      if (capturedBrowserVerifsRef.current.has(key)) continue;
      capturedBrowserVerifsRef.current.add(key);
      const res = (item.result || {}) as {
        consoleErrorCount?: number;
        httpErrorCount?: number;
        title?: string;
        finalUrl?: string;
        screenshotPath?: string;
        summary?: string;
      };
      const targetUrl = res.finalUrl || item.action.target || 'http://localhost';
      const cErr = Number(res.consoleErrorCount ?? 0);
      const hErr = Number(res.httpErrorCount ?? 0);
      const artifact: CodingArtifact = {
        id: `browser-verify-${Date.now()}`,
        kind: 'walkthrough',
        title: `Browser Verification (${cErr === 0 && hErr === 0 ? 'PASS' : 'ERRORS'})`,
        content: [
          '# Browser Verification',
          '',
          `- **URL:** ${targetUrl}`,
          ...(res.title ? [`- **Title:** ${res.title}`] : []),
          `- **Console Errors:** ${cErr}`,
          `- **HTTP >= 400 Errors:** ${hErr}`,
          ...(res.screenshotPath ? [`- **Screenshot Artifact:** \`${res.screenshotPath}\``] : []),
          ...(res.summary ? ['', res.summary] : []),
        ].join('\n'),
        createdAt: new Date().toISOString(),
        conversationId: activeConversationId,
      };
      setArtifactsByConversation((prev) => ({
        ...prev,
        [activeConversationId]: [...(prev[activeConversationId] || []), artifact],
      }));
      setActiveArtifactId(artifact.id);
    }
  }, [activeConversationId, activity]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        toggleCollapse();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'm') {
        e.preventDefault();
        workspaceLayout.setIsCollapsed(false);
        workspaceLayout.toggleExpand();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key === 'Tab') {
        e.preventDefault();
        const tabOrder: Array<'home' | 'review' | 'artifacts' | 'viewer' | 'explorer' | 'terminal'> = [
          'home', 'review', 'artifacts', 'viewer', 'explorer', 'terminal',
        ];
        const idx = tabOrder.indexOf(workspaceLayout.activeTab as typeof tabOrder[number]);
        const nextIdx = idx < 0 ? 0 : (e.shiftKey ? (idx - 1 + tabOrder.length) % tabOrder.length : (idx + 1) % tabOrder.length);
        workspaceLayout.setIsCollapsed(false);
        workspaceLayout.setActiveTab(tabOrder[nextIdx]);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'w' && !workspaceLayout.isCollapsed && workspaceLayout.activeTab === 'viewer' && fileViewer.activeFilePath) {
        e.preventDefault();
        fileViewer.closeTab(fileViewer.activeFilePath);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'p') {
        e.preventDefault();
        setQuickOpenQuery('');
        setQuickOpenIndex(0);
        setQuickOpenOpen((prev) => !prev);
        window.setTimeout(() => quickOpenInputRef.current?.focus(), 20);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setQuickSwitcherQuery('');
        setQuickSwitcherIndex(0);
        setQuickSwitcherOpen((prev) => !prev);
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
  }, [fileViewer, toggleCollapse, workspaceLayout]);
  const awaitingProposalApproval = Boolean(
    proposal && (proposal.state === 'awaiting_approval' || proposal.lifecycleState === 'WAITING_FOR_APPROVAL'),
  );
  const proposalNeedsDecision = Boolean(proposal && ['awaiting_approval', 'approved', 'applying', 'verifying'].includes(proposal.state || ''));
  useEffect(() => {
    const pending = pendingQueuedSendRef.current;
    if (pending) {
      if (busy || streaming) return;
      if (input === pending.text) {
        pendingQueuedSendRef.current = null;
        onSendMessage(pending.attachments, pending.docs);
        window.setTimeout(() => {
          dispatchingQueueRef.current = false;
        }, 200);
      }
      return;
    }
    if (busy || streaming || proposalNeedsDecision || dispatchingQueueRef.current) return;
    if (queuedMessages.length === 0) return;
    const targetId = sendNowIdRef.current;
    sendNowIdRef.current = null;
    const nextItem = targetId
      ? (queuedMessages.find((q) => q.id === targetId) || queuedMessages[0])
      : queuedMessages[0];
    if (!nextItem) return;
    dispatchingQueueRef.current = true;
    pendingQueuedSendRef.current = nextItem;
    setQueuedMessages((prev) => prev.filter((q) => q.id !== nextItem.id));
    if (input === nextItem.text) {
      pendingQueuedSendRef.current = null;
      onSendMessage(nextItem.attachments, nextItem.docs);
      window.setTimeout(() => {
        dispatchingQueueRef.current = false;
      }, 200);
    } else {
      onInputChange(nextItem.text);
    }
  }, [busy, streaming, proposalNeedsDecision, queuedMessages, input, onInputChange, onSendMessage]);

  const handleQueueSendNow = useCallback((id: string) => {
    setQueuedMessages((prev) => {
      const idx = prev.findIndex((q) => q.id === id);
      if (idx <= 0) return prev;
      const picked = prev[idx];
      return [picked, ...prev.slice(0, idx), ...prev.slice(idx + 1)];
    });
    sendNowIdRef.current = id;
    if (busy || streaming) {
      onCancelRequest();
    }
  }, [busy, streaming, onCancelRequest]);

  const handleQueueEdit = useCallback((id: string) => {
    const item = queuedMessages.find((q) => q.id === id);
    if (!item) return;
    setQueuedMessages((prev) => prev.filter((q) => q.id !== id));
    onInputChange(item.text);
    if (item.attachments && item.attachments.length > 0) {
      setComposerAttachments((prev) => [...prev, ...item.attachments!]);
    }
    window.setTimeout(() => chatInputRef.current?.focus(), 20);
  }, [queuedMessages, onInputChange]);

  const handleQueueDelete = useCallback((id: string) => {
    setQueuedMessages((prev) => prev.filter((q) => q.id !== id));
  }, []);
  const [showAllMessages, setShowAllMessages] = useState(false);
  useEffect(() => {
    const container = chatScrollRef.current;
    if (!container || userTurnMarkers.length < 2 || typeof IntersectionObserver === 'undefined') {
      return;
    }
    const visibleSet = new Set<number>();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const rawIdx = entry.target.getAttribute('data-message-index');
          const idx = rawIdx !== null ? Number(rawIdx) : Number.NaN;
          if (!Number.isFinite(idx)) continue;
          if (entry.isIntersecting) {
            visibleSet.add(idx);
          } else {
            visibleSet.delete(idx);
          }
        }
        if (visibleSet.size > 0) {
          const topVisible = Math.min(...visibleSet);
          setActiveTurnMessageIndex(topVisible);
        }
      },
      {
        root: container,
        rootMargin: '-10% 0px -65% 0px',
        threshold: 0,
      },
    );
    for (const marker of userTurnMarkers) {
      const node = container.querySelector(`[data-message-index="${marker.messageIndex}"]`);
      if (node) observer.observe(node);
    }
    return () => observer.disconnect();
  }, [userTurnMarkers, showAllMessages]);
  const [dismissedError, setDismissedError] = useState('');
  const [dismissedStatus, setDismissedStatus] = useState('');
  const [dismissedDesktopNotice, setDismissedDesktopNotice] = useState(false);
  const [openProjectMenuRoot, setOpenProjectMenuRoot] = useState<string | null>(null);
  const [copiedProjectName, setCopiedProjectName] = useState(false);
  const [confirmRemoveProject, setConfirmRemoveProject] = useState(false);
  const projectMenuRef = useRef<HTMLDivElement | null>(null);
  const [conversationSearch, setConversationSearch] = useState('');
  const [ftsSearchResults, setFtsSearchResults] = useState<CodingConversationSummary[]>([]);
  const ftsSearchSeqRef = useRef(0);
  useEffect(() => {
    const query = conversationSearch.trim();
    if (!query) {
      ftsSearchSeqRef.current += 1;
      setFtsSearchResults([]);
      return undefined;
    }
    const seq = ftsSearchSeqRef.current + 1;
    ftsSearchSeqRef.current = seq;
    const timer = window.setTimeout(() => {
      void searchSharedConversations(runtimeConfig.services.http.baseUrl, query, codingFetch).then((results) => {
        if (ftsSearchSeqRef.current !== seq || results === null) return;
        setFtsSearchResults(results);
      });
    }, 250);
    return () => window.clearTimeout(timer);
  }, [conversationSearch]);
  const [projectFilterOpen, setProjectFilterOpen] = useState(false);
  const [projectFilterQuery, setProjectFilterQuery] = useState('');
  const [expandedProjects, setExpandedProjects] = useState<Record<string, boolean>>({});
  const [showAllTasksByProject, setShowAllTasksByProject] = useState<Record<string, boolean>>({});
  const [renamingTaskId, setRenamingTaskId] = useState<string | null>(null);
  const [renameTaskDraft, setRenameTaskDraft] = useState<string>('');
  const [pendingScrollMessageIndex, setPendingScrollMessageIndex] = useState<number | null>(null);
  const [leftSidebarWidth, setLeftSidebarWidth] = useState<number>(256);

  const handleStartResizeLeftSidebar = useCallback((event: React.MouseEvent) => {
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = leftSidebarWidth;
    const onMouseMove = (moveEvent: MouseEvent) => {
      const next = Math.min(420, Math.max(200, startWidth + (moveEvent.clientX - startX)));
      setLeftSidebarWidth(next);
    };
    const onMouseUp = () => {
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
    };
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
  }, [leftSidebarWidth]);

  useEffect(() => {
    if (pendingScrollMessageIndex === null) return;
    const el = document.querySelector(`[data-message-index="${pendingScrollMessageIndex}"]`);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      setPendingScrollMessageIndex(null);
    }
  }, [messages.length, pendingScrollMessageIndex]);
  const [copiedProjectPath, setCopiedProjectPath] = useState(false);
  const [draggedProjectRoot, setDraggedProjectRoot] = useState<string | null>(null);
  const [dropIndicator, setDropIndicator] = useState<{ root: string; position: 'above' | 'below' } | null>(null);
  const armedDragRootRef = useRef<string | null>(null);
  const isDraggingRef = useRef(false);
  const [addProjectModalOpen, setAddProjectModalOpen] = useState(false);
  const [addProjectPathInput, setAddProjectPathInput] = useState('');
  const [addProjectModalError, setAddProjectModalError] = useState('');
  const [headerSwitcherOpen, setHeaderSwitcherOpen] = useState(false);
  const headerSwitcherRef = useRef<HTMLDivElement | null>(null);
  const chatHeaderRef = useRef<HTMLElement | null>(null);
  const [usingBrowserPopoverOpen, setUsingBrowserPopoverOpen] = useState(false);
  const [permissionMenuOpen, setPermissionMenuOpen] = useState(false);
  const [addContextMenuOpen, setAddContextMenuOpen] = useState(false);
  const addContextMenuRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!addContextMenuOpen) return;
    const onOutside = (ev: MouseEvent) => {
      if (addContextMenuRef.current && !addContextMenuRef.current.contains(ev.target as Node)) {
        setAddContextMenuOpen(false);
      }
    };
    const onEsc = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') setAddContextMenuOpen(false);
    };
    window.addEventListener('mousedown', onOutside);
    window.addEventListener('keydown', onEsc);
    return () => {
      window.removeEventListener('mousedown', onOutside);
      window.removeEventListener('keydown', onEsc);
    };
  }, [addContextMenuOpen]);
  const [composerExpanded, setComposerExpanded] = useState(false);
  const [composerFocused, setComposerFocused] = useState(false);
  const composerShrinkTimerRef = useRef<number | null>(null);
  useEffect(() => {
    const el = chatInputRef.current;
    if (!el) return;
    if (composerShrinkTimerRef.current !== null) {
      window.clearTimeout(composerShrinkTimerRef.current);
      composerShrinkTimerRef.current = null;
    }
    if (!input.trim()) {
      setComposerExpanded(false);
      el.style.height = '52px';
      return;
    }
    if (composerExpanded) {
      el.style.height = '45vh';
      return;
    }
    el.style.height = 'auto';
    const fullHeight = Math.min(220, Math.max(52, el.scrollHeight));
    el.style.height = `${fullHeight}px`;
    if (!composerFocused && fullHeight > 88) {
      composerShrinkTimerRef.current = window.setTimeout(() => {
        if (chatInputRef.current && !composerExpanded) {
          chatInputRef.current.style.height = '76px';
        }
        composerShrinkTimerRef.current = null;
      }, 2500);
    }
    return () => {
      if (composerShrinkTimerRef.current !== null) {
        window.clearTimeout(composerShrinkTimerRef.current);
        composerShrinkTimerRef.current = null;
      }
    };
  }, [input, composerExpanded, composerFocused]);
  const permissionMenuRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!permissionMenuOpen) return;
    const onOutside = (ev: MouseEvent) => {
      if (permissionMenuRef.current && !permissionMenuRef.current.contains(ev.target as Node)) {
        setPermissionMenuOpen(false);
      }
    };
    window.addEventListener('mousedown', onOutside);
    return () => window.removeEventListener('mousedown', onOutside);
  }, [permissionMenuOpen]);
  const [checkpointsPopoverOpen, setCheckpointsPopoverOpen] = useState(false);
  const [checkpointItems, setCheckpointItems] = useState<Array<{ checkpointId: string; label: string; fileCount: number; affectedPaths: string[] }>>([]);
  const [checkpointPreview, setCheckpointPreview] = useState<{
    checkpointId: string;
    willRestore: string[];
    willRemove: string[];
    fileDiffs?: Array<{ path: string; diff: string }>;
  } | null>(null);
  const [checkpointDiffOpen, setCheckpointDiffOpen] = useState(false);
  const [fileCheckpointNotice, setFileCheckpointNotice] = useState<string | null>(null);
  const [schedulesPopoverOpen, setSchedulesPopoverOpen] = useState(false);
  const [scheduleItems, setScheduleItems] = useState<Array<{
    id: string;
    name: string;
    status: string;
    actionPolicy?: string;
    schedule?: { expr?: string };
    history?: Array<{ runId: string; startedAt?: string; status: string; elapsedMs?: number; summary?: string }>;
  }>>([]);
  const [scheduleExprInput, setScheduleExprInput] = useState('every 30m');
  const [schedulePromptInput, setSchedulePromptInput] = useState('');
  const [scheduleNotice, setScheduleNotice] = useState<string | null>(null);
  const [expandedHistoryJobId, setExpandedHistoryJobId] = useState<string | null>(null);
  const [runningScheduleJobId, setRunningScheduleJobId] = useState<string | null>(null);
  const [toolsSkillsPopoverOpen, setToolsSkillsPopoverOpen] = useState(false);
  const [capabilitiesStatus, setCapabilitiesStatus] = useState<{
    embeddingMode?: string;
    embeddingReadiness?: string;
    imageGenReady?: boolean;
    imageGenProviders?: string[];
    mcpCount?: number;
    mcpServers?: Array<{ name: string; transport?: string }>;
    skillCount?: number;
    skills?: Array<{ name: string; description: string; source: string }>;
    supervisorReady?: boolean;
    diagnosticsStatus?: { cachedFiles?: number; lastCheckedAt?: number | null; errorCount?: number; warningCount?: number };
    providerHealth?: {
      activeProviderId?: string | null;
      activeProviderType?: string | null;
      activeModel?: string | null;
      cooldowns?: Array<{ key: string; remainingSeconds: number }>;
      quotaBlocked?: string[];
      usage?: {
        totalCalls?: number;
        estimatedInputTokens?: number;
        estimatedOutputTokens?: number;
        cachedTokens?: number;
        cacheHitPct?: number;
        cached_tokens?: number;
        cache_hit_pct?: number;
      };
    };
  } | null>(null);
  const [providerHealthPopoverOpen, setProviderHealthPopoverOpen] = useState(false);
  const [providerHealth, setProviderHealth] = useState<{
    activeProviderId?: string | null;
    activeProviderType?: string | null;
    activeModel?: string | null;
    cooldowns?: Array<{ key: string; remainingSeconds: number }>;
    quotaBlocked?: string[];
    usage?: {
      totalCalls?: number;
      estimatedInputTokens?: number;
      estimatedOutputTokens?: number;
      cachedTokens?: number;
      cacheHitPct?: number;
      cached_tokens?: number;
      cache_hit_pct?: number;
    };
  } | null>(null);
  const [gitPopoverOpen, setGitPopoverOpen] = useState(false);
  const [gitStatusData, setGitStatusData] = useState<{
    ok?: boolean;
    branch?: string;
    dirtyCount?: number;
    files?: Array<{ status: string; path: string; hasConflict?: boolean }>;
    conflicts?: Array<{ path: string; status: string; hasMarkers?: boolean }>;
    hasConflicts?: boolean;
    branches?: string[];
    rebaseInProgress?: boolean;
    error?: string;
  } | null>(null);
  const [gitCommitMessage, setGitCommitMessage] = useState('');
  const [gitNewBranch, setGitNewBranch] = useState('');
  const [gitTagName, setGitTagName] = useState('');
  const [gitMergeBranch, setGitMergeBranch] = useState('');
  const [gitCherryPickRef, setGitCherryPickRef] = useState('');
  const [gitDiscardTarget, setGitDiscardTarget] = useState<string | null>(null);
  const [gitDiffOpen, setGitDiffOpen] = useState(false);
  const [gitDiffHunks, setGitDiffHunks] = useState<Array<{ header: string; patch: string }>>([]);
  const [gitStashesOpen, setGitStashesOpen] = useState(false);
  const [gitStashes, setGitStashes] = useState<string[]>([]);
  const [gitWorktreesOpen, setGitWorktreesOpen] = useState(false);
  const [gitWorktrees, setGitWorktrees] = useState<Array<{ worktreePath: string; branch?: string; isMain?: boolean }>>([]);
  const [gitNewWorktreeBranch, setGitNewWorktreeBranch] = useState('');
  const [gitRemoveWorktreeTarget, setGitRemoveWorktreeTarget] = useState<string | null>(null);
  const [artifactPanelOpen, setArtifactPanelOpen] = useState(false);
  const [gitConfirmAction, setGitConfirmAction] = useState<
    'commit' | 'stash' | 'checkout' | 'pull' | 'push' | 'tag' | 'merge' | 'cherry-pick' | 'rebase-continue' | 'rebase-abort' | null
  >(null);
  const [gitNotice, setGitNotice] = useState<string | null>(null);
  const [gitBusy, setGitBusy] = useState(false);
  const [testsPopoverOpen, setTestsPopoverOpen] = useState(false);
  const [findReplaceOpen, setFindReplaceOpen] = useState(false);
  const [findQuery, setFindQuery] = useState('');
  const [replaceQuery, setReplaceQuery] = useState('');
  const [findRegex, setFindRegex] = useState(false);
  const [findCase, setFindCase] = useState(false);
  const [findInclude, setFindInclude] = useState('');
  const [findMatches, setFindMatches] = useState<Array<{ file: string; line: number; column: number; preview: string }>>([]);
  const [findBusy, setFindBusy] = useState(false);
  const [findNotice, setFindNotice] = useState<string | null>(null);
  const [replaceConfirm, setReplaceConfirm] = useState(false);
  const [mcpServersList, setMcpServersList] = useState<Array<{
    name: string;
    transport?: string;
    enabled?: boolean;
    command?: string;
    args?: string[];
    url?: string;
    source?: string;
  }>>([]);
  const [mcpAddName, setMcpAddName] = useState('');
  const [mcpAddTransport, setMcpAddTransport] = useState<'stdio' | 'http'>('stdio');
  const [mcpAddCommand, setMcpAddCommand] = useState('');
  const [mcpAddArgs, setMcpAddArgs] = useState('');
  const [mcpAddUrl, setMcpAddUrl] = useState('');
  const [mcpNotice, setMcpNotice] = useState<string | null>(null);
  const [installingSemantic, setInstallingSemantic] = useState(false);
  const [semanticInstallNotice, setSemanticInstallNotice] = useState<string | null>(null);
  const [localProviders, setLocalProviders] = useState<Array<{
    id: string;
    type: string;
    name: string;
    baseUrl: string;
    models: string[];
    defaultModel: string;
  }>>([]);
  const [localScanNotice, setLocalScanNotice] = useState<string | null>(null);
  const [scheduleInboxUnread, setScheduleInboxUnread] = useState(0);
  const [scheduleInboxItems, setScheduleInboxItems] = useState<Array<{
    jobId: string;
    jobName: string;
    runId: string;
    startedAt: string;
    status: string;
    summary: string;
    unread?: boolean;
  }>>([]);

  const latestParsedTests = useMemo(() => {
    for (let i = agentTerminalEntries.length - 1; i >= 0; i -= 1) {
      const parsed = agentTerminalEntries[i]?.parsedTests;
      if (parsed && parsed.suite) return parsed;
    }
    return null;
  }, [agentTerminalEntries]);

  const refreshProviderHealth = useCallback(async () => {
    try {
      const res = await codingFetch(`${runtimeConfig.services.http.baseUrl}/api/coding/provider-health`);
      const json = await res.json();
      if (json?.ok) setProviderHealth(json);
    } catch {
      // Keep last known snapshot
    }
  }, []);

  const refreshMcpServers = useCallback(async () => {
    try {
      const res = await codingFetch(`${runtimeConfig.services.http.baseUrl}/api/coding/mcp-servers?projectRoot=${encodeURIComponent(projectRoot || '')}`);
      const json = await res.json();
      if (json?.ok && Array.isArray(json.servers)) setMcpServersList(json.servers);
    } catch {
      setMcpServersList([]);
    }
  }, [projectRoot]);

  const refreshGitStatus = useCallback(async () => {
    if (!projectRoot) return;
    setGitBusy(true);
    try {
      const [statusRes, branchRes, rebaseRes] = await Promise.all([
        codingFetch(`${runtimeConfig.services.http.baseUrl}/api/coding/git/status?projectRoot=${encodeURIComponent(projectRoot)}&action=status`),
        codingFetch(`${runtimeConfig.services.http.baseUrl}/api/coding/git/status?projectRoot=${encodeURIComponent(projectRoot)}&action=branches`),
        codingFetch(`${runtimeConfig.services.http.baseUrl}/api/coding/git/rebase`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ projectRoot, action: 'status' }),
        }).catch(() => null),
      ]);
      const statusJson = await statusRes.json();
      const branchJson = await branchRes.json();
      const rebaseJson = rebaseRes ? await rebaseRes.json().catch(() => null) : null;
      const d = statusJson?.data || statusJson;
      const bd = branchJson?.data || branchJson;
      const entries = Array.isArray(d?.entries) ? d.entries : (Array.isArray(d?.files) ? d.files : []);
      setGitStatusData({
        ok: Boolean(statusJson?.ok),
        branch: d?.currentBranch || d?.branch || 'HEAD',
        dirtyCount: typeof d?.changedCount === 'number' ? d.changedCount : (typeof d?.dirtyCount === 'number' ? d.dirtyCount : entries.length),
        files: entries,
        conflicts: Array.isArray(d?.conflicts) ? d.conflicts : [],
        hasConflicts: Boolean(d?.hasConflicts),
        branches: Array.isArray(bd?.branches) ? bd.branches : [],
        rebaseInProgress: Boolean(rebaseJson?.rebaseInProgress),
        error: statusJson?.error || undefined,
      });
    } catch {
      setGitStatusData({ ok: false, error: 'Failed to inspect Git status.' });
    } finally {
      setGitBusy(false);
    }
  }, [projectRoot]);

  useEffect(() => {
    if (!projectRoot) {
      setGitStatusData(null);
      return;
    }
    void refreshGitStatus();
  }, [projectRoot, refreshGitStatus]);

  useEffect(() => {
    void refreshProviderHealth();
    const timer = window.setInterval(() => {
      void refreshProviderHealth();
    }, 15000);
    return () => window.clearInterval(timer);
  }, [refreshProviderHealth]);

  const handleExportSessionReport = useCallback(() => {
    const redact = (text: string): string =>
      String(text || '')
        .replace(/\b(?:gsk_|AIza|sk-or-v1-|sk-[A-Za-z0-9_-]{8,}|ghp_[A-Za-z0-9]{10,}|Bearer\s+[A-Za-z0-9._-]+)[A-Za-z0-9._-]*/gi, '[REDACTED]')
        .replace(/(api[_-]?key|token|secret|password)\s*[:=]\s*['"]?[^\s'"]+/gi, '$1=[REDACTED]');
    const lastUserMsg = [...messages].reverse().find((m) => m.role === 'user')?.content || '';
    const lastAssistantMsg = [...messages].reverse().find((m) => m.role === 'assistant')?.content || '';
    const lines: string[] = [
      '# AI Coding Agent Session Report',
      `- **Generated:** ${new Date().toISOString()}`,
      `- **Project:** \`${projectRoot || 'Unassigned'}\``,
      `- **Active Model:** \`${providerHealth?.activeModel || 'Unknown'}\``,
      '',
      '## Prompt',
      redact(lastUserMsg || '(No prompt recorded)'),
      '',
      '## Checklist Steps',
      ...(workflowChecklist.length > 0
        ? workflowChecklist.map((s) => `- [${s.status === 'done' ? 'x' : ' '}] **${s.title}** (${s.status}${typeof s.elapsedMs === 'number' ? `, ${s.elapsedMs}ms` : ''})`)
        : ['- (No checklist steps)']),
      '',
      '## Diagnostics & Test Results',
      capabilitiesStatus?.diagnosticsStatus
        ? `- Diagnostics Cache: ${capabilitiesStatus.diagnosticsStatus.cachedFiles ?? 0} files · ${capabilitiesStatus.diagnosticsStatus.errorCount ?? 0}E / ${capabilitiesStatus.diagnosticsStatus.warningCount ?? 0}W`
        : '- Diagnostics Cache: N/A',
      latestParsedTests
        ? `- Test Suite (${latestParsedTests.suite}): ${latestParsedTests.passed} passed, ${latestParsedTests.failed} failed, ${latestParsedTests.skipped} skipped`
        : '- Test Suite: N/A',
      ...(latestParsedTests?.failures || []).map((f) => `  - FAIL \`${f.name}\`${f.file ? ` (${f.file}${f.line ? `:${f.line}` : ''})` : ''}${f.message ? `: ${redact(f.message)}` : ''}`),
      '',
      '## Staged Diffs',
      ...(proposal?.files && proposal.files.length > 0
        ? proposal.files.map((f) => `### ${f.path} (${f.operation || 'modify'})\n\`\`\`diff\n${redact((f.lines || []).join('\n'))}\n\`\`\``)
        : ['(No staged diffs)']),
      '',
      '## Latest Assistant Summary',
      redact(lastAssistantMsg || '(None)'),
    ];
    const blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `coding-session-report-${Date.now()}.md`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }, [capabilitiesStatus?.diagnosticsStatus, latestParsedTests, messages, projectRoot, proposal?.files, providerHealth?.activeModel, workflowChecklist]);

  const renderToolsSkillsPopover = () => (
    <div
      data-testid="tools-skills-popover"
      className="absolute bottom-full left-0 right-0 sm:left-auto sm:right-0 z-40 mb-1.5 w-full sm:w-[min(22rem,100%)] max-w-full rounded-xl border border-slate-700 bg-[#101012] p-2.5 text-[11px] shadow-2xl space-y-2"
    >
      <div className="flex items-center justify-between border-b border-slate-800 pb-1">
        <span className="font-semibold text-slate-200">Tools, Skills & MCP</span>
        <button type="button" onClick={() => setToolsSkillsPopoverOpen(false)} className="text-slate-400 hover:text-white cursor-pointer">×</button>
      </div>
      {!capabilitiesStatus ? (
        <div className="text-[10px] text-slate-500">Loading capabilities...</div>
      ) : (
        <div className="max-h-80 overflow-y-auto space-y-1.5 text-[10px] pr-0.5">
          <div className="flex items-center justify-between rounded border border-slate-800 bg-slate-950/60 px-2 py-1">
            <span className="text-slate-400">Diagnostics Cache</span>
            <span className="font-mono text-slate-200">
              {capabilitiesStatus.diagnosticsStatus?.cachedFiles ?? 0} files · {capabilitiesStatus.diagnosticsStatus?.errorCount ?? 0}E / {capabilitiesStatus.diagnosticsStatus?.warningCount ?? 0}W
            </span>
          </div>
          <div className="flex items-center justify-between gap-2 rounded border border-slate-800 bg-slate-950/60 px-2 py-1">
            <span className="text-slate-400">Embeddings</span>
            <div className="flex items-center gap-1.5">
              <span className={capabilitiesStatus.embeddingMode === 'neural' ? 'font-mono text-emerald-300' : 'font-mono text-amber-300'}>
                {capabilitiesStatus.embeddingReadiness || capabilitiesStatus.embeddingMode || 'lexical_fallback'}
              </span>
              {capabilitiesStatus.embeddingMode !== 'neural' && (
                <button
                  type="button"
                  data-testid="enable-neural-search-btn"
                  disabled={installingSemantic}
                  onClick={async () => {
                    setInstallingSemantic(true);
                    setSemanticInstallNotice(null);
                    try {
                      const res = await codingFetch(`${runtimeConfig.services.http.baseUrl}/api/coding/install-semantic-embeddings`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ confirm: true }),
                      });
                      const json = await res.json();
                      setSemanticInstallNotice(json?.ok ? `Embeddings: ${json.embeddingMode}` : (json?.error || 'Install failed'));
                      if (json?.embeddingMode) {
                        setCapabilitiesStatus((prev) => (prev ? { ...prev, embeddingMode: json.embeddingMode } : prev));
                      }
                    } catch {
                      setSemanticInstallNotice('Failed to install semantic embeddings.');
                    } finally {
                      setInstallingSemantic(false);
                    }
                  }}
                  className="rounded border border-sky-500/40 bg-sky-500/10 px-1.5 py-0.5 text-[10px] text-sky-300 hover:bg-sky-500/20 disabled:opacity-50 cursor-pointer"
                >
                  {installingSemantic ? 'Installing...' : 'Enable Neural'}
                </button>
              )}
            </div>
          </div>
          {semanticInstallNotice && <div className="rounded bg-sky-500/10 px-2 py-1 text-[10px] text-sky-300">{semanticInstallNotice}</div>}
          <div className="flex items-center justify-between rounded border border-slate-800 bg-slate-950/60 px-2 py-1">
            <span className="text-slate-400">Image Gen</span>
            <span className={capabilitiesStatus.imageGenReady ? 'text-emerald-300' : 'text-slate-400'}>
              {capabilitiesStatus.imageGenReady ? `configured (${(capabilitiesStatus.imageGenProviders || []).join(', ')})` : 'SVG fallback / needs key'}
            </span>
          </div>
          <div className="rounded border border-slate-800 bg-slate-950/60 px-2 py-1.5 space-y-1">
            <div className="flex items-center justify-between text-slate-300 font-semibold">
              <span>MCP Servers ({mcpServersList.length || capabilitiesStatus.mcpCount || 0})</span>
              <span>Skills ({capabilitiesStatus.skillCount ?? 0})</span>
            </div>
            {mcpNotice && <div className="rounded bg-slate-800/80 px-1.5 py-0.5 text-[10px] text-sky-300">{mcpNotice}</div>}
            <div className="space-y-1 max-h-28 overflow-y-auto">
              {mcpServersList.map((m) => (
                <div key={`mcp-mgr:${m.name}`} className="flex items-center justify-between gap-1 rounded border border-slate-800/80 bg-slate-900/60 px-1.5 py-1">
                  <span className="truncate font-mono text-[10px] text-sky-300">
                    {m.name} ({m.transport || 'stdio'})
                  </span>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={async () => {
                        setMcpNotice(`Testing ${m.name}...`);
                        try {
                          const res = await codingFetch(`${runtimeConfig.services.http.baseUrl}/api/coding/mcp-servers/test`, {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ name: m.name, projectRoot }),
                          });
                          const json = await res.json();
                          setMcpNotice(json?.ok ? `${m.name}: OK (${json.toolCount ?? 0} tools)` : `${m.name}: ${json?.error || 'Failed'}`);
                        } catch {
                          setMcpNotice(`${m.name}: Test failed`);
                        }
                      }}
                      className="rounded border border-slate-700 px-1.5 py-0.5.5 text-[10px] text-slate-300 hover:bg-slate-800 cursor-pointer"
                    >
                      Test
                    </button>
                    {m.source === 'user' && (
                      <>
                        <button
                          type="button"
                          onClick={async () => {
                            await codingFetch(`${runtimeConfig.services.http.baseUrl}/api/coding/mcp-servers`, {
                              method: 'POST',
                              headers: { 'Content-Type': 'application/json' },
                              body: JSON.stringify({
                                name: m.name,
                                url: m.url || undefined,
                                command: m.command || undefined,
                                args: m.args || undefined,
                                enabled: m.enabled === false,
                              }),
                            });
                            await refreshMcpServers();
                            setMcpNotice(`${m.name}: ${m.enabled === false ? 'enabled' : 'disabled'}`);
                          }}
                          className="rounded border border-slate-700 px-1.5 py-0.5.5 text-[10px] text-slate-300 hover:bg-slate-800 cursor-pointer"
                        >
                          {m.enabled === false ? 'Enable' : 'Disable'}
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            await codingFetch(`${runtimeConfig.services.http.baseUrl}/api/coding/mcp-servers/${encodeURIComponent(m.name)}`, {
                              method: 'DELETE',
                            });
                            await refreshMcpServers();
                            setMcpNotice(`Removed ${m.name}`);
                          }}
                          className="rounded border border-rose-500/40 px-1.5 py-0.5.5 text-[10px] text-rose-300 hover:bg-rose-500/10 cursor-pointer"
                        >
                          Remove
                        </button>
                      </>
                    )}
                  </div>
                </div>
              ))}
            </div>
            <div className="pt-1 border-t border-slate-800/80 space-y-1">
              <div className="flex items-center gap-1">
                <input
                  type="text"
                  value={mcpAddName}
                  onChange={(e) => setMcpAddName(e.target.value)}
                  placeholder="Server name"
                  className="w-1/2 rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[10px] text-slate-200"
                />
                <select
                  value={mcpAddTransport}
                  onChange={(e) => setMcpAddTransport(e.target.value === 'http' ? 'http' : 'stdio')}
                  className="w-1/2 rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5.5 text-[10px] text-slate-200"
                >
                  <option value="stdio">stdio</option>
                  <option value="http">http</option>
                </select>
              </div>
              {mcpAddTransport === 'stdio' ? (
                <div className="flex items-center gap-1">
                  <input
                    type="text"
                    value={mcpAddCommand}
                    onChange={(e) => setMcpAddCommand(e.target.value)}
                    placeholder="command (e.g. npx)"
                    className="w-1/2 rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[10px] text-slate-200"
                  />
                  <input
                    type="text"
                    value={mcpAddArgs}
                    onChange={(e) => setMcpAddArgs(e.target.value)}
                    placeholder="args"
                    className="w-1/2 rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[10px] text-slate-200"
                  />
                </div>
              ) : (
                <input
                  type="text"
                  value={mcpAddUrl}
                  onChange={(e) => setMcpAddUrl(e.target.value)}
                  placeholder="http://127.0.0.1:8080/mcp"
                  className="w-full rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[10px] text-slate-200"
                />
              )}
              <button
                type="button"
                data-testid="mcp-add-btn"
                onClick={async () => {
                  if (!mcpAddName.trim()) return;
                  const payload = mcpAddTransport === 'http'
                    ? { name: mcpAddName.trim(), url: mcpAddUrl.trim(), enabled: true }
                    : { name: mcpAddName.trim(), command: mcpAddCommand.trim(), args: mcpAddArgs.trim(), enabled: true };
                  const res = await codingFetch(`${runtimeConfig.services.http.baseUrl}/api/coding/mcp-servers`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(payload),
                  });
                  const json = await res.json();
                  if (json?.ok) {
                    setMcpAddName('');
                    setMcpAddCommand('');
                    setMcpAddArgs('');
                    setMcpAddUrl('');
                    setMcpNotice(`Saved MCP server ${json.name}`);
                    await refreshMcpServers();
                  } else {
                    setMcpNotice(json?.error || json?.detail || 'Failed to save MCP server');
                  }
                }}
                className="w-full rounded bg-sky-600/80 px-2 py-0.5 text-[10px] font-semibold text-white hover:bg-sky-500 cursor-pointer"
              >
                Add MCP Server
              </button>
            </div>
            {(capabilitiesStatus.skills || []).slice(0, 4).map((s) => (
              <div key={`sk:${s.name}`} className="truncate font-mono text-[10px] text-emerald-300">Skill: {s.name}</div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
  const [quickSwitcherOpen, setQuickSwitcherOpen] = useState(false);
  const [quickSwitcherQuery, setQuickSwitcherQuery] = useState('');
  const [quickSwitcherConvResults, setQuickSwitcherConvResults] = useState<CodingConversationSummary[]>([]);
  const [quickSwitcherFileResults, setQuickSwitcherFileResults] = useState<Array<{ path: string; line: number; text: string }>>([]);
  const quickSwitcherFtsSeqRef = useRef(0);
  const quickSwitcherFileSeqRef = useRef(0);
  const [quickSwitcherIndex, setQuickSwitcherIndex] = useState(0);
  const quickSwitcherInputRef = useRef<HTMLInputElement | null>(null);
  const addProjectInputRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    if (!headerSwitcherOpen) return undefined;
    const handleOutside = (event: MouseEvent) => {
      if (headerSwitcherRef.current && !headerSwitcherRef.current.contains(event.target as Node)) {
        setHeaderSwitcherOpen(false);
      }
    };
    const handleEsc = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setHeaderSwitcherOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleEsc);
    };
  }, [headerSwitcherOpen]);
  useEffect(() => {
    if (!openProjectMenuRoot) {
      setConfirmRemoveProject(false);
      return undefined;
    }
    const handlePointerDown = (event: MouseEvent) => {
      if (projectMenuRef.current && !projectMenuRef.current.contains(event.target as Node)) {
        setOpenProjectMenuRoot(null);
      }
    };
    const handleMenuKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setOpenProjectMenuRoot(null);
        return;
      }
      if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && projectMenuRef.current) {
        const items = Array.from(
          projectMenuRef.current.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)'),
        );
        if (items.length === 0) return;
        event.preventDefault();
        const activeIndex = items.indexOf(document.activeElement as HTMLButtonElement);
        const nextIndex = event.key === 'ArrowDown'
          ? (activeIndex + 1) % items.length
          : (activeIndex <= 0 ? items.length - 1 : activeIndex - 1);
        items[nextIndex]?.focus();
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleMenuKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleMenuKeyDown);
    };
  }, [openProjectMenuRoot]);
  const effectiveProjects = useMemo<SavedCodingProject[]>(() => {
    const list: SavedCodingProject[] = [];
    const seen = new Set<string>();
    for (const item of savedProjects) {
      const key = normalizeProjectRoot(item.root);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      list.push(item);
    }
    if (projectRoot && !seen.has(normalizeProjectRoot(projectRoot))) {
      const now = new Date().toISOString();
      list.unshift({
        root: projectRoot,
        name: extractProjectName(projectRoot || ''),
        addedAt: now,
        lastUsedAt: now,
      });
    }
    return list;
  }, [projectRoot, savedProjects]);
  useEffect(() => {
    const handleProjectRemoving = (event: Event) => {
      const detail = (event as CustomEvent<{ projectRoot?: string }>).detail;
      if (!detail?.projectRoot) return;
      const key = normalizeProjectRoot(detail.projectRoot);
      evictProjectFileTreeCache(detail.projectRoot);
      contextBudgetFetchedAtRef.current.delete(key);
      if (forcedContextBudgetProjectKeyRef.current === key) forcedContextBudgetProjectKeyRef.current = null;
      setContextBudget(null);
    };
    window.addEventListener('coding:project-removing', handleProjectRemoving);
    return () => window.removeEventListener('coding:project-removing', handleProjectRemoving);
  }, []);
  useEffect(() => {
    if (!projectRoot) return;
    const projectKey = normalizeProjectRoot(projectRoot);
    setExpandedProjects((previous) => (previous[projectKey] === true ? previous : { ...previous, [projectKey]: true }));
    window.requestAnimationFrame(() => {
      const row = Array.from(document.querySelectorAll<HTMLElement>('[data-project-root]'))
        .find((element) => normalizeProjectRoot(element.dataset.projectRoot || '') === projectKey);
      row?.scrollIntoView({ block: 'nearest' });
    });
  }, [effectiveProjects, projectRoot, activeConversationId]);
  useEffect(() => {
    const prewarmRoots = effectiveProjects
      .filter((project) => (
        isTrustedDesktop
        || devBrowserAccess
        || Boolean(authorizedBrowserRoots?.some((r) => sameProjectRoot(r, project.root)))
      ))
      .map((project) => project.root);
    if (prewarmRoots.length === 0) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void prewarmWorkspaceFileTrees(prewarmRoots, controller.signal);
    }, 150);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [effectiveProjects, isTrustedDesktop, devBrowserAccess, authorizedBrowserRoots]);
  const quickSwitcherProjects = useMemo(() => {
    const q = quickSwitcherQuery.trim().toLowerCase();
    if (!q) return effectiveProjects;
    return effectiveProjects.filter(
      (project) => project.name.toLowerCase().includes(q) || project.root.toLowerCase().includes(q),
    );
  }, [effectiveProjects, quickSwitcherQuery]);
  useEffect(() => {
    if (quickSwitcherOpen) {
      window.requestAnimationFrame(() => quickSwitcherInputRef.current?.focus());
    } else {
      quickSwitcherFtsSeqRef.current += 1;
      quickSwitcherFileSeqRef.current += 1;
      setQuickSwitcherConvResults([]);
      setQuickSwitcherFileResults([]);
    }
  }, [quickSwitcherOpen]);
  useEffect(() => {
    if (!quickSwitcherOpen) return undefined;
    const query = quickSwitcherQuery.trim();
    if (!query) {
      quickSwitcherFtsSeqRef.current += 1;
      quickSwitcherFileSeqRef.current += 1;
      setQuickSwitcherConvResults([]);
      setQuickSwitcherFileResults([]);
      return undefined;
    }
    const seq = quickSwitcherFtsSeqRef.current + 1;
    quickSwitcherFtsSeqRef.current = seq;
    const fileSeq = quickSwitcherFileSeqRef.current + 1;
    quickSwitcherFileSeqRef.current = fileSeq;
    const timer = window.setTimeout(() => {
      void searchSharedConversations(runtimeConfig.services.http.baseUrl, query, codingFetch).then((results) => {
        if (quickSwitcherFtsSeqRef.current !== seq || results === null) return;
        setQuickSwitcherConvResults(results.slice(0, 8));
      });
      if (projectRoot && query.length >= 2) {
        const searchFiles = window.electronAPI?.searchDeveloperCode
          ? window.electronAPI.searchDeveloperCode(query, '.')
          : codingFetch(
              `${runtimeConfig.services.http.baseUrl}/api/coding/search-code?query=${encodeURIComponent(query)}&scope=.&projectRoot=${encodeURIComponent(projectRoot)}`,
            ).then((res) => (res.ok ? res.json() : null));
        void searchFiles
          .then((payload: { results?: Array<{ path?: string; line?: number; text?: string }> } | null) => {
            if (quickSwitcherFileSeqRef.current !== fileSeq || !payload?.results) return;
            setQuickSwitcherFileResults(
              payload.results
                .filter((item): item is { path: string; line?: number; text?: string } => Boolean(item && typeof item.path === 'string'))
                .slice(0, 8)
                .map((item) => ({ path: item.path, line: Number(item.line || 1), text: String(item.text || '') })),
            );
          })
          .catch(() => {
            if (quickSwitcherFileSeqRef.current === fileSeq) setQuickSwitcherFileResults([]);
          });
      } else {
        setQuickSwitcherFileResults([]);
      }
    }, 220);
    return () => window.clearTimeout(timer);
  }, [projectRoot, quickSwitcherOpen, quickSwitcherQuery]);
  useEffect(() => {
    if (addProjectModalOpen) {
      window.requestAnimationFrame(() => addProjectInputRef.current?.focus());
    }
  }, [addProjectModalOpen]);
  const handleTriggerAddProject = () => {
    if (busy || streaming) return;
    if (isTrustedDesktop) {
      onSelectProject();
      return;
    }
    setAddProjectModalError('');
    setAddProjectPathInput('');
    setAddProjectModalOpen(true);
  };
  const handleSubmitAddProjectModal = async (event: React.FormEvent) => {
    event.preventDefault();
    const trimmed = addProjectPathInput.trim().replace(/^["']|["']$/g, '').trim();
    if (!trimmed) {
      setAddProjectModalError('Enter a local project folder path.');
      return;
    }
    setAddProjectModalError('');
    const result = onAddProject
      ? await onAddProject(trimmed)
      : (onAttachProjectByPath ? (onAttachProjectByPath(trimmed), true) : false);
    const ok = typeof result === 'object' && result !== null ? result.ok : result !== false;
    const addError = typeof result === 'object' && result !== null ? result.error : undefined;
    if (ok) {
      setAddProjectModalOpen(false);
      setAddProjectPathInput('');
    } else {
      setAddProjectModalError(addError || 'Could not attach this folder path. Verify it exists on disk.');
    }
  };
  const formatRelativeTime = (iso: string) => {
    const ms = Date.now() - new Date(iso).getTime();
    if (!Number.isFinite(ms) || ms < 60_000) return 'now';
    const mins = Math.floor(ms / 60_000);
    if (mins < 60) return `${mins}m`;
    const hours = Math.floor(mins / 60);
    if (hours < 24) return `${hours}h`;
    const days = Math.floor(hours / 24);
    if (days < 30) return `${days}d`;
    const months = Math.floor(days / 30);
    return `${months}mo`;
  };
  const formatMessageTime = (iso?: string) => {
    if (!iso) return 'just now';
    const ms = nowTick - new Date(iso).getTime();
    if (!Number.isFinite(ms) || ms < 60_000) return 'just now';
    const mins = Math.floor(ms / 60_000);
    if (mins < 60) return `${mins}m ago`;
    const hours = Math.floor(mins / 60);
    if (hours < 24) return `${hours}h ago`;
    const days = Math.floor(hours / 24);
    return `${days}d ago`;
  };
  useEffect(() => {
    setDismissedError('');
  }, [errorMessage]);
  useEffect(() => {
    setDismissedStatus('');
    if (!statusMessage) {
      return undefined;
    }
    const timer = window.setTimeout(() => setDismissedStatus(statusMessage), 3500);
    return () => window.clearTimeout(timer);
  }, [statusMessage]);
  const [copyError, setCopyError] = useState('');
  const menuFeedbackTimerRef = useRef<number | null>(null);
  const scheduleMenuFeedbackReset = useCallback((reset: () => void, delayMs: number) => {
    if (menuFeedbackTimerRef.current !== null) {
      window.clearTimeout(menuFeedbackTimerRef.current);
    }
    menuFeedbackTimerRef.current = window.setTimeout(() => {
      menuFeedbackTimerRef.current = null;
      reset();
    }, delayMs);
  }, []);
  useEffect(() => () => {
    if (menuFeedbackTimerRef.current !== null) {
      window.clearTimeout(menuFeedbackTimerRef.current);
      menuFeedbackTimerRef.current = null;
    }
  }, []);
  const [feedbackAckIndex, setFeedbackAckIndex] = useState<number | null>(null);
  const [expandedHistoryDiffKey, setExpandedHistoryDiffKey] = useState<string | null>(null);
  useEffect(() => {
    if (!awaitingProposalApproval || busy) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.altKey && event.key === 'Enter' && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
        event.preventDefault();
        onApproveProposal();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [awaitingProposalApproval, busy, onApproveProposal]);
  const [nowTick, setNowTick] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNowTick(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  const activeConversationUpdatedAt = useMemo(
    () => conversations.find((c) => c.id === activeConversationId)?.updatedAt,
    [activeConversationId, conversations],
  );
  const lastConversationId = useRef(activeConversationId);
  const olderConversationStates = conversations
    .filter((conversation) => conversation.id !== activeConversationId && conversation.messages.length > 0)
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  const [approvalOptionIndex, setApprovalOptionIndex] = useState<number>(0);
  const [approvalSteerText, setApprovalSteerText] = useState('');
  useEffect(() => {
    setApprovalOptionIndex(0);
    setApprovalSteerText('');
  }, [pendingPermissionPrompt?.requestId, pendingPermissionPrompt?.command]);

  const submitPermissionChoice = (idx: number) => {
    if (!pendingPermissionPrompt || !onRespondPermissionPrompt) return;
    if (idx === 0) {
      onRespondPermissionPrompt('allow_once');
    } else if (idx === 1) {
      onRespondPermissionPrompt('allow_conversation');
    } else if (idx === 2) {
      onRespondPermissionPrompt('allow_workspace');
    } else {
      onRespondPermissionPrompt('deny');
      const steer = approvalSteerText.trim();
      if (steer) {
        onInputChange(steer);
        setApprovalSteerText('');
      }
      window.setTimeout(() => chatInputRef.current?.focus(), 0);
    }
  };

  const visibleMessages = showAllMessages || messages.length <= 10 ? messages : messages.slice(-10);
  const hiddenMessageCount = messages.length - visibleMessages.length;

  const renderBlockedExternalPathCard = () => {
    if (!blockedExternalPathPrompt || !onAllowExternalReadonlyPathAndRetry || !onDismissExternalReadonlyPath) return null;
    return (
      <div
        data-testid="blocked-external-path-card"
        role="region"
        aria-label="Sandbox blocked external file"
        className="coding-step-enter mx-auto mb-2 w-full max-w-3xl rounded-xl border border-amber-500/45 bg-slate-900/95 p-3 text-xs text-slate-200 shadow-lg"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="font-semibold text-amber-200">Sandbox blocked external file</p>
          <span className="rounded border border-emerald-500/40 bg-emerald-950/60 px-1.5 py-0.5 font-mono text-[10px] text-emerald-300">
            Read-Only (R) · APPCONTAINER_JOB_CONTAINED
          </span>
        </div>
        <p className="mt-1.5 rounded border border-slate-800 bg-slate-950/90 px-2.5 py-1.5 font-mono text-[11px] text-amber-200 break-all">
          {blockedExternalPathPrompt.path}
        </p>
        {blockedExternalPathPrompt.loading && (
          <p className="mt-1.5 text-[11px] text-sky-300">Granting read-only access &amp; retrying...</p>
        )}
        {blockedExternalPathPrompt.error && (
          <p className="mt-1.5 text-[11px] text-rose-300">{blockedExternalPathPrompt.error}</p>
        )}
        <div className="mt-2.5 flex items-center justify-end gap-2">
          <button
            type="button"
            disabled={blockedExternalPathPrompt.loading}
            onClick={() => onDismissExternalReadonlyPath()}
            className="rounded-lg border border-slate-700 bg-slate-800/80 px-2.5 py-1 text-[11px] text-slate-300 hover:bg-slate-700 disabled:opacity-50 cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            data-testid="allow-external-readonly-retry-btn"
            disabled={blockedExternalPathPrompt.loading}
            onClick={() => { void onAllowExternalReadonlyPathAndRetry(); }}
            className="rounded-lg border border-emerald-500/50 bg-emerald-500/20 px-3 py-1 text-[11px] font-medium text-emerald-200 hover:bg-emerald-500/30 disabled:opacity-50 cursor-pointer"
          >
            {blockedExternalPathPrompt.loading ? 'Granting read-only access & retrying...' : 'Allow Read-Only Access & Retry'}
          </button>
        </div>
      </div>
    );
  };

  const renderPermissionApprovalCard = () => {
    if (!pendingPermissionPrompt || !onRespondPermissionPrompt) return null;
    const cmdLabel = pendingPermissionPrompt.commandPrefix || pendingPermissionPrompt.command;
    const options = [
      { id: 'allow_once', label: 'Yes, allow this time' },
      { id: 'allow_conversation', label: `Yes, and always allow '${cmdLabel}' in this conversation` },
      { id: 'allow_workspace', label: `Yes, and always allow '${cmdLabel}' for this workspace` },
      { id: 'deny', label: 'No (tell the agent what to do instead)' },
    ];
    return (
      <div
        data-testid="docked-command-approval"
        role="region"
        aria-label="Sandbox permission approval"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              submitPermissionChoice(3);
            } else if (e.key === 'Escape') {
              e.preventDefault();
              onRespondPermissionPrompt('deny');
            }
            return;
          }
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setApprovalOptionIndex((prev) => (prev + 1) % options.length);
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setApprovalOptionIndex((prev) => (prev - 1 + options.length) % options.length);
          } else if (e.key >= '1' && e.key <= '4') {
            e.preventDefault();
            setApprovalOptionIndex(Number(e.key) - 1);
          } else if (e.key === 'Enter') {
            e.preventDefault();
            submitPermissionChoice(approvalOptionIndex);
          } else if (e.key === 'Escape') {
            e.preventDefault();
            onRespondPermissionPrompt('deny');
          }
        }}
        className="coding-step-enter mx-auto mb-2 w-full max-w-3xl rounded-xl border border-amber-500/45 bg-slate-900/95 p-3 text-xs text-slate-200 shadow-lg outline-none focus:border-sky-400/70"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="font-semibold text-amber-200">
            Allow {pendingPermissionPrompt.commandPrefix ? `${pendingPermissionPrompt.commandPrefix} command` : 'command execution'}?
          </p>
          <span
            className={`rounded border px-1.5 py-0.5 font-mono text-[10px] ${
              pendingPermissionPrompt.sandboxMode === 'HOST_OPT_IN'
                ? 'border-rose-500/50 bg-rose-950/60 text-rose-200'
                : pendingPermissionPrompt.sandboxMode === 'EXTERNAL_PATH_ACCESS'
                  ? 'border-amber-500/50 bg-amber-950/60 text-amber-200'
                  : 'border-emerald-500/40 bg-emerald-950/60 text-emerald-300'
            }`}
          >
            {pendingPermissionPrompt.sandboxMode || 'APPCONTAINER_JOB_CONTAINED'}
          </span>
        </div>
        <p className="mt-1.5 rounded border border-slate-800 bg-slate-950/90 px-2.5 py-1.5 font-mono text-[11px] text-slate-100 break-all">
          <span className="mr-1.5 text-slate-500">
            ..\{pendingPermissionPrompt.sandboxMode === 'HOST_OPT_IN' ? 'host' : (extractProjectName(projectRoot || '') || 'pc')} $
          </span>
          <span className="text-amber-200">{pendingPermissionPrompt.command}</span>
        </p>
        <p className="mt-1 text-[10px] text-slate-400">
          {pendingPermissionPrompt.sandboxMode === 'HOST_OPT_IN'
            ? 'Host Execution Approval Required · Runs directly on host outside AppContainer (explicit user approval)'
            : pendingPermissionPrompt.sandboxMode === 'EXTERNAL_PATH_ACCESS'
              ? 'External Path Access · Outside attached workspace (explicit user approval)'
              : 'Approval required · Sandbox isolated (hostFallback: ZERO)'}
        </p>
        <div className="mt-2 space-y-1">
          {options.map((opt, idx) => {
            const selected = approvalOptionIndex === idx;
            return (
              <button
                key={opt.id}
                type="button"
                data-testid={`approval-option-${idx + 1}`}
                onClick={() => setApprovalOptionIndex(idx)}
                onDoubleClick={() => submitPermissionChoice(idx)}
                className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[11px] transition-colors cursor-pointer ${
                  selected
                    ? 'border border-sky-500/50 bg-sky-500/15 text-sky-100'
                    : 'border border-transparent text-slate-300 hover:bg-slate-800/70'
                }`}
              >
                <span className={`font-mono text-[10px] ${selected ? 'text-sky-300' : 'text-slate-500'}`}>
                  {idx + 1}.
                </span>
                <span className="flex-1">{opt.label}</span>
              </button>
            );
          })}
        </div>
        {approvalOptionIndex === 3 && (
          <input
            type="text"
            value={approvalSteerText}
            onChange={(e) => setApprovalSteerText(e.target.value)}
            placeholder="Tell the agent what to do instead..."
            aria-label="Alternative instruction for agent"
            autoFocus
            className="mt-2 w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-[11px] text-slate-100 placeholder:text-slate-500 focus:border-sky-400 focus:outline-none"
          />
        )}
        <div className="mt-2.5 flex items-center justify-between gap-2">
          <span className="text-[10px] text-slate-500">Use ↑/↓ or 1–4, Enter to submit</span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              data-testid="approval-skip-button"
              onClick={() => onRespondPermissionPrompt('deny')}
              className="rounded-md border border-slate-700 bg-slate-800 px-2.5 py-1 text-[11px] font-medium text-slate-300 hover:bg-slate-700 cursor-pointer"
            >
              Skip
            </button>
            <button
              type="button"
              data-testid="approval-submit-button"
              onClick={() => submitPermissionChoice(approvalOptionIndex)}
              className="rounded-md bg-sky-500 px-3 py-1 text-[11px] font-semibold text-slate-950 hover:bg-sky-400 cursor-pointer"
            >
              Submit ↵
            </button>
          </div>
        </div>
      </div>
    );
  };

  const [browserApprovalOptionIndex, setBrowserApprovalOptionIndex] = useState(0);
  const [browserApprovalSteerText, setBrowserApprovalSteerText] = useState('');
  const browserApprovalCardRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setBrowserApprovalOptionIndex(0);
    setBrowserApprovalSteerText('');
  }, [pendingBrowserApproval?.approvalId]);

  const lastAutoOpenedBrowserRunRef = useRef<string | null>(null);
  useEffect(() => {
    const phase = browserSubagentStatus?.phase;
    const runId = browserSubagentStatus?.runId;
    if (phase === 'using_browser' || phase === 'started' || phase === 'thinking') {
      const sig = `${runId || 'active'}:${phase}`;
      if (lastAutoOpenedBrowserRunRef.current === sig) return;
      lastAutoOpenedBrowserRunRef.current = sig;
      if (dockIsCollapsed) setDockIsCollapsed(false);
      if (dockActiveTab !== 'browser') setDockActiveTab('browser');
    }
  }, [browserSubagentStatus?.phase, browserSubagentStatus?.runId, dockActiveTab, dockIsCollapsed, setDockActiveTab, setDockIsCollapsed]);

  useEffect(() => {
    if (typeof window === 'undefined' || workspaceLayout.isCollapsed || !showProjectBar) return;
    const vw = window.innerWidth;
    if (vw < 1024) {
      const clampedDock = Math.min(workspaceLayout.dockWidth, Math.max(260, Math.floor(vw * 0.48)));
      if (leftSidebarWidth + clampedDock + 280 > vw) {
        setShowProjectBar(false);
      }
    }
  }, [workspaceLayout.isCollapsed, workspaceLayout.dockWidth, showProjectBar, leftSidebarWidth]);

  const submitBrowserApprovalChoice = (index: number) => {
    if (!pendingBrowserApproval || !onRespondBrowserApproval) return;
    if (index < 3 && pendingBrowserApproval.kind !== 'preview_server' && pendingBrowserApproval.kind !== 'sql_write') {
      workspaceLayout.setIsCollapsed(false);
      workspaceLayout.setActiveTab('browser');
    }
    if (index === 0) onRespondBrowserApproval('allow_once');
    else if (index === 1) onRespondBrowserApproval('allow_conversation');
    else if (index === 2) onRespondBrowserApproval('allow_always');
    else onRespondBrowserApproval('deny', browserApprovalSteerText.trim() || undefined);
  };

  const renderBrowserApprovalCard = () => {
    if (!pendingBrowserApproval || !onRespondBrowserApproval) return null;
    const isPreviewServer = pendingBrowserApproval.kind === 'preview_server';
    const isSqlWrite = pendingBrowserApproval.kind === 'sql_write';
    const options = isSqlWrite
      ? [
          { id: 'allow_once', label: 'Yes, allow this SQL write once' },
          { id: 'allow_conversation', label: `Yes, allow ${pendingBrowserApproval.origin} in this conversation` },
          { id: 'allow_always', label: `Yes, allow for ${pendingBrowserApproval.origin}` },
          { id: 'deny', label: 'No (tell the agent what to do instead)' },
        ]
      : [
          { id: 'allow_once', label: 'Yes, allow this time' },
          { id: 'allow_conversation', label: `Yes, allow ${pendingBrowserApproval.origin} in this conversation` },
          { id: 'allow_always', label: `Yes, always allow ${pendingBrowserApproval.origin}` },
          { id: 'deny', label: 'No (tell the agent what to do instead)' },
        ];
    return (
      <div
        ref={browserApprovalCardRef}
        data-testid="docked-browser-approval"
        role="region"
        aria-label="Browser Tester URL approval"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              submitBrowserApprovalChoice(3);
            } else if (e.key === 'Escape') {
              e.preventDefault();
              onRespondBrowserApproval('deny');
            }
            return;
          }
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setBrowserApprovalOptionIndex((prev) => (prev + 1) % options.length);
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setBrowserApprovalOptionIndex((prev) => (prev - 1 + options.length) % options.length);
          } else if (e.key >= '1' && e.key <= '4') {
            e.preventDefault();
            setBrowserApprovalOptionIndex(Number(e.key) - 1);
          } else if (e.key === 'Enter') {
            e.preventDefault();
            submitBrowserApprovalChoice(browserApprovalOptionIndex);
          } else if (e.key === 'Escape') {
            e.preventDefault();
            onRespondBrowserApproval('deny');
          }
        }}
        className="coding-step-enter mx-auto mb-2 w-full max-w-3xl rounded-xl border border-sky-500/45 bg-slate-900/95 p-3 text-xs text-slate-200 shadow-lg outline-none focus:border-sky-400/80"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-sky-300 font-semibold">
            <Globe className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{isSqlWrite ? 'Database Write Approval' : 'Browser Tester'}</span>
            <span
              data-testid="docked-browser-approval-status"
              className="ml-1 inline-flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-200"
            >
              <span className="h-1.5 w-1.5 rounded-full bg-amber-400 animate-pulse" />
              Waiting for approval · {pendingBrowserApproval.origin}
            </span>
          </div>
          <span className="rounded border border-sky-500/40 bg-sky-950/60 px-1.5 py-0.5 font-mono text-[10px] text-sky-300">
            {pendingBrowserApproval.origin}
          </span>
        </div>
        <p className="mt-1.5 font-semibold text-slate-100">
          {isSqlWrite
            ? 'Allow executing this SQL write?'
            : isPreviewServer
              ? 'Allow starting local preview server?'
              : 'Allow executing actions on this URL?'}
        </p>
        <p className="mt-1 truncate text-[11px] text-slate-300">
          <span className="font-mono text-sky-200">{pendingBrowserApproval.url}</span>
          {pendingBrowserApproval.goal ? ` — ${pendingBrowserApproval.goal}` : ''}
        </p>
        {pendingBrowserApproval.command && (
          <p className="mt-1 rounded border border-slate-800 bg-slate-950/90 px-2 py-1 font-mono text-[11px] text-amber-200">
            $ {pendingBrowserApproval.command}
          </p>
        )}
        <div className="mt-2 space-y-1">
          {options.map((opt, idx) => {
            const selected = browserApprovalOptionIndex === idx;
            return (
              <button
                key={opt.id}
                type="button"
                data-testid={`browser-approval-option-${idx + 1}`}
                onClick={() => setBrowserApprovalOptionIndex(idx)}
                onDoubleClick={() => submitBrowserApprovalChoice(idx)}
                className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[11px] transition-colors cursor-pointer ${
                  selected
                    ? 'border border-sky-500/50 bg-sky-500/15 text-sky-100'
                    : 'border border-transparent text-slate-300 hover:bg-slate-800/70'
                }`}
              >
                <span className={`font-mono text-[10px] ${selected ? 'text-sky-300' : 'text-slate-500'}`}>
                  {idx + 1}.
                </span>
                <span className="flex-1">{opt.label}</span>
              </button>
            );
          })}
        </div>
        {browserApprovalOptionIndex === 3 && (
          <input
            type="text"
            value={browserApprovalSteerText}
            onChange={(e) => setBrowserApprovalSteerText(e.target.value)}
            placeholder="Tell the agent what to do instead..."
            aria-label="Alternative instruction for Browser Tester"
            autoFocus
            className="mt-2 w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-[11px] text-slate-100 placeholder:text-slate-500 focus:border-sky-400 focus:outline-none"
          />
        )}
        <div className="mt-2.5 flex items-center justify-between gap-2">
          <span className="text-[10px] text-slate-500">Use ↑/↓ or 1–4, Enter to submit</span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              data-testid="browser-approval-skip-button"
              onClick={() => onRespondBrowserApproval('deny')}
              className="rounded-md border border-slate-700 bg-slate-800 px-2.5 py-1 text-[11px] font-medium text-slate-300 hover:bg-slate-700 cursor-pointer"
            >
              Skip
            </button>
            <button
              type="button"
              data-testid="browser-approval-submit-button"
              onClick={() => submitBrowserApprovalChoice(browserApprovalOptionIndex)}
              className="rounded-md bg-sky-500 px-3 py-1 text-[11px] font-semibold text-slate-950 hover:bg-sky-400 cursor-pointer"
            >
              Submit ↵
            </button>
          </div>
        </div>
      </div>
    );
  };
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
        onCloseLeftSidebar={() => setShowProjectBar(false)}
        leftSidebarWidth={leftSidebarWidth}
        onStartResizeLeftSidebar={handleStartResizeLeftSidebar}
        isDockExpanded={workspaceLayout.isExpanded && !workspaceLayout.isCollapsed}
        leftSidebarArea={
          <div className="flex h-full min-h-0 flex-col text-xs">
            {/* Sticky Panel Header (aligned 44px hairline) */}
            <div className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-slate-800/70 px-3">
              <div className="flex min-w-0 items-center gap-2">
                <span className="text-sm" aria-hidden="true">📁</span>
                <h3 className="truncate text-xs font-semibold uppercase tracking-wider text-sky-300">Projects &amp; Workspace</h3>
              </div>
              <button
                type="button"
                onClick={() => setShowProjectBar(false)}
                title="Hide Project Sidebar"
                aria-label="Hide Project Sidebar"
                className="shrink-0 rounded-[var(--radius-sm)] border border-[var(--color-border)] bg-[var(--color-surface-elevated)] p-1.5 text-slate-300 transition-colors hover:border-sky-400 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
              >
                <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <rect width="18" height="18" x="3" y="3" rx="2" />
                  <path d="M9 3v18" />
                </svg>
              </button>
            </div>
            {/* Primary CTAs */}
            <div className="shrink-0 border-b border-slate-800/70 px-3 py-2">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  data-testid="sidebar-inbox-button"
                  onClick={() => setInboxOpen((prev) => !prev)}
                  className={`ui-button justify-between border font-semibold transition-colors cursor-pointer ${
                    inboxOpen
                      ? 'border-sky-400/60 bg-sky-500/20 text-sky-100'
                      : 'border-slate-700/80 bg-slate-900/70 text-slate-200 hover:border-sky-500/40 hover:bg-slate-800'
                  }`}
                >
                  <span>Inbox</span>
                  {inboxUnreadCount > 0 && (
                    <span
                      data-testid="sidebar-inbox-badge"
                      className="ui-badge bg-amber-500 font-bold text-slate-950"
                    >
                      {inboxUnreadCount}
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setInboxOpen(false);
                    if (projectRoot && onStartNewConversationInProject) {
                      onStartNewConversationInProject(projectRoot);
                    } else {
                      onClearMessages();
                    }
                  }}
                  disabled={busy || streaming || proposalNeedsDecision}
                  aria-label="New Conversation"
                  title={
                    proposalNeedsDecision
                      ? 'Finish the pending proposal before starting a new conversation.'
                      : projectRoot
                        ? `Start new conversation in ${projectRoot.split(/[\\/]/).filter(Boolean).pop() || 'selected project'}`
                        : 'Start new conversation'
                  }
                  className="ui-button flex-1 bg-sky-500 font-semibold text-slate-950 shadow-[var(--shadow-sm)] transition-colors hover:bg-sky-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-300 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <span className="text-sm font-bold">+</span>
                  <span>New conversation</span>
                </button>
              </div>
            </div>

            {/* Projects Header & Scrollable Multi-Project List */}
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
              <div className="shrink-0 space-y-2 border-b border-slate-800/60 px-3 py-2">
                <div className="flex items-center justify-between gap-1.5">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--color-muted)]">
                    Projects ({effectiveProjects.length})
                  </span>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      aria-label="Quick switch project (Ctrl+Shift+K)"
                      title="Quick switch project (Ctrl+Shift+K)"
                      onClick={() => {
                        setQuickSwitcherQuery('');
                        setQuickSwitcherIndex(0);
                        setQuickSwitcherOpen(true);
                      }}
                      className="rounded-[var(--radius-sm)] p-1 text-[var(--color-muted)] transition-colors hover:bg-slate-800 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
                    >
                      <Search className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      aria-label="Filter projects and conversations"
                      aria-pressed={projectFilterOpen}
                      title="Filter projects and conversations"
                      onClick={() => {
                        setProjectFilterOpen((open) => !open);
                        if (projectFilterOpen) setProjectFilterQuery('');
                      }}
                      className={`rounded-[var(--radius-sm)] p-1 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 ${
                        projectFilterOpen
                          ? 'bg-sky-500/15 text-sky-300'
                          : 'text-[var(--color-muted)] hover:bg-slate-800 hover:text-white'
                      }`}
                    >
                      <ListFilter className="h-3.5 w-3.5" />
                    </button>
                    {canSelectProject && (
                      <button
                        type="button"
                        aria-label="Add project folder"
                        title="Add Project (Shift+Click to browse folder)"
                        onClick={(e) => {
                          if (e.shiftKey) {
                            onSelectProject();
                          } else {
                            handleTriggerAddProject();
                          }
                        }}
                        disabled={busy || streaming}
                        className="inline-flex items-center gap-1 rounded-[var(--radius-sm)] border border-sky-500/35 bg-sky-500/10 px-1.5 py-0.5 text-[10px] font-semibold text-sky-300 transition-colors hover:border-sky-400 hover:bg-sky-500/20 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer"
                      >
                        <FolderPlus className="h-3 w-3" />
                        <span>+ Add Project</span>
                      </button>
                    )}
                  </div>
                </div>

                {projectFilterOpen && (
                  <input
                    type="text"
                    aria-label="Filter projects and conversations"
                    value={projectFilterQuery}
                    onChange={(event) => setProjectFilterQuery(event.target.value)}
                    placeholder="Filter projects or chats..."
                    className="w-full rounded-[var(--radius-sm)] border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 py-1.5 text-[11px] text-[var(--color-text)] placeholder-slate-500 outline-none focus:border-sky-400"
                  />
                )}
              </div>

              {/* Scrollable Multi-Project Tree */}
              <div
                data-testid="multi-project-scroll-list"
                className="min-h-0 flex-1 overflow-y-auto px-2 py-2 space-y-1.5"
              >
              {effectiveProjects.length === 0 ? (
                <div className="space-y-2 rounded-[var(--radius-md)] border border-dashed border-[var(--color-border)] bg-[var(--color-bg)]/40 p-3 text-center">
                  <p className="text-[11px] text-[var(--color-muted)]">
                    {!canSelectProject
                      ? 'Open the trusted desktop app to select a project folder.'
                      : projectStatus === 'SELECTING_PROJECT'
                        ? 'Selecting folder…'
                        : projectStatus === 'ATTACHING_PROJECT'
                          ? 'Attaching project…'
                          : 'No projects added yet.'}
                  </p>
                  {canSelectProject && (
                    <button
                      type="button"
                      onClick={handleTriggerAddProject}
                      disabled={busy || streaming}
                      className="flex w-full items-center justify-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--color-border)] bg-[var(--color-surface-elevated)] px-2.5 py-1.5 text-[11px] font-medium text-slate-200 transition-colors hover:border-sky-400 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 disabled:opacity-40 cursor-pointer"
                    >
                      <FolderPlus className="h-3.5 w-3.5" />
                      <span>{projectStatus === 'SELECTING_PROJECT' ? 'Selecting…' : '+ Add Project'}</span>
                    </button>
                  )}
                </div>
              ) : (
                <div className="space-y-1.5" role="list" aria-label="Workspace projects">
                  {effectiveProjects
                    .filter((project) => {
                      const q = projectFilterQuery.trim().toLowerCase();
                      if (!q) return true;
                      if (project.name.toLowerCase().includes(q) || project.root.toLowerCase().includes(q)) return true;
                      return conversations.some(
                        (c) => sameProjectRoot(c.projectRoot, project.root)
                          && c.messages.some((m) => m.content.toLowerCase().includes(q)),
                      );
                    })
                    .map((project) => {
                      const projectKey = normalizeProjectRoot(project.root);
                      const fullIndex = effectiveProjects.findIndex((item) => normalizeProjectRoot(item.root) === projectKey);
                      const isFirst = fullIndex <= 0;
                      const isLast = fullIndex < 0 || fullIndex >= effectiveProjects.length - 1;
                      const isDraggingThis = draggedProjectRoot === projectKey;
                      const dropLineAbove = dropIndicator?.root === projectKey && dropIndicator.position === 'above';
                      const dropLineBelow = dropIndicator?.root === projectKey && dropIndicator.position === 'below';
                      const isActiveProject = sameProjectRoot(project.root, projectRoot);
                      const isAttachingThis = Boolean(attachingProjectRoot && sameProjectRoot(attachingProjectRoot, project.root));
                      const isAuthorizedForBrowser = isTrustedDesktop
                        || devBrowserAccess
                        || Boolean(authorizedBrowserRoots?.some((r) => sameProjectRoot(r, project.root)));
                      const canEnableSavedProject = isAuthorizedForBrowser || devBrowserAccess;
                      const runStatus = projectRunStates[projectKey];
                      const isProjectRunning = Boolean(runStatus?.streaming || runStatus?.busy || (isActiveProject && (busy || streaming)));
                      const isProjectNeedsApproval = Boolean(runStatus?.needsApproval || (isActiveProject && Boolean(pendingPermissionPrompt)));
                      const isProjectAttached = Boolean(
                        runStatus?.attached
                        || isActiveProject
                        || attachedProjects.some((r) => sameProjectRoot(r, project.root)),
                      );
                      const canClickRow = canEnableSavedProject;
                      const isExpanded = Boolean(projectFilterQuery.trim()) || (expandedProjects[projectKey] ?? isActiveProject);
                      const isMenuOpen = openProjectMenuRoot === projectKey;
                      const handleSelectProjectRow = () => {
                        if (!canClickRow || isDraggingRef.current) return;
                        setExpandedProjects((prev) => ({ ...prev, [projectKey]: true }));
                        onSwitchProject?.(project.root);
                      };
                      const projectConversations = conversations
                        .filter((c) => sameProjectRoot(c.projectRoot, project.root) && c.messages.length > 0)
                        .filter((c) => {
                          const q = projectFilterQuery.trim().toLowerCase();
                          if (!q || project.name.toLowerCase().includes(q)) return true;
                          return c.messages.some((m) => m.content.toLowerCase().includes(q));
                        })
                        .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));

                      return (
                        <div
                          key={projectKey}
                          role="listitem"
                          data-project-root={project.root}
                          data-active-project={isActiveProject ? 'true' : 'false'}
                          draggable={true}
                          onMouseUp={() => {
                            if (!isDraggingRef.current && armedDragRootRef.current === projectKey) {
                              armedDragRootRef.current = null;
                            }
                          }}
                          onDragStart={(event) => {
                            if (busy || streaming || projectFilterQuery.trim() || armedDragRootRef.current !== projectKey) {
                              event.preventDefault();
                              armedDragRootRef.current = null;
                              return;
                            }
                            isDraggingRef.current = true;
                            armedDragRootRef.current = null;
                            setDraggedProjectRoot(projectKey);
                            event.dataTransfer.effectAllowed = 'move';
                            event.dataTransfer.setData('text/plain', projectKey);
                          }}
                          onDragOver={(event) => {
                            if (!draggedProjectRoot || draggedProjectRoot === projectKey || projectFilterQuery.trim()) return;
                            event.preventDefault();
                            event.dataTransfer.dropEffect = 'move';
                            const rect = event.currentTarget.getBoundingClientRect();
                            const position = event.clientY < rect.top + rect.height / 2 ? 'above' : 'below';
                            setDropIndicator((current) => (
                              current?.root === projectKey && current.position === position
                                ? current
                                : { root: projectKey, position }
                            ));
                          }}
                          onDragLeave={(event) => {
                            if (!event.currentTarget.contains(event.relatedTarget as Node)) {
                              setDropIndicator((current) => (current?.root === projectKey ? null : current));
                            }
                          }}
                          onDrop={(event) => {
                            event.preventDefault();
                            const sourceKey = draggedProjectRoot || event.dataTransfer.getData('text/plain');
                            const sourceIndex = effectiveProjects.findIndex((item) => normalizeProjectRoot(item.root) === sourceKey);
                            const targetBaseIndex = effectiveProjects.findIndex((item) => normalizeProjectRoot(item.root) === projectKey);
                            const position = dropIndicator?.root === projectKey ? dropIndicator.position : 'below';
                            armedDragRootRef.current = null;
                            setDraggedProjectRoot(null);
                            setDropIndicator(null);
                            if (sourceIndex < 0 || targetBaseIndex < 0 || sourceIndex === targetBaseIndex) return;
                            let targetIndex = position === 'above' ? targetBaseIndex : targetBaseIndex + 1;
                            if (sourceIndex < targetIndex) targetIndex -= 1;
                            if (targetIndex !== sourceIndex) {
                              onReorderProjects?.(sourceIndex, targetIndex);
                            }
                          }}
                          onDragEnd={() => {
                            armedDragRootRef.current = null;
                            setDraggedProjectRoot(null);
                            setDropIndicator(null);
                            window.setTimeout(() => {
                              isDraggingRef.current = false;
                            }, 0);
                          }}
                          className={`rounded-[var(--radius-md)] border border-l-2 transition-colors ${
                            dropLineAbove ? 'border-t-2 border-t-sky-400 ' : ''
                          }${
                            dropLineBelow ? 'border-b-2 border-b-sky-400 ' : ''
                          }${
                            isDraggingThis ? 'opacity-50 ' : ''
                          }${
                            isActiveProject
                              ? 'border-sky-500/45 border-l-sky-400 bg-sky-500/10 shadow-sm'
                              : 'border-transparent border-l-transparent bg-transparent hover:border-slate-700/70 hover:bg-slate-800/45'
                          }`}
                        >
                          {/* Project Header Row */}
                          <div
                            onClick={handleSelectProjectRow}
                            title={
                              canEnableSavedProject
                                ? `${project.root} (click to switch project)`
                                : 'Not authorized by the desktop app. Open it in the desktop app.'
                            }
                            className={`group flex items-center gap-0.5 rounded-[var(--radius-md)] px-1 py-1.5 transition-colors ${
                              canClickRow ? 'cursor-pointer' : 'cursor-not-allowed opacity-60'
                            }`}
                          >
                            <span
                              data-testid={`project-drag-handle-${project.name}`}
                              title="Drag to reorder project"
                              aria-label={`Drag handle for ${project.name}`}
                              onMouseDown={() => {
                                if (busy || streaming || projectFilterQuery.trim()) {
                                  armedDragRootRef.current = null;
                                  return;
                                }
                                armedDragRootRef.current = projectKey;
                              }}
                              onMouseUp={() => {
                                if (!isDraggingRef.current) armedDragRootRef.current = null;
                              }}
                              onClick={(e) => e.stopPropagation()}
                              className="shrink-0 cursor-grab active:cursor-grabbing rounded p-0.5 text-slate-500 opacity-40 transition-opacity group-hover:opacity-100 hover:text-slate-200"
                            >
                              <GripVertical className="h-3 w-3" />
                            </span>
                            <button
                              type="button"
                              aria-label={isExpanded ? `Collapse ${project.name}` : `Expand ${project.name}`}
                              aria-expanded={isExpanded}
                              onClick={(e) => {
                                e.stopPropagation();
                                setExpandedProjects((prev) => ({ ...prev, [projectKey]: !isExpanded }));
                              }}
                              className="shrink-0 rounded p-0.5 text-[var(--color-muted)] hover:bg-slate-800 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 cursor-pointer"
                            >
                              {isExpanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                            </button>
                            <button
                              type="button"
                              disabled={!canEnableSavedProject}
                              onClick={(e) => {
                                e.stopPropagation();
                                handleSelectProjectRow();
                              }}
                              title={
                                canEnableSavedProject
                                  ? project.root
                                  : 'Not authorized by the desktop app. Open it in the desktop app.'
                              }
                              className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
                            >
                              <Folder className={`h-3.5 w-3.5 shrink-0 ${isActiveProject ? 'text-sky-400' : 'text-[var(--color-muted)] group-hover:text-sky-300'}`} />
                              <span className={`min-w-0 flex-1 truncate text-xs font-medium ${isActiveProject ? 'text-white font-semibold' : 'text-slate-300 group-hover:text-white'}`}>
                                {project.name}
                              </span>
                              {(() => {
                                const nameKey = project.name.trim().toLowerCase();
                                const isDup = effectiveProjects.filter((p) => p.name.trim().toLowerCase() === nameKey).length > 1;
                                const parentDir = isDup ? (project.root.split(/[\\/]/).filter(Boolean).slice(-2, -1)[0] || '') : '';
                                return parentDir ? (
                                  <span
                                    title={project.root}
                                    className="shrink-0 rounded bg-slate-800/80 px-1.5 py-0.5 text-[10px] font-medium text-slate-400"
                                  >
                                    {parentDir}
                                  </span>
                                ) : null;
                              })()}
                              {isProjectAttached && !isActiveProject && !isProjectRunning && !isProjectNeedsApproval && (
                                <span
                                  title="Attached and ready in background"
                                  aria-label={`${project.name} attached`}
                                  className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-400/80"
                                />
                              )}
                            </button>

                            <div className="flex shrink-0 items-center gap-0.5">
                              {isAttachingThis ? (
                                <span
                                  role="status"
                                  aria-label={`Attaching ${project.name}`}
                                  title={`Attaching ${project.name}`}
                                  className="inline-flex items-center px-1.5 py-0.5.5 text-sky-300"
                                >
                                  <Loader2 className="h-3 w-3 animate-spin" />
                                </span>
                              ) : (
                                <>
                                  {isProjectNeedsApproval && (
                                    <span
                                      role="status"
                                      aria-label="Needs approval"
                                      title="Command or proposal awaiting approval"
                                      className="inline-flex items-center px-1.5 py-0.5.5"
                                    >
                                      <span className="h-2 w-2 rounded-full bg-amber-400 animate-pulse" />
                                    </span>
                                  )}
                                  {isProjectRunning && (
                                    <span
                                      role="status"
                                      aria-label="AI task running"
                                      title="AI task running"
                                      className="inline-flex items-center px-1.5 py-0.5.5 text-emerald-400"
                                    >
                                      <Loader2 className="h-3 w-3 animate-spin" />
                                    </span>
                                  )}
                                  {isActiveProject && !isProjectRunning && !isProjectNeedsApproval && (
                                    <span
                                      aria-label="Viewing workspace"
                                      title={brokerStatus === 'ready' ? 'Viewing & synchronized with trusted broker' : 'Currently viewing workspace'}
                                      className="inline-flex items-center px-1.5 py-0.5.5"
                                    >
                                      <span className={`h-2 w-2 rounded-full ${brokerStatus === 'ready' ? 'bg-emerald-400' : 'bg-sky-400'}`} />
                                    </span>
                                  )}
                                </>
                              )}
                              {!projectFilterQuery.trim() && effectiveProjects.length > 1 && (
                                <div className="hidden items-center group-hover:flex group-focus-within:flex">
                                  <button
                                    type="button"
                                    aria-label={`Move ${project.name} up`}
                                    title={`Move ${project.name} up`}
                                    disabled={isFirst}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      onMoveProject?.(project.root, 'up');
                                    }}
                                    className="rounded p-0.5 text-[var(--color-muted)] hover:bg-slate-800 hover:text-white disabled:opacity-25 cursor-pointer"
                                  >
                                    <ArrowUp className="h-3 w-3" />
                                  </button>
                                  <button
                                    type="button"
                                    aria-label={`Move ${project.name} down`}
                                    title={`Move ${project.name} down`}
                                    disabled={isLast}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      onMoveProject?.(project.root, 'down');
                                    }}
                                    className="rounded p-0.5 text-[var(--color-muted)] hover:bg-slate-800 hover:text-white disabled:opacity-25 cursor-pointer"
                                  >
                                    <ArrowDown className="h-3 w-3" />
                                  </button>
                                </div>
                              )}
                              <button
                                type="button"
                                aria-label={`Remove ${project.name}`}
                                title={`Remove ${project.name} from workspace`}
                                disabled={isProjectRunning}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  if (onRemoveSavedProject) {
                                    onRemoveSavedProject(project.root);
                                  } else if (isActiveProject) {
                                    onClearProject();
                                  }
                                }}
                                className="rounded p-0.5 text-[var(--color-muted)] opacity-0 transition-opacity hover:bg-rose-500/20 hover:text-rose-300 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400 disabled:opacity-25 cursor-pointer"
                              >
                                <X className="h-3 w-3" />
                              </button>
                              <button
                                type="button"
                                aria-label={`New conversation in ${project.name}`}
                                title={
                                  canEnableSavedProject
                                    ? `New conversation in ${project.name}`
                                    : 'Not authorized by the desktop app. Open it in the desktop app.'
                                }
                                disabled={!canEnableSavedProject || isProjectRunning || (isActiveProject && proposalNeedsDecision)}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  if (!canEnableSavedProject) return;
                                  setExpandedProjects((prev) => ({ ...prev, [projectKey]: true }));
                                  onStartNewConversationInProject?.(project.root);
                                }}
                                className="rounded p-0.5 text-[var(--color-muted)] opacity-70 transition-opacity hover:bg-slate-800 hover:text-white group-hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 disabled:opacity-30 cursor-pointer"
                              >
                                <Plus className="h-3 w-3" />
                              </button>
                              <div
                                ref={isMenuOpen ? projectMenuRef : undefined}
                                onClick={(e) => e.stopPropagation()}
                                className="relative"
                              >
                                <button
                                  type="button"
                                  aria-label={`Project actions for ${project.name}`}
                                  aria-haspopup="menu"
                                  aria-expanded={isMenuOpen}
                                  title="Project actions"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setConfirmRemoveProject(false);
                                    setOpenProjectMenuRoot((current) => (current === projectKey ? null : projectKey));
                                  }}
                                  className="flex h-6 w-6 items-center justify-center rounded-[var(--radius-sm)] text-[var(--color-muted)] transition-colors hover:bg-slate-800 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 cursor-pointer"
                                >
                                  <MoreVertical className="h-3.5 w-3.5" />
                                </button>
                                {isMenuOpen && (
                                  <div
                                    role="menu"
                                    aria-label={`Project actions for ${project.name}`}
                                    className="absolute right-0 top-full z-30 mt-1 w-52 rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface-elevated)] p-1 shadow-[var(--shadow-md)]"
                                  >
                                    {onStartNewConversationInProject && (
                                      <>
                                        <button
                                          type="button"
                                          role="menuitem"
                                          disabled={busy || streaming || !canEnableSavedProject}
                                          onClick={() => {
                                            setOpenProjectMenuRoot(null);
                                            setConfirmRemoveProject(false);
                                            setShowAllMessages(false);
                                            setExpandedProjects((prev) => ({ ...prev, [projectKey]: true }));
                                            onStartNewConversationInProject(project.root);
                                          }}
                                          className="flex w-full items-center gap-2 rounded-[var(--radius-sm)] px-2.5 py-1.5 text-left text-[11px] font-medium text-sky-300 transition-colors hover:bg-slate-800 hover:text-sky-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 disabled:opacity-40 cursor-pointer"
                                        >
                                          <Plus className="h-3.5 w-3.5 shrink-0" />
                                          <span>New Conversation</span>
                                        </button>
                                        <div className="my-1 border-t border-[var(--color-border)]" />
                                      </>
                                    )}
                                    <button
                                      type="button"
                                      role="menuitem"
                                      onClick={() => {
                                        if (!navigator.clipboard?.writeText) {
                                          setCopyError('Copy failed. Clipboard access is unavailable.');
                                          scheduleMenuFeedbackReset(() => setCopyError(''), 2200);
                                          return;
                                        }
                                        void navigator.clipboard.writeText(project.name).then(() => {
                                          setCopiedProjectName(true);
                                          scheduleMenuFeedbackReset(() => setCopiedProjectName(false), 1500);
                                        }).catch(() => {
                                          setCopyError('Copy failed. Clipboard access was denied by the browser.');
                                          scheduleMenuFeedbackReset(() => setCopyError(''), 2200);
                                        });
                                      }}
                                      className="flex w-full items-center justify-between rounded-[var(--radius-sm)] px-2.5 py-1.5 text-left text-[11px] text-slate-200 transition-colors hover:bg-slate-800 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
                                    >
                                      <span>{copiedProjectName ? '✓ Copied' : 'Copy Project Name'}</span>
                                    </button>
                                    <button
                                      type="button"
                                      role="menuitem"
                                      onClick={() => {
                                        if (!navigator.clipboard?.writeText) {
                                          setCopyError('Copy failed. Clipboard access is unavailable.');
                                          scheduleMenuFeedbackReset(() => setCopyError(''), 2200);
                                          return;
                                        }
                                        void navigator.clipboard.writeText(project.root).then(() => {
                                          setCopiedProjectPath(true);
                                          scheduleMenuFeedbackReset(() => setCopiedProjectPath(false), 1500);
                                        }).catch(() => {
                                          setCopyError('Copy failed. Clipboard access was denied by the browser.');
                                          scheduleMenuFeedbackReset(() => setCopyError(''), 2200);
                                        });
                                      }}
                                      className="flex w-full items-center justify-between rounded-[var(--radius-sm)] px-2.5 py-1.5 text-left text-[11px] text-slate-200 transition-colors hover:bg-slate-800 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
                                    >
                                      <span>{copiedProjectPath ? '✓ Copied path' : 'Copy Project Path'}</span>
                                    </button>
                                    <button
                                      type="button"
                                      role="menuitem"
                                      disabled={!project.root}
                                      title={
                                        !project.root
                                          ? 'Project path unavailable'
                                          : 'Reveal project folder in File Explorer'
                                      }
                                      onClick={() => {
                                        if (!project.root) return;
                                        void openProjectInExplorer(
                                          project.root,
                                          project.root,
                                          isTrustedDesktop && isActiveProject,
                                        ).then((result) => {
                                          if (!result?.shown) {
                                            setCopyError(result?.error || 'Could not open project folder in File Explorer.');
                                            scheduleMenuFeedbackReset(() => setCopyError(''), 2500);
                                          }
                                        }).catch(() => {
                                          setCopyError('Could not open project folder in File Explorer.');
                                          scheduleMenuFeedbackReset(() => setCopyError(''), 2500);
                                        });
                                        setOpenProjectMenuRoot(null);
                                      }}
                                      className="flex w-full items-center justify-between rounded-[var(--radius-sm)] px-2.5 py-1.5 text-left text-[11px] text-slate-200 transition-colors hover:bg-slate-800 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer"
                                    >
                                      <span>Show in File Explorer</span>
                                    </button>
                                    <div className="my-1 border-t border-[var(--color-border)]/70" />
                                    {!confirmRemoveProject ? (
                                      <button
                                        type="button"
                                        role="menuitem"
                                        disabled={busy || streaming}
                                        title="Files on disk are not deleted"
                                        onClick={() => setConfirmRemoveProject(true)}
                                        className="flex w-full items-center justify-between rounded-[var(--radius-sm)] px-2.5 py-1.5 text-left text-[11px] text-rose-300 transition-colors hover:bg-rose-500/15 hover:text-rose-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400 disabled:cursor-not-allowed disabled:opacity-40"
                                      >
                                        <span>Remove from workspace</span>
                                      </button>
                                    ) : (
                                      <div className="space-y-1.5 rounded-[var(--radius-sm)] border border-rose-500/30 bg-rose-500/10 p-2">
                                        <p className="text-[10px] leading-snug text-rose-200">
                                          Remove from workspace? Files on disk are not deleted.
                                        </p>
                                        <div className="flex items-center justify-end gap-1.5">
                                          <button
                                            type="button"
                                            onClick={() => setConfirmRemoveProject(false)}
                                            className="rounded px-2 py-0.5 text-[10px] text-slate-300 hover:bg-slate-800 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
                                          >
                                            Cancel
                                          </button>
                                          <button
                                            type="button"
                                            role="menuitem"
                                            onClick={() => {
                                              if (onRemoveSavedProject) {
                                                onRemoveSavedProject(project.root);
                                              } else if (isActiveProject) {
                                                onClearProject();
                                              }
                                              setConfirmRemoveProject(false);
                                              setOpenProjectMenuRoot(null);
                                            }}
                                            className="rounded bg-rose-500/80 px-2 py-0.5 text-[10px] font-semibold text-white hover:bg-rose-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-300"
                                          >
                                            Remove
                                          </button>
                                        </div>
                                      </div>
                                    )}
                                  </div>
                                )}
                              </div>
                            </div>
                          </div>

                          {/* Conversations inside this Project */}
                          {isExpanded && (
                            <div className="space-y-0.5 pb-1.5 pl-5 pr-1.5">
                              {isActiveProject && path && path !== '.' && (
                                <p className="px-2 pb-1 text-[10px] text-sky-400">Scope: {path}</p>
                              )}
                              {projectConversations.length === 0 ? (
                                <p className="px-2 py-1 text-[11px] text-[var(--color-muted)]">
                                  No conversations yet
                                </p>
                              ) : (() => {
                                const showAll = Boolean(showAllTasksByProject[projectKey]);
                                const visibleTasks = showAll ? projectConversations : projectConversations.slice(0, 3);
                                const hiddenCount = Math.max(0, projectConversations.length - visibleTasks.length);
                                return (
                                  <>
                                    {visibleTasks.map((conversation) => {
                                      const firstUserMessage = conversation.messages.find((message) => message.role === 'user')?.content || 'New Coding Task';
                                      const rawTitle = conversation.title?.trim() || '';
                                      const taskTitle = rawTitle && !/^(new|active)?\s*coding task$/i.test(rawTitle)
                                        ? rawTitle
                                        : formatAntigravityTaskTitle(firstUserMessage);
                                      const isCurrent = conversation.id === activeConversationId;
                                      const isRenaming = renamingTaskId === conversation.id;
                                      const userTurnCount = conversation.messages.reduce(
                                        (count, msg) => (msg.role === 'user' ? count + 1 : count),
                                        0,
                                      );
                                      const lastMsg = conversation.messages[conversation.messages.length - 1];
                                      const isConvIncomplete = Boolean(
                                        lastMsg &&
                                        !(isCurrent && streaming) &&
                                        (
                                          lastMsg.role === 'user' ||
                                          /(?:could not complete this request|saved as incomplete|provider request failed|\*\*Status:\*\*\s*Failed|Status:\s*Failed|timed out|request was cancelled)/i.test(
                                            String(lastMsg.content || ''),
                                          )
                                        ),
                                      );
                                      return (
                                        <div key={conversation.id}>
                                          <div
                                            className={`group/conv flex items-center gap-1.5 rounded-[var(--radius-sm)] px-2 py-1 transition-colors ${
                                              isCurrent
                                                ? 'border border-[var(--color-border)] bg-[var(--color-surface-elevated)] text-white'
                                                : 'text-slate-300 hover:bg-slate-800/60 hover:text-white'
                                            }`}
                                          >
                                            <span
                                              className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                                                isConvIncomplete
                                                  ? 'bg-amber-400'
                                                  : isCurrent
                                                    ? 'bg-sky-400'
                                                    : 'bg-slate-600'
                                              }`}
                                              title={isConvIncomplete ? 'Incomplete task — open to resume' : undefined}
                                              aria-hidden="true"
                                            />
                                            {isRenaming ? (
                                              <input
                                                type="text"
                                                value={renameTaskDraft}
                                                autoFocus
                                                onChange={(e) => setRenameTaskDraft(e.target.value)}
                                                onBlur={() => {
                                                  if (renameTaskDraft.trim()) {
                                                    onRenameConversation?.(conversation.id, renameTaskDraft);
                                                  }
                                                  setRenamingTaskId(null);
                                                }}
                                                onKeyDown={(e) => {
                                                  if (e.key === 'Enter') {
                                                    e.preventDefault();
                                                    if (renameTaskDraft.trim()) {
                                                      onRenameConversation?.(conversation.id, renameTaskDraft);
                                                    }
                                                    setRenamingTaskId(null);
                                                  } else if (e.key === 'Escape') {
                                                    e.preventDefault();
                                                    setRenamingTaskId(null);
                                                  }
                                                }}
                                                className="min-w-0 flex-1 rounded border border-sky-400/60 bg-slate-950 px-1.5 py-0.5 text-[11px] text-white outline-none"
                                              />
                                            ) : (
                                              <button
                                                type="button"
                                                onClick={() => {
                                                  if (!isAuthorizedForBrowser) return;
                                                  setShowAllMessages(false);
                                                  onRestoreConversation(conversation);
                                                }}
                                                onDoubleClick={(e) => {
                                                  e.stopPropagation();
                                                  setRenamingTaskId(conversation.id);
                                                  setRenameTaskDraft(taskTitle);
                                                }}
                                                disabled={!canEnableSavedProject || busy || streaming}
                                                title={
                                                  canEnableSavedProject
                                                    ? `${taskTitle} (${userTurnCount} turn${userTurnCount === 1 ? '' : 's'}) — navigate turns using the chat minimap rail`
                                                    : 'Not authorized by the desktop app. Open it in the desktop app.'
                                                }
                                                className="min-w-0 flex-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer"
                                              >
                                                <span className="block truncate text-[11px] font-medium">
                                                  {taskTitle}
                                                </span>
                                              </button>
                                            )}
                                            {!isRenaming && userTurnCount > 1 && (
                                              <span
                                                className="shrink-0 rounded bg-slate-800/90 px-1.5 py-0.5 text-[10px] tabular-nums text-slate-400"
                                                title={`${userTurnCount} turns in this conversation`}
                                              >
                                                {userTurnCount}
                                              </span>
                                            )}
                                            <span className="shrink-0 text-[10px] tabular-nums text-[var(--color-muted)]">
                                              {formatRelativeTime(conversation.updatedAt)}
                                            </span>
                                            {!isRenaming && onRenameConversation && (
                                              <button
                                                type="button"
                                                onClick={(e) => {
                                                  e.stopPropagation();
                                                  setRenamingTaskId(conversation.id);
                                                  setRenameTaskDraft(taskTitle);
                                                }}
                                                aria-label="Rename task"
                                                title="Rename task"
                                                className="shrink-0 rounded p-0.5 text-slate-400 opacity-0 transition-opacity hover:bg-slate-700/60 hover:text-white group-hover/conv:opacity-100 focus-visible:opacity-100 cursor-pointer"
                                              >
                                                <Pencil className="h-2.5 w-2.5" />
                                              </button>
                                            )}
                                            <button
                                              type="button"
                                              onClick={() => onRequestDeleteConversation(conversation.id)}
                                              disabled={busy || streaming}
                                              aria-label="Delete Coding conversation"
                                              title="Delete conversation"
                                              className="shrink-0 rounded p-0.5 text-rose-300/80 opacity-0 transition-opacity hover:bg-rose-500/15 hover:text-rose-200 group-hover/conv:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400 disabled:opacity-30 cursor-pointer"
                                            >
                                              <Trash2 className="h-3 w-3" />
                                            </button>
                                          </div>
                                        </div>
                                      );
                                    })}
                                    {projectConversations.length > 3 && (
                                      <button
                                        type="button"
                                        onClick={() => setShowAllTasksByProject((prev) => ({ ...prev, [projectKey]: !showAll }))}
                                        className="px-2 py-0.5 text-[10px] font-medium text-sky-400 hover:text-sky-300"
                                      >
                                        {showAll ? 'Show less' : `Show ${hiddenCount} more...`}
                                      </button>
                                    )}
                                  </>
                                );
                              })()}
                            </div>
                          )}
                        </div>
                      );
                    })}
                </div>
              )}

              {!canSelectProject && !dismissedDesktopNotice && (
                <div role="status" className="mb-2 flex items-center justify-between gap-2 rounded-[var(--radius-md)] border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                  <span className="min-w-0 break-words">
                    Project selection and Coding Agent access require the trusted desktop app. Open it to select a folder; browser folder picks cannot be attached.
                  </span>
                  <button
                    type="button"
                    onClick={() => setDismissedDesktopNotice(true)}
                    aria-label="Dismiss desktop app notice"
                    title="Dismiss"
                    className="shrink-0 rounded px-1.5 py-0.5 text-amber-200/80 hover:bg-amber-500/20 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
                  >
                    ✕
                  </button>
                </div>
              )}

              {/* Unassigned / Legacy Conversations (without a projectRoot) */}
              {olderConversationStates.filter((c) => !c.projectRoot).length > 0 && (
                <details className="rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-bg)]/50">
                  <summary className="cursor-pointer list-none px-3 py-2 text-xs font-medium text-slate-200 hover:text-sky-200">
                    Other conversations <span className="text-[var(--color-muted)]">({olderConversationStates.filter((c) => !c.projectRoot).length})</span>
                  </summary>
                  <div className="max-h-56 space-y-1 overflow-y-auto border-t border-[var(--color-border)] p-2">
                    {olderConversationStates.filter((c) => !c.projectRoot).length > 5 && (
                      <input
                        aria-label="Filter older conversations"
                        value={conversationSearch}
                        onChange={(event) => setConversationSearch(event.target.value)}
                        placeholder="Search conversations..."
                        className="mb-1.5 w-full rounded-[var(--radius-sm)] border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 py-1 text-[11px] text-[var(--color-text)] outline-none focus:border-sky-400"
                      />
                    )}
                    {conversationSearch.trim() && ftsSearchResults.length > 0 && (
                      <div data-testid="fts5-search-results" className="mb-2 space-y-1 rounded-[var(--radius-sm)] border border-sky-500/30 bg-[#101012] p-1.5">
                        <div className="px-1 text-[10px] font-medium uppercase tracking-wider text-sky-300/90">
                          Search Matches ({ftsSearchResults.length})
                        </div>
                        {ftsSearchResults.map((match) => {
                          const existing = conversations.find((c) => c.id === match.id);
                          const isCurrent = match.id === activeConversationId;
                          return (
                            <button
                              key={`fts:${match.id}`}
                              type="button"
                              onClick={() => {
                                setShowAllMessages(false);
                                onRestoreConversation(existing || {
                                  id: match.id,
                                  title: match.title,
                                  projectRoot: match.projectRoot,
                                  updatedAt: match.updatedAt,
                                  messages: [],
                                });
                              }}
                              disabled={busy || streaming}
                              className={`w-full rounded-[var(--radius-sm)] px-2 py-1.5 text-left transition-colors disabled:opacity-40 cursor-pointer ${
                                isCurrent ? 'bg-sky-500/15 border border-sky-500/30' : 'hover:bg-slate-800/80'
                              }`}
                            >
                              <span className="block truncate text-xs font-medium text-slate-200">{match.title || 'Conversation'}</span>
                              <span className="mt-0.5 block text-[10px] text-[var(--color-muted)]">
                                {formatRelativeTime(match.updatedAt)} · {match.messageCount} messages
                              </span>
                              {match.snippet && (
                                <span className="mt-0.5 block truncate font-mono text-[10px] text-sky-200/80">
                                  {match.snippet}
                                </span>
                              )}
                            </button>
                          );
                        })}
                      </div>
                    )}
                    {olderConversationStates
                      .filter((c) => !c.projectRoot)
                      .filter((conversation) => {
                        if (!conversationSearch.trim()) return true;
                        const q = conversationSearch.trim().toLowerCase();
                        return conversation.messages.some((m) => m.content.toLowerCase().includes(q));
                      })
                      .map((conversation) => {
                        const firstUserMessage = conversation.messages.find((message) => message.role === 'user')?.content || 'Empty conversation';
                        const isCurrent = conversation.id === activeConversationId;
                        return (
                          <div key={conversation.id} className={`group flex items-center gap-2 rounded-[var(--radius-sm)] px-2 py-1.5 ${isCurrent ? 'bg-sky-500/15 border border-sky-500/30' : 'hover:bg-slate-800/70'}`}>
                            <button
                              type="button"
                              onClick={() => { setShowAllMessages(false); onRestoreConversation(conversation); }}
                              disabled={busy || streaming}
                              className="min-w-0 flex-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 disabled:opacity-40"
                              title={firstUserMessage}
                            >
                              <span className="block truncate text-xs font-medium text-slate-200">
                                {(() => {
                                  const rawOtherTitle = conversation.title?.trim() || '';
                                  return rawOtherTitle && !/^(new|active)?\s*coding task$/i.test(rawOtherTitle)
                                    ? rawOtherTitle
                                    : formatAntigravityTaskTitle(firstUserMessage);
                                })()}
                              </span>
                              <span className="mt-0.5 block text-[10px] text-[var(--color-muted)]">{formatRelativeTime(conversation.updatedAt)} · {conversation.messages.length} messages</span>
                            </button>
                            {savedProjects.length > 0 && onMoveConversationToProject && (
                              <div className="relative shrink-0 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
                                <select
                                  aria-label="Move conversation to project"
                                  value=""
                                  disabled={busy || streaming}
                                  onChange={(event) => {
                                    const targetRoot = event.target.value;
                                    if (!targetRoot) return;
                                    onMoveConversationToProject(conversation.id, targetRoot);
                                    event.target.value = '';
                                  }}
                                  className="h-6 max-w-[100px] cursor-pointer rounded border border-slate-700/80 bg-[#101012] px-1.5 text-[10px] text-slate-300 outline-none hover:border-sky-500/60 hover:text-sky-200 disabled:opacity-40"
                                >
                                  <option value="">Move to...</option>
                                  {savedProjects.map((project) => (
                                    <option key={project.root} value={project.root}>
                                      {project.name}
                                    </option>
                                  ))}
                                </select>
                              </div>
                            )}
                            <button
                              type="button"
                              onClick={() => onRequestDeleteConversation(conversation.id)}
                              disabled={busy || streaming}
                              className="shrink-0 rounded px-2 py-1 text-[11px] text-rose-300 opacity-0 group-hover:opacity-100 focus:opacity-100 focus-visible:opacity-100 transition-opacity hover:bg-rose-500/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400 disabled:opacity-40"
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
            </div>
          </div>
        }
        chatArea={
          <div className="flex flex-col flex-1 min-h-0 h-full overflow-hidden rounded-none border-0 p-0 m-0 bg-[#08080a]">
            {/* Slim Antigravity Header Bar */}
            <header ref={chatHeaderRef} className="relative z-30 flex min-h-11 flex-wrap items-center justify-between gap-2 border-b border-slate-800/70 bg-[#08080a] px-3 py-1 select-none shrink-0">
              <div className="flex flex-1 flex-wrap items-center gap-2 min-w-0">
                <button
                  type="button"
                  onClick={() => setShowProjectBar((prev) => !prev)}
                  title={showProjectBar ? 'Hide Project Sidebar' : 'Show Project Sidebar'}
                  aria-label="Toggle Project Sidebar"
                  aria-expanded={showProjectBar}
                  className={`ui-button-sm w-7 px-0 shrink-0 border transition-colors cursor-pointer ${
                    showProjectBar
                      ? 'border-sky-500/50 bg-sky-500/10 text-sky-300 hover:bg-sky-500/20'
                      : 'border-slate-700/80 bg-[#101012] text-slate-400 hover:bg-slate-800 hover:text-slate-200'
                  }`}
                >
                  <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <rect width="18" height="18" x="3" y="3" rx="2" />
                    <path d="M9 3v18" />
                  </svg>
                </button>
                <div ref={headerSwitcherRef} className="relative flex shrink-0 items-center">
                  <button
                    type="button"
                    data-testid="header-project-switcher"
                    aria-haspopup="listbox"
                    aria-expanded={headerSwitcherOpen}
                    title={projectRoot ? `${projectRoot} — Click to switch project (Ctrl+Shift+K)` : 'Switch project (Ctrl+Shift+K)'}
                    onClick={() => setHeaderSwitcherOpen((open) => !open)}
                    className={`ui-button-sm relative max-w-[180px] border font-semibold transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 ${
                      headerSwitcherOpen
                        ? 'border-sky-400 bg-slate-800 text-white'
                        : 'border-slate-700/80 bg-slate-800/60 text-slate-100 hover:border-sky-500/60 hover:bg-slate-800'
                    }`}
                  >
                    {projectStatus && projectStatus !== 'NO_PROJECT' && (
                      <span
                        title={projectStatus}
                        aria-label={projectStatus}
                        className={`pointer-events-none absolute -right-1 -top-1 h-2.5 w-2.5 rounded-full ring-2 ring-[#08080a] ${
                          projectStatus === 'PROJECT_ATTACHED'
                            ? 'bg-emerald-400 shadow-[0_0_6px_rgba(52,211,153,0.75)]'
                            : 'bg-amber-400 shadow-[0_0_6px_rgba(251,191,36,0.65)]'
                        }`}
                      />
                    )}
                    {attachingProjectRoot ? (
                      <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-sky-400" />
                    ) : (
                      <span className="text-xs shrink-0" aria-hidden="true">📁</span>
                    )}
                    <span className="truncate">
                      {projectRoot ? projectRoot.split(/[\\/]/).filter(Boolean).pop() || projectRoot : 'No Project Attached'}
                    </span>
                    <ChevronDown className={`h-3 w-3 shrink-0 text-slate-400 transition-transform ${headerSwitcherOpen ? 'rotate-180 text-sky-300' : ''}`} />
                  </button>
                  {headerSwitcherOpen && (
                    <div
                      role="listbox"
                      aria-label="Switch workspace project"
                      className="absolute left-0 top-full z-50 mt-1.5 w-72 max-w-[calc(100vw-2rem)] rounded-xl border border-slate-700 bg-[#101012] p-1.5 shadow-2xl"
                    >
                      <div className="flex items-center justify-between px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                        <span>Switch Project ({effectiveProjects.length})</span>
                        <span className="font-mono text-[10px] text-slate-500">Ctrl+Shift+K</span>
                      </div>
                      <div className="max-h-60 overflow-y-auto space-y-0.5 py-0.5">
                        {effectiveProjects.length === 0 ? (
                          <p className="px-2.5 py-3 text-center text-[11px] text-slate-500">
                            No saved projects yet.
                          </p>
                        ) : (
                          effectiveProjects.map((project) => {
                            const key = normalizeProjectRoot(project.root);
                            const isActive = sameProjectRoot(project.root, projectRoot);
                            const isAttaching = Boolean(attachingProjectRoot && sameProjectRoot(attachingProjectRoot, project.root));
                            const isAuthorized = isTrustedDesktop
                              || devBrowserAccess
                              || Boolean(authorizedBrowserRoots?.some((r) => sameProjectRoot(r, project.root)));
                            const rowRun = projectRunStates[key];
                            const rowRunning = Boolean(rowRun?.streaming || rowRun?.busy || (isActive && (busy || streaming)));
                            const rowNeedsApproval = Boolean(rowRun?.needsApproval || (isActive && Boolean(pendingPermissionPrompt)));
                            return (
                              <button
                                key={key}
                                type="button"
                                role="option"
                                aria-selected={isActive}
                                disabled={!isAuthorized || isAttaching}
                                onClick={() => {
                                  if (!isAuthorized || isAttaching) return;
                                  setHeaderSwitcherOpen(false);
                                  setExpandedProjects((prev) => ({ ...prev, [key]: true }));
                                  onSwitchProject?.(project.root);
                                }}
                                title={isAuthorized ? project.root : 'Not authorized by the desktop app'}
                                className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors cursor-pointer disabled:cursor-not-allowed disabled:opacity-45 ${
                                  isActive
                                    ? 'border border-sky-500/40 bg-sky-500/15 text-white'
                                    : 'border border-transparent text-slate-300 hover:bg-slate-800/80 hover:text-white'
                                }`}
                              >
                                <div className="min-w-0 flex-1">
                                  <div className="flex items-center gap-1.5">
                                    {isAttaching ? (
                                      <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-sky-400" />
                                    ) : (
                                      <Folder className={`h-3.5 w-3.5 shrink-0 ${isActive ? 'text-sky-400' : 'text-slate-400'}`} />
                                    )}
                                    <span className="truncate font-medium">{project.name}</span>
                                  </div>
                                  <p className="mt-0.5 truncate font-mono text-[10px] text-slate-500">{project.root}</p>
                                </div>
                                <div className="flex shrink-0 items-center gap-1">
                                  {rowNeedsApproval && (
                                    <span className="rounded border border-amber-500/50 bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-amber-300">
                                      Needs Approval
                                    </span>
                                  )}
                                  {rowRunning && (
                                    <span className="inline-flex items-center gap-1 rounded border border-emerald-500/45 bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-300">
                                      <Loader2 className="h-2.5 w-2.5 animate-spin" />
                                      <span>Running</span>
                                    </span>
                                  )}
                                  {isActive && (
                                    <span className="rounded border border-sky-500/40 bg-sky-500/10 px-1.5 py-0.5 text-[10px] font-semibold text-sky-300">
                                      Viewing
                                    </span>
                                  )}
                                </div>
                              </button>
                            );
                          })
                        )}
                      </div>
                      <div className="mt-1 flex items-center justify-between gap-1 border-t border-slate-800 pt-1">
                        {canSelectProject && (
                          <button
                            type="button"
                            disabled={busy || streaming}
                            onClick={() => {
                              setHeaderSwitcherOpen(false);
                              handleTriggerAddProject();
                            }}
                            className="flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-sky-300 hover:bg-sky-500/15 hover:text-white disabled:opacity-40 cursor-pointer"
                          >
                            <FolderPlus className="h-3 w-3" />
                            <span>Add Project</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            setHeaderSwitcherOpen(false);
                            setQuickSwitcherQuery('');
                            setQuickSwitcherIndex(0);
                            setQuickSwitcherOpen(true);
                          }}
                          className="ml-auto flex items-center gap-1 rounded-md px-2 py-1 text-[11px] text-slate-400 hover:bg-slate-800 hover:text-white cursor-pointer"
                        >
                          <Search className="h-3 w-3" />
                          <span>Search…</span>
                        </button>
                      </div>
                    </div>
                  )}
                </div>
                {projectRoot && path && path !== '.' && <span className="hidden xl:inline shrink-0 text-[11px] text-slate-500">· Scope: {path}</span>}
                {(() => {
                  const failoverEvt = [...activity]
                    .reverse()
                    .find((ev) => String((ev as { phase?: string }).phase || '').toLowerCase() === 'provider_failover') as { phase?: string; message?: string } | undefined;
                  const usedLiteInStatus = Boolean(
                    statusMessage
                    && /Coding used\b/i.test(statusMessage)
                    && /\blite\b/i.test(statusMessage)
                    && !/\blite\b/i.test(providerHealth?.activeModel || ''),
                  );
                  if (!failoverEvt && !usedLiteInStatus) return null;
                  const note = failoverEvt
                    ? String(failoverEvt.message || 'Fallback active').trim()
                    : String(statusMessage || 'Fallback active').trim();
                  const isLiteFallback = usedLiteInStatus || /\blite\b/i.test(note);
                  const badgeLabel = isLiteFallback ? 'Lite fallback (429) — verify' : note;
                  const badgeTitle = isLiteFallback
                    ? `${note} — Primary model is rate-limited; smaller Lite fallback models may miss multi-hop root causes.`
                    : note;
                  return (
                    <span
                      data-testid="provider-fallback-badge"
                      title={badgeTitle}
                      className={`inline-flex min-w-0 max-w-[180px] shrink items-center gap-1 whitespace-nowrap rounded border px-1.5 py-0.5 text-[10px] font-mono ${
                        isLiteFallback
                          ? 'border-amber-400/60 bg-amber-500/20 text-amber-200'
                          : 'border-amber-500/40 bg-amber-500/10 text-amber-300'
                      }`}
                    >
                      {isLiteFallback && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-300" aria-hidden="true" />}
                      <span className="truncate">{badgeLabel}</span>
                    </span>
                  );
                })()}
                {(() => {
                  const latestArtifact = [...messages]
                    .reverse()
                    .find((m) => m.role === 'assistant' && /(?:^|\n)##\s+(?:Implementation Plan|Walkthrough|Goal)\b/i.test(String(m.content || '')));
                  if (!latestArtifact) return null;
                  const label = /##\s+Walkthrough\b/i.test(latestArtifact.content) ? 'Walkthrough' : 'Plan';
                  return (
                    <button
                      type="button"
                      data-testid="artifact-review-toggle"
                      onClick={() => setArtifactPanelOpen((prev) => !prev)}
                      className="inline-flex shrink-0 items-center gap-1 rounded border border-violet-500/40 bg-violet-500/15 px-2 py-0.5 text-[10px] font-medium text-violet-200 hover:bg-violet-500/25 cursor-pointer"
                    >
                      Review {label}
                    </button>
                  );
                })()}
                {worktreePath && worktreeBranch && (
                  <span
                    data-testid="active-worktree-badge"
                    className="inline-flex shrink-0 items-center gap-1.5 rounded border border-violet-500/40 bg-violet-500/15 px-2 py-0.5 text-[10px] font-medium text-violet-200"
                  >
                    <span className="font-mono">Worktree · {worktreeBranch}</span>
                    {onMergeWorktree && (
                      <button
                        type="button"
                        data-testid="merge-worktree-button"
                        disabled={busy || streaming}
                        onClick={() => {
                          setMergeError(null);
                          setMergeModalOpen(true);
                        }}
                        className="rounded border border-emerald-500/40 bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-200 hover:bg-emerald-500/25 disabled:opacity-40"
                      >
                        Merge to Main
                      </button>
                    )}
                    {onRemoveWorktree && (
                      <button
                        type="button"
                        disabled={busy || streaming}
                        onClick={onRemoveWorktree}
                        className="rounded border border-violet-400/40 bg-violet-950/60 px-1.5 py-0.5 text-[10px] font-semibold text-violet-100 hover:border-rose-400/60 hover:text-rose-200 disabled:opacity-40"
                      >
                        Remove Worktree
                      </button>
                    )}
                  </span>
                )}
          {messages.length > 0 && <p className="shrink-0 whitespace-nowrap text-[11px] text-[var(--color-muted)]">{messages.length} messages</p>}
          {contextBudget && contextBudget.maxTokens !== null && contextBudget.usagePercent !== null ? (
            <div
              title={contextBudget.matchedRules.map((r) => `${r.source} (${r.matchReason})`).join(', ') || 'Estimated coding context window usage'}
              className="hidden lg:inline-flex ui-badge shrink-0 whitespace-nowrap border border-[var(--color-border)] bg-[var(--color-surface)] font-mono text-[var(--color-muted)]"
            >
              <span className="h-1.5 w-10 overflow-hidden rounded-full bg-slate-800">
                <span
                  className={`block h-full ${contextBudget.usagePercent >= 70 ? 'bg-amber-400' : 'bg-sky-400'}`}
                  style={{ width: `${Math.min(100, Math.max(4, contextBudget.usagePercent))}%` }}
                />
              </span>
              <span>
                {contextBudget.estimatedTokens.toLocaleString()} / {Math.round(contextBudget.maxTokens / 1000)}k ({contextBudget.usagePercent}%)
                {contextBudget.matchedRuleCount > 0 ? ` · ${contextBudget.matchedRuleCount} rules` : ''}
              </span>
            </div>
          ) : (
            <div
              title="Context budget limit unavailable"
              className="ui-badge border border-[var(--color-border)] bg-[var(--color-surface)] font-mono text-[var(--color-muted)]"
            >
              <span>
                {contextBudget ? `${contextBudget.estimatedTokens.toLocaleString()} / —` : 'Tokens: —'}
                {contextBudget && contextBudget.matchedRuleCount > 0 ? ` · ${contextBudget.matchedRuleCount} rules` : ''}
              </span>
            </div>
          )}
          <div className="relative">
            <button
              type="button"
              data-testid="provider-health-pill"
              onClick={() => {
                const next = !providerHealthPopoverOpen;
                setProviderHealthPopoverOpen(next);
                if (next) void refreshProviderHealth();
              }}
              className="ui-badge shrink-0 whitespace-nowrap border border-[var(--color-border)] bg-[var(--color-surface)] font-mono text-[var(--color-muted)] hover:text-slate-200 cursor-pointer"
            >
              <span className="truncate max-w-[110px]">{providerHealth?.activeModel || 'No Model'}</span>
              {(providerHealth?.cooldowns?.length || 0) > 0 && (
                <span
                  title="Rate-limited model in cooldown (open for details)"
                  className="h-1.5 w-1.5 rounded-full bg-amber-400 shrink-0"
                />
              )}
              {((providerHealth?.usage?.estimatedInputTokens || 0) + (providerHealth?.usage?.estimatedOutputTokens || 0)) > 0 && (
                <span className="text-sky-300">
                  {((providerHealth?.usage?.estimatedInputTokens || 0) + (providerHealth?.usage?.estimatedOutputTokens || 0)).toLocaleString()}t
                </span>
              )}
            </button>
            {providerHealthPopoverOpen && (
              <div
                data-testid="provider-health-popover"
                className="absolute right-0 top-full z-40 mt-1.5 w-64 rounded-xl border border-slate-700 bg-[#101012] p-2.5 text-[10px] shadow-2xl space-y-1.5"
              >
                <div className="flex items-center justify-between border-b border-slate-800 pb-1">
                  <span className="font-semibold text-slate-200">Quota & Token HUD</span>
                  <button type="button" onClick={() => setProviderHealthPopoverOpen(false)} className="text-slate-400 hover:text-white cursor-pointer">×</button>
                </div>
                <div className="flex justify-between text-slate-400">
                  <span>Provider</span>
                  <span className="font-mono text-slate-200">{providerHealth?.activeProviderType || 'none'}</span>
                </div>
                <div className="flex justify-between text-slate-400">
                  <span>Session Usage</span>
                  <span className="font-mono text-slate-200">
                    {providerHealth?.usage?.totalCalls ?? 0} calls · {((providerHealth?.usage?.estimatedInputTokens ?? 0) + (providerHealth?.usage?.estimatedOutputTokens ?? 0)).toLocaleString()} tok
                  </span>
                </div>
                {(() => {
                  const cachedTok = providerHealth?.usage?.cachedTokens ?? providerHealth?.usage?.cached_tokens ?? 0;
                  const hitPct = providerHealth?.usage?.cacheHitPct ?? providerHealth?.usage?.cache_hit_pct ?? 0;
                  if (cachedTok <= 0) return null;
                  return (
                    <div
                      data-testid="provider-health-cache-row"
                      className="flex justify-between text-emerald-300"
                    >
                      <span>Prompt Cache</span>
                      <span className="font-mono">
                        Cache: {hitPct}% hit ({cachedTok.toLocaleString()}t cached)
                      </span>
                    </div>
                  );
                })()}
                {(providerHealth?.cooldowns || []).map((c) => (
                  <div key={`cd:${c.key}`} className="rounded bg-amber-500/10 px-1.5 py-0.5 text-amber-300">
                    Cooldown: {c.key} ({c.remainingSeconds}s)
                  </div>
                ))}
                {(providerHealth?.quotaBlocked || []).map((q, idx) => (
                  <div key={`qb:${q}:${idx}`} className="rounded bg-rose-500/10 px-1.5 py-0.5 text-rose-300">
                    Quota blocked: {q}
                  </div>
                ))}
                <div className="pt-1 border-t border-slate-800 space-y-1">
                  <div className="text-[9px] font-medium uppercase tracking-wide text-slate-400">Quick-switch Gemini model</div>
                  <div className="grid grid-cols-2 gap-1">
                    {([
                      ['gemini-4-hydrogen', '4 Hydrogen'],
                      ['gemini-4-neon', '4 Neon'],
                      ['gemini-4-carbon', '4 Carbon'],
                      ['gemini-3-flash-preview', '3 Flash'],
                    ] as const).map(([modelId, label]) => {
                      const isActive = providerHealth?.activeProviderType === 'gemini' && providerHealth?.activeModel === modelId;
                      return (
                        <button
                          key={`qs:${modelId}`}
                          type="button"
                          data-testid={`hud-quick-switch-${modelId}`}
                          onClick={async () => {
                            try {
                              const listRes = await authenticatedBackendFetch(`${runtimeConfig.services.http.baseUrl}/api/settings/providers`);
                              if (!listRes.ok) {
                                setLocalScanNotice(`Failed to load providers (HTTP ${listRes.status}).`);
                                return;
                              }
                              const listJson = await listRes.json();
                              const allProvs = Array.isArray(listJson?.providers) ? listJson.providers : [];
                              const geminiProv = allProvs.find((p: { adapterType?: string; id?: string }) => String(p?.adapterType || '').toLowerCase() === 'gemini');
                              if (!geminiProv?.id) {
                                setLocalScanNotice('No Gemini provider instance configured.');
                                return;
                              }
                              const patchRes = await authenticatedBackendFetch(`${runtimeConfig.services.http.baseUrl}/api/settings/providers/${encodeURIComponent(String(geminiProv.id))}`, {
                                method: 'PATCH',
                                headers: { 'Content-Type': 'application/json' },
                                body: JSON.stringify({ model: modelId }),
                              });
                              if (patchRes.ok) {
                                await authenticatedBackendFetch(`${runtimeConfig.services.http.baseUrl}/api/settings/active-provider`, {
                                  method: 'PATCH',
                                  headers: { 'Content-Type': 'application/json' },
                                  body: JSON.stringify({ providerId: geminiProv.id }),
                                });
                                setLocalScanNotice(`Switched Gemini to ${modelId}`);
                              } else {
                                setLocalScanNotice(`Failed to switch to ${modelId} (HTTP ${patchRes.status}).`);
                              }
                              void refreshProviderHealth();
                            } catch {
                              setLocalScanNotice(`Failed to switch to ${modelId}.`);
                            }
                          }}
                          className={`rounded border px-1.5 py-0.5 text-[10px] font-medium cursor-pointer ${
                            isActive
                              ? 'border-emerald-400/60 bg-emerald-500/20 text-emerald-200'
                              : 'border-slate-700 bg-slate-900 text-slate-300 hover:border-sky-500/50 hover:text-sky-200'
                          }`}
                        >
                          {isActive ? `● ${label}` : label}
                        </button>
                      );
                    })}
                  </div>
                  {((providerHealth?.cooldowns?.length ?? 0) > 0 || (providerHealth?.quotaBlocked?.length ?? 0) > 0) && (
                    <div className="text-[10px] leading-snug text-slate-400">
                      Switch model/provider or use a paid API key in AI Providers.
                    </div>
                  )}
                  <button
                    type="button"
                    data-testid="hud-open-providers-btn"
                    onClick={() => {
                      setProviderHealthPopoverOpen(false);
                      window.dispatchEvent(new CustomEvent('ai-help-agent:open-providers'));
                    }}
                    className="w-full rounded border border-emerald-500/40 bg-emerald-500/15 px-2 py-1 text-[10px] font-medium text-emerald-200 hover:bg-emerald-500/25 cursor-pointer"
                  >
                    Switch Model / Provider (AI Providers)
                  </button>
                  <button
                    type="button"
                    data-testid="scan-local-llm-btn"
                    onClick={async () => {
                      setLocalScanNotice('Scanning 127.0.0.1:11434 & 1234...');
                      try {
                        const res = await codingFetch(`${runtimeConfig.services.http.baseUrl}/api/coding/local-providers/discover`);
                        const json = await res.json();
                        const list = Array.isArray(json?.providers) ? json.providers : [];
                        setLocalProviders(list);
                        setLocalScanNotice(list.length > 0 ? `Found ${list.length} local provider(s).` : 'No local Ollama/LM Studio server detected.');
                      } catch {
                        setLocalScanNotice('Local discovery failed.');
                      }
                    }}
                    className="w-full rounded border border-sky-500/40 bg-sky-500/10 px-2 py-0.5 text-[10px] text-sky-300 hover:bg-sky-500/20 cursor-pointer"
                  >
                    Scan Local LLMs (Ollama / LM Studio)
                  </button>
                  {localScanNotice && <div className="text-[10px] text-slate-400">{localScanNotice}</div>}
                  {localProviders.map((lp) => {
                    const modelList = Array.isArray(lp.models) && lp.models.length > 0 ? lp.models : [lp.defaultModel];
                    return (
                      <div key={`lp:${lp.id}`} className="space-y-1 rounded border border-slate-800 bg-slate-900/60 p-1.5">
                        <div className="truncate text-[10px] font-medium text-emerald-300">{lp.name}</div>
                        {modelList.map((modelName) => {
                          const isCurrentModel = providerHealth?.activeModel === modelName;
                          return (
                            <div key={`lp:${lp.id}:${modelName}`} className="flex items-center justify-between gap-1">
                              <span className="truncate font-mono text-[10px] text-slate-300" title={modelName}>{modelName}</span>
                              <button
                                type="button"
                                onClick={async () => {
                                  const res = await authenticatedBackendFetch(`${runtimeConfig.services.http.baseUrl}/api/settings/providers`, {
                                    method: 'POST',
                                    headers: { 'Content-Type': 'application/json' },
                                    body: JSON.stringify({
                                      id: lp.id,
                                      type: lp.type,
                                      name: lp.name,
                                      baseUrl: lp.baseUrl,
                                      model: modelName,
                                      enabled: true,
                                      setActive: true,
                                    }),
                                  });
                                  setLocalScanNotice(res.ok ? `Switched to ${lp.name} (${modelName})` : `Failed to switch to ${modelName}.`);
                                  void refreshProviderHealth();
                                }}
                                className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] cursor-pointer ${
                                  isCurrentModel
                                    ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                                    : 'bg-emerald-600/80 text-white hover:bg-emerald-500'
                                }`}
                              >
                                {isCurrentModel ? 'Active' : 'Use'}
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
          {!projectRoot && (
            <span
              data-testid="pc-no-workspace-badge"
              title="No workspace attached — running in approval-gated PC mode (%USERPROFILE%)"
              className="rounded-[var(--radius-sm)] border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[10px] font-medium text-amber-200"
            >
              PC Mode
            </span>
          )}
          {!projectRoot && canSelectProject && (
            <button
              type="button"
              onClick={onSelectProject}
              disabled={busy || streaming}
              className="ui-button-sm border border-sky-500/50 bg-sky-500/10 text-sky-200 hover:bg-sky-500/20 disabled:opacity-40 cursor-pointer"
            >
              Select a project folder
            </button>
          )}
          {messages.length > 4 && onCompactConversation && (
            <button
              type="button"
              onClick={onCompactConversation}
              disabled={busy || streaming}
              title="Compact older messages to save context tokens (/compact)"
              className="ui-button-sm border border-[var(--color-border)] text-slate-300 hover:border-sky-500/50 hover:text-sky-200 disabled:opacity-40 cursor-pointer"
            >
              Compact
            </button>
          )}
          {projectRoot && isTrustedDesktop && (
            <button
              type="button"
              onClick={() => void handleSaveCheckpoint()}
              disabled={busy || streaming}
              title="Save a workspace & conversation checkpoint before making changes"
              className="rounded-[var(--radius-sm)] border border-[var(--color-border)] px-2 py-0.5 text-[10px] text-slate-300 hover:border-emerald-500/50 hover:text-emerald-200 disabled:opacity-40"
            >
              Save checkpoint
            </button>
          )}
          {checkpointNotice && (
            <span role="status" className="text-[10px] text-emerald-300">{checkpointNotice}</span>
          )}
              </div>

              <div className="relative z-10 flex shrink-0 items-center gap-1 bg-[#08080a] pl-2">
                <button
                  type="button"
                  onClick={toggleCollapse}
                  aria-expanded={!workspaceLayout.isCollapsed}
                  title={workspaceLayout.isCollapsed ? 'Show Workspace Dock (Ctrl+B)' : 'Collapse Workspace Dock (Ctrl+B)'}
                  className={`ui-button-sm w-7 px-0 border transition-colors cursor-pointer ${
                    !workspaceLayout.isCollapsed
                      ? 'border-sky-500/50 bg-sky-500/10 text-sky-300 hover:bg-sky-500/20'
                      : 'border-slate-700 bg-slate-800 text-slate-400 hover:border-slate-600 hover:text-slate-200'
                  }`}
                >
                  <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <rect width="18" height="18" x="3" y="3" rx="2" />
                    <path d="M15 3v18" />
                  </svg>
                </button>
              </div>
            </header>

            {inboxOpen ? (
              <Suspense fallback={DOCK_PANEL_FALLBACK}>
                <CodingAgentInbox
                  tasks={inboxTasks}
                  onSelectTask={(task, opts) => {
                    onFocusInboxTask?.(task);
                    setInboxOpen(false);
                    if (opts?.openReview) {
                      workspaceLayout.setIsCollapsed(false);
                      workspaceLayout.setActiveTab('review');
                    }
                  }}
                  onStopTask={(runKey) => {
                    onCancelRunByProjectKey?.(runKey);
                  }}
                  onClose={() => setInboxOpen(false)}
                />
              </Suspense>
            ) : (
              <>
      {copyError && <p role="status" className="mx-3 mt-2 text-[11px] text-rose-300">{copyError}</p>}
      {errorMessage
        && errorMessage !== dismissedError
        && !(!isTrustedDesktop && /^Trusted broker synchronization failed/i.test(errorMessage)) && (
        <div role="alert" className="mx-3 mt-2 flex items-center justify-between gap-2 rounded-[var(--radius-md)] border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200 shrink-0">
          <span className="min-w-0 break-words">
            {errorMessage !== '[object Object]' ? errorMessage : 'An unexpected error occurred while processing the project request.'}
          </span>
          <button
            type="button"
            onClick={() => setDismissedError(errorMessage)}
            aria-label="Dismiss error banner"
            title="Dismiss"
            className="shrink-0 rounded px-1.5 py-0.5 text-rose-200/80 hover:bg-rose-500/20 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400 cursor-pointer"
          >
            ✕
          </button>
        </div>
      )}
      {statusMessage && statusMessage !== dismissedStatus && (
        <div role="status" className="mx-3 mt-2 flex items-center justify-between gap-2 rounded-[var(--radius-md)] border border-sky-500/35 bg-sky-500/10 px-3 py-2 text-xs text-sky-200 shrink-0">
          <span className="min-w-0 break-words">{statusMessage}</span>
          <button
            type="button"
            onClick={() => setDismissedStatus(statusMessage)}
            aria-label="Dismiss status banner"
            title="Dismiss"
            className="shrink-0 rounded px-1.5 py-0.5 text-sky-200/80 hover:bg-sky-500/20 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 cursor-pointer"
          >
            ✕
          </button>
        </div>
      )}

      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        <ChatTurnMinimapRail
          turns={userTurnMarkers}
          activeMessageIndex={activeTurnMessageIndex}
          onJumpToMessage={handleJumpToMessage}
          onContinueFromTurn={handleContinueFromTurn}
          onRestoreCheckpointTurn={onRestoreCheckpointTurn}
          storageKey={activeConversationId || projectRoot || ''}
          conversationTitle={
            conversations.find((c) => c.id === activeConversationId)?.title?.trim() ||
            undefined
          }
          canDirectResumeLatest={Boolean(
            (providerRecovery?.state === 'WAITING_FOR_PROVIDER' && onResumeProviderTask)
            || (workflowCanResume && onContinueWorkflow),
          )}
        />
        <div ref={chatScrollRef} onScroll={handleChatScroll} className="flex-1 overflow-y-auto px-4 py-4">
        <div className="mx-auto w-full max-w-3xl space-y-6">
        {messages.length === 0 && (
          <p className="rounded-[var(--radius-md)] border border-dashed border-[var(--color-border)] p-5 text-center text-sm text-[var(--color-muted)]">
            {projectRoot || projectStatus === 'PROJECT_ATTACHED'
              ? `Ask a question or describe a coding task in ${projectRoot ? (projectRoot.split(/[\\/]/).filter(Boolean).pop() || 'this project') : 'this project'}.`
              : 'Describe a coding task and name its project.'}
          </p>
        )}
        {hiddenMessageCount > 0 && (
          <button type="button" onClick={() => setShowAllMessages(true)} className="mx-auto block rounded-md border border-slate-700 px-3 py-1.5 text-xs text-sky-300 hover:border-sky-500/50">
            Show {hiddenMessageCount} older messages
          </button>
        )}
        {visibleMessages.map((message) => {
          const messageIndex = messages.indexOf(message);
          const copyKey = `coding-message-${messageIndex}`;
          const isThinkingAvatar = message.role === 'assistant'
            && messageIndex === messages.length - 1
            && Boolean(streaming);
          if (message.role === 'user') {
            return (
              <div
                key={message.requestId || `${message.role}-${messageIndex}`}
                data-message-index={messageIndex}
                className="group ml-auto flex max-w-[82%] flex-col items-end gap-1"
              >
                <article className="w-fit max-w-full rounded-lg border border-slate-700/70 bg-[#18181b] px-3.5 py-1.5 text-sm text-slate-100">
                  {message.attachments && message.attachments.length > 0 && (
                    <div className="mb-1.5 flex flex-wrap gap-1.5">
                      {message.attachments.map((att) => {
                        const dataUri = `data:${att.mimeType};base64,${att.dataBase64}`;
                        return (
                          <button
                            key={att.id}
                            type="button"
                            onClick={() => setPreviewImageSrc(dataUri)}
                            title={att.name}
                            className="overflow-hidden rounded border border-slate-600/80 bg-slate-900 hover:border-sky-400"
                          >
                            <img src={dataUri} alt={att.name} className="h-12 w-12 object-cover" />
                          </button>
                        );
                      })}
                    </div>
                  )}
                  {messageIndex === messages.length - 1 && browserSubagentStatus && (
                <div
                  data-testid="browser-subagent-status"
                  className="coding-step-enter my-1.5 flex flex-wrap items-center gap-2 rounded-lg border border-slate-800/80 bg-slate-900/50 px-2.5 py-1.5 text-[11px] text-slate-300"
                >
                  <span className="inline-flex items-center gap-1.5 font-medium text-sky-300">
                    <Globe className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Started Browser Tester</span>
                  </span>
                  <span className="text-slate-400 truncate max-w-md">
                    {browserSubagentStatus.url
                      ? `Opening ${browserSubagentStatus.url} in the browser to test the project.`
                      : browserSubagentStatus.label}
                  </span>
                  {browserSubagentStatus.phase === 'blocked' && (
                    <button
                      type="button"
                      onClick={() => browserApprovalCardRef.current?.focus()}
                      className="rounded-full border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-200 hover:bg-amber-500/25 cursor-pointer"
                    >
                      1 subagent blocked
                    </button>
                  )}
                  {['started', 'using_browser', 'thinking'].includes(browserSubagentStatus.phase) && (
                    <button
                      type="button"
                      onClick={() => {
                        workspaceLayout.setIsCollapsed(false);
                        workspaceLayout.setActiveTab('browser');
                      }}
                      className="inline-flex items-center gap-1 rounded-full border border-sky-500/40 bg-sky-500/15 px-2 py-0.5 text-[10px] font-medium text-sky-200 animate-pulse hover:bg-sky-500/25 cursor-pointer"
                    >
                      <span>Using browser · {browserSubagentStatus.label}</span>
                    </button>
                  )}
                </div>
              )}
              {message.content ? (() => {
                const detailMarker = ' Provider detail: ';
                const detailIdx = message.content.indexOf(detailMarker);
                if (detailIdx === -1) {
                  return <CodingMarkdown content={message.content} onOpenFileAtLine={handleOpenFileAtLine} />;
                }
                const summaryPart = message.content.slice(0, detailIdx).trim();
                const rawDetail = message.content.slice(detailIdx + detailMarker.length).trim();
                const friendlyHint = /expired_api_key|invalid_api_key|\b401\b/i.test(rawDetail)
                  ? 'Provider API key is expired or invalid (401). Update your key in Configuration → AI Providers.'
                  : /\b429\b|rate limit|tokens per day|requests per day/i.test(rawDetail)
                    ? 'Provider rate limit or daily quota reached (429). Wait for reset or switch model/provider in Configuration → AI Providers.'
                    : '';
                return (
                  <div className="space-y-2">
                    <CodingMarkdown content={friendlyHint ? `${summaryPart}\n\n**${friendlyHint}**` : summaryPart} onOpenFileAtLine={handleOpenFileAtLine} />
                    <details className="rounded-lg border border-slate-700/70 bg-slate-950/60 px-2.5 py-1.5 text-[11px] text-slate-300">
                      <summary className="cursor-pointer select-none font-medium text-slate-400 hover:text-slate-200">
                        Provider error details
                      </summary>
                      <p className="mt-1.5 whitespace-pre-wrap break-words font-mono text-[10px] leading-relaxed text-slate-400">
                        {rawDetail}
                      </p>
                    </details>
                  </div>
                );
              })() : null}
              {message.streaming && message.content.trim().length > 0 && (
                <span
                  data-testid="streaming-cursor"
                  aria-hidden="true"
                  className="inline-block ml-1 h-3.5 w-1.5 animate-pulse rounded-sm bg-sky-400 align-middle"
                />
              )}
                </article>
                {message.content && (
                  <div className="flex items-center gap-1 pr-1 text-slate-500">
                    <button
                      type="button"
                      onClick={() => { void copyMessages([message], copyKey); }}
                      title={copiedItem === copyKey ? 'Copied' : 'Copy prompt'}
                      aria-label="Copy user message"
                      className="rounded p-1 transition-colors hover:bg-slate-800/80 hover:text-sky-200 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-sky-400"
                    >
                      {copiedItem === copyKey ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
                    </button>
                    {onUndoToMessage && (
                      <button
                        type="button"
                        onClick={() => onUndoToMessage(messageIndex, message.content)}
                        disabled={busy || streaming || proposalNeedsDecision}
                        title={proposalNeedsDecision ? 'Finish the pending proposal before undoing.' : 'Undo back to this prompt'}
                        aria-label="Undo to this message"
                        className="rounded p-1 transition-colors hover:bg-slate-800/80 hover:text-amber-300 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-sky-400 disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        <Undo2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          }
          return (
            <article key={message.requestId || `${message.role}-${messageIndex}`} data-message-index={messageIndex} className="group w-full py-1 space-y-2">
              {isThinkingAvatar && !(messageIndex === messages.length - 1 && (activity.length > 0 || busy || streaming)) && (
                (pendingPermissionPrompt || pendingBrowserApproval || awaitingProposalApproval) ? (
                  <div className="flex items-center gap-2">
                    <span aria-hidden="true" className="inline-block h-2 w-2 shrink-0 rounded-full bg-amber-400" />
                    <p className="text-xs font-medium text-amber-300">Waiting for approval</p>
                  </div>
                ) : (
                  <div className="flex items-center gap-2">
                    <span className="relative inline-flex h-5 w-5 shrink-0 items-center justify-center">
                      <span aria-hidden="true" className="grid h-5 w-5 place-items-center rounded-full border border-sky-400/30 bg-sky-400/10 text-[10px] font-bold text-sky-200">AI</span>
                      <span aria-hidden="true" className="agent-thinking-ring" />
                      <span role="status" aria-live="polite" className="sr-only">Coding Agent is working</span>
                    </span>
                    <p className="text-xs font-medium text-slate-400">Thinking…</p>
                  </div>
                )
              )}
              {message.thought && (
                <details
                  data-testid="coding-thought-block"
                  open={Boolean(message.streaming && !message.content)}
                  className="rounded-lg border border-slate-800/80 bg-slate-950/60 px-2.5 py-1.5 text-[11px] text-slate-400"
                >
                  <summary className="cursor-pointer select-none font-medium text-slate-400 hover:text-slate-200">
                    Thought for {Math.max(1, Math.round((message.thoughtDurationMs ?? 1000) / 1000))}s
                  </summary>
                  <p className="mt-1.5 whitespace-pre-wrap break-words text-[11px] leading-relaxed text-slate-400">
                    {message.thought}
                  </p>
                </details>
              )}
              {messageIndex === messages.length - 1 && workflowChecklist.length > 0 && (
                <details
                  data-testid="workflow-checklist-card"
                  open={workflowChecklist.some((s) => s.status === 'running' || s.status === 'pending')}
                  className="rounded-lg border border-slate-800/90 bg-[#101012] px-2.5 py-1.5 text-[11px] text-slate-300"
                >
                  <summary className="flex cursor-pointer select-none items-center justify-between gap-2 font-medium text-slate-200 outline-none focus:outline-none focus-visible:outline-none">
                    <span>
                      Workflow Checklist ({workflowChecklist.filter((s) => s.status === 'done').length}/{workflowChecklist.length})
                    </span>
                    <span className="font-mono text-[10px] text-slate-400">
                      {workflowChecklist.some((s) => s.status === 'running') ? 'Running' : 'Completed'}
                    </span>
                  </summary>
                  {workflowChecklist.some((s) => Boolean(s.workerLabel)) && (
                    <div
                      data-testid="multi-subagent-cards"
                      className="mt-1.5 flex flex-wrap items-center gap-1.5 border-t border-slate-800/70 pt-1.5"
                    >
                      {workflowChecklist
                        .filter((s) => Boolean(s.workerLabel))
                        .map((worker) => (
                          <span
                            key={`worker-${worker.id}`}
                            data-testid="subagent-status-card"
                            className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-[10px] ${
                              worker.status === 'running'
                                ? 'border-sky-500/40 bg-sky-950/40 text-sky-200'
                                : worker.status === 'failed'
                                  ? 'border-rose-500/40 bg-rose-950/40 text-rose-200'
                                  : 'border-emerald-500/30 bg-emerald-950/30 text-emerald-200'
                            }`}
                          >
                            <span
                              className={`h-1.5 w-1.5 rounded-full ${
                                worker.status === 'running'
                                  ? 'bg-sky-400 animate-pulse'
                                  : worker.status === 'failed'
                                    ? 'bg-rose-400'
                                    : 'bg-emerald-400'
                              }`}
                            />
                            <span className="font-medium">{worker.workerLabel}</span>
                            <span className="font-mono text-[10px] opacity-80">
                              {typeof worker.elapsedMs === 'number' && worker.elapsedMs > 0
                                ? `${(worker.elapsedMs / 1000).toFixed(1)}s`
                                : worker.status}
                            </span>
                          </span>
                        ))}
                    </div>
                  )}
                  <ul className="mt-1.5 space-y-1 border-t border-slate-800/70 pt-1.5">
                    {workflowChecklist.map((step) => (
                      <li key={step.id} className="flex items-center justify-between gap-2 text-[11px]">
                        <span className="flex min-w-0 items-center gap-1.5 truncate">
                          <span
                            className={`inline-block h-1.5 w-1.5 shrink-0 rounded-full ${
                              step.status === 'done'
                                ? 'bg-emerald-400'
                                : step.status === 'running'
                                  ? 'bg-sky-400 animate-pulse'
                                  : step.status === 'failed'
                                    ? 'bg-rose-400'
                                    : 'bg-slate-500'
                            }`}
                          />
                          <span className="truncate">{step.title}</span>
                          {step.workerLabel && (
                            <span className="shrink-0 rounded bg-slate-800 px-1.5 py-0.5.2 text-[10px] text-slate-400">
                              {step.workerLabel}
                            </span>
                          )}
                        </span>
                        <span className="shrink-0 font-mono text-[10px] text-slate-500">
                          {typeof step.elapsedMs === 'number' && step.elapsedMs > 0 ? `${step.elapsedMs}ms` : step.status}
                        </span>
                      </li>
                    ))}
                  </ul>
                </details>
              )}
              {messageIndex === messages.length - 1 && (activity.length > 0 || busy || streaming) && (
                <CodingActivityTimeline
                  activity={activity}
                  busy={busy}
                  streaming={streaming}
                  isWaitingForApproval={Boolean(pendingPermissionPrompt || pendingBrowserApproval || awaitingProposalApproval)}
                  waitStatus={waitStatus}
                  turnStartedAt={turnStartedAt}
                  turnDurationMs={message.turnDurationMs ?? turnDurationMs}
                  approvalWaitMs={approvalWaitMs}
                  approvalWaitStartedAt={approvalWaitStartedAt}
                  content={message.content}
                  projectName={extractProjectName(projectRoot || '') || 'workspace'}
                  agentTerminalEntries={agentTerminalEntries}
                  onOpenFileAtLine={handleOpenFileAtLine}
                  onOpenInTerminal={() => {
                    setForceAgentTabSignal((n) => n + 1);
                    workspaceLayout.setIsCollapsed(false);
                    workspaceLayout.setActiveTab('terminal');
                  }}
                />
              )}
              {messageIndex === messages.length - 1 && browserSubagentStatus && (
                <div
                  data-testid="browser-subagent-status"
                  className="coding-step-enter my-1.5 flex flex-wrap items-center gap-2 rounded-lg border border-slate-800/80 bg-slate-900/50 px-2.5 py-1.5 text-[11px] text-slate-300"
                >
                  <span className="inline-flex items-center gap-1.5 font-medium text-sky-300">
                    <Globe className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Started Browser Tester</span>
                  </span>
                  <span className="text-slate-400 truncate max-w-md">
                    {browserSubagentStatus.url
                      ? `Opening ${browserSubagentStatus.url} in the browser to test the project.`
                      : browserSubagentStatus.label}
                  </span>
                  {browserSubagentStatus.phase === 'blocked' && (
                    <button
                      type="button"
                      onClick={() => browserApprovalCardRef.current?.focus()}
                      className="rounded-full border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-200 hover:bg-amber-500/25 cursor-pointer"
                    >
                      1 subagent blocked
                    </button>
                  )}
                  {['started', 'using_browser', 'thinking'].includes(browserSubagentStatus.phase) && (
                    <button
                      type="button"
                      onClick={() => {
                        workspaceLayout.setIsCollapsed(false);
                        workspaceLayout.setActiveTab('browser');
                      }}
                      className="inline-flex items-center gap-1 rounded-full border border-sky-500/40 bg-sky-500/15 px-2 py-0.5 text-[10px] font-medium text-sky-200 animate-pulse hover:bg-sky-500/25 cursor-pointer"
                    >
                      <span>Using browser · {browserSubagentStatus.label}</span>
                    </button>
                  )}
                </div>
              )}
              {message.content ? (() => {
                const detailMarker = ' Provider detail: ';
                const detailIdx = message.content.indexOf(detailMarker);
                if (detailIdx === -1) {
                  return <CodingMarkdown content={message.content} onOpenFileAtLine={handleOpenFileAtLine} />;
                }
                const summaryPart = message.content.slice(0, detailIdx).trim();
                const rawDetail = message.content.slice(detailIdx + detailMarker.length).trim();
                const friendlyHint = /expired_api_key|invalid_api_key|\b401\b/i.test(rawDetail)
                  ? 'Provider API key is expired or invalid (401). Update your key in Configuration → AI Providers.'
                  : /\b429\b|rate limit|tokens per day|requests per day/i.test(rawDetail)
                    ? 'Provider rate limit or daily quota reached (429). Wait for reset or switch model/provider in Configuration → AI Providers.'
                    : '';
                return (
                  <div className="space-y-2">
                    <CodingMarkdown content={friendlyHint ? `${summaryPart}\n\n**${friendlyHint}**` : summaryPart} onOpenFileAtLine={handleOpenFileAtLine} />
                    <details className="rounded-lg border border-slate-700/70 bg-slate-950/60 px-2.5 py-1.5 text-[11px] text-slate-300">
                      <summary className="cursor-pointer select-none font-medium text-slate-400 hover:text-slate-200">
                        Provider error details
                      </summary>
                      <p className="mt-1.5 whitespace-pre-wrap break-words font-mono text-[10px] leading-relaxed text-slate-400">
                        {rawDetail}
                      </p>
                    </details>
                  </div>
                );
              })() : null}
              {message.streaming && message.content.trim().length > 0 && (
                <span
                  data-testid="streaming-cursor"
                  aria-hidden="true"
                  className="inline-block ml-1 h-3.5 w-1.5 animate-pulse rounded-sm bg-sky-400 align-middle"
                />
              )}
              {message.changedFiles && message.changedFiles.length > 0 && (
                <div
                  data-testid="changed-files-summary"
                  className="rounded-lg border border-slate-800/90 bg-slate-950/70 px-3 py-2 text-[11px]"
                >
                  <p className="mb-1.5 font-semibold uppercase tracking-wider text-slate-400">
                    {proposal && awaitingProposalApproval && (!message.requestId || !proposal.requestId || message.requestId === proposal.requestId)
                      ? `Proposed (${message.changedFiles.length})`
                      : `Files Changed (${message.changedFiles.length})`}
                  </p>
                  <ul className="space-y-1">
                    {message.changedFiles.map((file) => {
                      const diffKey = `${message.requestId || messageIndex}:${file.path}`;
                      const isExpanded = expandedHistoryDiffKey === diffKey;
                      const hasDiffPreview = Boolean(file.diffPreview && file.diffPreview.trim().length > 0);
                      return (
                        <li key={file.path} className="space-y-1">
                          <div className="flex items-center justify-between gap-2 rounded px-1.5 py-1 font-mono text-slate-200 transition-colors hover:bg-slate-900/90">
                            <button
                              type="button"
                              onClick={() => {
                                if (projectRoot) {
                                  void handleOpenFileAtLine(file.path);
                                } else if (hasDiffPreview) {
                                  setExpandedHistoryDiffKey((prev) => (prev === diffKey ? null : diffKey));
                                }
                              }}
                              title={projectRoot ? `Open ${file.path} in File Viewer` : (hasDiffPreview ? 'Toggle saved diff preview' : file.path)}
                              className="min-w-0 flex-1 truncate text-left hover:text-sky-300 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-sky-400"
                            >
                              {file.path}
                            </button>
                            <div className="flex shrink-0 items-center gap-2">
                              {hasDiffPreview && (
                                <button
                                  type="button"
                                  data-testid="toggle-history-diff-preview"
                                  aria-expanded={isExpanded}
                                  onClick={() => {
                                    setExpandedHistoryDiffKey((prev) => (prev === diffKey ? null : diffKey));
                                  }}
                                  className="rounded border border-slate-700/80 bg-slate-900/90 px-1.5 py-0.5 font-sans text-[10px] font-medium text-slate-300 transition-colors hover:border-sky-500/60 hover:text-sky-200 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-sky-400"
                                >
                                  {isExpanded ? 'Hide diff' : 'Diff'}
                                </button>
                              )}
                              <span className="tabular-nums">
                                <span className="text-emerald-400">+{file.additions}</span>
                                {' / '}
                                <span className="text-rose-400">-{file.deletions}</span>
                              </span>
                            </div>
                          </div>
                          {hasDiffPreview && isExpanded && (
                            <pre
                              data-testid="history-diff-preview"
                              className="max-h-60 overflow-auto rounded-md border border-slate-800/90 bg-[#08080a] px-2.5 py-2 font-mono text-[10px] leading-relaxed text-slate-300 whitespace-pre"
                            >
                              {file.diffPreview}
                            </pre>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}
              {message.content && (
                <div className="space-y-1.5 pt-1">
                  <div className="flex items-center gap-1.5 text-slate-500">
                    <button
                      type="button"
                      onClick={() => { void copyMessages([message], copyKey); }}
                      title={copiedItem === copyKey ? 'Copied' : 'Copy response'}
                      aria-label="Copy assistant message"
                      className="rounded p-1 transition-colors hover:bg-slate-800/80 hover:text-slate-200 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-sky-400"
                    >
                      {copiedItem === copyKey ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const next = message.feedback === 'up' ? null : 'up';
                        onRateMessage?.(messageIndex, 'up');
                        setFeedbackAckIndex(next ? messageIndex : null);
                      }}
                      title="Good response"
                      aria-label="Thumbs up"
                      aria-pressed={message.feedback === 'up'}
                      className={`rounded-full p-1 transition-colors hover:bg-slate-800/80 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-sky-400 ${
                        message.feedback === 'up'
                          ? 'border border-sky-400/70 bg-sky-500/15 text-slate-100'
                          : 'border border-transparent text-slate-500 hover:text-slate-200'
                      }`}
                    >
                      <ThumbsUp className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const next = message.feedback === 'down' ? null : 'down';
                        onRateMessage?.(messageIndex, 'down');
                        setFeedbackAckIndex(next ? messageIndex : null);
                      }}
                      title="Bad response"
                      aria-label="Thumbs down"
                      aria-pressed={message.feedback === 'down'}
                      className={`rounded-full p-1 transition-colors hover:bg-slate-800/80 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-sky-400 ${
                        message.feedback === 'down'
                          ? 'border border-rose-400/70 bg-rose-500/15 text-slate-100'
                          : 'border border-transparent text-slate-500 hover:text-slate-200'
                      }`}
                    >
                      <ThumbsDown className="h-3.5 w-3.5" />
                    </button>
                    <span
                      className="ml-0.5 text-[11px] text-slate-500 select-none"
                      title={
                        (message.createdAt || activeConversationUpdatedAt)
                          ? new Date(message.createdAt || activeConversationUpdatedAt || '').toLocaleString()
                          : undefined
                      }
                    >
                      {formatMessageTime(message.createdAt)}
                    </span>
                  </div>
                  {feedbackAckIndex === messageIndex && message.feedback && (
                    <div
                      role="status"
                      className="rounded border border-slate-800/80 bg-[#101012] px-2.5 py-1.5 text-[11px] text-slate-300"
                    >
                      Thanks for your feedback!
                    </div>
                  )}
                </div>
              )}
              {clarificationAction && clarificationAction.requestId === message.requestId && (
                <ClarificationActionCard
                  prompt={clarificationAction.prompt}
                  targets={clarificationAction.targets}
                  busy={busy || streaming}
                  onChoose={onChooseWorkspaceResolution}
                />
              )}
              {clarificationCards && (clarificationCards.questions.length > 0 || Boolean((clarificationCards as { approvalCard?: unknown }).approvalCard)) && (!clarificationCards.requestId || clarificationCards.requestId === message.requestId) && (() => {
                const structuredCard = (clarificationCards as {
                  approvalCard?: {
                    approvalId?: string;
                    tool?: string;
                    action?: string;
                    risk?: string;
                    question?: string;
                    options?: Array<{ id: string; label: string }>;
                  };
                }).approvalCard;
                return (
                <section
                  data-testid="clarification-cards"
                  className="mt-2.5 rounded-xl border border-amber-500/40 bg-amber-500/5 p-2.5 text-[11px] space-y-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <span className="font-semibold text-amber-200">
                        {structuredCard ? 'Approval Required' : 'Clarification Required'}
                      </span>
                      {structuredCard?.risk && (
                        <span className={`rounded px-1.5 py-0.5 text-[10px] font-mono uppercase ${
                          structuredCard.risk === 'high'
                            ? 'bg-rose-500/20 text-rose-300 border border-rose-500/40'
                            : 'bg-amber-500/20 text-amber-200 border border-amber-500/40'
                        }`}>
                          {structuredCard.risk}
                        </span>
                      )}
                    </div>
                    {onDismissClarificationCards && (
                      <button
                        type="button"
                        onClick={onDismissClarificationCards}
                        className="text-[10px] text-slate-400 hover:text-white cursor-pointer"
                      >
                        Dismiss
                      </button>
                    )}
                  </div>
                  {structuredCard && Array.isArray(structuredCard.options) && structuredCard.options.length > 0 ? (
                    <div className="space-y-1.5">
                      <p className="text-[11px] font-medium text-slate-100">{structuredCard.question}</p>
                      <div className="flex flex-wrap gap-1.5">
                        {structuredCard.options.map((opt, oIdx) => (
                          <button
                            key={`ac-${structuredCard.approvalId || 'card'}-${opt.id || oIdx}`}
                            type="button"
                            disabled={busy || streaming}
                            onClick={() => onSubmitClarificationCards?.(`${structuredCard.question} -> ${opt.label}`)}
                            className="rounded-md border border-sky-500/40 bg-sky-500/10 px-2 py-1 text-[10px] font-medium text-sky-100 hover:bg-sky-500/20 disabled:opacity-40 cursor-pointer"
                          >
                            {oIdx + 1}. {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  ) : (
                  clarificationCards.questions.map((q, qIdx) => (
                    <div key={`cq-${qIdx}`} className="space-y-1.5">
                      <p className="text-[11px] font-medium text-slate-100">{q.question}</p>
                      <div className="flex flex-wrap gap-1.5">
                        {q.options.map((opt, oIdx) => (
                          <button
                            key={`cq-${qIdx}-opt-${oIdx}`}
                            type="button"
                            disabled={busy || streaming}
                            onClick={() => onSubmitClarificationCards?.(`${q.question} -> ${opt}`)}
                            className="rounded-md border border-sky-500/40 bg-sky-500/10 px-2 py-1 text-[10px] font-medium text-sky-100 hover:bg-sky-500/20 disabled:opacity-40 cursor-pointer"
                          >
                            {oIdx + 1}. {opt}
                          </button>
                        ))}
                      </div>
                    </div>
                  ))
                  )}
                  <p className="text-[10px] text-slate-400">Select an option above or type a custom response in the composer below.</p>
                </section>
                );
              })()}
            </article>
          );
        })}
        {visibleMessages.length > 0 && visibleMessages[visibleMessages.length - 1].role !== 'assistant' && (activity.length > 0 || busy || streaming) && (
          <article className="w-full py-1 space-y-2">
            <div className="flex items-center gap-2">
              <span aria-hidden="true" className="grid h-5 w-5 place-items-center rounded-full border border-sky-400/30 bg-sky-400/10 text-[10px] font-bold text-sky-200">AI</span>
              <p className="text-xs font-semibold text-slate-300">Coding Agent</p>
            </div>
            {workflowChecklist.length > 0 && (
              <details
                data-testid="workflow-checklist-card"
                open={workflowChecklist.some((s) => s.status === 'running' || s.status === 'pending')}
                className="rounded-lg border border-slate-800/90 bg-[#101012] px-2.5 py-1.5 text-[11px] text-slate-300"
              >
                <summary className="flex cursor-pointer select-none items-center justify-between gap-2 font-medium text-slate-200 outline-none focus:outline-none focus-visible:outline-none">
                  <span>
                    Workflow Checklist ({workflowChecklist.filter((s) => s.status === 'done').length}/{workflowChecklist.length})
                  </span>
                  <span className="font-mono text-[10px] text-slate-400">
                    {workflowChecklist.some((s) => s.status === 'running') ? 'Running' : 'Completed'}
                  </span>
                </summary>
                <ul className="mt-1.5 space-y-1 border-t border-slate-800/70 pt-1.5">
                  {workflowChecklist.map((step) => (
                    <li key={step.id} className="flex items-center justify-between gap-2 text-[11px]">
                      <span className="flex min-w-0 items-center gap-1.5 truncate">
                        <span
                          className={`inline-block h-1.5 w-1.5 shrink-0 rounded-full ${
                            step.status === 'done'
                              ? 'bg-emerald-400'
                              : step.status === 'running'
                                ? 'bg-sky-400 animate-pulse'
                                : step.status === 'failed'
                                  ? 'bg-rose-400'
                                  : 'bg-slate-500'
                          }`}
                        />
                        <span className="truncate">{step.title}</span>
                        {step.workerLabel && (
                          <span className="shrink-0 rounded bg-slate-800 px-1.5 py-0.5.2 text-[10px] text-slate-400">
                            {step.workerLabel}
                          </span>
                        )}
                      </span>
                      <span className="shrink-0 font-mono text-[10px] text-slate-500">
                        {typeof step.elapsedMs === 'number' && step.elapsedMs > 0 ? `${step.elapsedMs}ms` : step.status}
                      </span>
                    </li>
                  ))}
                </ul>
              </details>
            )}
            <CodingActivityTimeline
              activity={activity}
              busy={busy}
              streaming={streaming}
              isWaitingForApproval={Boolean(pendingPermissionPrompt || pendingBrowserApproval || awaitingProposalApproval)}
              waitStatus={waitStatus}
              turnStartedAt={turnStartedAt}
              turnDurationMs={turnDurationMs}
              approvalWaitMs={approvalWaitMs}
              approvalWaitStartedAt={approvalWaitStartedAt}
              projectName={extractProjectName(projectRoot || '') || 'workspace'}
              agentTerminalEntries={agentTerminalEntries}
              onOpenFileAtLine={handleOpenFileAtLine}
              onOpenInTerminal={() => {
                setForceAgentTabSignal((n) => n + 1);
                workspaceLayout.setIsCollapsed(false);
                workspaceLayout.setActiveTab('terminal');
              }}
            />
          </article>
        )}
        {showAllMessages && messages.length > 10 && (
          <button type="button" onClick={() => setShowAllMessages(false)} className="mx-auto block rounded-md border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:text-sky-200">
            Collapse older messages
          </button>
        )}
      {teamworkState && (
        <Suspense fallback={DOCK_PANEL_FALLBACK}>
          <TeamworkProgressPanel
            teamworkState={teamworkState}
            onApprove={(runId, integrityMode) => onApproveTeamwork?.(runId, integrityMode)}
            onCancel={(runId) => onCancelTeamwork?.(runId)}
            onDismiss={() => onDismissTeamwork?.()}
          />
        </Suspense>
      )}
      {swarmBoardState && (
        <Suspense fallback={DOCK_PANEL_FALLBACK}>
          <SwarmBoardPanel
            swarmBoardState={swarmBoardState}
            onDismiss={() => onDismissSwarmBoard?.()}
          />
        </Suspense>
      )}
      {proposal && <article className="rounded-xl border border-slate-800/90 bg-slate-950/70 p-3">
        {proposal.handoffPlan && <section role="status" className="mb-2.5 rounded-md border border-amber-500/30 bg-amber-500/5 p-2 text-[11px] text-amber-100">
          <p className="font-semibold">Request plan remains handed off; this proposal's approval and verification do not complete its work items.</p>
          <ol className="mt-1 list-inside list-decimal">
            {proposal.handoffPlan.workItems.map((item) => <li key={item.id}>{item.id} · {item.status} · {item.objective}</li>)}
          </ol>
        </section>}
        {proposal.state === 'awaiting_approval' ? (
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <span className="font-semibold uppercase tracking-wider text-slate-300">
                Proposed ({proposal.files.length}) · Awaiting Approval
              </span>
              {proposal.attemptLabel && <span className="text-amber-200">{proposal.attemptLabel}</span>}
            </div>
            {(proposal.workflowApproval?.deleteConfirmationRequired || proposal.deleteConfirmationRequired) && (
              <label className="flex cursor-pointer items-start gap-2 rounded-md border border-rose-500/30 bg-rose-500/5 p-2 text-[11px] text-rose-100">
                <input
                  type="checkbox"
                  checked={deleteConfirmed}
                  onChange={(event) => onDeleteConfirmationChange(event.target.checked)}
                  disabled={busy}
                  className="mt-0.5 accent-rose-400"
                />
                <span>Confirm the listed deletion targets in this proposal before applying.</span>
              </label>
            )}
            <div className="space-y-1">
              {proposal.files.map((file) => {
                const fileKey = `proposal:${file.operation}:${file.sourcePath || ''}:${file.path}`;
                const isExpanded = expandedHistoryDiffKey === fileKey;
                const opBadgeClass = file.operation === 'create'
                  ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                  : file.operation.startsWith('delete')
                    ? 'border-rose-500/40 bg-rose-500/10 text-rose-300'
                    : 'border-sky-500/40 bg-sky-500/10 text-sky-300';
                let additions = 0;
                let deletions = 0;
                for (const line of file.lines) {
                  if (line.startsWith('+') && !line.startsWith('+++')) additions += 1;
                  else if (line.startsWith('-') && !line.startsWith('---')) deletions += 1;
                }
                return (
                  <div key={fileKey} className="space-y-1">
                    <div className="flex items-center justify-between gap-2 rounded-md border border-slate-800 bg-[#08080a] px-2.5 py-1.5 text-[11px] transition-colors hover:border-slate-700">
                      <button
                        type="button"
                        aria-expanded={isExpanded}
                        onClick={() => {
                          setExpandedHistoryDiffKey((prev) => (prev === fileKey ? null : fileKey));
                        }}
                        title="Click to toggle inline diff preview"
                        className="flex min-w-0 flex-1 items-center gap-2 text-left"
                      >
                        <span className={`shrink-0 rounded border px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide ${opBadgeClass}`}>
                          {file.operation.replace('_', ' ')}
                        </span>
                        <span className="truncate font-mono text-slate-200 hover:text-sky-200" title={file.path}>{file.path}</span>
                      </button>
                      <div className="flex shrink-0 items-center gap-2">
                        <span className="font-mono text-[10px] tabular-nums">
                          <span className="text-emerald-400">+{additions}</span>
                          {' / '}
                          <span className="text-rose-400">-{deletions}</span>
                        </span>
                        {file.operation !== 'delete_directory' && (
                          <button
                            type="button"
                            onClick={() => { void handleOpenFileAtLine(file.path); }}
                            className="shrink-0 whitespace-nowrap rounded border border-slate-700 px-2 py-0.5 text-[10px] text-sky-300 transition-colors hover:border-sky-400/60 hover:bg-sky-500/10"
                          >
                            Open in Viewer
                          </button>
                        )}
                      </div>
                    </div>
                    {isExpanded && (
                      <div className="overflow-hidden rounded-md border border-slate-800 bg-[#08080a]">
                        {file.operation === 'delete_directory' ? (
                          <p className="px-2.5 py-2 text-[11px] text-rose-200">
                            The directory and its contents will be removed after confirmation.
                          </p>
                        ) : (
                          <pre className="max-h-72 overflow-auto p-2 font-mono text-[10px] leading-relaxed">
                            {file.lines.map((line, lineIdx) => (
                              <span
                                key={`${file.path}-l-${lineIdx}`}
                                className={`flex gap-2 px-1 ${
                                  line.startsWith('+') && !line.startsWith('+++')
                                    ? 'bg-emerald-500/10 text-emerald-200'
                                    : line.startsWith('-') && !line.startsWith('---')
                                      ? 'bg-rose-500/10 text-rose-200'
                                      : 'text-slate-400'
                                }`}
                              >
                                <span className="w-7 shrink-0 select-none text-right text-[9px] text-slate-600">{lineIdx + 1}</span>
                                <span className="min-w-0 flex-1 whitespace-pre">{line || ' '}</span>
                              </span>
                            ))}
                          </pre>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
            {proposal.attemptNumber === 1 && (
              <label className="flex cursor-pointer items-start gap-2 rounded-md border border-sky-500/25 bg-sky-500/5 px-2.5 py-1.5 text-[10px] text-sky-100">
                <input
                  type="checkbox"
                  checked={autoRepairChoice}
                  onChange={(event) => onAutoRepairChange(event.target.checked)}
                  disabled={busy}
                  className="mt-0.5 accent-sky-400"
                />
                <span><strong>Auto repair:</strong> after approval, auto-prepare up to 3 repairs for the same approved files.</span>
              </label>
            )}
            {proposal.searchedFiles.length > 0 && (
              <div className="flex flex-wrap items-center gap-1 text-[10px] text-slate-500">
                <span className="mr-0.5">Reviewed:</span>
                {proposal.searchedFiles.slice(0, 5).map((reviewedPath) => (
                  <button
                    key={reviewedPath}
                    type="button"
                    onClick={() => { void handleOpenFileAtLine(reviewedPath); }}
                    title={`Open ${reviewedPath}`}
                    className="max-w-[200px] truncate rounded border border-slate-800/90 bg-slate-900/70 px-1.5 py-0.5 font-mono text-[10px] text-slate-400 transition-colors hover:border-sky-500/50 hover:text-sky-200"
                  >
                    {reviewedPath}
                  </button>
                ))}
                {proposal.searchedFiles.length > 5 && (
                  <span className="text-slate-500" title={proposal.searchedFiles.slice(5).join(', ')}>
                    +{proposal.searchedFiles.length - 5} more
                  </span>
                )}
              </div>
            )}
          </div>
        ) : (
          <section className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-3">
            <p className="mb-2 text-xs leading-relaxed text-slate-100">
              {proposal.state === 'completed' || proposal.state === 'applied'
                ? 'Applied to workspace.'
                : proposal.state === 'undone' || proposal.state === 'reverted'
                  ? 'Reverted workspace changes.'
                  : 'Proposal details'}
            </p>
            <Suspense fallback={DOCK_PANEL_FALLBACK}>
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
                onOpenInViewer={(fp) => { void handleOpenFileAtLine(fp); }}
                trace={proposal.debugTrace}
              />
            </Suspense>
          </section>
        )}
        {proposal.autoRepairEnabled && <p role="status" className="mt-2 rounded-md border border-sky-500/30 bg-sky-500/5 p-2 text-[11px] text-sky-100">Auto mode enabled for this approved scope · up to 3 repair attempts · no automatic deletions.</p>}
        {proposal.autoRepairBlockedReason && <p role="status" className="mt-2 rounded-md border border-amber-500/30 bg-amber-500/5 p-2 text-[11px] text-amber-100">{proposal.autoRepairBlockedReason}</p>}
        {proposal.reviewFlags && proposal.reviewFlags.length > 0 && <div className="mt-2 rounded-md border border-rose-500/40 bg-rose-500/10 p-2 text-[11px] text-rose-100">
          <p className="font-semibold">Extra review required for sensitive project configuration</p>
          <p className="mt-1">{proposal.reviewFlags.map((flag) => flag.replace(/-/g, ' ')).join(' · ')}</p>
        </div>}
        {proposal.runtime?.metrics && proposal.state !== 'awaiting_approval' && <div className="mt-2 grid grid-cols-2 gap-2 rounded-md border border-slate-700 bg-slate-950 p-2 text-[10px] text-slate-400 sm:grid-cols-4">
          <span>Files read: {proposal.runtime.metrics.filesRead || 0}</span><span>Files changed: {proposal.runtime.metrics.filesChanged || 0}</span><span>Checks: {proposal.runtime.metrics.verificationRuns || 0}</span><span>Confidence: {proposal.runtime.metrics.confidence || 'LOW'}</span>
        </div>}
        {proposal.evidence?.some((item) => ['POLICY_GATE', 'VERIFICATION', 'DIAGNOSIS'].includes(item.kind)) && <div className="mt-2 rounded-md border border-slate-700 bg-slate-950 p-2 text-[10px] text-slate-400">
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
        {proposal.verification && <div className={`mt-2 rounded-md border p-2 text-[11px] ${proposal.verification.status === 'PASS' ? 'border-emerald-500/30 text-emerald-200' : 'border-rose-500/30 text-rose-200'}`}><p>Verification: {proposal.verification.status || 'UNKNOWN'}</p>{proposal.verification.reason && <p className="mt-1 text-slate-400">{proposal.verification.reason}</p>}{proposal.fileState && <p className="mt-1">{proposal.fileState}</p>}{proposal.verification.attempts?.filter((attempt) => !attempt.ok).map((attempt, attemptIndex) => <p key={`${attempt.check || 'check'}-${attemptIndex}`} className="mt-1 text-rose-200">{attempt.check || 'check'}: {attempt.classification || 'failed'}{attempt.extracted?.file ? ` · ${attempt.extracted.file}${attempt.extracted.line ? `:${attempt.extracted.line}` : ''}` : ''}{attempt.extracted?.message ? ` · ${attempt.extracted.message}` : ''}</p>)}</div>}
        {proposal.error && <p className="mt-2 text-[11px] text-rose-300">{proposal.error}</p>}
        {proposal.state === 'failed' && proposal.verification?.status === 'CODE_FAILURE' && proposal.repairAvailable && <div className="mt-2 flex items-center justify-between gap-3 rounded-md border border-amber-500/30 bg-amber-500/5 p-2">
          <p className="text-[11px] text-amber-100">The failed change was rolled back. The agent can inspect the verification diagnostics and prepare a repair for separate approval ({proposal.attemptLabel || 'next attempt'}).</p>
          <div className="flex shrink-0 gap-2">
            <button onClick={onRequestRepair} disabled={busy || streaming} className="rounded-md bg-amber-400 px-2.5 py-1.5 text-[11px] font-medium text-slate-950 disabled:opacity-40">Propose repair</button>
            <button onClick={onCancelRepair} disabled={busy || streaming} className="rounded-md border border-slate-600 px-2 py-1.5 text-[11px] text-slate-300 disabled:opacity-40">Cancel chain</button>
          </div>
        </div>}
      </article>}
        </div>
      </div>
      </div>

      {providerRecovery?.state === 'WAITING_FOR_PROVIDER' && <div className="mx-auto mt-3 w-full max-w-3xl px-4">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-400/40 bg-amber-500/5 p-3">
        <p className="text-xs text-amber-100">This task is incomplete; its objective and confirmed evidence are saved. Resolve the provider prerequisite shown above before resuming.</p>
        {onResumeProviderTask && <button
          type="button"
          onClick={onResumeProviderTask}
          disabled={busy || streaming || proposalNeedsDecision}
          className="rounded-lg border border-amber-400/60 bg-amber-500/10 px-3 py-2 text-xs font-semibold text-amber-100 hover:bg-amber-500/20 disabled:opacity-40"
        >
          Resume after provider is available
        </button>}
        </div>
      </div>}
      {(() => {
        const lastChangedMsg = [...messages].reverse().find((m) => m.role === 'assistant' && m.changedFiles && m.changedFiles.length > 0);
        const proposalFiles = proposal && proposal.state !== 'cancelled' && proposal.files?.length > 0 ? proposal.files : [];
        const reviewFiles = proposalFiles.length > 0
          ? proposalFiles.map((file) => {
              let additions = 0;
              let deletions = 0;
              for (const line of file.lines) {
                if (line.startsWith('+') && !line.startsWith('+++')) additions += 1;
                else if (line.startsWith('-') && !line.startsWith('---')) deletions += 1;
              }
              return { path: file.path, additions, deletions };
            })
          : (lastChangedMsg?.changedFiles || []);
        const showStickyReview = reviewFiles.length > 0 && (
          awaitingProposalApproval
          || proposal?.state === 'completed'
        );
        if (!showStickyReview) return null;
        const totalAdded = reviewFiles.reduce((sum, f) => sum + f.additions, 0);
        const totalDeleted = reviewFiles.reduce((sum, f) => sum + f.deletions, 0);
        const firstPath = reviewFiles[0]?.path;
        return (
          <div
            data-testid="sticky-review-bar"
            className="mx-auto mb-1 flex w-full max-w-3xl flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-700/80 bg-slate-900/90 px-3 py-1.5 text-xs shadow-lg"
          >
            <button
              type="button"
              onClick={() => {
                if (!firstPath) return;
                workspaceLayout.setIsCollapsed(false);
                workspaceLayout.setActiveTab('review');
              }}
              title={firstPath ? 'Open Review & Diff dock' : undefined}
              className="flex flex-wrap items-center gap-2 font-mono text-[11px] hover:text-sky-200 disabled:cursor-default"
              disabled={!firstPath}
            >
              <span className="font-sans font-medium text-slate-200">
                {reviewFiles.length} {reviewFiles.length === 1 ? 'file' : 'files'} {awaitingProposalApproval ? 'proposed' : 'changed'}
              </span>
              <span className="text-emerald-400">+{totalAdded}</span>
              <span className="text-rose-400">-{totalDeleted}</span>
            </button>
            <div className="flex shrink-0 items-center gap-1.5">
              {firstPath && (
                <button
                  type="button"
                  onClick={() => {
                    workspaceLayout.setIsCollapsed(false);
                    workspaceLayout.setActiveTab('review');
                  }}
                  className="whitespace-nowrap rounded border border-slate-700 bg-slate-800 px-2.5 py-1 text-[11px] font-medium text-slate-200 hover:border-sky-400/60 hover:text-sky-200"
                >
                  Review
                </button>
              )}
              {awaitingProposalApproval && (
                <>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={onApproveProposal}
                    title="Apply changes (Alt+Enter)"
                    className="whitespace-nowrap rounded border border-emerald-500/50 bg-emerald-500/20 px-2.5 py-1 text-[11px] font-semibold text-emerald-200 hover:bg-emerald-500/30 disabled:opacity-40"
                  >
                    Apply Changes
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={onRejectProposal}
                    className="whitespace-nowrap rounded border border-rose-500/40 bg-rose-500/15 px-2.5 py-1 text-[11px] font-medium text-rose-200 hover:bg-rose-500/25 disabled:opacity-40"
                  >
                    Reject
                  </button>
                </>
              )}
              {!awaitingProposalApproval && proposal?.state === 'completed' && onUndoProposal && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={onUndoProposal}
                  className="whitespace-nowrap rounded border border-amber-500/40 bg-amber-500/15 px-2.5 py-1 text-[11px] font-medium text-amber-200 hover:bg-amber-500/25 disabled:opacity-40"
                >
                  Undo / Revert
                </button>
              )}
            </div>
          </div>
        );
      })()}
      {renderPermissionApprovalCard()}
      {renderBlockedExternalPathCard()}
      {renderBrowserApprovalCard()}
      {reviewComments.length > 0 && (
        <div className="relative mx-auto mb-1 flex w-full max-w-3xl items-center gap-2 px-1">
          <button
            type="button"
            data-testid="review-comments-chip"
            onClick={() => setReviewCommentsOpen((prev) => !prev)}
            className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/40 bg-amber-500/15 px-2.5 py-0.5 text-[11px] font-medium text-amber-200 hover:bg-amber-500/25"
          >
            <span>💬 {reviewComments.length} {reviewComments.length === 1 ? 'Comment' : 'Comments'}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setReviewComments([]);
              setReviewCommentsOpen(false);
            }}
            aria-label="Clear review comments"
            className="text-[10px] text-slate-400 hover:text-slate-200"
          >
            Clear
          </button>
          {reviewCommentsOpen && (
            <div className="absolute bottom-full left-0 z-30 mb-1.5 w-full max-w-md rounded-xl border border-slate-700 bg-slate-900/95 p-2 shadow-2xl backdrop-blur">
              <p className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                Anchored Review Comments (attached on next Send / Proceed)
              </p>
              <div className="max-h-40 space-y-1 overflow-y-auto">
                {reviewComments.map((c) => (
                  <div key={c.id} className="flex items-start justify-between gap-2 rounded bg-slate-950 px-2 py-1 text-[11px]">
                    <div className="min-w-0 flex-1">
                      <span className="font-mono text-[10px] text-sky-300">
                        {c.targetLabel}{c.lineNumber ? `:${c.lineNumber}` : ''}
                      </span>
                      <p className="text-slate-200">{c.comment}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setReviewComments((prev) => prev.filter((item) => item.id !== c.id))}
                      className="text-xs text-slate-500 hover:text-rose-300"
                    >
                      ×
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
      <div className="px-4 pb-3 pt-2 shrink-0">
      {attachmentError && (
        <div
          data-testid="composer-attachment-error"
          className="mx-auto mb-1 flex w-full max-w-3xl items-center justify-between gap-2 rounded-lg border border-rose-500/40 bg-rose-950/30 px-3 py-1 text-[11px] text-rose-200"
        >
          <span>{attachmentError}</span>
          <button type="button" onClick={() => setAttachmentError(null)} className="text-rose-300 hover:text-white">✕</button>
        </div>
      )}
      {(composerAttachments.length > 0 || docAttachments.length > 0) && (
        <div
          data-testid="composer-image-strip"
          className="mx-auto mb-1 flex w-full max-w-3xl flex-wrap items-center gap-2 rounded-lg border border-slate-800 bg-slate-900/70 px-2.5 py-1.5"
        >
          {composerAttachments.map((att) => {
            const dataUri = `data:${att.mimeType};base64,${att.dataBase64}`;
            return (
              <div
                key={att.id}
                className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-slate-950/80 p-1 pr-1.5"
              >
                <img src={dataUri} alt={att.name} className="h-9 w-9 rounded object-cover" />
                <span className="max-w-[110px] truncate text-[10px] font-mono text-slate-300" title={att.name}>
                  {att.name}
                </span>
                <button
                  type="button"
                  aria-label={`Remove ${att.name}`}
                  onClick={() => setComposerAttachments((prev) => prev.filter((item) => item.id !== att.id))}
                  className="rounded px-1 text-[11px] text-slate-400 hover:bg-rose-500/20 hover:text-rose-200"
                >
                  ✕
                </button>
              </div>
            );
          })}
          {docAttachments.map((doc) => (
            <div
              key={doc.id}
              data-testid="composer-doc-chip"
              className="inline-flex items-center gap-1.5 rounded-md border border-sky-500/40 bg-sky-950/30 px-2 py-1 text-[10px] font-mono text-sky-200"
            >
              <span>PDF/Doc:</span>
              <span className="max-w-[130px] truncate" title={doc.name}>{doc.name}</span>
              <button
                type="button"
                aria-label={`Remove ${doc.name}`}
                onClick={() => setDocAttachments((prev) => prev.filter((item) => item.id !== doc.id))}
                className="rounded px-1 text-[11px] text-slate-400 hover:bg-rose-500/20 hover:text-rose-200"
              >
                ✕
              </button>
            </div>
          ))}
        </div>
      )}
      {previewImageSrc && (
        <div
          role="dialog"
          aria-modal="true"
          onClick={() => setPreviewImageSrc(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-6"
        >
          <img
            src={previewImageSrc}
            alt="Attached screenshot preview"
            className="max-h-[85vh] max-w-[90vw] rounded-lg border border-slate-700 shadow-2xl"
          />
        </div>
      )}
      {mergeModalOpen && worktreeBranch && onMergeWorktree && (
        <div
          data-testid="worktree-merge-modal"
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
        >
          <div className="w-full max-w-md rounded-xl border border-slate-700 bg-[#101012] p-4 text-slate-100 shadow-2xl space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">Merge Worktree to Main</h3>
              <button
                type="button"
                disabled={mergeBusy}
                onClick={() => setMergeModalOpen(false)}
                className="text-xs text-slate-400 hover:text-white"
              >
                ✕
              </button>
            </div>
            <p className="text-xs text-slate-300">
              Merge branch <code className="font-mono text-violet-300">{worktreeBranch}</code> into the main repository working tree.
            </p>
            <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={mergeRemoveAfter}
                onChange={(e) => setMergeRemoveAfter(e.target.checked)}
                disabled={mergeBusy}
                className="rounded border-slate-600 bg-slate-900"
              />
              <span>Remove worktree after merge</span>
            </label>
            {mergeError && (
              <div className="rounded border border-rose-500/40 bg-rose-950/30 px-2.5 py-1.5 text-[11px] text-rose-200">
                {mergeError}
              </div>
            )}
            <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={mergeBusy}
                onClick={() => setMergeModalOpen(false)}
                className="rounded border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={mergeBusy}
                onClick={async () => {
                  setMergeBusy(true);
                  setMergeError(null);
                  const res = await onMergeWorktree({ squash: true, removeAfterMerge: mergeRemoveAfter });
                  setMergeBusy(false);
                  if (res.ok) setMergeModalOpen(false);
                  else setMergeError(res.error || 'Squash merge failed.');
                }}
                className="rounded border border-sky-500/40 bg-sky-500/20 px-3 py-1.5 text-xs font-medium text-sky-200 hover:bg-sky-500/30 disabled:opacity-40"
              >
                Squash &amp; Merge
              </button>
              <button
                type="button"
                disabled={mergeBusy}
                onClick={async () => {
                  setMergeBusy(true);
                  setMergeError(null);
                  const res = await onMergeWorktree({ squash: false, removeAfterMerge: mergeRemoveAfter });
                  setMergeBusy(false);
                  if (res.ok) setMergeModalOpen(false);
                  else setMergeError(res.error || 'Merge failed.');
                }}
                className="rounded bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-40"
              >
                {mergeBusy ? 'Merging…' : 'Merge'}
              </button>
            </div>
          </div>
        </div>
      )}
      {(browserSubagentStatus && (
        ['started', 'using_browser', 'thinking', 'blocked'].includes(browserSubagentStatus.phase)
        || (browserSubagentStatus.phase === 'completed' && Boolean(browserSubagentStatus.subSteps?.length))
      )) && (
        <div className="relative mx-auto mb-1.5 flex w-full max-w-3xl items-center justify-between gap-2">
          <button
            type="button"
            data-testid="using-browser-popover-trigger"
            onClick={() => setUsingBrowserPopoverOpen((open) => !open)}
            className="inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-full border border-sky-500/40 bg-slate-900/95 px-2.5 py-1 text-[11px] text-sky-200 hover:bg-slate-800 cursor-pointer"
          >
            <Globe className="h-3.5 w-3.5 shrink-0 text-sky-400 animate-pulse" aria-hidden="true" />
            <span className="truncate font-medium">
              Using browser · {browserSubagentStatus.label || browserSubagentStatus.url || 'Active'}
            </span>
            <ChevronDown className={`h-3 w-3 shrink-0 transition-transform ${usingBrowserPopoverOpen ? 'rotate-180' : ''}`} />
          </button>
          {usingBrowserPopoverOpen && (
            <div
              data-testid="using-browser-popover"
              className="absolute bottom-full left-0 z-40 mb-1.5 w-80 max-w-[calc(100vw-2rem)] rounded-xl border border-slate-700 bg-[#101012] p-2.5 text-[11px] shadow-2xl space-y-2"
            >
              <div className="flex items-center justify-between gap-2 border-b border-slate-800 pb-1.5">
                <span className="font-semibold text-slate-200">Browser Tester &amp; Background Tasks</span>
                <button
                  type="button"
                  onClick={() => setUsingBrowserPopoverOpen(false)}
                  className="text-slate-400 hover:text-white cursor-pointer"
                >
                  ×
                </button>
              </div>
              <div className="space-y-1 max-h-44 overflow-y-auto">
                {browserSubagentStatus.subSteps && browserSubagentStatus.subSteps.length > 0 && (
                  <div className="mb-1.5 space-y-0.5 rounded border border-slate-800/80 bg-slate-950/70 p-1.5">
                    <div className="text-[10px] font-semibold text-sky-300">
                      {browserSubagentStatus.subSteps.length} browser {browserSubagentStatus.subSteps.length === 1 ? 'step' : 'steps'}
                    </div>
                    {browserSubagentStatus.subSteps.slice(-10).map((stepTxt, stepIdx) => (
                      <div key={`live-substep-${stepIdx}`} className="truncate text-[10px] text-slate-300">
                        🌐 {stepTxt}
                      </div>
                    ))}
                  </div>
                )}
                {activity
                  .filter((a): a is Extract<CodingActivity, { event: string }> => 'event' in a && ['browser_test_url', 'verify_in_browser', 'start_local_preview_server'].includes(a.action.tool))
                  .slice(-4)
                  .map((a) => (
                    <div key={a.activityId} className="flex items-center justify-between gap-2 text-[10px] text-slate-300">
                      <span className="truncate">🌐 {a.action.target || a.action.command || a.action.tool}</span>
                      <span className="shrink-0 font-mono text-sky-300">{a.status}</span>
                    </div>
                  ))}
              </div>
              <div className="border-t border-slate-800 pt-1.5 space-y-1">
                <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">Background Tasks</div>
                <div className="flex items-center justify-between gap-2 rounded border border-slate-800 bg-slate-950/70 px-2 py-1 text-[10px]">
                  <span className="truncate text-slate-200">
                    {browserSubagentStatus.url || browserSubagentStatus.origin || 'Local Preview / Browser'}
                  </span>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        setUsingBrowserPopoverOpen(false);
                        workspaceLayout.setIsCollapsed(false);
                        workspaceLayout.setActiveTab('browser');
                      }}
                      className="rounded border border-sky-500/40 bg-sky-500/15 px-1.5 py-0.5 text-[10px] text-sky-200 hover:bg-sky-500/25 cursor-pointer"
                    >
                      Open
                    </button>
                    {onStopBrowserSubagent && (
                      <button
                        type="button"
                        onClick={() => {
                          setUsingBrowserPopoverOpen(false);
                          void onStopBrowserSubagent(browserSubagentStatus.runId);
                        }}
                        className="rounded border border-rose-500/40 bg-rose-500/15 px-1.5 py-0.5 text-[10px] text-rose-200 hover:bg-rose-500/25 cursor-pointer"
                      >
                        Stop
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      )}
      <QueuedMessagesBar
        items={queuedMessages}
        onSendNow={handleQueueSendNow}
        onEdit={handleQueueEdit}
        onDelete={handleQueueDelete}
      />
      {projectRoot && (
        <div className="relative mx-auto mb-1 flex w-full max-w-3xl flex-wrap items-center justify-end gap-1.5">
          <button
            type="button"
            data-testid="tools-skills-popover-trigger"
            onClick={async () => {
              const next = !toolsSkillsPopoverOpen;
              setToolsSkillsPopoverOpen(next);
              setCheckpointsPopoverOpen(false);
              setSchedulesPopoverOpen(false);
              setProviderHealthPopoverOpen(false);
              if (next) {
                void refreshMcpServers();
                try {
                  const res = await codingFetch(`${runtimeConfig.services.http.baseUrl}/api/coding/capabilities-status?projectRoot=${encodeURIComponent(projectRoot)}`);
                  const json = await res.json();
                  if (json?.ok) {
                    setCapabilitiesStatus(json);
                    if (json.providerHealth) setProviderHealth(json.providerHealth);
                  }
                } catch {
                  // Keep last known status
                }
              }
            }}
            className="ui-button-sm border border-slate-700/80 bg-[#101012] text-slate-300 hover:bg-slate-800 cursor-pointer"
          >
            Tools / Skills
            {capabilitiesStatus?.diagnosticsStatus && (capabilitiesStatus.diagnosticsStatus.errorCount || 0) > 0 && (
              <span className="ui-badge h-4 min-h-4 px-1.5 bg-rose-500/20 text-rose-300">
                {capabilitiesStatus.diagnosticsStatus.errorCount}E
              </span>
            )}
          </button>
          <button
            type="button"
            data-testid="checkpoints-popover-trigger"
            onClick={async () => {
              const next = !checkpointsPopoverOpen;
              setCheckpointsPopoverOpen(next);
              setSchedulesPopoverOpen(false);
              setToolsSkillsPopoverOpen(false);
              if (next) {
                setCheckpointPreview(null);
                setFileCheckpointNotice(null);
                try {
                  const res = await codingFetch(`${runtimeConfig.services.http.baseUrl}/api/coding/checkpoints?projectRoot=${encodeURIComponent(projectRoot)}`);
                  const json = await res.json();
                  if (json?.ok && Array.isArray(json.checkpoints)) setCheckpointItems(json.checkpoints);
                } catch {
                  setCheckpointItems([]);
                }
              }
            }}
            className="ui-button-sm border border-slate-700/80 bg-[#101012] text-slate-300 hover:bg-slate-800 cursor-pointer"
          >
            Checkpoints
          </button>
          <button
            type="button"
            data-testid="schedules-popover-trigger"
            onClick={async () => {
              const next = !schedulesPopoverOpen;
              setSchedulesPopoverOpen(next);
              setCheckpointsPopoverOpen(false);
              setToolsSkillsPopoverOpen(false);
              if (next) {
                setScheduleNotice(null);
                try {
                  const [res, inboxRes] = await Promise.all([
                    codingFetch(`${runtimeConfig.services.http.baseUrl}/api/coding/schedules?projectRoot=${encodeURIComponent(projectRoot)}`),
                    codingFetch(`${runtimeConfig.services.http.baseUrl}/api/coding/schedules/inbox?projectRoot=${encodeURIComponent(projectRoot)}&markRead=true`),
                  ]);
                  const json = await res.json();
                  if (json?.ok && Array.isArray(json.schedules)) setScheduleItems(json.schedules);
                  const inboxJson = await inboxRes.json();
                  if (inboxJson?.ok) {
                    setScheduleInboxUnread(Number(inboxJson.unreadCount || 0));
                    if (Array.isArray(inboxJson.items)) setScheduleInboxItems(inboxJson.items);
                  }
                } catch {
                  setScheduleItems([]);
                }
              }
            }}
            className="ui-button-sm border border-slate-700/80 bg-[#101012] text-slate-300 hover:bg-slate-800 cursor-pointer"
          >
            Schedules
            {scheduleInboxUnread > 0 && (
              <span className="ui-badge h-4 min-h-4 px-1.5 bg-sky-500/20 text-sky-300">{scheduleInboxUnread}</span>
            )}
          </button>
          <button
            type="button"
            data-testid="git-popover-trigger"
            onClick={() => {
              const next = !gitPopoverOpen;
              setGitPopoverOpen(next);
              setCheckpointsPopoverOpen(false);
              setSchedulesPopoverOpen(false);
              setToolsSkillsPopoverOpen(false);
              setTestsPopoverOpen(false);
              setGitConfirmAction(null);
              setGitNotice(null);
              if (next) void refreshGitStatus();
            }}
            className="ui-button-sm border border-slate-700/80 bg-[#101012] text-slate-300 hover:bg-slate-800 cursor-pointer"
          >
            <span>
              {gitStatusData?.ok && gitStatusData.branch ? `Git · ${gitStatusData.branch}` : 'Git'}
            </span>
            {typeof gitStatusData?.dirtyCount === 'number' && gitStatusData.dirtyCount > 0 && (
              <span className="ui-badge h-4 min-h-4 px-1.5 bg-amber-500/20 text-amber-300">{gitStatusData.dirtyCount}</span>
            )}
          </button>
          {latestParsedTests && (
            <button
              type="button"
              data-testid="tests-popover-trigger"
              onClick={() => {
                setTestsPopoverOpen((prev) => !prev);
                setGitPopoverOpen(false);
                setCheckpointsPopoverOpen(false);
                setSchedulesPopoverOpen(false);
                setToolsSkillsPopoverOpen(false);
              }}
              className="ui-button-sm border border-slate-700/80 bg-[#101012] text-slate-300 hover:bg-slate-800 cursor-pointer"
            >
              Tests
              <span
                data-testid="tests-summary-badge"
                className={`ui-badge h-4 min-h-4 px-1.5 ${latestParsedTests.failed > 0 ? 'bg-rose-500/20 text-rose-300' : 'bg-emerald-500/20 text-emerald-300'}`}
              >
                {latestParsedTests.passed}P/{latestParsedTests.failed}F
              </span>
            </button>
          )}
          <button
            type="button"
            data-testid="find-replace-trigger"
            onClick={() => {
              setFindReplaceOpen((prev) => !prev);
              setGitPopoverOpen(false);
              setCheckpointsPopoverOpen(false);
              setSchedulesPopoverOpen(false);
              setToolsSkillsPopoverOpen(false);
              setTestsPopoverOpen(false);
              setReplaceConfirm(false);
              setFindNotice(null);
            }}
            className="ui-button-sm border border-slate-700/80 bg-[#101012] text-slate-300 hover:bg-slate-800 cursor-pointer"
          >
            Find
          </button>
          <button
            type="button"
            data-testid="export-report-btn"
            onClick={handleExportSessionReport}
            className="ui-button-sm border border-slate-700/80 bg-[#101012] text-slate-300 hover:bg-slate-800 cursor-pointer"
          >
            Export Report
          </button>
          {findReplaceOpen && (
            <div
              data-testid="find-replace-popover"
              className="absolute bottom-full right-0 z-40 mb-1.5 w-80 max-w-[calc(100vw-2rem)] rounded-xl border border-slate-700 bg-[#101012] p-2.5 text-[11px] shadow-2xl space-y-2"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-slate-200">Find &amp; Replace</span>
                <button type="button" onClick={() => setFindReplaceOpen(false)} className="text-slate-400 hover:text-slate-200 text-xs">✕</button>
              </div>
              <div className="space-y-1.5">
                <div className="flex items-center gap-1">
                  <input
                    type="text"
                    value={findQuery}
                    onChange={(e) => { setFindQuery(e.target.value); setReplaceConfirm(false); }}
                    placeholder="Search workspace..."
                    className="flex-1 rounded border border-slate-700 bg-[#08080a] px-2 py-1 text-[11px] text-slate-100 outline-none focus:border-sky-500"
                  />
                  <button
                    type="button"
                    onClick={() => setFindCase((v) => !v)}
                    title="Match Case"
                    className={`rounded border px-1.5 py-1 text-[10px] font-mono ${findCase ? 'border-sky-500 bg-sky-500/20 text-sky-200' : 'border-slate-700 text-slate-400'}`}
                  >
                    Aa
                  </button>
                  <button
                    type="button"
                    onClick={() => setFindRegex((v) => !v)}
                    title="Regex"
                    className={`rounded border px-1.5 py-1 text-[10px] font-mono ${findRegex ? 'border-sky-500 bg-sky-500/20 text-sky-200' : 'border-slate-700 text-slate-400'}`}
                  >
                    .*
                  </button>
                </div>
                <input
                  type="text"
                  value={replaceQuery}
                  onChange={(e) => { setReplaceQuery(e.target.value); setReplaceConfirm(false); }}
                  placeholder="Replace with..."
                  className="w-full rounded border border-slate-700 bg-[#08080a] px-2 py-1 text-[11px] text-slate-100 outline-none focus:border-sky-500"
                />
                <input
                  type="text"
                  value={findInclude}
                  onChange={(e) => setFindInclude(e.target.value)}
                  placeholder="Include globs (e.g. *.ts, *.py)"
                  className="w-full rounded border border-slate-700 bg-[#08080a] px-2 py-1 text-[10px] text-slate-300 outline-none focus:border-sky-500"
                />
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={findBusy || !projectRoot || !findQuery.trim()}
                    onClick={async () => {
                      if (!projectRoot || !findQuery.trim()) return;
                      setFindBusy(true);
                      setFindNotice(null);
                      setReplaceConfirm(false);
                      try {
                        const res = await codingFetch(`${runtimeConfig.services.http.baseUrl}/api/coding/workspace/search`, {
                          method: 'POST',
                          headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify({
                            projectRoot,
                            query: findQuery,
                            isRegex: findRegex,
                            caseSensitive: findCase,
                            includeGlob: findInclude,
                          }),
                        });
                        const data = await res.json();
                        if (!res.ok || !data?.ok) {
                          setFindNotice(data?.error || 'Search failed.');
                          setFindMatches([]);
                        } else {
                          const list = Array.isArray(data.matches) ? data.matches : [];
                          setFindMatches(list);
                          setFindNotice(`${list.length} match(es)${data.truncated ? ' (truncated)' : ''}`);
                        }
                      } catch (err) {
                        setFindNotice(err instanceof Error ? err.message : 'Search failed.');
                      } finally {
                        setFindBusy(false);
                      }
                    }}
                    className="rounded border border-sky-500/40 bg-sky-500/15 px-2 py-1 text-[10px] font-medium text-sky-200 hover:bg-sky-500/25 disabled:opacity-40"
                  >
                    {findBusy ? 'Searching…' : 'Search'}
                  </button>
                  {findMatches.length > 0 && !replaceConfirm && (
                    <button
                      type="button"
                      disabled={findBusy}
                      onClick={() => setReplaceConfirm(true)}
                      className="rounded border border-amber-500/40 bg-amber-500/15 px-2 py-1 text-[10px] font-medium text-amber-200 hover:bg-amber-500/25"
                    >
                      Replace All…
                    </button>
                  )}
                  {replaceConfirm && (
                    <button
                      type="button"
                      disabled={findBusy}
                      onClick={async () => {
                        if (!projectRoot || !findQuery) return;
                        setFindBusy(true);
                        try {
                          const res = await codingFetch(`${runtimeConfig.services.http.baseUrl}/api/coding/workspace/replace`, {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({
                              projectRoot,
                              query: findQuery,
                              replacement: replaceQuery,
                              isRegex: findRegex,
                              caseSensitive: findCase,
                              includeGlob: findInclude,
                              approved: true,
                            }),
                          });
                          const data = await res.json();
                          if (!res.ok || !data?.ok) {
                            setFindNotice(data?.error || 'Replace failed.');
                          } else {
                            setFindNotice(`Replaced ${data.replacedCount || 0} occurrence(s) in ${(data.filesModified || []).length} file(s).`);
                            setFindMatches([]);
                            setReplaceConfirm(false);
                          }
                        } catch (err) {
                          setFindNotice(err instanceof Error ? err.message : 'Replace failed.');
                        } finally {
                          setFindBusy(false);
                        }
                      }}
                      className="rounded border border-rose-500/50 bg-rose-500/20 px-2 py-1 text-[10px] font-semibold text-rose-200 hover:bg-rose-500/30"
                    >
                      Confirm Replace
                    </button>
                  )}
                </div>
                {findNotice && <div className="text-[10px] text-slate-400">{findNotice}</div>}
                {findMatches.length > 0 && (
                  <div className="max-h-44 overflow-y-auto space-y-1 border-t border-slate-800 pt-1.5">
                    {findMatches.slice(0, 40).map((m, idx) => (
                      <button
                        key={`${m.file}:${m.line}:${idx}`}
                        type="button"
                        onClick={() => {
                          void handleOpenFileAtLine(m.file, m.line);
                          setFindReplaceOpen(false);
                        }}
                        className="w-full text-left rounded px-1.5 py-1 hover:bg-slate-800/80 transition-colors"
                      >
                        <div className="font-mono text-[10px] text-sky-300 truncate">{m.file}:{m.line}</div>
                        <div className="text-[10px] text-slate-400 truncate">{m.preview}</div>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
          {gitPopoverOpen && (
            <div
              data-testid="git-popover"
              className="absolute bottom-full right-0 z-40 mb-1.5 w-80 max-w-[calc(100vw-2rem)] rounded-xl border border-slate-700 bg-[#101012] p-2.5 text-[11px] shadow-2xl space-y-2"
            >
              <div className="flex items-center justify-between border-b border-slate-800 pb-1">
                <span className="font-semibold text-slate-200">Git ({gitStatusData?.branch || 'HEAD'})</span>
                <button type="button" onClick={() => setGitPopoverOpen(false)} className="text-slate-400 hover:text-white cursor-pointer">×</button>
              </div>
              {gitNotice && <div className="rounded bg-sky-500/10 px-2 py-1 text-[10px] text-sky-300">{gitNotice}</div>}
              {gitBusy && <div className="text-[10px] text-slate-500">Refreshing git status...</div>}
              {gitStatusData?.error && <div className="text-[10px] text-rose-300">{gitStatusData.error}</div>}
              {gitStatusData && !gitStatusData.error && (
                <div className="space-y-1.5 text-[10px]">
                  {gitStatusData.rebaseInProgress && (
                    <div
                      data-testid="git-rebase-banner"
                      className="flex items-center justify-between gap-1 rounded border border-amber-500/50 bg-amber-500/15 px-2 py-1 text-[10px] text-amber-200"
                    >
                      <span className="font-semibold">Rebase in progress</span>
                      <div className="flex gap-1">
                        <button
                          type="button"
                          onClick={() => setGitConfirmAction('rebase-continue')}
                          className="rounded border border-emerald-500/40 px-1.5 py-0.5 text-[10px] text-emerald-200 hover:bg-emerald-500/15 cursor-pointer"
                        >
                          Continue
                        </button>
                        <button
                          type="button"
                          onClick={() => setGitConfirmAction('rebase-abort')}
                          className="rounded border border-rose-500/40 px-1.5 py-0.5 text-[10px] text-rose-200 hover:bg-rose-500/15 cursor-pointer"
                        >
                          Abort
                        </button>
                      </div>
                    </div>
                  )}
                  <div className="flex items-center justify-between text-slate-400">
                    <span>Changed files: <span className="font-mono text-slate-200">{gitStatusData.dirtyCount ?? 0}</span></span>
                    <button
                      type="button"
                      onClick={async () => {
                        const nextOpen = !gitDiffOpen;
                        setGitDiffOpen(nextOpen);
                        if (!nextOpen || !projectRoot) return;
                        try {
                          const dr = await codingFetch(`${runtimeConfig.services.http.baseUrl}/api/coding/git/status?projectRoot=${encodeURIComponent(projectRoot)}&action=diff`);
                          const dj = await dr.json();
                          const raw = String(dj?.diff || dj?.data?.diff || '');
                          const hunks: Array<{ header: string; patch: string }> = [];
                          const chunks = raw.split(/^diff --git /m).filter(Boolean);
                          for (const ch of chunks) {
                            const fullChunk = `diff --git ${ch}`;
                            const lines = fullChunk.split('\n');
                            const hdrIdx = lines.findIndex((ln) => ln.startsWith('@@'));
                            if (hdrIdx === -1) continue;
                            const fileHeader = lines.slice(0, hdrIdx).join('\n');
                            let curStart = hdrIdx;
                            for (let i = hdrIdx + 1; i <= lines.length; i += 1) {
                              if (i === lines.length || lines[i].startsWith('@@')) {
                                const hunkBody = lines.slice(curStart, i).join('\n');
                                hunks.push({
                                  header: `${lines[0].replace(/^diff --git /, '')} ${lines[curStart]}`,
                                  patch: `${fileHeader}\n${hunkBody}\n`,
                                });
                                curStart = i;
                              }
                            }
                          }
                          setGitDiffHunks(hunks.slice(0, 12));
                        } catch {
                          setGitDiffHunks([]);
                        }
                      }}
                      className="rounded border border-slate-700 px-1.5 py-0.5 text-[10px] text-sky-300 hover:bg-slate-800 cursor-pointer"
                    >
                      {gitDiffOpen ? 'Hide Hunks' : 'Diff Hunks'}
                    </button>
                  </div>
                  <div className="max-h-28 overflow-y-auto space-y-0.5 rounded border border-slate-800 bg-slate-950/60 p-1.5 font-mono text-[10px]">
                    {(gitStatusData.files || []).length === 0 ? (
                      <div className="text-slate-500">Working tree clean</div>
                    ) : (
                      (gitStatusData.files || []).slice(0, 20).map((f) => (
                        <div key={`gitf:${f.path}`} className="flex items-center justify-between gap-1 text-slate-300">
                          <span className="truncate"><span className="text-amber-300">{f.status}</span> {f.path}</span>
                          {gitDiscardTarget === f.path ? (
                            <div className="flex shrink-0 gap-1">
                              <button
                                type="button"
                                onClick={async () => {
                                  const dr = await codingFetch(`${runtimeConfig.services.http.baseUrl}/api/coding/git/discard`, {
                                    method: 'POST',
                                    headers: { 'Content-Type': 'application/json' },
                                    body: JSON.stringify({ projectRoot, path: f.path, confirm: true }),
                                  });
                                  const dj = await dr.json();
                                  setGitDiscardTarget(null);
                                  setGitNotice(dj?.ok ? `Discarded ${f.path}` : (dj?.error || dj?.detail || 'Discard failed'));
                                  await refreshGitStatus();
                                }}
                                className="rounded bg-rose-600 px-1 text-[8px] text-white cursor-pointer"
                              >
                                Confirm
                              </button>
                              <button
                                type="button"
                                onClick={() => setGitDiscardTarget(null)}
                                className="rounded border border-slate-700 px-1 text-[8px] text-slate-300 cursor-pointer"
                              >
                                No
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setGitDiscardTarget(f.path)}
                              className="shrink-0 rounded border border-rose-500/30 px-1 text-[8px] text-rose-300 hover:bg-rose-500/10 cursor-pointer"
                            >
                              Discard
                            </button>
                          )}
                        </div>
                      ))
                    )}
                  </div>
                  {gitDiffOpen && (
                    <div className="max-h-32 overflow-y-auto space-y-1 rounded border border-slate-800 bg-slate-950/70 p-1.5 text-[10px]">
                      {gitDiffHunks.length === 0 ? (
                        <div className="text-slate-500">No unstaged diff hunks.</div>
                      ) : (
                        gitDiffHunks.map((hk, hIdx) => (
                          <div key={`hk:${hIdx}`} className="flex items-center justify-between gap-1 border-b border-slate-800/80 pb-1 last:border-b-0 last:pb-0">
                            <span className="truncate font-mono text-slate-300" title={hk.header}>{hk.header}</span>
                            <div className="flex shrink-0 gap-1">
                              <button
                                type="button"
                                onClick={async () => {
                                  const pr = await codingFetch(`${runtimeConfig.services.http.baseUrl}/api/coding/git/patch`, {
                                    method: 'POST',
                                    headers: { 'Content-Type': 'application/json' },
                                    body: JSON.stringify({ projectRoot, patch: hk.patch, unstage: false, confirm: true }),
                                  });
                                  const pj = await pr.json();
                                  setGitNotice(pj?.ok ? 'Staged hunk.' : (pj?.output || pj?.error || 'Stage hunk failed.'));
                                  await refreshGitStatus();
                                }}
                                className="rounded border border-emerald-500/40 px-1 text-[8px] text-emerald-300 hover:bg-emerald-500/10 cursor-pointer"
                              >
                                Stage
                              </button>
                              <button
                                type="button"
                                onClick={async () => {
                                  const pr = await codingFetch(`${runtimeConfig.services.http.baseUrl}/api/coding/git/patch`, {
                                    method: 'POST',
                                    headers: { 'Content-Type': 'application/json' },
                                    body: JSON.stringify({ projectRoot, patch: hk.patch, unstage: true, confirm: true }),
                                  });
                                  const pj = await pr.json();
                                  setGitNotice(pj?.ok ? 'Unstaged hunk.' : (pj?.output || pj?.error || 'Unstage hunk failed.'));
                                  await refreshGitStatus();
                                }}
                                className="rounded border border-amber-500/40 px-1 text-[8px] text-amber-300 hover:bg-amber-500/10 cursor-pointer"
                              >
                                Unstage
                              </button>
                            </div>
                          </div>
                        ))
                      )}
                    </div>
                  )}
                  <input
                    type="text"
                    value={gitCommitMessage}
                    onChange={(e) => setGitCommitMessage(e.target.value)}
                    placeholder="Commit message..."
                    className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[10px] text-slate-200"
                  />
                  <div className="flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      disabled={!gitCommitMessage.trim()}
                      onClick={() => setGitConfirmAction('commit')}
                      className="rounded bg-emerald-600/80 px-2 py-0.5 text-[10px] font-semibold text-white hover:bg-emerald-500 disabled:opacity-40 cursor-pointer"
                    >
                      Commit
                    </button>
                    <button
                      type="button"
                      onClick={() => setGitConfirmAction('stash')}
                      className="rounded border border-slate-700 px-2 py-0.5 text-[10px] text-slate-200 hover:bg-slate-800 cursor-pointer"
                    >
                      Stash
                    </button>
                    <input
                      type="text"
                      value={gitNewBranch}
                      onChange={(e) => setGitNewBranch(e.target.value)}
                      placeholder="Branch"
                      className="w-24 rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[10px] text-slate-200"
                    />
                    <button
                      type="button"
                      disabled={!gitNewBranch.trim()}
                      onClick={() => setGitConfirmAction('checkout')}
                      className="rounded border border-sky-500/40 px-2 py-0.5 text-[10px] text-sky-300 hover:bg-sky-500/10 disabled:opacity-40 cursor-pointer"
                    >
                      Checkout
                    </button>
                    <button
                      type="button"
                      onClick={() => setGitConfirmAction('pull')}
                      className="rounded border border-slate-700 px-2 py-0.5 text-[10px] text-slate-200 hover:bg-slate-800 cursor-pointer"
                    >
                      Pull
                    </button>
                    <button
                      type="button"
                      onClick={() => setGitConfirmAction('push')}
                      className="rounded border border-indigo-500/40 px-2 py-0.5 text-[10px] text-indigo-300 hover:bg-indigo-500/10 cursor-pointer"
                    >
                      Push
                    </button>
                  </div>
                  <div className="grid grid-cols-3 gap-1 pt-0.5">
                    <div className="flex flex-col gap-0.5">
                      <input
                        type="text"
                        value={gitTagName}
                        onChange={(e) => setGitTagName(e.target.value)}
                        placeholder="Tag"
                        className="w-full rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5.5 text-[10px] text-slate-200"
                      />
                      <button
                        type="button"
                        disabled={!gitTagName.trim()}
                        onClick={() => setGitConfirmAction('tag')}
                        className="rounded border border-slate-700 px-1.5 py-0.5.5 text-[10px] text-slate-200 hover:bg-slate-800 disabled:opacity-40 cursor-pointer"
                      >
                        Create Tag
                      </button>
                    </div>
                    <div className="flex flex-col gap-0.5">
                      <input
                        type="text"
                        value={gitMergeBranch}
                        onChange={(e) => setGitMergeBranch(e.target.value)}
                        placeholder="Merge br"
                        className="w-full rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5.5 text-[10px] text-slate-200"
                      />
                      <button
                        type="button"
                        disabled={!gitMergeBranch.trim()}
                        onClick={() => setGitConfirmAction('merge')}
                        className="rounded border border-slate-700 px-1.5 py-0.5.5 text-[10px] text-slate-200 hover:bg-slate-800 disabled:opacity-40 cursor-pointer"
                      >
                        Merge
                      </button>
                    </div>
                    <div className="flex flex-col gap-0.5">
                      <input
                        type="text"
                        value={gitCherryPickRef}
                        onChange={(e) => setGitCherryPickRef(e.target.value)}
                        placeholder="Commit ref"
                        className="w-full rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5.5 text-[10px] text-slate-200"
                      />
                      <button
                        type="button"
                        disabled={!gitCherryPickRef.trim()}
                        onClick={() => setGitConfirmAction('cherry-pick')}
                        className="rounded border border-slate-700 px-1.5 py-0.5.5 text-[10px] text-slate-200 hover:bg-slate-800 disabled:opacity-40 cursor-pointer"
                      >
                        Cherry-Pick
                      </button>
                    </div>
                  </div>
                  {(gitStatusData.conflicts || []).length > 0 && (
                    <div className="rounded border border-rose-500/40 bg-rose-950/25 p-1.5 space-y-1">
                      <div className="font-semibold text-rose-300">Merge Conflicts ({gitStatusData.conflicts!.length})</div>
                      {gitStatusData.conflicts!.slice(0, 6).map((cf) => (
                        <div key={`cf:${cf.path}`} className="flex flex-wrap items-center justify-between gap-1 text-[10px]">
                          <span className="truncate max-w-[120px] font-mono text-rose-200" title={cf.path}>{cf.path}</span>
                          <div className="flex gap-1">
                            <button
                              type="button"
                              onClick={() => {
                                onInputChange(`Resolve merge conflict in @${cf.path}`);
                                setGitPopoverOpen(false);
                              }}
                              className="rounded border border-sky-500/40 px-1.5 py-0.5.2 text-sky-300 hover:bg-sky-500/10 cursor-pointer"
                            >
                              Resolve in Chat
                            </button>
                            <button
                              type="button"
                              onClick={async () => {
                                const r = await codingFetch(`${runtimeConfig.services.http.baseUrl}/api/coding/git/resolve-conflict`, {
                                  method: 'POST',
                                  headers: { 'Content-Type': 'application/json' },
                                  body: JSON.stringify({ projectRoot, path: cf.path, strategy: 'ours', confirm: true }),
                                });
                                const j = await r.json();
                                setGitNotice(j?.ok ? `Accepted current (ours) for ${cf.path}` : (j?.error || 'Conflict resolve failed'));
                                await refreshGitStatus();
                              }}
                              className="rounded border border-emerald-500/40 px-1.5 py-0.5.2 text-emerald-300 hover:bg-emerald-500/10 cursor-pointer"
                            >
                              Accept Current
                            </button>
                            <button
                              type="button"
                              onClick={async () => {
                                const r = await codingFetch(`${runtimeConfig.services.http.baseUrl}/api/coding/git/resolve-conflict`, {
                                  method: 'POST',
                                  headers: { 'Content-Type': 'application/json' },
                                  body: JSON.stringify({ projectRoot, path: cf.path, strategy: 'theirs', confirm: true }),
                                });
                                const j = await r.json();
                                setGitNotice(j?.ok ? `Accepted incoming (theirs) for ${cf.path}` : (j?.error || 'Conflict resolve failed'));
                                await refreshGitStatus();
                              }}
                              className="rounded border border-amber-500/40 px-1.5 py-0.5.2 text-amber-300 hover:bg-amber-500/10 cursor-pointer"
                            >
                              Accept Incoming
                            </button>
                            <button
                              type="button"
                              onClick={async () => {
                                const r = await codingFetch(`${runtimeConfig.services.http.baseUrl}/api/coding/git/resolve-conflict`, {
                                  method: 'POST',
                                  headers: { 'Content-Type': 'application/json' },
                                  body: JSON.stringify({ projectRoot, path: cf.path, strategy: 'both', confirm: true }),
                                });
                                const j = await r.json();
                                setGitNotice(j?.ok ? `Accepted both changes for ${cf.path}` : (j?.error || 'Conflict resolve failed'));
                                await refreshGitStatus();
                              }}
                              className="rounded border border-purple-500/40 px-1.5 py-0.5.2 text-purple-300 hover:bg-purple-500/10 cursor-pointer"
                            >
                              Accept Both
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                  {gitConfirmAction && (
                    <div className="rounded border border-amber-500/40 bg-amber-500/10 p-2 space-y-1">
                      <div className="font-semibold text-amber-200">Confirm Git {gitConfirmAction}?</div>
                      <div className="flex gap-1.5">
                        <button
                          type="button"
                          data-testid="git-confirm-btn"
                          onClick={async () => {
                            const endpoint = (gitConfirmAction === 'rebase-continue' || gitConfirmAction === 'rebase-abort')
                              ? 'rebase'
                              : gitConfirmAction;
                            const body = gitConfirmAction === 'commit'
                              ? { projectRoot, message: gitCommitMessage.trim(), confirm: true }
                              : gitConfirmAction === 'stash'
                                ? { projectRoot, stashAction: 'push', message: gitCommitMessage.trim(), confirm: true }
                                : gitConfirmAction === 'checkout'
                                  ? { projectRoot, branch: gitNewBranch.trim(), confirm: true }
                                  : gitConfirmAction === 'tag'
                                    ? { projectRoot, tag: gitTagName.trim(), confirm: true }
                                    : gitConfirmAction === 'merge'
                                      ? { projectRoot, branch: gitMergeBranch.trim(), confirm: true }
                                      : gitConfirmAction === 'cherry-pick'
                                        ? { projectRoot, ref: gitCherryPickRef.trim(), confirm: true }
                                        : gitConfirmAction === 'rebase-continue'
                                          ? { projectRoot, action: 'continue', confirm: true }
                                          : gitConfirmAction === 'rebase-abort'
                                            ? { projectRoot, action: 'abort', confirm: true }
                                            : { projectRoot, remote: 'origin', branch: gitNewBranch.trim() || undefined, confirm: true };
                            const res = await codingFetch(`${runtimeConfig.services.http.baseUrl}/api/coding/git/${endpoint}`, {
                              method: 'POST',
                              headers: { 'Content-Type': 'application/json' },
                              body: JSON.stringify(body),
                            });
                            const json = await res.json();
                            setGitConfirmAction(null);
                            if (json?.ok) {
                              setGitNotice(`Git ${endpoint} succeeded.`);
                              if (endpoint === 'commit') setGitCommitMessage('');
                              if (endpoint === 'tag') setGitTagName('');
                              if (endpoint === 'merge') setGitMergeBranch('');
                              if (endpoint === 'cherry-pick') setGitCherryPickRef('');
                              await refreshGitStatus();
                            } else {
                              setGitNotice(json?.error || json?.detail || `Git ${endpoint} failed.`);
                            }
                          }}
                          className="rounded bg-amber-600 px-2 py-0.5 text-[10px] font-semibold text-white hover:bg-amber-500 cursor-pointer"
                        >
                          Confirm {gitConfirmAction}
                        </button>
                        <button
                          type="button"
                          onClick={() => setGitConfirmAction(null)}
                          className="rounded border border-slate-700 px-2 py-0.5 text-[10px] text-slate-300 cursor-pointer"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}
                  <div className="border-t border-slate-800 pt-1.5 space-y-1">
                    <button
                      type="button"
                      data-testid="git-stashes-toggle"
                      onClick={async () => {
                        const nextOpen = !gitStashesOpen;
                        setGitStashesOpen(nextOpen);
                        if (!nextOpen || !projectRoot) return;
                        try {
                          const sr = await codingFetch(`${runtimeConfig.services.http.baseUrl}/api/coding/git/stash`, {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ projectRoot, stashAction: 'list', confirm: true }),
                          });
                          const sj = await sr.json();
                          setGitStashes(Array.isArray(sj?.entries) ? sj.entries : []);
                        } catch {
                          setGitStashes([]);
                        }
                      }}
                      className="w-full flex items-center justify-between rounded border border-slate-700/80 px-2 py-0.5 text-[10px] text-slate-300 hover:bg-slate-800 cursor-pointer"
                    >
                      <span>Stashes ({gitStashes.length})</span>
                      <span>{gitStashesOpen ? '▾' : '▸'}</span>
                    </button>
                    {gitStashesOpen && (
                      <div className="max-h-28 overflow-y-auto space-y-1 rounded border border-slate-800 bg-slate-950/60 p-1.5 text-[10px]">
                        {gitStashes.length === 0 ? (
                          <div className="text-slate-500">No saved stashes.</div>
                        ) : (
                          gitStashes.map((entry) => {
                            const refMatch = entry.match(/^(stash@\{\d+\})/);
                            const stashRef = refMatch ? refMatch[1] : 'stash@{0}';
                            return (
                              <div key={`st:${entry}`} className="flex items-center justify-between gap-1 text-slate-300">
                                <span className="truncate font-mono" title={entry}>{entry}</span>
                                <div className="flex shrink-0 gap-1">
                                  {(['apply', 'pop', 'drop'] as const).map((sub) => (
                                    <button
                                      key={`${stashRef}:${sub}`}
                                      type="button"
                                      onClick={async () => {
                                        const sr = await codingFetch(`${runtimeConfig.services.http.baseUrl}/api/coding/git/stash`, {
                                          method: 'POST',
                                          headers: { 'Content-Type': 'application/json' },
                                          body: JSON.stringify({ projectRoot, stashAction: sub, stashRef, confirm: true }),
                                        });
                                        const sj = await sr.json();
                                        setGitNotice(sj?.ok ? `Stash ${sub} (${stashRef}) succeeded.` : (sj?.error || sj?.output || `Stash ${sub} failed.`));
                                        const lr = await codingFetch(`${runtimeConfig.services.http.baseUrl}/api/coding/git/stash`, {
                                          method: 'POST',
                                          headers: { 'Content-Type': 'application/json' },
                                          body: JSON.stringify({ projectRoot, stashAction: 'list', confirm: true }),
                                        });
                                        const lj = await lr.json();
                                        setGitStashes(Array.isArray(lj?.entries) ? lj.entries : []);
                                        await refreshGitStatus();
                                      }}
                                      className={`rounded border px-1 text-[8px] cursor-pointer ${
                                        sub === 'drop'
                                          ? 'border-rose-500/30 text-rose-300 hover:bg-rose-500/10'
                                          : 'border-emerald-500/30 text-emerald-300 hover:bg-emerald-500/10'
                                      }`}
                                    >
                                      {sub}
                                    </button>
                                  ))}
                                </div>
                              </div>
                            );
                          })
                        )}
                      </div>
                    )}
                  </div>
                  <div className="border-t border-slate-800 pt-1.5 space-y-1">
                    <button
                      type="button"
                      data-testid="git-worktrees-toggle"
                      onClick={async () => {
                        const nextOpen = !gitWorktreesOpen;
                        setGitWorktreesOpen(nextOpen);
                        if (!nextOpen || !projectRoot) return;
                        try {
                          const wr = await codingFetch(`${runtimeConfig.services.http.baseUrl}/api/coding/worktree/list?projectRoot=${encodeURIComponent(projectRoot)}`);
                          const wj = await wr.json();
                          setGitWorktrees(Array.isArray(wj?.worktrees) ? wj.worktrees : []);
                        } catch {
                          setGitWorktrees([]);
                        }
                      }}
                      className="w-full flex items-center justify-between rounded border border-slate-700/80 px-2 py-0.5 text-[10px] text-slate-300 hover:bg-slate-800 cursor-pointer"
                    >
                      <span>Worktrees ({gitWorktrees.length})</span>
                      <span>{gitWorktreesOpen ? '▾' : '▸'}</span>
                    </button>
                    {gitWorktreesOpen && (
                      <div className="space-y-1 rounded border border-slate-800 bg-slate-950/60 p-1.5 text-[10px]">
                        <div className="flex gap-1">
                          <input
                            type="text"
                            value={gitNewWorktreeBranch}
                            onChange={(e) => setGitNewWorktreeBranch(e.target.value)}
                            placeholder="New worktree branch"
                            className="flex-1 rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[10px] text-slate-200"
                          />
                          <button
                            type="button"
                            disabled={!gitNewWorktreeBranch.trim()}
                            onClick={async () => {
                              const cr = await codingFetch(`${runtimeConfig.services.http.baseUrl}/api/coding/worktree/create`, {
                                method: 'POST',
                                headers: { 'Content-Type': 'application/json' },
                                body: JSON.stringify({ projectRoot, branch: gitNewWorktreeBranch.trim() }),
                              });
                              const cj = await cr.json();
                              setGitNotice(cj?.ok ? `Created worktree for ${gitNewWorktreeBranch.trim()}` : (cj?.detail || cj?.error || 'Worktree create failed.'));
                              if (cj?.ok) setGitNewWorktreeBranch('');
                              const wr = await codingFetch(`${runtimeConfig.services.http.baseUrl}/api/coding/worktree/list?projectRoot=${encodeURIComponent(projectRoot || '')}`);
                              const wj = await wr.json();
                              setGitWorktrees(Array.isArray(wj?.worktrees) ? wj.worktrees : []);
                            }}
                            className="rounded border border-violet-500/40 px-1.5 py-0.5 text-[10px] text-violet-200 hover:bg-violet-500/15 disabled:opacity-40 cursor-pointer"
                          >
                            Create
                          </button>
                        </div>
                        <div className="max-h-24 overflow-y-auto space-y-0.5">
                          {gitWorktrees.length === 0 ? (
                            <div className="text-slate-500">No extra worktrees.</div>
                          ) : (
                            gitWorktrees.map((wt) => (
                              <div key={`wt:${wt.worktreePath}`} className="flex items-center justify-between gap-1 text-slate-300">
                                <span className="truncate font-mono" title={wt.worktreePath}>
                                  {wt.isMain ? '★ ' : ''}{wt.branch || wt.worktreePath}
                                </span>
                                {!wt.isMain && (
                                  gitRemoveWorktreeTarget === wt.worktreePath ? (
                                    <div className="flex shrink-0 gap-1">
                                      <button
                                        type="button"
                                        onClick={async () => {
                                          const rr = await codingFetch(`${runtimeConfig.services.http.baseUrl}/api/coding/worktree/remove`, {
                                            method: 'POST',
                                            headers: { 'Content-Type': 'application/json' },
                                            body: JSON.stringify({ projectRoot, worktreePath: wt.worktreePath }),
                                          });
                                          const rj = await rr.json();
                                          setGitRemoveWorktreeTarget(null);
                                          setGitNotice(rj?.ok ? 'Removed worktree.' : (rj?.detail || rj?.error || 'Remove failed.'));
                                          const wr = await codingFetch(`${runtimeConfig.services.http.baseUrl}/api/coding/worktree/list?projectRoot=${encodeURIComponent(projectRoot || '')}`);
                                          const wj = await wr.json();
                                          setGitWorktrees(Array.isArray(wj?.worktrees) ? wj.worktrees : []);
                                        }}
                                        className="rounded bg-rose-600 px-1 text-[8px] text-white cursor-pointer"
                                      >
                                        Confirm
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => setGitRemoveWorktreeTarget(null)}
                                        className="rounded border border-slate-700 px-1 text-[8px] text-slate-300 cursor-pointer"
                                      >
                                        No
                                      </button>
                                    </div>
                                  ) : (
                                    <button
                                      type="button"
                                      onClick={() => setGitRemoveWorktreeTarget(wt.worktreePath)}
                                      className="shrink-0 rounded border border-rose-500/30 px-1 text-[8px] text-rose-300 hover:bg-rose-500/10 cursor-pointer"
                                    >
                                      Remove
                                    </button>
                                  )
                                )}
                              </div>
                            ))
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}
          {artifactPanelOpen && (() => {
            const latestArtifact = [...messages]
              .reverse()
              .find((m) => m.role === 'assistant' && /(?:^|\n)##\s+(?:Implementation Plan|Walkthrough|Goal)\b/i.test(String(m.content || '')));
            if (!latestArtifact) return null;
            const title = /##\s+Walkthrough\b/i.test(latestArtifact.content) ? 'Walkthrough Artifact' : 'Implementation Plan';
            return (
              <aside
                data-testid="artifact-review-panel"
                className="fixed right-3 top-14 z-50 w-96 max-w-[calc(100vw-2rem)] max-h-[75vh] overflow-y-auto rounded-xl border border-violet-500/40 bg-[#101012]/95 p-3 text-xs text-slate-200 shadow-2xl backdrop-blur"
              >
                <div className="flex items-center justify-between border-b border-slate-800 pb-1.5 mb-2">
                  <span className="font-semibold text-violet-200">{title}</span>
                  <button
                    type="button"
                    onClick={() => setArtifactPanelOpen(false)}
                    className="rounded px-1.5 py-0.5 text-slate-400 hover:text-white cursor-pointer"
                  >
                    ×
                  </button>
                </div>
                <pre className="whitespace-pre-wrap font-sans text-[11px] leading-relaxed text-slate-200">
                  {latestArtifact.content}
                </pre>
              </aside>
            );
          })()}
          {testsPopoverOpen && latestParsedTests && (
            <div
              data-testid="tests-popover"
              className="absolute bottom-full right-0 z-40 mb-1.5 w-80 max-w-[calc(100vw-2rem)] rounded-xl border border-slate-700 bg-[#101012] p-2.5 text-[11px] shadow-2xl space-y-2"
            >
              <div className="flex items-center justify-between border-b border-slate-800 pb-1">
                <span className="font-semibold text-slate-200">Tests ({latestParsedTests.suite})</span>
                <button type="button" onClick={() => setTestsPopoverOpen(false)} className="text-slate-400 hover:text-white cursor-pointer">×</button>
              </div>
              <div className="text-[10px] text-slate-300">
                Passed: <span className="text-emerald-300">{latestParsedTests.passed}</span> · Failed: <span className="text-rose-300">{latestParsedTests.failed}</span> · Skipped: {latestParsedTests.skipped}
              </div>
              <div className="max-h-40 overflow-y-auto space-y-1">
                {latestParsedTests.failures.length === 0 ? (
                  <div className="text-[10px] text-emerald-300">All reported tests passed.</div>
                ) : (
                  latestParsedTests.failures.map((f, idx) => (
                    <button
                      key={`tf:${idx}:${f.name}`}
                      type="button"
                      onClick={() => {
                        if (f.file) void handleOpenFileAtLine(f.file, f.line || 1);
                      }}
                      className="w-full text-left rounded border border-rose-500/30 bg-rose-500/10 p-1.5 text-[10px] hover:bg-rose-500/20 cursor-pointer"
                    >
                      <div className="font-semibold text-rose-200 truncate">{f.name}</div>
                      {f.file && <div className="font-mono text-[10px] text-sky-300">{f.file}{f.line ? `:${f.line}` : ''}</div>}
                      {f.message && <div className="truncate text-[10px] text-slate-300">{f.message}</div>}
                    </button>
                  ))
                )}
              </div>
            </div>
          )}
          {checkpointsPopoverOpen && (
            <div
              data-testid="checkpoints-popover"
              className="absolute bottom-full right-0 z-40 mb-1.5 w-80 max-w-[calc(100vw-2rem)] rounded-xl border border-slate-700 bg-[#101012] p-2.5 text-[11px] shadow-2xl space-y-2"
            >
              <div className="flex items-center justify-between border-b border-slate-800 pb-1">
                <span className="font-semibold text-slate-200">File Checkpoints</span>
                <button type="button" onClick={() => setCheckpointsPopoverOpen(false)} className="text-slate-400 hover:text-white cursor-pointer">×</button>
              </div>
              {fileCheckpointNotice && <div className="rounded bg-emerald-500/10 px-2 py-1 text-[10px] text-emerald-300">{fileCheckpointNotice}</div>}
              {checkpointPreview && (
                <div className="rounded border border-amber-500/40 bg-amber-500/10 p-2 text-[10px] space-y-1">
                  <div className="font-semibold text-amber-200">Confirm Restore?</div>
                  <div className="text-slate-300">
                    Restore: {checkpointPreview.willRestore.length} · Remove: {checkpointPreview.willRemove.length}
                  </div>
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    <button
                      type="button"
                      data-testid="checkpoint-diff-toggle-btn"
                      onClick={() => setCheckpointDiffOpen((prev) => !prev)}
                      className="rounded border border-sky-500/40 px-2 py-0.5 text-[10px] text-sky-300 hover:bg-sky-500/10 cursor-pointer"
                    >
                      {checkpointDiffOpen ? 'Hide Diff' : 'Diff'}
                    </button>
                    <button
                      type="button"
                      data-testid="checkpoint-restore-btn"
                      onClick={async () => {
                        const res = await codingFetch(`${runtimeConfig.services.http.baseUrl}/api/coding/checkpoints/restore`, {
                          method: 'POST',
                          headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify({ projectRoot, checkpointId: checkpointPreview.checkpointId, confirm: true }),
                        });
                        const data = await res.json();
                        setCheckpointPreview(null);
                        setCheckpointDiffOpen(false);
                        setFileCheckpointNotice(data?.ok ? `Restored ${data.restored?.length || 0} file(s).` : (data?.error || 'Restore failed.'));
                      }}
                      className="rounded bg-amber-600 px-2 py-0.5 text-[10px] font-semibold text-white hover:bg-amber-500 cursor-pointer"
                    >
                      Confirm Restore
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setCheckpointPreview(null);
                        setCheckpointDiffOpen(false);
                      }}
                      className="rounded border border-slate-700 px-2 py-0.5 text-[10px] text-slate-300 cursor-pointer"
                    >
                      Cancel
                    </button>
                  </div>
                  {checkpointDiffOpen && (
                    <div
                      data-testid="checkpoint-diff-preview"
                      className="mt-1.5 max-h-32 overflow-y-auto rounded border border-slate-800 bg-slate-950/90 p-1.5 font-mono text-[10px] space-y-1"
                    >
                      {checkpointPreview.willRestore.length === 0 && checkpointPreview.willRemove.length === 0 ? (
                        <div className="text-slate-500">No file changes in checkpoint.</div>
                      ) : (
                        <>
                          {checkpointPreview.willRestore.map((fp) => (
                            <div key={`rst:${fp}`} className="truncate text-emerald-300">~ {fp}</div>
                          ))}
                          {checkpointPreview.willRemove.map((fp) => (
                            <div key={`rm:${fp}`} className="truncate text-rose-300">- {fp}</div>
                          ))}
                          {(checkpointPreview.fileDiffs || []).map((fd) => (
                            <pre key={`fd:${fd.path}`} className="whitespace-pre-wrap break-all border-t border-slate-800/80 pt-1 text-slate-300">
                              {fd.diff}
                            </pre>
                          ))}
                        </>
                      )}
                    </div>
                  )}
                </div>
              )}
              <div className="max-h-44 overflow-y-auto space-y-1">
                {checkpointItems.length === 0 ? (
                  <div className="text-[10px] text-slate-500">No checkpoints recorded yet.</div>
                ) : checkpointItems.slice(0, 8).map((chk) => (
                  <div key={chk.checkpointId} className="flex items-center justify-between gap-2 rounded border border-slate-800 bg-slate-950/60 px-2 py-1 text-[10px]">
                    <span className="truncate text-slate-200">{chk.label}</span>
                    <button
                      type="button"
                      onClick={async () => {
                        const res = await codingFetch(`${runtimeConfig.services.http.baseUrl}/api/coding/checkpoints/preview`, {
                          method: 'POST',
                          headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify({ projectRoot, checkpointId: chk.checkpointId }),
                        });
                        const pv = await res.json();
                        if (pv?.ok) {
                          setCheckpointPreview(pv);
                          setCheckpointDiffOpen(false);
                        }
                      }}
                      className="shrink-0 rounded border border-slate-700 px-1.5 py-0.5 text-[10px] text-sky-300 hover:bg-slate-800 cursor-pointer"
                    >
                      Restore
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
          {schedulesPopoverOpen && (
            <div
              data-testid="schedules-popover"
              className="absolute bottom-full right-0 z-40 mb-1.5 w-80 max-w-[calc(100vw-2rem)] rounded-xl border border-slate-700 bg-[#101012] p-2.5 text-[11px] shadow-2xl space-y-2"
            >
              <div className="flex items-center justify-between border-b border-slate-800 pb-1">
                <span className="font-semibold text-slate-200">Project Schedules (Read-Only Default)</span>
                <button type="button" onClick={() => setSchedulesPopoverOpen(false)} className="text-slate-400 hover:text-white cursor-pointer">×</button>
              </div>
              {scheduleNotice && <div className="rounded bg-sky-500/10 px-2 py-1 text-[10px] text-sky-300">{scheduleNotice}</div>}
              {scheduleInboxItems.length > 0 && (
                <div className="rounded border border-slate-800 bg-slate-950/60 p-1.5 space-y-0.5">
                  <div className="text-[10px] font-semibold text-slate-400">Run Inbox ({scheduleInboxItems.length})</div>
                  {scheduleInboxItems.slice(0, 3).map((item) => (
                    <div key={`inbox:${item.runId}`} className="truncate text-[10px] text-slate-300">
                      <span className={item.status === 'PASSED' ? 'text-emerald-300' : 'text-rose-300'}>{item.status}</span> · {item.jobName}: {item.summary}
                    </div>
                  ))}
                </div>
              )}
              <div className="flex gap-1">
                <input
                  type="text"
                  value={scheduleExprInput}
                  onChange={(e) => setScheduleExprInput(e.target.value)}
                  placeholder="every 30m"
                  className="w-24 rounded border border-slate-700 bg-slate-950 px-1.5 py-1 text-[10px] text-slate-200"
                />
                <input
                  type="text"
                  value={schedulePromptInput}
                  onChange={(e) => setSchedulePromptInput(e.target.value)}
                  placeholder="Verify tests..."
                  className="min-w-0 flex-1 rounded border border-slate-700 bg-slate-950 px-1.5 py-1 text-[10px] text-slate-200"
                />
                <button
                  type="button"
                  onClick={async () => {
                    if (!schedulePromptInput.trim()) return;
                    const res = await codingFetch(`${runtimeConfig.services.http.baseUrl}/api/coding/schedules`, {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({ projectRoot, scheduleExpr: scheduleExprInput, prompt: schedulePromptInput, approved: true, readOnly: true }),
                    });
                    const data = await res.json();
                    if (data?.ok && data.job) {
                      setScheduleItems((prev) => [...prev, data.job]);
                      setSchedulePromptInput('');
                      setScheduleNotice('Schedule created.');
                    } else {
                      setScheduleNotice(data?.error || 'Failed to create schedule.');
                    }
                  }}
                  className="shrink-0 rounded bg-sky-600 px-2 py-1 text-[10px] font-semibold text-white hover:bg-sky-500 cursor-pointer"
                >
                  Add
                </button>
              </div>
              <div className="max-h-40 overflow-y-auto space-y-1">
                {scheduleItems.length === 0 ? (
                  <div className="text-[10px] text-slate-500">No schedules yet.</div>
                ) : scheduleItems.map((job) => {
                  const isHistoryOpen = expandedHistoryJobId === job.id;
                  const isRunningNow = runningScheduleJobId === job.id;
                  const jobHistory = Array.isArray(job.history) ? job.history : [];
                  return (
                    <div key={job.id} className="rounded border border-slate-800 bg-slate-950/60 px-2 py-1 text-[10px] space-y-1">
                      <div className="flex items-center justify-between gap-1.5">
                        <span className="min-w-0 truncate text-slate-200">{job.name} ({job.schedule?.expr})</span>
                        <div className="flex shrink-0 items-center gap-1">
                          <button
                            type="button"
                            disabled={isRunningNow}
                            onClick={async () => {
                              setRunningScheduleJobId(job.id);
                              try {
                                const res = await codingFetch(`${runtimeConfig.services.http.baseUrl}/api/coding/schedules/${job.id}/run-now`, { method: 'POST' });
                                const d = await res.json();
                                if (d?.run) {
                                  setScheduleNotice(`${job.name}: ${d.run.status} (${d.run.elapsedMs ?? 0}ms)`);
                                  setScheduleItems((prev) => prev.map((x) => {
                                    if (x.id !== job.id) return x;
                                    const nextHist = [...(x.history || []), d.run].slice(-20);
                                    return { ...x, history: nextHist };
                                  }));
                                } else {
                                  setScheduleNotice(d?.error || 'Schedule run failed.');
                                }
                              } finally {
                                setRunningScheduleJobId(null);
                              }
                            }}
                            className="rounded border border-emerald-500/40 px-1.5 py-0.5.5 text-[10px] text-emerald-300 hover:bg-emerald-500/10 disabled:opacity-50 cursor-pointer"
                          >
                            {isRunningNow ? '...' : 'Run Now'}
                          </button>
                          <button
                            type="button"
                            onClick={async () => {
                              if (isHistoryOpen) {
                                setExpandedHistoryJobId(null);
                                return;
                              }
                              setExpandedHistoryJobId(job.id);
                              try {
                                const res = await codingFetch(`${runtimeConfig.services.http.baseUrl}/api/coding/schedules/${job.id}/history`);
                                const d = await res.json();
                                if (d?.ok && Array.isArray(d.history)) {
                                  setScheduleItems((prev) => prev.map((x) => x.id === job.id ? { ...x, history: d.history } : x));
                                }
                              } catch {
                                // Keep existing cached history if request fails
                              }
                            }}
                            className="rounded border border-sky-500/40 px-1.5 py-0.5.5 text-[10px] text-sky-300 hover:bg-sky-500/10 cursor-pointer"
                          >
                            {isHistoryOpen ? 'Hide' : 'History'}
                          </button>
                          <button
                            type="button"
                            onClick={async () => {
                              const ep = job.status === 'active' ? 'pause' : 'resume';
                              const res = await codingFetch(`${runtimeConfig.services.http.baseUrl}/api/coding/schedules/${job.id}/${ep}`, { method: 'POST' });
                              const d = await res.json();
                              if (d?.ok && d.job) setScheduleItems((prev) => prev.map((x) => x.id === job.id ? d.job : x));
                            }}
                            className="rounded border border-slate-700 px-1.5 py-0.5.5 text-[10px] text-slate-300 cursor-pointer"
                          >
                            {job.status === 'active' ? 'Pause' : 'Resume'}
                          </button>
                          <button
                            type="button"
                            onClick={async () => {
                              const res = await codingFetch(`${runtimeConfig.services.http.baseUrl}/api/coding/schedules/${job.id}`, { method: 'DELETE' });
                              const d = await res.json();
                              if (d?.ok) setScheduleItems((prev) => prev.filter((x) => x.id !== job.id));
                            }}
                            className="rounded border border-rose-500/40 px-1.5 py-0.5.5 text-[10px] text-rose-300 cursor-pointer"
                          >
                            Del
                          </button>
                        </div>
                      </div>
                      {isHistoryOpen && (
                        <div className="max-h-28 overflow-y-auto border-t border-slate-800/80 pt-1 space-y-1">
                          {jobHistory.length === 0 ? (
                            <div className="text-[10px] text-slate-500">No runs recorded yet.</div>
                          ) : [...jobHistory].reverse().map((h) => (
                            <div key={h.runId} className="rounded bg-slate-900/80 px-1.5 py-1 text-[10px] text-slate-300 space-y-0.5">
                              <div className="flex items-center justify-between gap-1">
                                <span className={h.status === 'PASSED' ? 'font-semibold text-emerald-300' : 'font-semibold text-rose-300'}>
                                  {h.status}
                                </span>
                                <span className="text-slate-400">{h.elapsedMs ?? 0}ms</span>
                              </div>
                              {h.summary && <div className="break-words text-slate-400">{h.summary}</div>}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
          {toolsSkillsPopoverOpen && renderToolsSkillsPopover()}
        </div>
      )}
      <div className="relative mx-auto flex w-full max-w-3xl flex-col gap-1.5 rounded-lg border border-slate-700/80 bg-[#101012] p-2">
        {slashMenuOpen && !mentionMenuOpen && (
          <div
            role="listbox"
            aria-label="Slash workflow actions"
            className="absolute bottom-full left-0 right-0 z-30 mb-2 max-h-56 overflow-y-auto rounded-xl border border-slate-700 bg-slate-900/95 p-1 shadow-2xl backdrop-blur"
          >
            <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              Slash Workflows · Tab or Enter to apply
            </div>
            {slashCandidates.map((wf, idx) => {
              const isActive = idx === activeSlashIdx % slashCandidates.length;
              return (
                <button
                  key={wf.command}
                  type="button"
                  role="option"
                  aria-selected={isActive}
                  onMouseDown={(event) => {
                    event.preventDefault();
                    applySlashWorkflow(wf);
                  }}
                  className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors ${
                    isActive ? 'bg-sky-500/20 text-sky-100' : 'text-slate-200 hover:bg-slate-800/80'
                  }`}
                >
                  <span className="font-mono text-sky-300 shrink-0">{wf.command}</span>
                  <span className="flex-1 truncate text-[11px] text-slate-300">{wf.description}</span>
                  <span className="text-[10px] text-slate-500 shrink-0">{wf.source || 'builtin'}</span>
                </button>
              );
            })}
          </div>
        )}
        {mentionMenuOpen && (
          <div
            role="listbox"
            aria-label="Mention file or symbol"
            className="absolute bottom-full left-0 right-0 z-30 mb-2 max-h-56 overflow-y-auto rounded-xl border border-slate-700 bg-slate-900/95 p-1 shadow-2xl backdrop-blur"
          >
            <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              Files &amp; Symbols · Tab or Enter to insert
            </div>
            {mentionCandidates.length === 0 ? (
              <div className="px-2.5 py-2 text-xs text-slate-500">
                No matching files or symbols
              </div>
            ) : (
              mentionCandidates.map((candidate, idx) => {
                const isActive = idx === activeMentionIdx;
                return (
                  <button
                    key={candidate.id}
                    type="button"
                    role="option"
                    aria-selected={isActive}
                    onMouseDown={(event) => {
                      event.preventDefault();
                      applyMentionCandidate(candidate);
                    }}
                    className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors ${
                      isActive ? 'bg-sky-500/20 text-sky-100' : 'text-slate-200 hover:bg-slate-800/80'
                    }`}
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <span className="text-[11px] shrink-0">
                        {candidate.kind === 'symbol' ? 'ƒ' : '📄'}
                      </span>
                      <span className="font-mono truncate">{candidate.label}</span>
                    </span>
                    {candidate.detail && (
                      <span className="text-[10px] text-slate-400 shrink-0 truncate max-w-[45%]">
                        {candidate.detail}
                      </span>
                    )}
                  </button>
                );
              })
            )}
          </div>
        )}
        <textarea
          ref={chatInputRef}
          value={input}
          onPaste={(event) => {
            const items = Array.from(event.clipboardData?.items || []);
            const pastedImages = items
              .filter((item) => item.kind === 'file' && /^image\/(?:png|jpeg|webp)$/i.test(item.type))
              .map((item) => item.getAsFile())
              .filter((file): file is File => Boolean(file));
            if (pastedImages.length > 0) {
              event.preventDefault();
              void handleAddImageFiles(pastedImages);
            }
          }}
          onFocus={() => setComposerFocused(true)}
          onBlur={() => setComposerFocused(false)}
          onChange={(event) => {
            setMentionDismissed(false);
            setSlashDismissed(false);
            setMentionCursorIndex(event.target.selectionStart ?? event.target.value.length);
            onInputChange(event.target.value);
          }}
          onClick={(event) => {
            setMentionCursorIndex(event.currentTarget.selectionStart ?? input.length);
          }}
          onKeyUp={(event) => {
            if (!['ArrowDown', 'ArrowUp', 'Enter', 'Tab', 'Escape'].includes(event.key)) {
              setMentionCursorIndex(event.currentTarget.selectionStart ?? input.length);
            }
          }}
          onKeyDown={(event) => {
            if (slashMenuOpen && !mentionMenuOpen) {
              if (event.key === 'ArrowDown') {
                event.preventDefault();
                setActiveSlashIdx((prev) => (prev + 1) % slashCandidates.length);
                return;
              }
              if (event.key === 'ArrowUp') {
                event.preventDefault();
                setActiveSlashIdx((prev) => (prev - 1 + slashCandidates.length) % slashCandidates.length);
                return;
              }
              if (event.key === 'Escape') {
                event.preventDefault();
                setSlashDismissed(true);
                return;
              }
              if (event.key === 'Tab' || (event.key === 'Enter' && !event.shiftKey)) {
                event.preventDefault();
                const chosen = slashCandidates[activeSlashIdx % slashCandidates.length] || slashCandidates[0];
                if (chosen) applySlashWorkflow(chosen);
                return;
              }
            }
            if (mentionMenuOpen) {
              if (event.key === 'ArrowDown') {
                event.preventDefault();
                setActiveMentionIdx((prev) => (prev + 1) % mentionCandidates.length);
                return;
              }
              if (event.key === 'ArrowUp') {
                event.preventDefault();
                setActiveMentionIdx((prev) => (prev - 1 + mentionCandidates.length) % mentionCandidates.length);
                return;
              }
              if (event.key === 'Escape') {
                event.preventDefault();
                setMentionDismissed(true);
                return;
              }
              if (event.key === 'Tab' || (event.key === 'Enter' && !event.shiftKey)) {
                event.preventDefault();
                const chosen = mentionCandidates[activeMentionIdx] || mentionCandidates[0];
                if (chosen) applyMentionCandidate(chosen);
                return;
              }
            }
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault();
              handleSendWithComments();
            }
          }}
          aria-label="Coding Agent message input"
          placeholder="Ask anything, @ to mention, / for actions"
          rows={2}
          className="w-full min-w-0 resize-none overflow-y-auto bg-transparent px-2 py-1.5 text-sm leading-relaxed text-[var(--color-text)] outline-none placeholder:text-slate-500 transition-[height] duration-150 ease-out"
        />
        <div className="flex w-full items-center justify-end gap-2">
        <div ref={addContextMenuRef} className="relative mr-auto flex shrink-0 items-center gap-1">
          <button
            type="button"
            data-testid="composer-add-context"
            aria-label="Add context"
            aria-haspopup="menu"
            aria-expanded={addContextMenuOpen}
            title="Add context (Files, Folder, @Mentions, /Actions, Browser, MCP)"
            onClick={() => setAddContextMenuOpen((open) => !open)}
            className="ui-button-sm w-7 px-0 border-0 bg-transparent text-slate-400 hover:bg-slate-800/70 hover:text-slate-100 cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5" />
          </button>
          {(input.length > 80 || input.includes('\n') || composerExpanded) && (
            <button
              type="button"
              onClick={() => setComposerExpanded((prev) => !prev)}
              title={composerExpanded ? 'Collapse prompt box' : 'Expand prompt box'}
              aria-label={composerExpanded ? 'Collapse prompt box' : 'Expand prompt box'}
              className="ui-button-sm w-7 px-0 border border-slate-700/70 bg-[#101012] text-slate-400 hover:border-slate-500 hover:text-slate-100 cursor-pointer"
            >
              {composerExpanded ? <Minimize2 className="h-3 w-3" /> : <Maximize2 className="h-3 w-3" />}
            </button>
          )}
          {addContextMenuOpen && (
            <div
              role="menu"
              aria-label="Add Context"
              className="absolute bottom-full left-0 z-50 mb-2 w-52 rounded-xl border border-slate-700/90 bg-[#101012] p-1.5 text-xs text-slate-200 shadow-2xl"
            >
              <div className="px-2 py-1 text-[10px] font-medium text-slate-500">Add Context</div>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setAddContextMenuOpen(false);
                  imageFileInputRef.current?.click();
                }}
                className="flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left text-xs font-medium text-slate-200 transition-colors hover:bg-slate-800 cursor-pointer"
              >
                <Paperclip className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                <span>Files</span>
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setAddContextMenuOpen(false);
                  if (canSelectProject) {
                    onSelectProject();
                  } else {
                    setAddProjectModalOpen(true);
                  }
                }}
                className="flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left text-xs font-medium text-slate-200 transition-colors hover:bg-slate-800 cursor-pointer"
              >
                <Folder className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                <span>Folder</span>
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setAddContextMenuOpen(false);
                  const nextText = input.endsWith(' ') || !input ? `${input}@` : `${input} @`;
                  setMentionDismissed(false);
                  onInputChange(nextText);
                  setMentionCursorIndex(nextText.length);
                  window.setTimeout(() => {
                    chatInputRef.current?.focus();
                    chatInputRef.current?.setSelectionRange(nextText.length, nextText.length);
                  }, 20);
                }}
                className="flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left text-xs font-medium text-slate-200 transition-colors hover:bg-slate-800 cursor-pointer"
              >
                <AtSign className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                <span>Mentions</span>
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setAddContextMenuOpen(false);
                  const nextText = input.trim() ? input : '/';
                  setSlashDismissed(false);
                  onInputChange(nextText);
                  window.setTimeout(() => {
                    chatInputRef.current?.focus();
                    chatInputRef.current?.setSelectionRange(nextText.length, nextText.length);
                  }, 20);
                }}
                className="flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left text-xs font-medium text-slate-200 transition-colors hover:bg-slate-800 cursor-pointer"
              >
                <Terminal className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                <span>Actions</span>
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setAddContextMenuOpen(false);
                  workspaceLayout.setIsCollapsed(false);
                  workspaceLayout.setActiveTab('browser');
                }}
                className="flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left text-xs font-medium text-slate-200 transition-colors hover:bg-slate-800 cursor-pointer"
              >
                <Globe className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                <span>Browser</span>
              </button>
              {onOpenMcpSettings && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setAddContextMenuOpen(false);
                    onOpenMcpSettings();
                  }}
                  className="flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-xs font-medium text-slate-200 transition-colors hover:bg-slate-800 cursor-pointer"
                >
                  <span className="flex items-center gap-2.5">
                    <Plug className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                    <span>MCP / Tools</span>
                  </span>
                  <span className="text-[11px] font-medium text-sky-400">Set up</span>
                </button>
              )}
            </div>
          )}
        </div>
        <input
          ref={imageFileInputRef}
          type="file"
          accept="image/png,image/jpeg,image/webp,.pdf,.txt,.md,.json,.log"
          multiple
          className="hidden"
          onFocus={() => setComposerFocused(true)}
          onBlur={() => setComposerFocused(false)}
          onChange={(event) => {
            const files = Array.from(event.target.files || []);
            if (files.length > 0) {
              void handleAddImageFiles(files);
            }
            event.currentTarget.value = '';
          }}
        />
        {onSetExecutionMode && (
          <div
            data-testid="execution-mode-toggle"
            className="inline-flex shrink-0 items-center rounded-md border border-slate-700/80 bg-slate-900/90 p-0.5 text-[10px]"
          >
            <button
              type="button"
              aria-pressed={executionMode === 'local'}
              disabled={busy || streaming || Boolean(worktreePath)}
              title="Run directly in the local workspace (switch to Worktree for an isolated Git branch)"
              onClick={() => onSetExecutionMode('local')}
              className={`rounded px-2 py-1 font-medium transition-colors ${
                executionMode === 'local'
                  ? 'bg-slate-800 text-sky-300'
                  : 'text-slate-400 hover:text-slate-200'
              } disabled:opacity-50`}
            >
              Local
            </button>
            <button
              type="button"
              aria-pressed={executionMode === 'worktree'}
              disabled={!isGitRepo || busy || streaming || Boolean(worktreePath)}
              title={isGitRepo ? 'Run this conversation in an isolated Git worktree' : 'Requires a Git repository'}
              onClick={() => onSetExecutionMode('worktree')}
              className={`rounded px-2 py-1 font-medium transition-colors ${
                executionMode === 'worktree'
                  ? 'bg-violet-600/30 text-violet-200 border border-violet-500/40'
                  : 'text-slate-400 hover:text-slate-200'
              } disabled:cursor-not-allowed disabled:opacity-40`}
            >
              Worktree
            </button>
          </div>
        )}
        {onSetSandboxPermissionPreset && (
          <div ref={permissionMenuRef} className="relative shrink-0">
            <button
              type="button"
              data-testid="sandbox-permission-preset"
              aria-label="Sandbox permission preset"
              aria-haspopup="listbox"
              aria-expanded={permissionMenuOpen}
              title="Sandbox command approval preset (APPCONTAINER_JOB_CONTAINED · hostFallback: ZERO)"
              onClick={() => setPermissionMenuOpen((open) => !open)}
              className="ui-button-sm border border-slate-700/80 bg-[#101012] text-slate-300 hover:border-sky-500/50 hover:text-slate-100 cursor-pointer"
            >
              <span>
                {sandboxPermissionPreset === 'ask_every_time'
                  ? 'Ask'
                  : sandboxPermissionPreset === 'request_review'
                    ? 'Review'
                    : 'Auto RO'}
              </span>
              <ChevronDown className="h-3 w-3 text-slate-400" />
            </button>
            {permissionMenuOpen && (
              <div
                role="listbox"
                aria-label="Sandbox permission options"
                className="absolute bottom-full right-0 z-50 mb-1.5 w-32 rounded-lg border border-slate-700/90 bg-[#101012] p-1 shadow-2xl"
              >
                {([
                  { value: 'ask_every_time', label: 'Ask' },
                  { value: 'request_review', label: 'Review' },
                  { value: 'auto_readonly', label: 'Auto RO' },
                ] as const).map((opt) => {
                  const selected = sandboxPermissionPreset === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      onClick={() => {
                        onSetSandboxPermissionPreset(opt.value);
                        setPermissionMenuOpen(false);
                      }}
                      className={`flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-[11px] font-medium transition-colors cursor-pointer ${
                        selected
                          ? 'bg-slate-800 text-sky-300'
                          : 'text-slate-300 hover:bg-slate-800/70 hover:text-white'
                      }`}
                    >
                      <span>{opt.label}</span>
                      {selected && <Check className="h-3 w-3 text-sky-300" />}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}
        <button
          type="button"
          data-testid="composer-review-pill"
          onClick={() => {
            workspaceLayout.setIsCollapsed(false);
            workspaceLayout.setActiveTab('review');
          }}
          title="Open Review tab for staged or applied file diffs"
          className="ui-button-sm shrink-0 border border-slate-700/80 bg-[#101012] text-slate-300 hover:border-sky-500/50 hover:text-sky-200 cursor-pointer"
        >
          <span>Review</span>
          {((proposal?.files?.length || 0) + (appliedPatchLog?.length || 0)) > 0 && (
            <span className="rounded-full bg-sky-500/20 px-1.5 py-0.5 font-mono text-[10px] text-sky-300">
              {(proposal?.files?.length || 0) + (appliedPatchLog?.length || 0)}
            </span>
          )}
        </button>
        {(busy || streaming) && !awaitingProposalApproval
          ? (
            <div key="composer-stop-btn" className="flex shrink-0 items-center gap-1.5">
              {Boolean(input.trim() || composerAttachments.length > 0 || docAttachments.length > 0) && (
                <button
                  type="button"
                  data-testid="composer-queue-button"
                  aria-label="Queue message"
                  title="Queue message to send after agent finishes"
                  onClick={handleSendWithComments}
                  className="ui-button-sm border border-sky-500/50 bg-sky-500/15 text-sky-200 hover:bg-sky-500/25 cursor-pointer"
                >
                  Queue
                </button>
              )}
              <button
                type="button"
                data-testid="composer-stop-button"
                aria-label="Stop Coding Agent"
                onClick={onCancelRequest}
                className="shrink-0 rounded-[var(--radius-lg)] border border-rose-400/50 px-4 py-2 text-sm font-semibold text-rose-200 hover:bg-rose-500/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400 cursor-pointer"
              >
                Stop
              </button>
            </div>
          )
          : (
            <Fragment key="composer-send-group">
              {workflowCanResume && onContinueWorkflow && isTrustedDesktop && (
                <button
                  type="button"
                  onClick={onContinueWorkflow}
                  disabled={busy || proposalNeedsDecision}
                  aria-label="Continue investigation"
                  title="Continue the bounded investigation with its saved search and inspection state"
                  className="shrink-0 rounded-[var(--radius-lg)] border border-amber-400/60 bg-amber-500/10 px-3 py-2.5 text-xs font-semibold text-amber-200 transition hover:bg-amber-500/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 disabled:opacity-40"
                >
                  Continue investigation
                </button>
              )}
              {onExecuteWorkflow && isTrustedDesktop && (
                <button
                  type="button"
                  onClick={() => { if (input.trim()) void onExecuteWorkflow(input.trim()); }}
                  disabled={!input.trim() || busy || proposalNeedsDecision}
                  aria-label="Auto Workflow"
                  title={proposalNeedsDecision ? 'Approve, apply, or reject the pending proposal first.' : 'Execute end-to-end autonomous investigation and repair workflow'}
                  className="shrink-0 rounded-[var(--radius-lg)] border border-sky-400/60 bg-sky-500/10 px-3 py-2.5 text-xs font-semibold text-sky-200 transition hover:bg-sky-500/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 disabled:opacity-40"
                >
                  Auto Workflow
                </button>
              )}
              <button
                type="button"
                data-testid="composer-send-button"
                aria-label="Send Coding Agent message"
                onClick={handleSendWithComments}
                disabled={(!input.trim() && composerAttachments.length === 0 && docAttachments.length === 0) || (busy && !awaitingProposalApproval) || proposalNeedsDecision}
                title={proposalNeedsDecision ? 'Approve, apply, or reject the pending proposal first.' : (!input.trim() && composerAttachments.length === 0 && docAttachments.length === 0) ? 'Type a request first' : 'Send'}
                className="shrink-0 rounded-[var(--radius-lg)] bg-sky-400 px-4 py-2 text-sm font-semibold text-slate-950 transition hover:bg-sky-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-300 disabled:opacity-40"
              >
                {busy && !awaitingProposalApproval ? 'Working…' : 'Send'}
              </button>
            </Fragment>
          )}
        </div>
      </div>
      </div>
              </>
            )}
          </div>
        }
        dockArea={
          <Suspense fallback={DOCK_PANEL_FALLBACK}>
          <WorkspaceDock
            activeTab={workspaceLayout.activeTab}
            onSelectTab={workspaceLayout.setActiveTab}
            onOpenMcpSettings={onOpenMcpSettings}
            activeTaskCount={inboxTasks.length}
            recentTasks={inboxTasks.slice(0, 5).map((t) => t.title || t.projectName || 'Coding task')}
            subagentTasks={[
              ...(browserSubagentStatus && browserSubagentStatus.phase !== 'stopped'
                ? [{
                    id: `live-browser-${browserSubagentStatus.runId}`,
                    title: browserSubagentStatus.label || browserSubagentStatus.url || 'Browser Tester',
                    status: (browserSubagentStatus.phase === 'completed' ? 'completed' : browserSubagentStatus.phase === 'error' ? 'failed' : 'running') as 'running' | 'completed' | 'failed',
                    targetTab: 'browser' as const,
                  }]
                : []),
              ...workflowChecklist
                .filter((w) => Boolean(w.workerLabel))
                .map((w) => ({
                  id: `wf-${w.id}`,
                  title: `${w.workerLabel}: ${w.title}`,
                  status: (w.status === 'running' ? 'running' : w.status === 'failed' ? 'failed' : 'completed') as 'running' | 'completed' | 'failed',
                  targetTab: 'browser' as const,
                })),
              ...activity
                .filter((a) => 'action' in a && Boolean(a.action) && (a.action.tool === 'browser_test_url' || a.action.tool === 'delegate_subagent' || a.action.tool === 'parallel_swarm'))
                .slice(-8)
                .reverse()
                .map((a, idx) => {
                  const ev = a as Extract<CodingActivity, { action: unknown }>;
                  return {
                    id: `act-sub-${ev.executionId || idx}-${idx}`,
                    title: ev.action.target || ev.action.reason || ev.action.tool,
                    status: (ev.status === 'STARTED' ? 'running' : ev.status === 'FAILED' ? 'failed' : 'completed') as 'running' | 'completed' | 'failed',
                    targetTab: 'browser' as const,
                  };
                }),
            ]}
            backgroundTasks={[
              ...livePreviewTasks.map((srv) => ({
                id: srv.id,
                title: srv.command || 'Preview server',
                subtitle: srv.port ? `:${srv.port}` : undefined,
                status: srv.status,
                targetTab: 'browser' as const,
                onStop: srv.status === 'running' ? () => { void stopLivePreviewTask(srv.projectRoot); } : undefined,
              })),
              ...activity
                .filter((a) => 'action' in a && Boolean(a.action) && (a.action.tool === 'start_local_preview_server' || a.action.tool === 'execute_workspace_commands'))
                .slice(-12)
                .reverse()
                .map((a, idx) => {
                  const ev = a as Extract<CodingActivity, { action: unknown }>;
                  return {
                    id: `act-bg-${ev.executionId || idx}-${idx}`,
                    title: ev.action.target || ev.action.reason || ev.action.tool,
                    status: (ev.status === 'STARTED' ? 'running' : ev.status === 'FAILED' ? 'failed' : 'completed') as 'running' | 'completed' | 'failed',
                    targetTab: 'terminal' as const,
                  };
                }),
              ...inboxTasks.map((t) => ({
                id: `inbox-${t.id}`,
                title: t.title || t.projectName || 'Coding task',
                subtitle: t.projectName,
                status: (t.status === 'running' ? 'running' : t.status === 'failed' ? 'failed' : 'completed') as 'running' | 'completed' | 'failed',
                targetTab: 'history' as const,
                onClick: () => onFocusInboxTask?.(t),
                onStop: t.status === 'running' && onCancelRunByProjectKey ? () => onCancelRunByProjectKey(t.runKey) : undefined,
              })),
            ]}
            previewUrl={previewUrl}
            projectRoot={worktreePath || projectRoot}
            browserSubagentStatus={browserSubagentStatus}
            browserSubagentFrame={browserSubagentFrame}
            onStopBrowserSubagent={onStopBrowserSubagent}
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
                    worktreePath,
                    onSelectTab: fileViewer.selectTab,
                    onCloseTab: fileViewer.closeTab,
                    onCloseAllTabs: fileViewer.closeAllTabs,
                    onRetry: fileViewer.retryActiveFile,
                    onFileSaved: fileViewer.markTabSaved,
                  }}
                />
              ) : (
                <div className="rounded-lg border border-dashed border-slate-700 p-6 text-center text-xs text-slate-500">
                  No project attached. Mention or select a project to inspect files.
                </div>
              )
            }
            viewerContent={
              <Suspense fallback={DOCK_PANEL_FALLBACK}>
                <WorkspaceFileViewerPanel
                  openTabs={fileViewer.openTabs}
                  activeTab={fileViewer.activeTab}
                  projectRoot={projectRoot}
                  worktreePath={worktreePath}
                  targetLine={viewerTargetLine}
                  onSelectTab={fileViewer.selectTab}
                  onCloseTab={fileViewer.closeTab}
                  onCloseAllTabs={fileViewer.closeAllTabs}
                  onRetry={fileViewer.retryActiveFile}
                  onBackToTools={() => workspaceLayout.setActiveTab('home')}
                  onRequestFileEdit={handleRequestFileEdit}
                  onOpenFileAtLine={handleOpenFileAtLine}
                  onFileSaved={fileViewer.markTabSaved}
                  onSubmitInlineDiffProposal={onSubmitInlineDiffProposal
                    ? async (fp, diff, summary) => {
                        await onSubmitInlineDiffProposal(fp, diff, summary);
                        workspaceLayout.setActiveTab('review');
                      }
                    : undefined}
                  diffFiles={
                    (streamingDiffPreview && !proposal) || awaitingProposalApproval
                      ? (streamingDiffPreview?.files || proposal?.files)
                      : undefined
                  }
                  isStreamingDiff={Boolean(streamingDiffPreview && !proposal)}
                  proposalState={proposal?.state || null}
                  proposalBusy={busy}
                  canUndoProposal={proposal?.state === 'completed'}
                  onApproveProposal={onApproveProposal}
                  onUndoProposal={onUndoProposal}
                  onAcceptHunk={onAcceptHunk
                    ? async (fp, idx) => {
                        await onAcceptHunk(fp, idx);
                        void fileViewer.refreshFile(fp);
                      }
                    : undefined}
                  onRejectHunk={onRejectHunk}
                />
              </Suspense>
            }
            terminalContent={
              projectRoot ? (
                <div className="h-full w-full flex-1 flex flex-col min-h-0 min-w-0 relative">
                  <Suspense fallback={DOCK_PANEL_FALLBACK}>
                    <WorkspaceTerminalPanel
                      activity={activity}
                      projectRoot={projectRoot}
                      projectStatus={projectStatus}
                      brokerStatus={brokerStatus}
                      onSynchronizeBroker={onSynchronizeBroker}
                      onPreviewReady={setPreviewUrl}
                      onFixWithAi={(promptText) => {
                        onInputChange(promptText);
                        if (workspaceLayout.isExpanded) {
                          workspaceLayout.setIsExpanded(false);
                        }
                        requestAnimationFrame(() => chatInputRef.current?.focus());
                      }}
                      agentTerminalEntries={agentTerminalEntries}
                      agentTerminalRunSeq={agentTerminalRunSeq}
                      onClearAgentTerminalEntries={onClearAgentTerminalEntries}
                      forceAgentTabSignal={forceAgentTabSignal}
                    />
                  </Suspense>
                </div>
              ) : (
                <div className="rounded-lg border border-dashed border-slate-700 p-6 text-center text-xs text-slate-500">
                  Workspace terminal requires an attached project.
                </div>
              )
            }
            problemsContent={
              <Suspense fallback={DOCK_PANEL_FALLBACK}>
                <WorkspaceProblemsPanel
                  projectRoot={projectRoot}
                  refreshKey={`${projectStatus || ''}:${appliedPatchLog?.length || 0}:${proposal?.id || ''}`}
                  priorityFiles={[
                    ...fileViewer.openTabs.map((tab) => tab.path),
                    ...(proposal?.files || []).map((file) => file.path),
                  ]}
                  onOpenProblemFile={(targetFilePath) => {
                    void fileViewer.openFile(targetFilePath);
                    workspaceLayout.setActiveTab('viewer');
                  }}
                  onBackToTools={() => workspaceLayout.setActiveTab('home')}
                />
              </Suspense>
            }
            debugContent={
              <Suspense fallback={DOCK_PANEL_FALLBACK}>
                <WorkspaceDebugPanel
                  projectRoot={projectRoot}
                  activeFilePath={fileViewer.activeTab?.path || null}
                  onBackToTools={() => workspaceLayout.setActiveTab('home')}
                />
              </Suspense>
            }
            historyContent={
              <div className="space-y-3">
                {interruptedTask && projectRoot && interruptedTask.projectRoot === projectRoot && (
                  <section className="border-b border-amber-500/30 pb-3 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <h4 className="text-xs font-semibold text-amber-300">Interrupted Background Task</h4>
                      <button
                        type="button"
                        onClick={() => {
                          setInterruptedTask(null);
                          try { window.localStorage.removeItem('aiha.coding.backgroundQueue.v1'); } catch { /* ignore */ }
                        }}
                        className="text-[10px] text-slate-400 hover:text-slate-200"
                      >
                        Dismiss
                      </button>
                    </div>
                    <p className="text-[11px] font-mono text-slate-200 truncate">{interruptedTask.prompt}</p>
                    <button
                      type="button"
                      onClick={() => {
                        onInputChange(interruptedTask.prompt);
                        setInterruptedTask(null);
                        try { window.localStorage.removeItem('aiha.coding.backgroundQueue.v1'); } catch { /* ignore */ }
                      }}
                      className="rounded border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-200 hover:bg-amber-500/25"
                    >
                      Load into Prompt
                    </button>
                  </section>
                )}
                {externalMcpSummary && (
                  <section className="border-b border-slate-800/80 pb-3 space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <h4 className="text-xs font-semibold text-cyan-300">External MCP Servers</h4>
                      <span className="text-[10px] text-slate-400">
                        {externalMcpSummary.serverCount} servers · {externalMcpSummary.toolCount} tools
                      </span>
                    </div>
                    <p className="text-[10px] font-mono text-slate-500 truncate">
                      {externalMcpSummary.configPath || 'No .ai-help-agent/mcp.json configured'}
                    </p>
                  </section>
                )}
                {projectRoot && typeof window.electronAPI?.listDeveloperWorktrees === 'function' && (
                  <section className="border-b border-slate-800/80 pb-3 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <h4 className="text-xs font-semibold text-violet-300">
                        Swarm Worktrees ({swarmWorktrees.length})
                      </h4>
                      <div className="flex items-center gap-1.5">
                        {typeof window.electronAPI?.pushDeveloperGit === 'function' && (
                          <button
                            type="button"
                            onClick={() => void handleGitPush()}
                            disabled={busy || streaming}
                            className="rounded border border-sky-500/40 bg-sky-500/10 px-2 py-0.5 text-[10px] font-medium text-sky-200 hover:bg-sky-500/20 disabled:opacity-40"
                          >
                            Push / PR
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => void handleCreateSwarmWorktree()}
                          disabled={busy || streaming}
                          className="rounded border border-violet-500/40 bg-violet-500/10 px-2 py-0.5 text-[10px] font-medium text-violet-200 hover:bg-violet-500/20 disabled:opacity-40"
                        >
                          + Worktree
                        </button>
                        <button
                          type="button"
                          onClick={() => void refreshSwarmWorktrees()}
                          className="rounded border border-slate-700 bg-slate-800/80 px-2 py-0.5 text-[10px] text-slate-300 hover:text-white"
                        >
                          Refresh
                        </button>
                      </div>
                    </div>
                    {gitPushNotice && (
                      <div className="rounded-lg border border-sky-500/30 bg-sky-950/30 px-2.5 py-1.5 text-[11px] text-sky-200 break-all">
                        {gitPushNotice}
                      </div>
                    )}
                    {worktreeStatusNotice && (
                      <div
                        className={`rounded-lg border px-2.5 py-1.5 text-[11px] ${
                          worktreeStatusNotice.clean
                            ? 'border-emerald-500/30 bg-emerald-950/30 text-emerald-200'
                            : 'border-amber-500/40 bg-amber-950/30 text-amber-200'
                        }`}
                      >
                        <p>{worktreeStatusNotice.message}</p>
                        {worktreeStatusNotice.conflictedFiles && worktreeStatusNotice.conflictedFiles.length > 0 && (
                          <p className="mt-1 font-mono text-[10px] text-rose-300">
                            Conflicts: {worktreeStatusNotice.conflictedFiles.join(', ')}
                          </p>
                        )}
                      </div>
                    )}
                    {swarmWorktrees.length === 0 ? (
                      <p className="text-[11px] text-slate-500">
                        No persistent worker branches active under .ai-help-agent/worktrees/.
                      </p>
                    ) : (
                      <div className="space-y-1.5 max-h-44 overflow-y-auto">
                        {swarmWorktrees.map((wt) => (
                          <div
                            key={wt.worktreePath}
                            className="flex flex-col gap-1.5 rounded-lg border border-slate-800 bg-slate-950/60 px-2.5 py-2 text-[11px]"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-mono text-slate-200 truncate">{wt.slug}</span>
                              <span className="text-[10px] text-slate-400 shrink-0">
                                {wt.changedCount} changed
                              </span>
                            </div>
                            <div className="flex flex-wrap items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => void handleCheckSwarmWorktree(wt.worktreePath)}
                                className="rounded border border-sky-500/40 bg-sky-500/10 px-2 py-0.5 text-[10px] font-medium text-sky-200 hover:bg-sky-500/20"
                              >
                                Check Conflicts
                              </button>
                              {onSubmitInlineDiffProposal && wt.changedCount > 0 && (
                                <button
                                  type="button"
                                  onClick={() => void handleStageSwarmWorktreeDiff(wt.worktreePath)}
                                  disabled={busy || streaming}
                                  className="rounded border border-emerald-500/40 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-medium text-emerald-200 hover:bg-emerald-500/20 disabled:opacity-40"
                                >
                                  Stage for Approval
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => void handleRemoveSwarmWorktree(wt.worktreePath)}
                                disabled={busy || streaming}
                                className="rounded border border-rose-500/30 bg-rose-500/10 px-2 py-0.5 text-[10px] font-medium text-rose-200 hover:bg-rose-500/20 disabled:opacity-40"
                              >
                                Remove
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </section>
                )}
                {diskCheckpoints.length > 0 && (
                  <section className="border-b border-slate-800/80 pb-3 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <h4 className="text-xs font-semibold text-emerald-300">
                        Conversation Snapshots ({diskCheckpoints.length})
                      </h4>
                      <span className="text-[10px] text-slate-400">
                        Time-travel file &amp; chat restore
                      </span>
                    </div>
                    <div className="space-y-1.5 max-h-40 overflow-y-auto">
                      {diskCheckpoints.slice(0, 8).map((cp) => (
                        <div
                          key={cp.id}
                          className="flex items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-950/60 px-2.5 py-1.5 text-[11px]"
                        >
                          <div className="min-w-0">
                            <p className="font-mono text-slate-200 truncate">{cp.label}</p>
                            <p className="text-[10px] text-slate-500">
                              Turn {cp.turnIndex} · {cp.fileCount} files{cp.createdAt ? ` · ${new Date(cp.createdAt).toLocaleTimeString()}` : ''}
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() => void handleRestoreCheckpoint(cp)}
                            disabled={busy || streaming}
                            className="shrink-0 rounded border border-emerald-500/40 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-medium text-emerald-200 hover:bg-emerald-500/20 disabled:opacity-40"
                          >
                            Restore
                          </button>
                        </div>
                      ))}
                    </div>
                  </section>
                )}
                {appliedPatchLog && appliedPatchLog.length > 0 && (
                  <section className="border-b border-slate-800/80 pb-3 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <h4 className="text-xs font-semibold text-sky-300">
                        Workspace Checkpoints ({appliedPatchLog.length})
                      </h4>
                      <span className="text-[10px] text-slate-400">
                        Per-proposal snapshot rollback
                      </span>
                    </div>
                    <div className="space-y-1.5 max-h-40 overflow-y-auto">
                      {[...appliedPatchLog].reverse().slice(0, 8).map((checkpoint, cpIdx) => (
                        <div
                          key={`${checkpoint.proposalId || 'cp'}-${checkpoint.appliedAt || cpIdx}-${cpIdx}`}
                          className="flex items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-950/60 px-2.5 py-1.5 text-[11px]"
                        >
                          <div className="min-w-0">
                            <p className="font-mono text-slate-200 truncate">
                              {checkpoint.files.join(', ') || checkpoint.proposalId || 'Workspace patch'}
                            </p>
                            <p className="text-[10px] text-slate-500">
                              {checkpoint.state}{checkpoint.appliedAt ? ` · ${new Date(checkpoint.appliedAt).toLocaleTimeString()}` : ''}
                            </p>
                          </div>
                          {checkpoint.proposalId && checkpoint.state === 'completed' && (
                            <button
                              type="button"
                              onClick={() => {
                                if (proposal?.id && checkpoint.proposalId === proposal.id) {
                                  onUndoProposal();
                                } else if (window.electronAPI?.undoDeveloperProposal && checkpoint.proposalId) {
                                  void window.electronAPI.undoDeveloperProposal(checkpoint.proposalId);
                                }
                              }}
                              disabled={busy || streaming}
                              className="shrink-0 rounded border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[10px] font-medium text-amber-200 hover:bg-amber-500/20 disabled:opacity-40"
                            >
                              Restore checkpoint
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  </section>
                )}
                <section className="space-y-2" data-testid="background-tasks-history">
                  <div className="flex items-center justify-between gap-2">
                    <h4 className="text-xs font-semibold text-sky-300">
                      Background Tasks ({inboxTasks.length})
                    </h4>
                    <span className="text-[10px] text-slate-400">
                      Active & recent tasks
                    </span>
                  </div>
                  {inboxTasks.length === 0 ? (
                    <p className="rounded-lg border border-slate-800/80 bg-slate-950/40 px-3 py-2 text-[11px] text-slate-500">
                      No background tasks recorded yet.
                    </p>
                  ) : (
                    <div className="space-y-1.5 max-h-72 overflow-y-auto">
                      {inboxTasks.map((task) => (
                        <div
                          key={task.id}
                          onClick={() => onFocusInboxTask?.(task)}
                          className="flex items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-950/60 px-2.5 py-1.5 text-[11px] hover:border-slate-700 hover:bg-slate-900/70 cursor-pointer transition-colors"
                        >
                          <div className="min-w-0 flex-1">
                            <p className="font-medium text-slate-200 truncate">{task.title || 'Coding task'}</p>
                            <p className="text-[10px] text-slate-500 truncate">{task.projectName}</p>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <span
                              className={`rounded px-1.5 py-0.5 font-mono text-[10px] uppercase ${
                                task.status === 'running'
                                  ? 'bg-sky-500/20 text-sky-300'
                                  : task.status === 'failed'
                                    ? 'bg-rose-500/20 text-rose-300'
                                    : task.status === 'needs_approval' || task.status === 'ready_for_review'
                                      ? 'bg-amber-500/20 text-amber-300'
                                      : 'bg-emerald-500/20 text-emerald-300'
                              }`}
                            >
                              {task.status.replace(/_/g, ' ')}
                            </span>
                            {task.status === 'running' && onCancelRunByProjectKey && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onCancelRunByProjectKey(task.runKey);
                                }}
                                className="rounded border border-rose-500/40 bg-rose-500/10 px-1.5 py-0.5 text-[10px] text-rose-200 hover:bg-rose-500/20"
                              >
                                Stop
                              </button>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </section>
                {typeof window !== 'undefined' && Boolean(window.electronAPI?.listDeveloperTaskHistory) && (
                  <Suspense fallback={DOCK_PANEL_FALLBACK}>
                    <TaskActivityPanel
                      projectRoot={projectRoot}
                      activeTaskId={proposal?.id}
                    />
                  </Suspense>
                )}
              </div>
            }
            previewContent={
              <Suspense fallback={DOCK_PANEL_FALLBACK}>
                <WorkspaceBrowserPreviewPanel
                  projectRoot={projectRoot}
                  detectedUrl={previewUrl}
                />
              </Suspense>
            }
            reviewContent={
              <Suspense fallback={DOCK_PANEL_FALLBACK}>
                <WorkspaceReviewDiffPanel
                  projectRoot={projectRoot}
                  worktreePath={worktreePath}
                  isGitRepo={isGitRepo}
                  proposal={proposal}
                  streamingDiffPreview={streamingDiffPreview}
                  onApplySelectedHunks={onApplySelectedHunks}
                  applyBusy={busy}
                  onAddComment={handleAddReviewComment}
                />
              </Suspense>
            }
            artifactsContent={
              <Suspense fallback={DOCK_PANEL_FALLBACK}>
                <WorkspaceArtifactsPanel
                  artifacts={conversationArtifacts}
                  activeArtifactId={activeArtifactId}
                  onSelectArtifact={setActiveArtifactId}
                  comments={reviewComments}
                  onAddComment={handleAddReviewComment}
                  onProceedPlan={handleProceedPlan}
                  busy={busy || streaming}
                />
              </Suspense>
            }
            memoryCount={memoryCount}
            memoryContent={
              <Suspense fallback={DOCK_PANEL_FALLBACK}>
                <WorkspaceMemoryPanel
                  projectRoot={worktreePath || projectRoot}
                  onEntriesCountChange={setMemoryCount}
                />
              </Suspense>
            }
            artifactCount={conversationArtifacts.length}
            modifiedFiles={(proposal?.files || []).map((f) => {
              let additions = 0;
              let deletions = 0;
              for (const line of f.lines) {
                if (line.startsWith('+') && !line.startsWith('+++')) additions += 1;
                else if (line.startsWith('-') && !line.startsWith('---')) deletions += 1;
              }
              return { path: f.path, additions, deletions };
            })}
            reviewSummary={
              proposal?.files?.length
                ? {
                    filesCount: proposal.files.length,
                    totalAdditions: proposal.files.reduce(
                      (sum, f) => sum + f.lines.filter((l) => l.startsWith('+') && !l.startsWith('+++')).length,
                      0,
                    ),
                    totalDeletions: proposal.files.reduce(
                      (sum, f) => sum + f.lines.filter((l) => l.startsWith('-') && !l.startsWith('---')).length,
                      0,
                    ),
                  }
                : null
            }
            onOpenModifiedFile={(fp) => {
              void handleOpenFileAtLine(fp);
            }}
          />
          </Suspense>
        }
      />
      {addProjectModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Add project folder path"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-[1px]"
          onClick={(e) => {
            if (e.target === e.currentTarget && !busy) setAddProjectModalOpen(false);
          }}
        >
          <form
            onSubmit={(e) => void handleSubmitAddProjectModal(e)}
            className="w-full max-w-md rounded-xl border border-slate-700 bg-[#101012] p-4 text-xs text-slate-200 shadow-2xl space-y-3"
          >
            <div className="flex items-center justify-between gap-2">
              <h4 className="text-sm font-semibold text-sky-300">Add Workspace Project</h4>
              <button
                type="button"
                aria-label="Close add project dialog"
                onClick={() => setAddProjectModalOpen(false)}
                className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="text-[11px] text-slate-400">
              Enter a local project directory path to add it to your workspace list without replacing existing projects.
            </p>
            <input
              ref={addProjectInputRef}
              type="text"
              aria-label="Project directory path"
              value={addProjectPathInput}
              onChange={(e) => setAddProjectPathInput(e.target.value)}
              placeholder="C:\Users\Admin\Downloads\MyProject"
              className="w-full rounded-md border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-slate-100 placeholder-slate-500 outline-none focus:border-sky-400"
            />
            {addProjectModalError && (
              <p role="alert" className="text-[11px] text-rose-400">{addProjectModalError}</p>
            )}
            <div className="flex items-center justify-between gap-2 pt-1">
              <button
                type="button"
                onClick={() => {
                  setAddProjectModalOpen(false);
                  onSelectProject();
                }}
                className="rounded-md border border-slate-700 bg-slate-800/70 px-2.5 py-1.5 text-[11px] font-medium text-slate-200 hover:border-sky-400 hover:text-white cursor-pointer"
              >
                Browse Folder…
              </button>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setAddProjectModalOpen(false)}
                  className="rounded-md px-2.5 py-1.5 text-[11px] text-slate-400 hover:bg-slate-800 hover:text-white cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busy || streaming}
                  className="rounded-md bg-sky-500 px-3 py-1.5 text-[11px] font-semibold text-slate-950 hover:bg-sky-400 disabled:opacity-40 cursor-pointer"
                >
                  {busy ? 'Attaching…' : 'Add Project'}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}
      {quickOpenOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Quick Open workspace file"
          data-testid="quick-open-modal"
          className="fixed inset-0 z-50 flex items-start justify-center bg-black/70 pt-16 p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) setQuickOpenOpen(false);
          }}
        >
          {(() => {
            const seenQo = new Set<string>();
            const allFiles: string[] = [];
            const addQo = (p: string) => {
              const clean = String(p || '').replace(/\\/g, '/').replace(/^\.\//, '');
              if (clean && !seenQo.has(clean)) {
                seenQo.add(clean);
                allFiles.push(clean);
              }
            };
            for (const tab of fileViewer.openTabs) addQo(tab.path);
            for (const pf of proposal?.files || []) addQo(pf.path);
            for (const ap of appliedPatchLog || []) {
              for (const fp of ap.files || []) addQo(fp);
            }
            const dirPref = path && path !== '.' ? `${path.replace(/\\/g, '/').replace(/\/$/, '')}/` : '';
            for (const ent of directory || []) {
              if (ent.type === 'file') addQo(`${dirPref}${ent.name}`);
            }
            const qLow = quickOpenQuery.trim().toLowerCase();
            const matches = allFiles.filter((fp) => !qLow || fp.toLowerCase().includes(qLow)).slice(0, 40);
            return (
              <div className="w-full max-w-lg rounded-xl border border-slate-700 bg-[#101012] shadow-2xl overflow-hidden">
                <div className="flex items-center gap-2 border-b border-slate-800 px-3 py-2.5">
                  <Search className="h-4 w-4 text-sky-400 shrink-0" />
                  <input
                    ref={quickOpenInputRef}
                    type="text"
                    aria-label="Quick Open file filter"
                    value={quickOpenQuery}
                    onChange={(e) => {
                      setQuickOpenQuery(e.target.value);
                      setQuickOpenIndex(0);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') {
                        e.preventDefault();
                        setQuickOpenOpen(false);
                      } else if (e.key === 'ArrowDown') {
                        e.preventDefault();
                        setQuickOpenIndex((idx) => (matches.length ? (idx + 1) % matches.length : 0));
                      } else if (e.key === 'ArrowUp') {
                        e.preventDefault();
                        setQuickOpenIndex((idx) => (matches.length ? (idx - 1 + matches.length) % matches.length : 0));
                      } else if (e.key === 'Enter') {
                        e.preventDefault();
                        const chosen = matches[quickOpenIndex] || matches[0];
                        if (chosen) {
                          setQuickOpenOpen(false);
                          void handleOpenFileAtLine(chosen, 1);
                        }
                      }
                    }}
                    placeholder="Quick Open file... (Ctrl+P)"
                    className="flex-1 bg-transparent text-xs text-slate-100 placeholder-slate-500 outline-none"
                  />
                  <button
                    type="button"
                    aria-label="Close quick open"
                    onClick={() => setQuickOpenOpen(false)}
                    className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
                <div className="max-h-72 overflow-y-auto p-1.5 space-y-0.5">
                  {matches.length === 0 ? (
                    <p className="px-3 py-4 text-center text-xs text-slate-500">No matching files found.</p>
                  ) : (
                    matches.map((fp, idx) => (
                      <button
                        key={`qo:${fp}`}
                        type="button"
                        onClick={() => {
                          setQuickOpenOpen(false);
                          void handleOpenFileAtLine(fp, 1);
                        }}
                        className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs font-mono cursor-pointer ${
                          idx === quickOpenIndex ? 'bg-sky-500/20 text-sky-200' : 'text-slate-300 hover:bg-slate-800/80'
                        }`}
                      >
                        <span className="truncate">{fp}</span>
                      </button>
                    ))
                  )}
                </div>
              </div>
            );
          })()}
        </div>
      )}
      {quickSwitcherOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Quick project switcher"
          className="fixed inset-0 z-50 flex items-start justify-center bg-black/60 pt-20 p-4 backdrop-blur-[1px]"
          onClick={(e) => {
            if (e.target === e.currentTarget) setQuickSwitcherOpen(false);
          }}
        >
          <div className="w-full max-w-lg rounded-xl border border-slate-700 bg-[#101012] shadow-2xl overflow-hidden">
            <div className="flex items-center gap-2 border-b border-slate-800 px-3 py-2.5">
              <Search className="h-4 w-4 text-sky-400 shrink-0" />
              <input
                ref={quickSwitcherInputRef}
                type="text"
                aria-label="Search workspace projects"
                value={quickSwitcherQuery}
                onChange={(e) => {
                  setQuickSwitcherQuery(e.target.value);
                  setQuickSwitcherIndex(0);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.preventDefault();
                    setQuickSwitcherOpen(false);
                  } else if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    setQuickSwitcherIndex((idx) => (
                      quickSwitcherProjects.length ? (idx + 1) % quickSwitcherProjects.length : 0
                    ));
                  } else if (e.key === 'ArrowUp') {
                    e.preventDefault();
                    setQuickSwitcherIndex((idx) => (
                      quickSwitcherProjects.length ? (idx - 1 + quickSwitcherProjects.length) % quickSwitcherProjects.length : 0
                    ));
                  } else if (e.key === 'Enter') {
                    e.preventDefault();
                    const chosen = quickSwitcherProjects[quickSwitcherIndex] || quickSwitcherProjects[0];
                    if (chosen) {
                      setQuickSwitcherOpen(false);
                      setExpandedProjects((prev) => ({ ...prev, [normalizeProjectRoot(chosen.root)]: true }));
                      onSwitchProject?.(chosen.root);
                    }
                  }
                }}
                placeholder="Search projects, files, or past conversations... (Ctrl+Shift+K)"
                className="flex-1 bg-transparent text-xs text-slate-100 placeholder-slate-500 outline-none"
              />
              <button
                type="button"
                aria-label="Close quick switcher"
                onClick={() => setQuickSwitcherOpen(false)}
                className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            <div className="max-h-80 overflow-y-auto p-1.5 space-y-1">
              {quickSwitcherProjects.length === 0 && quickSwitcherFileResults.length === 0 && quickSwitcherConvResults.length === 0 ? (
                <p className="px-3 py-4 text-center text-xs text-slate-500">
                  No matching projects, files, or conversations found.
                </p>
              ) : (
                <>
                  {quickSwitcherProjects.map((project, idx) => {
                    const key = normalizeProjectRoot(project.root);
                    const isActive = sameProjectRoot(project.root, projectRoot);
                    const isAttaching = Boolean(attachingProjectRoot && sameProjectRoot(attachingProjectRoot, project.root));
                    const isSelected = idx === quickSwitcherIndex;
                    const isAuthorized = isTrustedDesktop
                      || devBrowserAccess
                      || Boolean(authorizedBrowserRoots?.some((r) => sameProjectRoot(r, project.root)));
                    const rowRun = projectRunStates[key];
                    const rowRunning = Boolean(rowRun?.streaming || rowRun?.busy || (isActive && (busy || streaming)));
                    const rowNeedsApproval = Boolean(rowRun?.needsApproval || (isActive && Boolean(pendingPermissionPrompt)));
                    return (
                      <button
                        key={key}
                        type="button"
                        disabled={!isAuthorized || isAttaching}
                        onClick={() => {
                          if (!isAuthorized || isAttaching) return;
                          setQuickSwitcherOpen(false);
                          setExpandedProjects((prev) => ({ ...prev, [key]: true }));
                          onSwitchProject?.(project.root);
                        }}
                        className={`flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-xs transition-colors ${
                          isSelected
                            ? 'bg-sky-500/20 text-white'
                            : 'text-slate-300 hover:bg-slate-800/70 hover:text-white'
                        } disabled:opacity-40 cursor-pointer`}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5 font-medium truncate">
                            <Folder className={`h-3.5 w-3.5 shrink-0 ${isActive ? 'text-sky-400' : 'text-slate-400'}`} />
                            <span className="truncate">{project.name}</span>
                          </div>
                          <p className="truncate font-mono text-[10px] text-slate-500 mt-0.5">{project.root}</p>
                        </div>
                        <div className="flex shrink-0 items-center gap-1">
                          {rowNeedsApproval && (
                            <span className="rounded border border-amber-500/50 bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-amber-300">
                              Needs Approval
                            </span>
                          )}
                          {rowRunning && (
                            <span className="inline-flex items-center gap-1 rounded border border-emerald-500/45 bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-300">
                              <Loader2 className="h-2.5 w-2.5 animate-spin" />
                              <span>Running</span>
                            </span>
                          )}
                          {isActive && (
                            <span className="rounded border border-sky-500/40 bg-sky-500/10 px-1.5 py-0.5 text-[10px] font-semibold text-sky-300">
                              Viewing
                            </span>
                          )}
                        </div>
                      </button>
                    );
                  })}
                  {quickSwitcherQuery.trim().length > 0 && quickSwitcherFileResults.length > 0 && (
                    <div className="mt-1 border-t border-slate-800/90 pt-1.5 space-y-1">
                      <p className="px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                        Files &amp; Code ({quickSwitcherFileResults.length})
                      </p>
                      {quickSwitcherFileResults.map((match, matchIdx) => (
                        <button
                          key={`qs-file-${match.path}-${match.line}-${matchIdx}`}
                          type="button"
                          onClick={() => {
                            setQuickSwitcherOpen(false);
                            void handleOpenFileAtLine(match.path, match.line);
                          }}
                          className="flex w-full items-start justify-between gap-2 rounded-lg px-3 py-1.5 text-left text-xs text-slate-300 transition-colors hover:bg-slate-800/70 hover:text-white cursor-pointer"
                        >
                          <div className="min-w-0 flex-1">
                            <p className="truncate font-mono text-[11px] text-sky-300">{match.path}</p>
                            {match.text && (
                              <p className="truncate font-mono text-[10px] text-slate-500 mt-0.5">{match.text.trim()}</p>
                            )}
                          </div>
                          <span className="shrink-0 whitespace-nowrap font-mono text-[10px] text-slate-500">
                            L{match.line}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                  {quickSwitcherQuery.trim().length > 0 && quickSwitcherConvResults.length > 0 && (
                    <div className="mt-1 border-t border-slate-800/90 pt-1.5 space-y-1">
                      <p className="px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                        Conversations ({quickSwitcherConvResults.length})
                      </p>
                      {quickSwitcherConvResults.map((match) => {
                        const existingConv = conversations.find((c) => c.id === match.id);
                        return (
                          <button
                            key={`qs-conv-${match.id}`}
                            type="button"
                            disabled={busy || streaming}
                            onClick={() => {
                              setQuickSwitcherOpen(false);
                              setShowAllMessages(false);
                              onRestoreConversation(existingConv || {
                                id: match.id,
                                title: match.title || 'Coding Task',
                                messages: [],
                                updatedAt: match.updatedAt,
                                projectRoot: match.projectRoot ?? null,
                              });
                            }}
                            className="flex w-full items-start justify-between gap-2 rounded-lg px-3 py-1.5 text-left text-xs text-slate-300 transition-colors hover:bg-slate-800/70 hover:text-white disabled:opacity-40 cursor-pointer"
                          >
                            <div className="min-w-0 flex-1">
                              <p className="truncate font-medium text-slate-200">{match.title || 'Coding Task'}</p>
                              {match.snippet && (
                                <p className="truncate text-[10px] text-slate-500 mt-0.5">{match.snippet}</p>
                              )}
                            </div>
                            <span className="shrink-0 whitespace-nowrap text-[10px] text-slate-500">
                              {match.messageCount} msgs · {formatRelativeTime(match.updatedAt)}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
