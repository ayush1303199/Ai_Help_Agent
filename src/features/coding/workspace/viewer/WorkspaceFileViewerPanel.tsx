import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createUnifiedDiffFromStrings, parseDiffHunks, type DeveloperDiffFile } from '../../codingDiff';
import { runtimeConfig } from '../../../../config/runtimeConfig';
import { codingFetch } from '../../codingTransport';
import type { WorkspaceViewerTab } from './useWorkspaceFileViewer';
import {
  CodeMirrorReadOnlyViewer,
  type GhostSuggestionState,
  type InlineSelectionRange,
} from './CodeMirrorReadOnlyViewer';

export interface WorkspaceFileViewerPanelProps {
  openTabs: WorkspaceViewerTab[];
  activeTab: WorkspaceViewerTab | null;
  projectRoot?: string | null;
  worktreePath?: string | null;
  targetLine?: number | null;
  onSelectTab: (path: string) => void;
  onCloseTab: (path: string) => void;
  onCloseAllTabs: () => void;
  onRetry: () => void;
  onBackToTools?: () => void;
  onRequestFileEdit?: (filePath: string) => void;
  onOpenFileAtLine?: (filePath: string, line?: number) => void | Promise<void>;
  onSubmitInlineDiffProposal?: (filePath: string, rawDiff: string, summary?: string) => Promise<void> | void;
  onFileSaved?: (filePath: string, nextContent: string) => void;
  diffFiles?: DeveloperDiffFile[];
  isStreamingDiff?: boolean;
  proposalState?: string | null;
  proposalBusy?: boolean;
  canUndoProposal?: boolean;
  onApproveProposal?: () => void;
  onUndoProposal?: () => void;
  onAcceptHunk?: (filePath: string, hunkIndex: number) => Promise<void> | void;
  onRejectHunk?: (filePath: string, hunkIndex: number) => void;
}

function normalizeViewerPath(value: string): string {
  return String(value || '').replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
}

export interface NesSuggestionState {
  hasEdit: boolean;
  targetLine: number;
  originalLine: string;
  suggestedLine: string;
  reason: string;
  nextFilePath?: string;
  nextTargetLine?: number;
  jumpReason?: string;
}

export interface ActiveFileProblemItem {
  filePath: string;
  line: number;
  column: number;
  severity: 'error' | 'warning';
  message: string;
}

