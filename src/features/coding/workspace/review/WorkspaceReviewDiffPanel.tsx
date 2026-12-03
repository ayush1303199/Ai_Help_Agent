import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
  buildSelectiveUnifiedDiff,
  parseDiffHunks,
  type DeveloperDiffFile,
} from '../../codingDiff';
import {
  inspectWorkspaceDiff,
  calculateDiffStats,
  type GitInspectionResult,
} from './workspaceGitService';

export interface WorkspaceReviewDiffPanelProps {
  projectRoot?: string | null;
  proposal?: {
    id?: string;
    state?: string;
    workflowApproval?: unknown;
    browserBroker?: unknown;
    files?: DeveloperDiffFile[];
    raw?: string;
    envelope?: {
      diffPreview?: string;
    };
  } | null;
  streamingDiffPreview?: {
    raw: string;
    files: DeveloperDiffFile[];
    isFinal: boolean;
    updatedAt: number;
  } | null;
  onApplySelectedHunks?: (rawDiff: string) => void;
  applyBusy?: boolean;
  onCommit?: () => void;
  onRefresh?: () => void;
}

export interface ReviewChangedFile {
  path: string;
  fileName: string;
  dirPath: string;
  extension: string;
  operation: 'modify' | 'create' | 'delete' | 'rename' | 'delete_directory';
  additions: number;
  deletions: number;
  lines: string[];
}

function getFileExtension(path: string): string {
  const parts = path.split('.');
  if (parts.length <= 1) return 'FILE';
  const ext = parts.pop()?.toUpperCase() || 'FILE';
  return ext.length > 4 ? ext.slice(0, 4) : ext;
}

function getFileBadgeColor(ext: string): { bg: string; text: string; border: string } {
  switch (ext.toLowerCase()) {
    case 'js':
    case 'jsx':
    case 'cjs':
    case 'mjs':
      return { bg: 'bg-amber-500/10', text: 'text-amber-400', border: 'border-amber-500/30' };
    case 'ts':
    case 'tsx':
      return { bg: 'bg-blue-500/10', text: 'text-blue-400', border: 'border-blue-500/30' };
    case 'py':
      return { bg: 'bg-emerald-500/10', text: 'text-emerald-400', border: 'border-emerald-500/30' };
    case 'css':
    case 'scss':
      return { bg: 'bg-purple-500/10', text: 'text-purple-400', border: 'border-purple-500/30' };
    case 'json':
      return { bg: 'bg-yellow-500/10', text: 'text-yellow-300', border: 'border-yellow-500/30' };
    case 'md':
      return { bg: 'bg-slate-500/10', text: 'text-slate-300', border: 'border-slate-500/30' };
    default:
      return { bg: 'bg-slate-800', text: 'text-slate-400', border: 'border-slate-700' };
  }
}

