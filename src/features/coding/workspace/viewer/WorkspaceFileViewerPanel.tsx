import React, { useMemo, useState } from 'react';
import { parseDiffHunks, type DeveloperDiffFile } from '../../codingDiff';
import type { WorkspaceViewerTab } from './useWorkspaceFileViewer';
import { CodeMirrorReadOnlyViewer } from './CodeMirrorReadOnlyViewer';

export interface WorkspaceFileViewerPanelProps {
  openTabs: WorkspaceViewerTab[];
  activeTab: WorkspaceViewerTab | null;
  onSelectTab: (path: string) => void;
  onCloseTab: (path: string) => void;
  onCloseAllTabs: () => void;
  onRetry: () => void;
  onBackToTools?: () => void;
  diffFiles?: DeveloperDiffFile[];
  isStreamingDiff?: boolean;
}

function normalizeViewerPath(value: string): string {
  return String(value || '').replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
}

export function WorkspaceFileViewerPanel({
  openTabs,
  activeTab,
  onSelectTab,
  onCloseTab,
  onCloseAllTabs,
  onRetry,
  onBackToTools,
  diffFiles,
  isStreamingDiff = false,
}: WorkspaceFileViewerPanelProps) {
  const [copied, setCopied] = useState<boolean>(false);
  const [wrapLines, setWrapLines] = useState<boolean>(true);
  const [showInlineDiff, setShowInlineDiff] = useState<boolean>(true);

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
    <div className="flex flex-col h-full w-full min-h-0 bg-[#0c0d12] text-slate-200 select-text overflow-hidden rounded-lg border border-slate-800">
      {/* 1. File Tabs Bar */}
      <div className="flex items-center justify-between border-b border-slate-800/80 bg-[#12151b] px-2 py-1 shrink-0 overflow-x-auto select-none gap-1">
        <div className="flex items-center gap-1 min-w-0 overflow-x-auto">
          {openTabs.map((tab) => {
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
                  className="truncate max-w-[140px] text-left outline-none"
                >
                  {tab.name}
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
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/60 bg-[#0f1117] px-3 py-1.5 shrink-0 text-xs">
        <div className="flex items-center gap-2 min-w-0">
          <span className="font-mono text-[11px] text-slate-300 truncate" title={activeTab.path}>
            {activeTab.path}
          </span>
          <span className="rounded bg-sky-500/10 border border-sky-500/30 px-1.5 py-0.2 text-[9px] font-mono font-semibold uppercase tracking-wider text-sky-300">
            READ ONLY
          </span>
          {!activeTab.loading && !activeTab.error && !activeTab.isBinary && (
            <span className="text-[10px] text-slate-500 font-mono">
              {activeTab.lines.length} lines
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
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

      {/* 3. File Body / Viewer Area */}
      <div className="flex-1 overflow-auto bg-[#0a0c10] font-mono text-xs p-2 min-h-0 relative">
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

        {/* CodeMirror Read-Only Code Viewer */}
        {!activeTab.loading && !activeTab.error && !activeTab.isBinary && activeTab.content.length > 0 && (
          <div className="h-full w-full min-h-0 flex-1 overflow-hidden">
            <CodeMirrorReadOnlyViewer
              content={activeTab.content}
              path={activeTab.path}
              wrapLines={wrapLines}
              diffHunks={showInlineDiff ? activeFileHunks : undefined}
            />
          </div>
        )}
      </div>
    </div>
  );
}