export function WorkspaceFileViewerPanel({
  openTabs,
  activeTab,
  projectRoot = null,
  worktreePath = null,
  targetLine = null,
  onSelectTab,
  onCloseTab,
  onCloseAllTabs,
  onRetry,
  onBackToTools,
  onRequestFileEdit,
  onOpenFileAtLine,
  onSubmitInlineDiffProposal,
  onFileSaved,
  diffFiles,
  isStreamingDiff = false,
  proposalState = null,
  proposalBusy = false,
  canUndoProposal = false,
  onApproveProposal,
  onUndoProposal,
  onAcceptHunk,
  onRejectHunk,
}: WorkspaceFileViewerPanelProps) {
  const [copied, setCopied] = useState<boolean>(false);
  const [wrapLines, setWrapLines] = useState<boolean>(true);
  const [showInlineDiff, setShowInlineDiff] = useState<boolean>(true);
  const [splitDiffMode, setSplitDiffMode] = useState<boolean>(false);
  const [editableDraft, setEditableDraft] = useState<boolean>(false);
  const [draftContent, setDraftContent] = useState<string>('');
  const [ghostSuggestion, setGhostSuggestion] = useState<GhostSuggestionState | null>(null);
  const [nesSuggestion, setNesSuggestion] = useState<NesSuggestionState | null>(null);
  const [inlineEditOpen, setInlineEditOpen] = useState<boolean>(false);
  const [inlineEditInstruction, setInlineEditInstruction] = useState<string>('');
  const [inlineSelection, setInlineSelection] = useState<InlineSelectionRange | null>(null);
  const [renameOpen, setRenameOpen] = useState<boolean>(false);
  const [renameOldName, setRenameOldName] = useState<string>('');
  const [renameNewName, setRenameNewName] = useState<string>('');
  const [renamePreviewSummary, setRenamePreviewSummary] = useState<string | null>(null);
  const [activeFileProblems, setActiveFileProblems] = useState<ActiveFileProblemItem[]>([]);
  const [dismissedHunkKeys, setDismissedHunkKeys] = useState<Record<string, boolean>>({});
  const [expandedHunkKeys, setExpandedHunkKeys] = useState<Record<string, boolean>>({});
  const [breakpointsByFile, setBreakpointsByFile] = useState<Record<string, number[]>>({});
  const [streamingInlineDiff, setStreamingInlineDiff] = useState<string>('');
  const [inlineBusy, setInlineBusy] = useState<boolean>(false);
  const [inlineError, setInlineError] = useState<string | null>(null);
  const [savingFile, setSavingFile] = useState<boolean>(false);
  const [saveBadge, setSaveBadge] = useState<{ ok: boolean; label: string } | null>(null);
  const fimTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setEditableDraft(false);
    setDraftContent(activeTab?.content || '');
    setGhostSuggestion(null);
    setNesSuggestion(null);
    setInlineEditOpen(false);
    setInlineEditInstruction('');
    setInlineSelection(null);
    setRenameOpen(false);
    setRenamePreviewSummary(null);
    setInlineError(null);
    setSaveBadge(null);
    if (fimTimerRef.current !== null) {
      window.clearTimeout(fimTimerRef.current);
      fimTimerRef.current = null;
    }
    // Reset editor draft only when the active file path changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab?.path]);

  useEffect(() => {
    if (!editableDraft) {
      setDraftContent(activeTab?.content || '');
    }
  }, [activeTab?.content, editableDraft]);

  useEffect(() => {
    if (!projectRoot || !activeTab?.path || activeTab.loading || activeTab.error || activeTab.isBinary) {
      setActiveFileProblems([]);
      return undefined;
    }
    let cancelled = false;
    const loadProblems = async () => {
      try {
        if (typeof window !== 'undefined' && typeof window.electronAPI?.getWorkspaceProblems === 'function') {
          const res = await window.electronAPI.getWorkspaceProblems({ files: [activeTab.path] });
          if (!cancelled && res && Array.isArray(res.problems) && res.problems.length > 0) {
            setActiveFileProblems(res.problems.slice(0, 12));
            return;
          }
        }
        const backendRes = await codingFetch(
          `${runtimeConfig.services.http.baseUrl}/api/coding/diagnostics?projectRoot=${encodeURIComponent(projectRoot)}&filePath=${encodeURIComponent(activeTab.path)}`,
        );
        if (backendRes.ok) {
          const json = (await backendRes.json()) as { problems?: ActiveFileProblemItem[] };
          if (!cancelled && Array.isArray(json.problems) && json.problems.length > 0) {
            setActiveFileProblems(json.problems.slice(0, 12));
            return;
          }
        }
        const liveRes = await codingFetch(`${runtimeConfig.services.http.baseUrl}/api/coding/file-diagnostics`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            projectRoot,
            path: activeTab.path,
            content: activeTab.content,
          }),
        });
        if (!liveRes.ok) return;
        const liveJson = (await liveRes.json()) as {
          diagnostics?: Array<{ line?: number; column?: number; severity?: 'error' | 'warning'; message?: string }>;
        };
        if (!cancelled && Array.isArray(liveJson.diagnostics)) {
          setActiveFileProblems(
            liveJson.diagnostics.slice(0, 12).map((d) => ({
              filePath: activeTab.path,
              line: Number(d.line || 1),
              column: Number(d.column || 1),
              severity: d.severity === 'warning' ? 'warning' : 'error',
              message: String(d.message || 'Diagnostic issue'),
            })),
          );
        }
      } catch {
        if (!cancelled) setActiveFileProblems([]);
      }
    };
    void loadProblems();
    return () => {
      cancelled = true;
    };
  }, [projectRoot, activeTab?.path, activeTab?.content, activeTab?.loading, activeTab?.error, activeTab?.isBinary]);

  useEffect(() => {
    return () => {
      if (fimTimerRef.current !== null) {
        window.clearTimeout(fimTimerRef.current);
      }
    };
  }, []);

  const requestInlineFim = useCallback(async (context: { prefix: string; suffix: string; pos: number }) => {
    if (!activeTab?.path) return;
    try {
      const response = await codingFetch(`${runtimeConfig.services.http.baseUrl}/api/coding/inline-complete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          filePath: activeTab.path,
          prefix: context.prefix,
          suffix: context.suffix,
        }),
      });
      if (!response.ok) return;
      const data = (await response.json()) as { ok?: boolean; completion?: string };
      const suggestionText = typeof data.completion === 'string' ? data.completion : '';
      if (suggestionText.trim()) {
        setGhostSuggestion({ pos: context.pos, text: suggestionText });
      }
    } catch {
      // silent fallback when offline or provider not configured
    }
  }, [activeTab?.path]);

  const requestNextEdit = useCallback(async (contentText: string, cursorPos: number) => {
    if (!activeTab?.path) return;
    const cursorLine = Math.max(1, contentText.slice(0, cursorPos).split(/\r?\n/).length);
    try {
      const response = await codingFetch(`${runtimeConfig.services.http.baseUrl}/api/coding/next-edit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectRoot,
          filePath: activeTab.path,
          content: contentText,
          cursorLine,
          diagnostics: activeFileProblems,
          recentEdit: contentText !== (activeTab.content || '') ? contentText.slice(Math.max(0, cursorPos - 300), cursorPos + 300) : '',
        }),
      });
      if (!response.ok) return;
      const data = (await response.json()) as {
        hasEdit?: boolean;
        targetLine?: number;
        originalLine?: string;
        suggestedLine?: string;
        reason?: string;
        nextFilePath?: string;
        nextTargetLine?: number;
        jumpReason?: string;
      };
      if (
        (data.hasEdit && typeof data.targetLine === 'number' && typeof data.suggestedLine === 'string')
        || (data.nextFilePath && typeof data.nextTargetLine === 'number')
      ) {
        setNesSuggestion({
          hasEdit: Boolean(data.hasEdit),
          targetLine: typeof data.targetLine === 'number' ? data.targetLine : cursorLine,
          originalLine: String(data.originalLine || ''),
          suggestedLine: String(data.suggestedLine || ''),
          reason: String(data.reason || data.jumpReason || 'Predicted next edit'),
          nextFilePath: data.nextFilePath,
          nextTargetLine: data.nextTargetLine,
          jumpReason: data.jumpReason,
        });
      }
    } catch {
      // silent fallback when offline
    }
  }, [activeFileProblems, activeTab?.content, activeTab?.path, projectRoot]);

  const handleApplyNesSuggestion = useCallback(() => {
    if (!nesSuggestion || !activeTab) return;
    if (nesSuggestion.hasEdit) {
      const baseText = editableDraft ? draftContent : activeTab.content;
      const lines = baseText.split(/\r?\n/);
      const idx = nesSuggestion.targetLine - 1;
      if (idx >= 0 && idx < lines.length) {
        lines[idx] = nesSuggestion.suggestedLine;
        setEditableDraft(true);
        setDraftContent(lines.join('\n'));
      }
    }
    if (nesSuggestion.nextFilePath && onOpenFileAtLine) {
      void onOpenFileAtLine(nesSuggestion.nextFilePath, nesSuggestion.nextTargetLine);
    }
    setNesSuggestion(null);
  }, [activeTab, draftContent, editableDraft, nesSuggestion, onOpenFileAtLine]);

  const handleSubmitRenameSymbol = useCallback(async (event: React.FormEvent) => {
    event.preventDefault();
    if (!activeTab?.path || !projectRoot || !renameOldName.trim() || !renameNewName.trim() || inlineBusy) return;
    setInlineBusy(true);
    setInlineError(null);
    setRenamePreviewSummary(null);
    try {
      const response = await codingFetch(`${runtimeConfig.services.http.baseUrl}/api/coding/rename-preview`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectRoot,
          filePath: activeTab.path,
          oldName: renameOldName.trim(),
          newName: renameNewName.trim(),
          targetFiles: openTabs.map((t) => t.path),
        }),
      });
      if (!response.ok) {
        const errBody = await response.text();
        throw new Error(errBody || `Symbol rename failed (${response.status})`);
      }
      const data = (await response.json()) as {
        changed?: boolean;
        filesChanged?: number;
        occurrences?: number;
        diff?: string;
      };
      if (!data.changed || !data.diff?.trim()) {
        setInlineError(`No whole-word occurrences of "${renameOldName.trim()}" found to rename.`);
        return;
      }
      setRenamePreviewSummary(`${data.occurrences || 0} replacements across ${data.filesChanged || 1} files`);
      if (onSubmitInlineDiffProposal) {
        await onSubmitInlineDiffProposal(
          activeTab.path,
          data.diff,
          `Rename symbol ${renameOldName.trim()} -> ${renameNewName.trim()} (${data.filesChanged || 1} files)`,
        );
        setRenameOpen(false);
      }
    } catch (err) {
      setInlineError(err instanceof Error ? err.message : String(err));
    } finally {
      setInlineBusy(false);
    }
  }, [activeTab?.path, inlineBusy, onSubmitInlineDiffProposal, openTabs, projectRoot, renameNewName, renameOldName]);

  const handleQuickFixProblem = useCallback(async (problem?: ActiveFileProblemItem) => {
    const targetProblem = problem || activeFileProblems[0];
    if (!activeTab?.path || !targetProblem || inlineBusy || !onSubmitInlineDiffProposal) return;
    setInlineBusy(true);
    setInlineError(null);
    try {
      const sourceText = editableDraft ? draftContent : activeTab.content;
      const response = await codingFetch(`${runtimeConfig.services.http.baseUrl}/api/coding/inline-edit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          filePath: activeTab.path,
          instruction: `Fix ${targetProblem.severity} diagnostic at line ${targetProblem.line}: ${targetProblem.message}`,
          fullContent: sourceText,
          startLine: Math.max(1, targetProblem.line - 3),
          endLine: targetProblem.line + 3,
        }),
      });
      if (!response.ok) {
        const errBody = await response.text();
        throw new Error(errBody || `Quick fix failed (${response.status})`);
      }
      const data = (await response.json()) as { diff?: string; changed?: boolean };
      if (!data.changed || !data.diff?.trim()) {
        setInlineError('Quick Fix did not produce an applicable diff.');
        return;
      }
      await onSubmitInlineDiffProposal(
        activeTab.path,
        data.diff,
        `Quick Fix L${targetProblem.line}: ${targetProblem.message.slice(0, 90)}`,
      );
    } catch (err) {
      setInlineError(err instanceof Error ? err.message : String(err));
    } finally {
      setInlineBusy(false);
    }
  }, [activeFileProblems, activeTab?.content, activeTab?.path, draftContent, editableDraft, inlineBusy, onSubmitInlineDiffProposal]);

  const handleDraftChange = useCallback((nextContent: string, cursorPos: number, selection: InlineSelectionRange) => {
    setDraftContent(nextContent);
    setGhostSuggestion(null);
    setInlineSelection(selection);
    if (fimTimerRef.current !== null) {
      window.clearTimeout(fimTimerRef.current);
    }
    fimTimerRef.current = window.setTimeout(() => {
      const prefix = nextContent.slice(Math.max(0, cursorPos - 3500), cursorPos);
      const suffix = nextContent.slice(cursorPos, Math.min(nextContent.length, cursorPos + 1500));
      if (prefix.trim().length > 8) {
        void requestInlineFim({ prefix, suffix, pos: cursorPos });
        void requestNextEdit(nextContent, cursorPos);
      }
    }, 650);
  }, [requestInlineFim, requestNextEdit]);

  const handleSubmitInlineEdit = useCallback(async (event: React.FormEvent) => {
    event.preventDefault();
    if (!activeTab?.path || !inlineEditInstruction.trim() || inlineBusy) return;
    setInlineBusy(true);
    setInlineError(null);
    try {
      const sourceText = editableDraft ? draftContent : activeTab.content;
      const response = await codingFetch(`${runtimeConfig.services.http.baseUrl}/api/coding/inline-edit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          filePath: activeTab.path,
          instruction: inlineEditInstruction.trim(),
          fullContent: sourceText,
          selectedText: inlineSelection?.selectedText || '',
          startLine: inlineSelection?.startLine,
          endLine: inlineSelection?.endLine,
        }),
      });
      if (!response.ok) {
        const errBody = await response.text();
        throw new Error(errBody || `Inline edit failed (${response.status})`);
      }
      const data = (await response.json()) as { diff?: string; changed?: boolean };
      if (!data.changed || !data.diff?.trim()) {
        setInlineError('Inline edit produced no changes to propose.');
        return;
      }
      const diffLines = data.diff.split('\n');
      for (let i = 1; i <= diffLines.length; i += 4) {
        setStreamingInlineDiff(diffLines.slice(0, i).join('\n'));
        await new Promise((resolve) => window.setTimeout(resolve, 16));
      }
      setStreamingInlineDiff('');
      if (onSubmitInlineDiffProposal) {
        await onSubmitInlineDiffProposal(activeTab.path, data.diff, inlineEditInstruction.trim());
        setInlineEditOpen(false);
        setInlineEditInstruction('');
      }
    } catch (err) {
      setInlineError(err instanceof Error ? err.message : String(err));
    } finally {
      setInlineBusy(false);
    }
  }, [
    activeTab?.content,
    activeTab?.path,
    draftContent,
    editableDraft,
    inlineBusy,
    inlineEditInstruction,
    inlineSelection,
    onSubmitInlineDiffProposal,
  ]);

  const draftHasChanges = Boolean(editableDraft && activeTab && draftContent !== activeTab.content);

  const handleSaveDraft = useCallback(async (contentOverride?: string) => {
    if (!activeTab?.path || !editableDraft || savingFile) return;
    const textToSave = typeof contentOverride === 'string' ? contentOverride : draftContent;
    if (textToSave === activeTab.content) return;
    setSavingFile(true);
    setInlineError(null);
    setSaveBadge(null);
    try {
      const response = await codingFetch(`${runtimeConfig.services.http.baseUrl}/api/coding/write-file`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectRoot: projectRoot || undefined,
          worktreePath: worktreePath || undefined,
          path: activeTab.path,
          content: textToSave,
        }),
      });
      const data = (await response.json().catch(() => ({}))) as {
        ok?: boolean;
        detail?: string;
        verification?: { ok?: boolean; check?: string; exitCode?: number | null } | null;
      };
      if (!response.ok || !data.ok) {
        throw new Error(data.detail || `Save failed (HTTP ${response.status}).`);
      }
      setDraftContent(textToSave);
      onFileSaved?.(activeTab.path, textToSave);
      if (data.verification) {
        setSaveBadge({
          ok: Boolean(data.verification.ok),
          label: data.verification.ok
            ? `Saved · ${data.verification.check || 'Verified'} (exit ${data.verification.exitCode ?? 0})`
            : `Saved · ${data.verification.check || 'Syntax warning'} (exit ${data.verification.exitCode ?? 1})`,
        });
      } else {
        setSaveBadge({ ok: true, label: 'Saved' });
      }
    } catch (err) {
      setInlineError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingFile(false);
    }
  }, [activeTab?.content, activeTab?.path, draftContent, editableDraft, onFileSaved, projectRoot, savingFile, worktreePath]);

  const handleProposeDraftChanges = useCallback(async () => {
    if (!activeTab?.path || !draftHasChanges || !onSubmitInlineDiffProposal) return;
    const rawDiff = createUnifiedDiffFromStrings(activeTab.path, activeTab.content, draftContent);
    if (!rawDiff.trim()) {
      setInlineError('No textual changes found in draft buffer.');
      return;
    }
    setInlineBusy(true);
    setInlineError(null);
    try {
      await onSubmitInlineDiffProposal(activeTab.path, rawDiff, `Inline draft edits for ${activeTab.path}`);
      setEditableDraft(false);
      setGhostSuggestion(null);
    } catch (err) {
      setInlineError(err instanceof Error ? err.message : String(err));
    } finally {
      setInlineBusy(false);
    }
  }, [activeTab, draftContent, draftHasChanges, onSubmitInlineDiffProposal]);

  const activeFileHunks = useMemo(() => {
    if (!activeTab || !diffFiles || diffFiles.length === 0) return [];
    const targetPath = normalizeViewerPath(activeTab.path);
    const matchingFiles = diffFiles.filter((file) => normalizeViewerPath(file.path) === targetPath);
    return matchingFiles.length > 0 ? parseDiffHunks(matchingFiles) : [];
  }, [activeTab, diffFiles]);

  const handleCopy = async () => {
    if (!activeTab || !activeTab.content) return;
    try {
      await navigator.clipboard.writeText(activeTab.content);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Browser clipboard fallback
    }
  };

  if (!activeTab || openTabs.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center p-8 text-center text-xs text-slate-500 space-y-3 h-full">
        <span className="text-2xl">📄</span>
        <p className="font-medium text-slate-400">No file selected in viewer</p>
        <p className="max-w-xs text-[11px] text-slate-500">
          Click any file in the Project Explorer to inspect its contents in this read-only viewer.
        </p>
        {onBackToTools && (
          <button
            type="button"
            onClick={onBackToTools}
            className="mt-2 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs text-sky-300 hover:border-sky-500/50 hover:bg-slate-700/60 transition-colors"
          >
            ‹ Return to Tools
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full w-full min-h-0 bg-[#08080a] text-slate-200 select-text overflow-hidden rounded-lg border border-slate-800">
      {/* 1. File Tabs Bar */}
      <div className="flex items-center justify-between border-b border-slate-800/80 bg-[#101012] px-2 py-1 shrink-0 overflow-x-auto select-none gap-1">
        <div className="flex items-center gap-1 min-w-0 overflow-x-auto">
          {openTabs
            .filter((tab, idx, arr) => {
              const norm = tab.path.replace(/\\/g, '/').toLowerCase();
              return arr.findIndex((t) => t.path.replace(/\\/g, '/').toLowerCase() === norm) === idx;
            })
            .map((tab) => {
            const isActive = tab.path === activeTab.path;
            return (
              <div
                key={tab.path}
                className={`group flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-mono transition-colors shrink-0 ${
                  isActive
                    ? 'bg-slate-800 text-sky-200 border border-slate-700/80 shadow-sm font-semibold'
                    : 'text-slate-400 hover:bg-slate-800/50 hover:text-slate-300 border border-transparent'
                }`}
              >
                <button
                  type="button"
                  onClick={() => onSelectTab(tab.path)}
                  title={tab.path}
                  className="truncate max-w-[140px] text-left outline-none inline-flex items-center gap-1"
                >
                  <span className="truncate">{tab.name}</span>
                  {tab.path === activeTab.path && draftHasChanges && (
                    <span className="text-amber-400 font-bold" title="Unsaved changes">•</span>
                  )}
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onCloseTab(tab.path);
                  }}
                  title={`Close ${tab.name}`}
                  aria-label={`Close ${tab.name}`}
                  className="rounded p-0.5 text-slate-500 hover:bg-slate-700 hover:text-slate-200 transition-colors text-[10px]"
                >
                  ×
                </button>
              </div>
            );
          })}
        </div>

        {openTabs.length > 1 && (
          <button
            type="button"
            onClick={onCloseAllTabs}
            title="Close all tabs"
            className="text-[10px] text-slate-500 hover:text-slate-300 px-1.5 py-0.5 rounded hover:bg-slate-800 shrink-0"
          >
            Close all
          </button>
        )}
      </div>

      {/* 2. File Status and Action Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/60 bg-[#08080a] px-3 py-1.5 shrink-0 text-xs">
        <div className="flex items-center gap-2 min-w-0">
          <span className="font-mono text-[11px] text-slate-300 truncate" title={activeTab.path}>
            {activeTab.path}
          </span>
          <span
            className={`rounded border px-1.5 py-0.5 text-[10px] font-mono font-semibold uppercase tracking-wider ${
              editableDraft
                ? 'bg-amber-500/15 border-amber-500/40 text-amber-300'
                : 'bg-sky-500/10 border-sky-500/30 text-sky-300'
            }`}
          >
            {editableDraft ? (draftHasChanges ? 'EDITING •' : 'EDITING') : 'READ ONLY'}
          </span>
          {saveBadge && (
            <span
              className={`rounded border px-1.5 py-0.5 text-[10px] font-mono ${
                saveBadge.ok
                  ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                  : 'border-amber-500/40 bg-amber-500/15 text-amber-200'
              }`}
            >
              {saveBadge.label}
            </span>
          )}
          {!activeTab.loading && !activeTab.error && !activeTab.isBinary && (
            <span className="text-[10px] text-slate-500 font-mono">
              {activeTab.lines.length} lines
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-end gap-1.5 min-w-0">
          {!activeTab.loading && !activeTab.error && !activeTab.isBinary && (
            <>
              <button
                type="button"
                data-testid="viewer-edit-toggle"
                onClick={() => {
                  setInlineError(null);
                  setSaveBadge(null);
                  setGhostSuggestion(null);
                  setEditableDraft((prev) => {
                    const next = !prev;
                    setDraftContent(activeTab.content);
                    return next;
                  });
                }}
                title={editableDraft ? 'Switch back to Read-Only mode' : 'Switch to Edit mode (Ctrl+S to save directly)'}
                className={`rounded border px-2 py-0.5 text-[10px] font-medium transition-colors ${
                  editableDraft
                    ? 'border-amber-400/60 bg-amber-500/20 text-amber-200'
                    : 'border-slate-700 bg-slate-800/80 text-slate-300 hover:border-amber-500/40'
                }`}
              >
                {editableDraft ? 'Read-Only' : 'Edit'}
              </button>
              {editableDraft && (
                <button
                  type="button"
                  data-testid="viewer-save-button"
                  disabled={!draftHasChanges || savingFile}
                  onClick={() => void handleSaveDraft()}
                  title="Save changes to disk (Ctrl+S)"
                  className="rounded border border-emerald-500/50 bg-emerald-600/80 px-2 py-0.5 text-[10px] font-semibold text-white hover:bg-emerald-500 disabled:opacity-40"
                >
                  {savingFile ? 'Saving…' : 'Save (Ctrl+S)'}
                </button>
              )}
            </>
          )}
          {!activeTab.loading && !activeTab.error && !activeTab.isBinary && onSubmitInlineDiffProposal && (
            <>
              <button
                type="button"
                onClick={() => {
                  setInlineError(null);
                  setRenameOpen(false);
                  setInlineEditOpen((prev) => !prev);
                }}
                title="Ctrl+K / Cmd+K: Generate inline AI diff proposal for this file"
                className={`rounded border px-2 py-0.5 text-[10px] font-medium transition-colors ${
                  inlineEditOpen
                    ? 'border-sky-400 bg-sky-500/20 text-sky-100'
                    : 'border-sky-500/40 bg-sky-500/10 text-sky-200 hover:bg-sky-500/20'
                }`}
              >
                Ctrl+K Edit
              </button>
              {projectRoot && (
                <button
                  type="button"
                  onClick={() => {
                    setInlineError(null);
                    setInlineEditOpen(false);
                    setRenamePreviewSummary(null);
                    setRenameOpen((prev) => !prev);
                  }}
                  title="F2: Preview cross-file symbol rename proposal"
                  className={`rounded border px-2 py-0.5 text-[10px] font-medium transition-colors ${
                    renameOpen
                      ? 'border-violet-400 bg-violet-500/20 text-violet-100'
                      : 'border-violet-500/40 bg-violet-500/10 text-violet-200 hover:bg-violet-500/20'
                  }`}
                >
                  F2 Rename
                </button>
              )}
              {activeFileProblems.length > 0 && (
                <button
                  type="button"
                  disabled={inlineBusy}
                  onClick={() => void handleQuickFixProblem(activeFileProblems[0])}
                  title={`Quick Fix L${activeFileProblems[0].line}: ${activeFileProblems[0].message}`}
                  className="rounded border border-amber-400/50 bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold text-amber-200 hover:bg-amber-500/25 disabled:opacity-40"
                >
                  ⚡ Quick Fix ({activeFileProblems.length})
                </button>
              )}
              {draftHasChanges && (
                <button
                  type="button"
                  disabled={inlineBusy}
                  onClick={() => void handleProposeDraftChanges()}
                  className="rounded border border-sky-500/40 bg-sky-600/30 px-2 py-0.5 text-[10px] font-medium text-sky-200 hover:bg-sky-600/45 disabled:opacity-40"
                >
                  {inlineBusy ? 'Proposing…' : 'Propose Diff'}
                </button>
              )}
            </>
          )}
          {onRequestFileEdit && !activeTab.loading && !activeTab.error && !activeTab.isBinary && (
            <button
              type="button"
              onClick={() => onRequestFileEdit(activeTab.path)}
              title="Reference this file in the Coding chat to ask AI for an edit proposal"
              className="rounded border border-sky-500/40 bg-sky-500/15 px-2 py-0.5 text-[10px] font-medium text-sky-200 hover:bg-sky-500/25 transition-colors"
            >
              Ask AI to edit
            </button>
          )}
          {activeFileHunks.length > 0 && (
            <button
              type="button"
              onClick={() => setShowInlineDiff((prev) => !prev)}
              title={showInlineDiff ? 'Hide inline diff overlay' : 'Show inline diff overlay'}
              className={`rounded px-1.5 py-0.5 text-[10px] transition-colors ${
                showInlineDiff
                  ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                  : 'text-slate-500 hover:text-slate-300'
              }`}
            >
              {isStreamingDiff ? 'Live Diff' : 'Inline Diff'} ({activeFileHunks.length})
            </button>
          )}
          {activeFileHunks.length > 0 && proposalState === 'awaiting_approval' && onApproveProposal && (
            <button
              type="button"
              disabled={proposalBusy}
              onClick={onApproveProposal}
              className="rounded border border-emerald-500/50 bg-emerald-500/20 px-2 py-0.5 text-[10px] font-semibold text-emerald-200 hover:bg-emerald-500/30 transition-colors disabled:opacity-40"
            >
              Apply Changes
            </button>
          )}
          {canUndoProposal && onUndoProposal && (
            <button
              type="button"
              disabled={proposalBusy}
              onClick={onUndoProposal}
              className="rounded border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-200 hover:bg-amber-500/25 transition-colors disabled:opacity-40"
            >
              Undo
            </button>
          )}
          <button
            type="button"
            onClick={() => setWrapLines((prev) => !prev)}
            title={wrapLines ? 'Disable line wrap' : 'Enable line wrap'}
            className={`rounded px-1.5 py-0.5 text-[10px] transition-colors ${
              wrapLines ? 'bg-slate-800 text-sky-300 border border-slate-700' : 'text-slate-500 hover:text-slate-300'
            }`}
          >
            Wrap
          </button>
          <button
            type="button"
            onClick={handleCopy}
            disabled={!activeTab.content || activeTab.loading || activeTab.isBinary}
            title="Copy file contents to clipboard"
            className="rounded border border-slate-700 bg-slate-800/80 px-2 py-0.5 text-[10px] text-slate-300 hover:border-sky-500/50 hover:text-sky-200 transition-colors disabled:opacity-40"
          >
            {copied ? '✓ Copied' : 'Copy'}
          </button>
        </div>
      </div>

      {inlineEditOpen && (
        <form
          onSubmit={(event) => void handleSubmitInlineEdit(event)}
          className="flex flex-wrap items-center gap-2 border-b border-sky-500/30 bg-[#101012] px-3 py-2 text-xs shrink-0"
        >
          <span className="rounded bg-sky-500/15 px-1.5 py-0.5 font-mono text-[10px] text-sky-300 shrink-0">
            Ctrl+K{inlineSelection?.selectedText ? ` L${inlineSelection.startLine}-${inlineSelection.endLine}` : ''}
          </span>
          <input
            type="text"
            autoFocus
            value={inlineEditInstruction}
            onChange={(event) => setInlineEditInstruction(event.target.value)}
            placeholder="Describe inline AI edit for this file or selection…"
            disabled={inlineBusy}
            className="flex-1 min-w-[180px] rounded border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs text-slate-100 placeholder:text-slate-500 outline-none focus:border-sky-400"
          />
          <button
            type="submit"
            disabled={!inlineEditInstruction.trim() || inlineBusy}
            className="rounded bg-sky-500 px-2.5 py-1 text-[11px] font-semibold text-slate-950 hover:bg-sky-400 disabled:opacity-40"
          >
            {inlineBusy ? 'Generating…' : 'Generate Proposal'}
          </button>
          <button
            type="button"
            disabled={inlineBusy}
            onClick={() => setInlineEditOpen(false)}
            className="rounded border border-slate-700 px-2 py-1 text-[11px] text-slate-300 hover:bg-slate-800"
          >
            Esc
          </button>
        </form>
      )}
      {renameOpen && (
        <form
          onSubmit={(event) => void handleSubmitRenameSymbol(event)}
          className="flex flex-wrap items-center gap-2 border-b border-violet-500/30 bg-[#101012] px-3 py-2 text-xs shrink-0"
        >
          <span className="rounded bg-violet-500/20 px-1.5 py-0.5 font-mono text-[10px] text-violet-200 shrink-0">
            F2 Rename
          </span>
          <input
            type="text"
            value={renameOldName}
            onChange={(event) => setRenameOldName(event.target.value)}
            placeholder="Current symbol"
            disabled={inlineBusy}
            className="w-36 rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs font-mono text-slate-100 placeholder:text-slate-500 outline-none focus:border-violet-400"
          />
          <span className="text-slate-500 text-xs">→</span>
          <input
            type="text"
            autoFocus
            value={renameNewName}
            onChange={(event) => setRenameNewName(event.target.value)}
            placeholder="New symbol name"
            disabled={inlineBusy}
            className="w-40 rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs font-mono text-slate-100 placeholder:text-slate-500 outline-none focus:border-violet-400"
          />
          <button
            type="submit"
            disabled={!renameOldName.trim() || !renameNewName.trim() || inlineBusy}
            className="rounded bg-violet-500 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-violet-400 disabled:opacity-40"
          >
            {inlineBusy ? 'Scanning…' : 'Propose Multi-File Rename'}
          </button>
          <button
            type="button"
            disabled={inlineBusy}
            onClick={() => setRenameOpen(false)}
            className="rounded border border-slate-700 px-2 py-1 text-[11px] text-slate-300 hover:bg-slate-800"
          >
            Cancel
          </button>
          {renamePreviewSummary && (
            <span className="text-[11px] text-emerald-300 font-mono">{renamePreviewSummary}</span>
          )}
        </form>
      )}
      {editableDraft && (
        <div className="flex items-center justify-between gap-2 border-b border-amber-500/20 bg-amber-950/20 px-3 py-1 text-[10px] text-amber-200/90 shrink-0">
          <span>
            In-memory draft mode · Pause or press <kbd className="rounded bg-slate-800 px-1">Alt+\</kbd> for Ghost-Text ·{' '}
            <kbd className="rounded bg-slate-800 px-1">Tab</kbd> accept · Click <strong>Propose Draft</strong> for approval
          </span>
          {ghostSuggestion?.text && (
            <span className="font-mono text-sky-300">Ghost suggestion ready (Tab)</span>
          )}
        </div>
      )}
      {nesSuggestion && (
        <div className="flex items-center justify-between gap-2 border-b border-sky-500/30 bg-sky-950/30 px-3 py-1.5 text-[11px] text-sky-100 shrink-0">
          <div className="min-w-0 truncate">
            <span className="mr-2 rounded bg-sky-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-sky-300">
              {nesSuggestion.hasEdit ? `Next Edit · L${nesSuggestion.targetLine}` : 'Cross-File Jump'}
            </span>
            {nesSuggestion.suggestedLine && (
              <span className="font-mono text-emerald-300">{nesSuggestion.suggestedLine}</span>
            )}
            {nesSuggestion.nextFilePath && (
              <span className="ml-2 rounded bg-violet-500/20 px-1.5 py-0.5 font-mono text-[10px] text-violet-200">
                → {nesSuggestion.nextFilePath}:{nesSuggestion.nextTargetLine || 1}
              </span>
            )}
            <span className="ml-2 text-[10px] text-slate-400">({nesSuggestion.reason})</span>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={handleApplyNesSuggestion}
              className="rounded border border-emerald-500/50 bg-emerald-600/80 px-2 py-0.5 text-[10px] font-semibold text-white hover:bg-emerald-500"
            >
              {nesSuggestion.hasEdit && nesSuggestion.nextFilePath
                ? 'Apply & Jump →'
                : nesSuggestion.nextFilePath
                  ? 'Jump →'
                  : 'Apply NES'}
            </button>
            <button
              type="button"
              onClick={() => setNesSuggestion(null)}
              className="rounded border border-slate-700 px-1.5 py-0.5 text-[10px] text-slate-300 hover:bg-slate-800"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}
      {showInlineDiff && activeFileHunks.length > 0 && (onAcceptHunk || onSubmitInlineDiffProposal) && (
        <div className="border-b border-emerald-500/20 bg-emerald-950/20 px-3 py-1.5 text-[11px] shrink-0 space-y-1.5" data-testid="viewer-inline-hunks">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[10px] font-semibold text-emerald-300 mr-1">
              Inline Hunks:
            </span>
            <button
              type="button"
              data-testid="viewer-split-diff-toggle"
              onClick={() => setSplitDiffMode((prev) => !prev)}
              className={`hidden lg:inline-flex items-center rounded border px-1.5 py-0.5 text-[10px] font-medium cursor-pointer ${
                splitDiffMode
                  ? 'border-sky-500/50 bg-sky-500/20 text-sky-200'
                  : 'border-slate-700 bg-slate-900 text-slate-300 hover:text-white'
              }`}
            >
              {splitDiffMode ? 'Unified Diff' : 'Split Diff'}
            </button>
            {activeFileHunks.map((hunk, hIdx) => {
              const hunkKey = `${activeTab.path}:${hunk.header}:${hIdx}`;
              if (dismissedHunkKeys[hunkKey]) return null;
              const isExpanded = Boolean(expandedHunkKeys[hunkKey]);
              const usePerHunkReview = proposalState === 'awaiting_approval' && onAcceptHunk && onRejectHunk;
              return (
                <div
                  key={hunkKey}
                  className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-900/90 px-1.5 py-0.5 text-[10px]"
                >
                  <button
                    type="button"
                    onClick={() => setExpandedHunkKeys((prev) => ({ ...prev, [hunkKey]: !prev[hunkKey] }))}
                    title={isExpanded ? 'Collapse hunk diff' : 'Expand hunk diff'}
                    className="inline-flex items-center gap-1 font-mono text-slate-300 hover:text-white cursor-pointer"
                  >
                    <span>{isExpanded ? '▾' : '▸'}</span>
                    <span>{hunk.header}</span>
                  </button>
                  <button
                    type="button"
                    disabled={proposalBusy || inlineBusy}
                    onClick={() => {
                      if (usePerHunkReview) {
                        void onAcceptHunk(activeTab.path, hunk.hunkIndex);
                        return;
                      }
                      if (!onSubmitInlineDiffProposal) return;
                      const rawHunkDiff = [
                        `--- a/${activeTab.path}`,
                        `+++ b/${activeTab.path}`,
                        hunk.header,
                        ...hunk.lines,
                      ].join('\n');
                      void onSubmitInlineDiffProposal(
                        activeTab.path,
                        rawHunkDiff,
                        `Accept inline hunk ${hunk.header} in ${activeTab.path}`,
                      );
                    }}
                    className="rounded bg-emerald-600/80 px-1.5 py-0.5 text-white hover:bg-emerald-500 disabled:opacity-40"
                  >
                    ✓ Accept Hunk
                  </button>
                  <button
                    type="button"
                    disabled={proposalBusy || inlineBusy}
                    onClick={() => {
                      if (usePerHunkReview) {
                        onRejectHunk(activeTab.path, hunk.hunkIndex);
                      } else {
                        setDismissedHunkKeys((prev) => ({ ...prev, [hunkKey]: true }));
                      }
                    }}
                    className="rounded border border-rose-500/40 px-1.5 py-0.5 text-rose-300 hover:bg-rose-500/20 disabled:opacity-40"
                  >
                    ✕ Reject Hunk
                  </button>
                </div>
              );
            })}
          </div>
          {activeFileHunks.some((hunk, hIdx) => !dismissedHunkKeys[`${activeTab.path}:${hunk.header}:${hIdx}`] && expandedHunkKeys[`${activeTab.path}:${hunk.header}:${hIdx}`]) && (
            <div className="max-h-36 overflow-y-auto rounded border border-slate-800 bg-slate-950/90 p-1.5 font-mono text-[10px] space-y-1">
              {activeFileHunks.map((hunk, hIdx) => {
                const hunkKey = `${activeTab.path}:${hunk.header}:${hIdx}`;
                if (dismissedHunkKeys[hunkKey] || !expandedHunkKeys[hunkKey]) return null;
                return (
                  <div key={`${hunkKey}:body`} className="space-y-0.5">
                    <div className="text-sky-300">{hunk.header}</div>
                    {splitDiffMode ? (
                      <div className="hidden lg:grid lg:grid-cols-2 lg:gap-1.5">
                        <div className="space-y-0.5 border-r border-slate-800 pr-1">
                          {hunk.lines.filter((l) => !l.startsWith('+')).map((line, lIdx) => (
                            <div
                              key={`${hunkKey}:orig:${lIdx}`}
                              className={`whitespace-pre-wrap break-all px-1 ${line.startsWith('-') ? 'bg-rose-500/10 text-rose-300' : 'text-slate-400'}`}
                            >
                              {line}
                            </div>
                          ))}
                        </div>
                        <div className="space-y-0.5 pl-1">
                          {hunk.lines.filter((l) => !l.startsWith('-')).map((line, lIdx) => (
                            <div
                              key={`${hunkKey}:mod:${lIdx}`}
                              className={`whitespace-pre-wrap break-all px-1 ${line.startsWith('+') ? 'bg-emerald-500/10 text-emerald-300' : 'text-slate-400'}`}
                            >
                              {line}
                            </div>
                          ))}
                        </div>
                      </div>
                    ) : null}
                    <div className={splitDiffMode ? 'lg:hidden space-y-0.5' : 'space-y-0.5'}>
                    {hunk.lines.map((line, lIdx) => {
                      const cls = line.startsWith('+')
                        ? 'bg-emerald-500/10 text-emerald-300'
                        : line.startsWith('-')
                          ? 'bg-rose-500/10 text-rose-300'
                          : 'text-slate-400';
                      return (
                        <div key={`${hunkKey}:ln:${lIdx}`} className={`whitespace-pre-wrap break-all px-1 ${cls}`}>
                          {line}
                        </div>
                      );
                    })}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
      {streamingInlineDiff && (
        <pre className="border-b border-sky-500/30 bg-sky-950/25 px-3 py-1.5 text-[10px] font-mono text-sky-200 max-h-28 overflow-y-auto shrink-0">
          {streamingInlineDiff}
        </pre>
      )}
      {inlineError && (
        <div className="border-b border-rose-500/30 bg-rose-950/30 px-3 py-1 text-[11px] text-rose-200 shrink-0">
          {inlineError}
        </div>
      )}

      {/* 3. File Body / Viewer Area */}
      <div className="flex-1 overflow-auto bg-[#08080a] font-mono text-xs p-2 min-h-0 relative">
        {/* Loading state */}
        {activeTab.loading && (
          <div className="flex items-center justify-center h-32 text-xs text-sky-400 gap-2">
            <span className="animate-spin text-sm">⟳</span>
            <span>Loading file contents…</span>
          </div>
        )}

        {/* Error state */}
        {!activeTab.loading && activeTab.error && (
          <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 p-4 text-xs text-rose-300 space-y-2 m-2">
            <div className="flex items-center gap-2 font-semibold">
              <span>⚠</span>
              <span>Failed to read file</span>
            </div>
            <p className="text-[11px] text-rose-200">{activeTab.error}</p>
            <button
              type="button"
              onClick={onRetry}
              className="mt-2 rounded border border-rose-400/50 bg-rose-500/20 px-2.5 py-1 text-[11px] text-rose-100 hover:bg-rose-500/30 transition-colors"
            >
              Retry read
            </button>
          </div>
        )}

        {/* Binary file state */}
        {!activeTab.loading && !activeTab.error && activeTab.isBinary && (
          <div className="flex flex-col items-center justify-center p-8 text-center text-xs text-slate-400 space-y-2">
            <span className="text-xl">⚙</span>
            <p className="font-semibold text-slate-300">Binary or non-text file</p>
            <p className="text-[11px] text-slate-500 max-w-xs">
              This file contains binary data and cannot be displayed as plain text.
            </p>
          </div>
        )}

        {/* Empty file state */}
        {!activeTab.loading && !activeTab.error && !activeTab.isBinary && activeTab.content.length === 0 && (
          <div className="flex items-center justify-center p-8 text-xs text-slate-500 italic">
            This file is empty (0 bytes).
          </div>
        )}

        {/* CodeMirror Code Viewer / In-Memory Draft Editor */}
        {!activeTab.loading && !activeTab.error && !activeTab.isBinary && activeTab.content.length > 0 && (
          <div className="h-full w-full min-h-0 flex-1 overflow-hidden">
            <CodeMirrorReadOnlyViewer
              content={editableDraft ? draftContent : activeTab.content}
              path={activeTab.path}
              wrapLines={wrapLines}
              diffHunks={showInlineDiff ? activeFileHunks : undefined}
              editableDraft={editableDraft}
              targetLine={targetLine}
              problems={activeFileProblems}
              breakpoints={breakpointsByFile[activeTab.path] || []}
              onToggleBreakpoint={(bpLine) => {
                setBreakpointsByFile((prev) => {
                  const cur = prev[activeTab.path] || [];
                  const next = cur.includes(bpLine)
                    ? cur.filter((n) => n !== bpLine)
                    : [...cur, bpLine].sort((a, b) => a - b);
                  return { ...prev, [activeTab.path]: next };
                });
              }}
              ghostSuggestion={ghostSuggestion}
              onDraftChange={handleDraftChange}
              onSaveDraft={(nextText) => void handleSaveDraft(nextText)}
              onRequestInlineComplete={(ctx) => void requestInlineFim(ctx)}
              onAcceptGhostSuggestion={() => setGhostSuggestion(null)}
              onDismissGhostSuggestion={() => setGhostSuggestion(null)}
              onRequestHover={
                projectRoot
                  ? async ({ line, column }) => {
                      if (typeof window !== 'undefined' && window.electronAPI?.getDeveloperHover) {
                        const res = await window.electronAPI.getDeveloperHover({
                          filePath: activeTab.path,
                          line,
                          column,
                          content: editableDraft ? draftContent : activeTab.content,
                        });
                        if (res && res.found) return res;
                      }
                      try {
                        const res = await codingFetch(
                          `${runtimeConfig.services.http.baseUrl}/api/coding/symbol-hover?projectRoot=${encodeURIComponent(projectRoot)}&filePath=${encodeURIComponent(activeTab.path)}&line=${line}&column=${column}`,
                        );
                        if (!res.ok) return null;
                        const data = (await res.json()) as { found?: boolean; signature?: string; documentation?: string; kind?: string };
                        return data?.found ? data : null;
                      } catch {
                        return null;
                      }
                    }
                  : undefined
              }
              onRequestDefinition={
                projectRoot && onOpenFileAtLine && typeof window !== 'undefined' && window.electronAPI?.getDeveloperDefinition
                  ? async ({ line, column }) => {
                      const res = await window.electronAPI?.getDeveloperDefinition?.({
                        filePath: activeTab.path,
                        line,
                        column,
                        content: editableDraft ? draftContent : activeTab.content,
                      });
                      if (res && res.found && res.filePath) {
                        void onOpenFileAtLine(res.filePath, res.line);
                      }
                    }
                  : undefined
              }
              onOpenInlineEdit={(sel) => {
                setInlineSelection(sel);
                setInlineError(null);
                setRenameOpen(false);
                setInlineEditOpen(true);
              }}
              onRequestRename={(info) => {
                setInlineError(null);
                setInlineEditOpen(false);
                setRenamePreviewSummary(null);
                if (info.symbol) {
                  setRenameOldName(info.symbol);
                  setRenameNewName(info.symbol);
                }
                setRenameOpen(true);
              }}
            />
          </div>
        )}
        {activeFileProblems.length > 0 && !activeTab.loading && !activeTab.error && !activeTab.isBinary && (
          <div
            data-testid="file-diagnostics-strip"
            className="shrink-0 border-t border-slate-800 bg-[#08080a] px-3 py-1.5 text-[11px] flex items-center justify-between gap-2"
          >
            <div className="min-w-0 flex items-center gap-2 truncate">
              <span className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold ${activeFileProblems[0].severity === 'warning' ? 'bg-amber-500/20 text-amber-300' : 'bg-rose-500/20 text-rose-300'}`}>
                {activeFileProblems.length} {activeFileProblems[0].severity === 'warning' ? 'warn' : 'err'}
              </span>
              <span className="font-mono text-slate-400 shrink-0">L{activeFileProblems[0].line}</span>
              <span className="truncate text-slate-200">{activeFileProblems[0].message}</span>
            </div>
            <button
              type="button"
              data-testid="fix-with-ai-btn"
              onClick={() => {
                const prob = activeFileProblems[0];
                if (onRequestFileEdit) {
                  onRequestFileEdit(`${activeTab.path}:${prob.line} (${prob.message})`);
                } else {
                  void handleQuickFixProblem(prob);
                }
              }}
              className="shrink-0 rounded border border-sky-500/40 bg-sky-500/15 px-2 py-0.5 text-[10px] font-medium text-sky-200 hover:bg-sky-500/25 cursor-pointer"
            >
              Fix with AI
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