export function WorkspaceReviewDiffPanel({
  projectRoot,
  proposal,
  streamingDiffPreview = null,
  onApplySelectedHunks,
  applyBusy = false,
  onRefresh,
}: WorkspaceReviewDiffPanelProps) {
  const [scope, setScope] = useState<'uncommitted' | 'staged'>('uncommitted');
  const [rejectedHunkIds, setRejectedHunkIds] = useState<Set<string>>(() => new Set());
  const [diffResult, setDiffResult] = useState<GitInspectionResult>({
    source: 'empty',
    rawDiff: '',
    files: [],
    summary: { totalAdditions: 0, totalDeletions: 0, filesCount: 0 },
  });
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [expandedFiles, setExpandedFiles] = useState<Record<string, boolean>>({});
  const [commitOpen, setCommitOpen] = useState<boolean>(false);
  const [commitMessage, setCommitMessage] = useState<string>('');
  const [commitBusy, setCommitBusy] = useState<boolean>(false);
  const [commitNotice, setCommitNotice] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  // Request generation ref to prevent stale async responses and race conditions across project switching
  const requestGenRef = useRef<number>(0);
  const currentProjectRef = useRef<string | null | undefined>(projectRoot);
  const currentScopeRef = useRef<'uncommitted' | 'staged'>(scope);
  const currentProposalRef = useRef(proposal);

  useEffect(() => {
    currentProjectRef.current = projectRoot;
  }, [projectRoot]);

  useEffect(() => {
    currentScopeRef.current = scope;
  }, [scope]);

  useEffect(() => {
    currentProposalRef.current = proposal;
  }, [proposal]);

  // Function to load git diff or fall back to proposal diff via workspaceGitService
  const loadDiff = useCallback(async () => {
    const thisGen = ++requestGenRef.current;
    const thisRoot = projectRoot;
    const thisScope = scope;
    const thisProposal = proposal;
    setIsLoading(true);

    try {
      const result = await inspectWorkspaceDiff({
        scope: thisScope,
        projectRoot: thisRoot,
        proposal: thisProposal,
      });

      // Guard against stale response if another request was launched or project/scope/proposal changed
      if (
        thisGen !== requestGenRef.current ||
        currentProjectRef.current !== thisRoot ||
        currentScopeRef.current !== thisScope ||
        currentProposalRef.current !== thisProposal
      ) {
        return;
      }

      setDiffResult(result);
    } finally {
      // Only the active generation is allowed to clear loading state
      if (
        thisGen === requestGenRef.current &&
        currentProjectRef.current === thisRoot &&
        currentScopeRef.current === thisScope &&
        currentProposalRef.current === thisProposal
      ) {
        setIsLoading(false);
      }
    }
  }, [scope, projectRoot, proposal]);

  useEffect(() => {
    loadDiff();

    return () => {
      // Increment request gen on unmount or project change to invalidate pending async fetches
      requestGenRef.current += 1;
    };
  }, [loadDiff]);

  const isStreamingPreview = Boolean(
    streamingDiffPreview
      && streamingDiffPreview.files.length > 0
      && (!proposal || diffResult.source === 'empty'),
  );

  const activeSourceFiles = useMemo<DeveloperDiffFile[]>(() => {
    if (isStreamingPreview && streamingDiffPreview) {
      return streamingDiffPreview.files;
    }
    return diffResult.files;
  }, [diffResult.files, isStreamingPreview, streamingDiffPreview]);

  useEffect(() => {
    setRejectedHunkIds(new Set());
  }, [proposal?.id, proposal?.raw, streamingDiffPreview?.raw]);

  // Parse diff files into UI presentation models
  const changedFiles = useMemo<ReviewChangedFile[]>(() => {
    return activeSourceFiles.map((f) => {
      const normalizedPath = f.path.replace(/\\/g, '/');
      const segments = normalizedPath.split('/');
      const fileName = segments.pop() || normalizedPath;
      const dirPath = segments.join('/');
      const ext = getFileExtension(fileName);
      const stats = calculateDiffStats(f.lines);

      return {
        path: normalizedPath,
        fileName,
        dirPath,
        extension: ext,
        operation: f.operation,
        additions: stats.additions,
        deletions: stats.deletions,
        lines: f.lines,
      };
    });
  }, [activeSourceFiles]);

  const canSelectHunks = Boolean(
    !isStreamingPreview
      && proposal?.state === 'awaiting_approval'
      && !proposal?.workflowApproval
      && !proposal?.browserBroker
      && onApplySelectedHunks
      && changedFiles.length > 0,
  );

  const selectiveDiff = useMemo(() => {
    if (!canSelectHunks) return null;
    return buildSelectiveUnifiedDiff(activeSourceFiles, rejectedHunkIds);
  }, [activeSourceFiles, canSelectHunks, rejectedHunkIds]);

  const orderedSelectableHunks = useMemo(() => {
    if (!canSelectHunks) return [];
    return parseDiffHunks(
      changedFiles.map((file) => ({
        path: file.path,
        operation: file.operation,
        lines: file.lines,
      })),
    );
  }, [canSelectHunks, changedFiles]);

  const [focusedHunkIndex, setFocusedHunkIndex] = useState<number>(0);

  useEffect(() => {
    setFocusedHunkIndex((prev) => {
      if (orderedSelectableHunks.length === 0) return 0;
      return Math.max(0, Math.min(prev, orderedSelectableHunks.length - 1));
    });
  }, [orderedSelectableHunks.length]);

  const toggleHunkDecision = useCallback((hunkId: string, accept: boolean) => {
    setRejectedHunkIds((prev) => {
      const next = new Set(prev);
      if (accept) {
        next.delete(hunkId);
      } else {
        next.add(hunkId);
      }
      return next;
    });
  }, []);

  const focusedHunkId = orderedSelectableHunks[focusedHunkIndex]?.id || null;

  const handlePanelKeyDown = useCallback((event: React.KeyboardEvent<HTMLDivElement>) => {
    if (!canSelectHunks || orderedSelectableHunks.length === 0) return;
    const target = event.target as HTMLElement | null;
    if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return;

    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      if (selectiveDiff && selectiveDiff.acceptedHunks > 0 && onApplySelectedHunks && !applyBusy) {
        event.preventDefault();
        onApplySelectedHunks(selectiveDiff.rawDiff);
      }
      return;
    }
    const key = event.key.toLowerCase();
    if (key === 'j' || event.key === 'ArrowDown') {
      event.preventDefault();
      const nextIdx = Math.min(orderedSelectableHunks.length - 1, focusedHunkIndex + 1);
      setFocusedHunkIndex(nextIdx);
      const nextHunk = orderedSelectableHunks[nextIdx];
      if (nextHunk) {
        setExpandedFiles((prev) => ({ ...prev, [nextHunk.filePath]: true }));
      }
      return;
    }
    if (key === 'k' || event.key === 'ArrowUp') {
      event.preventDefault();
      const nextIdx = Math.max(0, focusedHunkIndex - 1);
      setFocusedHunkIndex(nextIdx);
      const nextHunk = orderedSelectableHunks[nextIdx];
      if (nextHunk) {
        setExpandedFiles((prev) => ({ ...prev, [nextHunk.filePath]: true }));
      }
      return;
    }
    const activeHunk = orderedSelectableHunks[focusedHunkIndex];
    if (!activeHunk) return;
    if (key === 'y' || event.key === 'Tab') {
      event.preventDefault();
      toggleHunkDecision(activeHunk.id, true);
    } else if (key === 'n' || event.key === 'Backspace') {
      event.preventDefault();
      toggleHunkDecision(activeHunk.id, false);
    }
  }, [
    applyBusy,
    canSelectHunks,
    focusedHunkIndex,
    onApplySelectedHunks,
    orderedSelectableHunks,
    selectiveDiff,
    toggleHunkDecision,
  ]);

  // Expand all by default if there are few files
  useEffect(() => {
    if (changedFiles.length === 0) return;
    setExpandedFiles((prev) => {
      if (Object.keys(prev).length > 0) return prev;
      const initial: Record<string, boolean> = {};
      changedFiles.forEach((file, idx) => {
        initial[file.path] = idx === 0; // expand the first one by default
      });
      return initial;
    });
  }, [changedFiles]);

  const toggleExpand = (filePath: string) => {
    setExpandedFiles((prev) => ({
      ...prev,
      [filePath]: !prev[filePath],
    }));
  };

  const totalAdditions = useMemo(() => {
    return changedFiles.reduce((acc, f) => acc + f.additions, 0);
  }, [changedFiles]);

  const totalDeletions = useMemo(() => {
    return changedFiles.reduce((acc, f) => acc + f.deletions, 0);
  }, [changedFiles]);

  return (
    <div
      tabIndex={0}
      onKeyDown={handlePanelKeyDown}
      aria-label="Review changes panel (J/K navigate hunks, Y accept, N skip, Ctrl+Enter apply)"
      className="h-full flex flex-col min-h-0 bg-[#0d0f12] text-slate-200 select-none outline-none focus-visible:ring-1 focus-visible:ring-sky-500/40"
    >
      {/* 1. Header Toolbar matching Antigravity Review dock */}
      <div className="flex items-center justify-between px-3 py-2 border-b border-slate-800/80 bg-[#0a0c10] shrink-0 gap-2">
        <div className="flex items-center gap-2.5">
          {/* Branch / Status Selector */}
          <div className="relative">
            <select
              value={scope}
              onChange={(e) => setScope(e.target.value as 'uncommitted' | 'staged')}
              className="appearance-none bg-slate-900 border border-slate-700/80 hover:border-slate-600 text-xs font-medium text-slate-200 rounded px-2.5 py-1 pr-6 cursor-pointer focus:outline-none focus:ring-1 focus:ring-sky-500/50"
            >
              <option value="uncommitted">Uncommitted</option>
              <option value="staged">Staged Changes (Disabled)</option>
            </select>
            <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-[10px] text-slate-400">
              ▼
            </span>
          </div>

          {/* Aggregate Diff Badge (+additions -deletions) */}
          <div className="flex items-center gap-1.5 text-xs font-mono font-medium">
            <span className="text-emerald-400">+{totalAdditions}</span>
            <span className="text-rose-400">-{totalDeletions}</span>
          </div>

          {/* Diff Data Source Label */}
          {isStreamingPreview && (
            <span className="text-[10px] bg-sky-500/15 text-sky-300 border border-sky-500/35 px-2 py-0.5 rounded font-mono animate-pulse">
              {streamingDiffPreview?.isFinal ? 'Staged diff ready' : 'Live streaming diff'}
            </span>
          )}
          {!isStreamingPreview && diffResult.source === 'git' && (
            <span className="text-[10px] bg-emerald-500/10 text-emerald-300 border border-emerald-500/30 px-2 py-0.5 rounded font-mono">
              Git working tree
            </span>
          )}
          {!isStreamingPreview && diffResult.source === 'proposal' && (
            <span className="text-[10px] bg-amber-500/10 text-amber-300 border border-amber-500/30 px-2 py-0.5 rounded font-mono">
              Proposal preview
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          {canSelectHunks && orderedSelectableHunks.length > 0 && (
            <span
              className="hidden xl:inline text-[10px] text-slate-500 font-mono mr-1"
              title="Keyboard shortcuts inside diff panel"
            >
              J/K nav · Y accept · N skip · Ctrl+Enter apply
            </span>
          )}
          {canSelectHunks && selectiveDiff && onApplySelectedHunks && (
            <button
              type="button"
              disabled={applyBusy || selectiveDiff.acceptedHunks === 0}
              onClick={() => onApplySelectedHunks(selectiveDiff.rawDiff)}
              title="Approve and verify the selected diff hunks through the Developer Agent pipeline"
              className="flex items-center gap-1 px-2.5 py-1 bg-emerald-600/90 hover:bg-emerald-500 text-white text-xs font-medium rounded transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
            >
              <span>
                Fast Apply ({selectiveDiff.acceptedHunks}/{selectiveDiff.totalHunks} hunks)
              </span>
            </button>
          )}
          {/* Refresh Diff Button */}
          <button
            type="button"
            onClick={() => {
              loadDiff();
              onRefresh?.();
            }}
            disabled={isLoading}
            title="Refresh changes"
            className="p-1 rounded text-slate-400 hover:text-slate-200 hover:bg-slate-800 transition-colors disabled:opacity-40"
          >
            <svg
              className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin text-sky-400' : ''}`}
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M21 2v6h-6" />
              <path d="M3 12a9 9 0 0 1 15-6.7L21 8" />
              <path d="M3 22v-6h6" />
              <path d="M21 12a9 9 0 0 1-15 6.7L3 16" />
            </svg>
          </button>

          {/* Gated Git Commit Action (Desktop confirmation required in main.cjs) */}
          {diffResult.source === 'git' && changedFiles.length > 0 && typeof window !== 'undefined' && window.electronAPI?.commitDeveloperGit ? (
            <button
              type="button"
              disabled={commitBusy}
              onClick={() => {
                setCommitNotice(null);
                setCommitOpen((prev) => !prev);
              }}
              title="Stage and commit working tree changes with native desktop confirmation"
              className="flex items-center gap-1 px-3 py-1 bg-sky-600/90 hover:bg-sky-500 text-white text-xs font-medium rounded transition-colors disabled:opacity-40"
            >
              <span>{commitOpen ? 'Close Commit' : 'Commit...'}</span>
            </button>
          ) : (
            <button
              type="button"
              disabled
              title="Commit becomes available once working tree has uncommitted Git changes on desktop."
              className="flex items-center gap-1 px-3 py-1 bg-slate-800 border border-slate-700 text-slate-400 text-xs font-medium rounded cursor-not-allowed opacity-75"
            >
              <span>{changedFiles.length === 0 ? 'Working Tree Clean' : 'Commit (Proposal Only)'}</span>
            </button>
          )}
        </div>
      </div>

      {commitOpen && (
        <form
          onSubmit={async (event) => {
            event.preventDefault();
            const clean = commitMessage.trim();
            if (!clean || commitBusy || !window.electronAPI?.commitDeveloperGit) return;
            setCommitBusy(true);
            setCommitNotice(null);
            try {
              const res = await window.electronAPI.commitDeveloperGit({ message: clean });
              if (res?.cancelled) {
                setCommitNotice({ kind: 'error', text: res.reason || 'Commit cancelled.' });
              } else {
                setCommitMessage('');
                setCommitOpen(false);
                setCommitNotice({ kind: 'success', text: `Committed: ${clean}` });
                await loadDiff();
                onRefresh?.();
              }
            } catch (err) {
              setCommitNotice({ kind: 'error', text: err instanceof Error ? err.message : String(err) });
            } finally {
              setCommitBusy(false);
            }
          }}
          className="flex flex-wrap items-center gap-2 border-b border-slate-800/80 bg-[#121620] px-3 py-2 text-xs shrink-0"
        >
          <input
            type="text"
            value={commitMessage}
            onChange={(event) => setCommitMessage(event.target.value)}
            placeholder="Commit message (e.g. fix: resolve auth token validation)…"
            disabled={commitBusy}
            className="flex-1 min-w-[200px] rounded border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs text-slate-100 placeholder:text-slate-500 outline-none focus:border-sky-500"
          />
          <button
            type="submit"
            disabled={!commitMessage.trim() || commitBusy}
            className="rounded bg-emerald-600 px-3 py-1 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-40"
          >
            {commitBusy ? 'Committing…' : 'Stage & Commit'}
          </button>
          <button
            type="button"
            disabled={commitBusy}
            onClick={() => setCommitOpen(false)}
            className="rounded border border-slate-700 px-2.5 py-1 text-xs text-slate-300 hover:bg-slate-800"
          >
            Cancel
          </button>
        </form>
      )}
      {commitNotice && (
        <div
          className={`border-b px-3 py-1.5 text-[11px] shrink-0 ${
            commitNotice.kind === 'success'
              ? 'border-emerald-500/30 bg-emerald-950/30 text-emerald-200'
              : 'border-rose-500/30 bg-rose-950/30 text-rose-200'
          }`}
        >
          {commitNotice.text}
        </div>
      )}

      {/* 2. Files List and Diff View */}
      <div className="flex-1 overflow-y-auto min-h-0 divide-y divide-slate-800/60 font-sans">
        {scope === 'staged' ? (
          <div className="flex flex-col items-center justify-center p-8 text-center text-slate-500 space-y-2">
            <div className="text-xs font-medium text-slate-400">Staged diff inspection unavailable</div>
            <div className="text-[11px] max-w-xs text-slate-500">
              `git diff --cached` is disabled under verified process isolation. Only approved proposal changes or working tree diffs are inspected.
            </div>
          </div>
        ) : changedFiles.length === 0 ? (
          <div className="flex flex-col items-center justify-center p-8 text-center text-slate-500 space-y-2">
            <svg className="w-8 h-8 opacity-40" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
              <path strokeLinecap="round" strokeLinejoin="round" d="M9 12.75L11.25 15 15 9.75M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
            </svg>
            <div className="text-xs font-medium text-slate-400">
              {diffResult.source === 'blocked' ? 'Git inspection unavailable' : 'Working tree clean'}
            </div>
            <div className="text-[11px] max-w-xs text-slate-500">
              {diffResult.statusMessage || 'No uncommitted changes or pending proposal diffs in this project workspace.'}
            </div>
          </div>
        ) : (
          changedFiles.map((file) => {
            const isExpanded = !!expandedFiles[file.path];
            const badge = getFileBadgeColor(file.extension);

            return (
              <div key={file.path} className="flex flex-col bg-[#0d0f12]">
                {/* File Header Row */}
                <div
                  onClick={() => toggleExpand(file.path)}
                  className="flex items-center justify-between px-3 py-2 hover:bg-slate-800/40 cursor-pointer transition-colors group select-none"
                >
                  <div className="flex items-center gap-2 min-w-0 flex-1 pr-2">
                    {/* Extension Badge */}
                    <span
                      className={`px-1.5 py-0.5 rounded text-[10px] font-mono font-semibold uppercase border ${badge.bg} ${badge.text} ${badge.border} shrink-0`}
                    >
                      {file.extension}
                    </span>

                    {/* File Name & Directory */}
                    <div className="flex items-baseline gap-1.5 truncate text-xs">
                      <span className="font-medium text-slate-200 group-hover:text-white truncate">
                        {file.fileName}
                      </span>
                      {file.dirPath && (
                        <span className="text-[11px] text-slate-500 truncate">
                          {file.dirPath}
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Right side: Additions/Deletions + Chevron */}
                  <div className="flex items-center gap-2 shrink-0 text-xs font-mono">
                    <span className="text-emerald-400 font-medium">+{file.additions}</span>
                    <span className="text-rose-400 font-medium">-{file.deletions}</span>
                    <span className="text-slate-500 group-hover:text-slate-300 transition-transform">
                      {isExpanded ? (
                        <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                          <polyline points="6 9 12 15 18 9" />
                        </svg>
                      ) : (
                        <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                          <polyline points="9 18 15 12 9 6" />
                        </svg>
                      )}
                    </span>
                  </div>
                </div>

                {/* Diff Hunk Content */}
                {isExpanded && (
                  <div className="border-t border-slate-800/60 bg-[#080a0d] overflow-x-auto text-[11px] font-mono leading-relaxed select-text py-1">
                    {file.lines.length === 0 ? (
                      <div className="px-4 py-2 text-slate-500 italic text-[11px]">
                        {file.operation === 'delete_directory'
                          ? 'Directory removed'
                          : 'No line diff available for this file.'}
                      </div>
                    ) : canSelectHunks ? (
                      (() => {
                        const fileHunks = parseDiffHunks([
                          {
                            path: file.path,
                            operation: file.operation,
                            lines: file.lines,
                          },
                        ]);
                        if (fileHunks.length === 0) {
                          return <DiffHunkLines lines={file.lines} />;
                        }
                        return fileHunks.map((hunk) => {
                          const isSkipped = rejectedHunkIds.has(hunk.id);
                          const isFocused = focusedHunkId === hunk.id;
                          return (
                            <div
                              key={hunk.id}
                              onClick={() => {
                                const idx = orderedSelectableHunks.findIndex((item) => item.id === hunk.id);
                                if (idx >= 0) setFocusedHunkIndex(idx);
                              }}
                              className={`border-b border-slate-800/40 last:border-b-0 ${isSkipped ? 'opacity-45' : ''} ${
                                isFocused ? 'ring-1 ring-inset ring-sky-400/50 bg-sky-950/15' : ''
                              }`}
                            >
                              <div className="flex items-center justify-between gap-2 px-3 py-1 bg-slate-900/60 border-y border-slate-800/50 text-[10px]">
                                <span className="text-sky-300/90 font-mono truncate">
                                  Hunk {hunk.hunkIndex + 1} · {hunk.header}
                                </span>
                                <div className="flex items-center gap-1 shrink-0">
                                  <span className="text-emerald-400">+{hunk.additions}</span>
                                  <span className="text-rose-400 mr-1">-{hunk.deletions}</span>
                                  <button
                                    type="button"
                                    onClick={() => toggleHunkDecision(hunk.id, true)}
                                    className={`px-1.5 py-0.5 rounded font-sans text-[10px] font-medium transition-colors ${
                                      !isSkipped
                                        ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                                        : 'text-slate-400 hover:text-slate-200 border border-slate-700/60'
                                    }`}
                                  >
                                    Accept
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => toggleHunkDecision(hunk.id, false)}
                                    className={`px-1.5 py-0.5 rounded font-sans text-[10px] font-medium transition-colors ${
                                      isSkipped
                                        ? 'bg-rose-500/20 text-rose-300 border border-rose-500/40'
                                        : 'text-slate-400 hover:text-slate-200 border border-slate-700/60'
                                    }`}
                                  >
                                    Skip
                                  </button>
                                </div>
                              </div>
                              <DiffHunkLines lines={[hunk.header, ...hunk.lines]} />
                            </div>
                          );
                        });
                      })()
                    ) : (
                      <DiffHunkLines lines={file.lines} />
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}

/**
 * Renders unified diff lines with calculated line numbers, red deletion backgrounds,
 * green addition backgrounds, and clean code font styling.
 */
function DiffHunkLines({ lines }: { lines: string[] }) {
  let oldLine = 1;
  let newLine = 1;

  return (
    <div className="table w-full border-collapse">
      {lines.map((line, idx) => {
        // Hunk Header: @@ -oldStart,oldCount +newStart,newCount @@
        if (line.startsWith('@@')) {
          const match = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
          if (match) {
            oldLine = parseInt(match[1], 10);
            newLine = parseInt(match[2], 10);
          }
          return (
            <div
              key={idx}
              className="table-row bg-sky-950/20 text-sky-400/80 select-none py-0.5 border-y border-sky-900/30"
            >
              <div className="table-cell px-2 text-right text-[10px] text-sky-500/50 w-10">...</div>
              <div className="table-cell px-2 text-right text-[10px] text-sky-500/50 w-10">...</div>
              <div className="table-cell px-3 text-[11px] font-medium py-0.5 whitespace-pre">
                {line}
              </div>
            </div>
          );
        }

        // Deletion Line: -
        if (line.startsWith('-') && !line.startsWith('---')) {
          const currentOld = oldLine;
          oldLine += 1;
          return (
            <div
              key={idx}
              className="table-row bg-rose-500/15 hover:bg-rose-500/25 transition-colors text-rose-200"
            >
              <div className="table-cell px-2 text-right text-[10px] text-rose-400/60 w-10 select-none border-r border-rose-500/20">
                {currentOld}
              </div>
              <div className="table-cell px-2 text-right text-[10px] text-transparent w-10 select-none border-r border-rose-500/20">
                &nbsp;
              </div>
              <div className="table-cell px-3 py-0.5 whitespace-pre font-mono">
                {line}
              </div>
            </div>
          );
        }

        // Addition Line: +
        if (line.startsWith('+') && !line.startsWith('+++')) {
          const currentNew = newLine;
          newLine += 1;
          return (
            <div
              key={idx}
              className="table-row bg-emerald-500/15 hover:bg-emerald-500/25 transition-colors text-emerald-200"
            >
              <div className="table-cell px-2 text-right text-[10px] text-transparent w-10 select-none border-r border-emerald-500/20">
                &nbsp;
              </div>
              <div className="table-cell px-2 text-right text-[10px] text-emerald-400/60 w-10 select-none border-r border-emerald-500/20">
                {currentNew}
              </div>
              <div className="table-cell px-3 py-0.5 whitespace-pre font-mono">
                {line}
              </div>
            </div>
          );
        }

        // Context Line: " " or header
        if (line.startsWith(' ')) {
          const currentOld = oldLine;
          const currentNew = newLine;
          oldLine += 1;
          newLine += 1;
          return (
            <div
              key={idx}
              className="table-row hover:bg-slate-800/30 transition-colors text-slate-300"
            >
              <div className="table-cell px-2 text-right text-[10px] text-slate-600 w-10 select-none border-r border-slate-800">
                {currentOld}
              </div>
              <div className="table-cell px-2 text-right text-[10px] text-slate-600 w-10 select-none border-r border-slate-800">
                {currentNew}
              </div>
              <div className="table-cell px-3 py-0.5 whitespace-pre font-mono">
                {line}
              </div>
            </div>
          );
        }

        // Other metadata line
        return (
          <div key={idx} className="table-row text-slate-500 select-none">
            <div className="table-cell px-2 text-right text-[10px] text-transparent w-10">&nbsp;</div>
            <div className="table-cell px-2 text-right text-[10px] text-transparent w-10">&nbsp;</div>
            <div className="table-cell px-3 py-0.5 whitespace-pre font-mono">{line}</div>
          </div>
        );
      })}
    </div>
  );
}
