import React, { useCallback, useState } from 'react';
import type { WorkspaceDockTab } from './workspaceTypes';
import { WorkspaceBrowserPanel } from '../browser/WorkspaceBrowserPanel';

export interface TerminalTabInfo {
  id: string;
  name: string;
}

export interface WorkspaceDockProps {
  activeTab: WorkspaceDockTab;
  onSelectTab: (tab: WorkspaceDockTab) => void;
  terminalTabs?: TerminalTabInfo[];
  activeTerminalId?: string;
  onSelectTerminal?: (id: string) => void;
  onNewTerminal?: () => void;
  onDeleteTerminal?: (id: string) => void;
  isCollapsed: boolean;
  onToggleCollapse: () => void;
  isExpanded: boolean;
  onToggleExpand: () => void;
  width: number;
  onStartResize: (e: React.MouseEvent) => void;
  explorerContent: React.ReactNode;
  terminalContent: React.ReactNode;
  problemsContent?: React.ReactNode;
  debugContent?: React.ReactNode;
  historyContent: React.ReactNode;
  reviewContent?: React.ReactNode;
  viewerContent?: React.ReactNode;
  browserContent?: React.ReactNode;
  previewContent?: React.ReactNode;
  previewUrl?: string | null;
  activeTaskCount?: number;
  recentTasks?: string[];
}

const DEFAULT_RECENT_TASKS = [
  'Run acceptance preflight test',
  'Run coding repair runtime test',
  'Run production build',
  'Run typecheck',
];

export function WorkspaceDock({
  activeTab,
  onSelectTab,
  terminalTabs,
  activeTerminalId,
  onSelectTerminal,
  onNewTerminal,
  onDeleteTerminal,
  isCollapsed,
  onToggleCollapse,
  isExpanded,
  onToggleExpand,
  width,
  onStartResize,
  explorerContent,
  terminalContent,
  problemsContent,
  debugContent,
  historyContent,
  reviewContent,
  viewerContent,
  browserContent,
  previewContent,
  previewUrl,
  activeTaskCount = 50,
  recentTasks = DEFAULT_RECENT_TASKS,
}: WorkspaceDockProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [pendingBrowserUrl, setPendingBrowserUrl] = useState<string | null>(null);
  const [currentBrowserUrl, setCurrentBrowserUrl] = useState('https://www.google.com');
  const [currentBrowserTitle, setCurrentBrowserTitle] = useState('Google');
  const handleBrowserUrlChange = useCallback((newUrl: string, title?: string) => {
    setCurrentBrowserUrl(newUrl);
    setPendingBrowserUrl(null);
    if (title) setCurrentBrowserTitle(title);
  }, []);

  if (isCollapsed) {
    return (
      <aside
        aria-label="Workspace Dock Collapsed"
        className="flex flex-col items-center border-l border-slate-800 bg-[#0d0f12] py-3 px-1 w-12 shrink-0 select-none z-10"
      >
        <button
          type="button"
          onClick={onToggleCollapse}
          title="Expand Workspace Dock"
          aria-label="Expand Workspace Dock"
          className="mb-4 flex items-center justify-center rounded-lg border border-slate-700 bg-slate-800 p-2 text-slate-300 hover:border-sky-500/50 hover:bg-sky-500/10 hover:text-sky-300 transition-colors"
        >
          <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <rect width="18" height="18" x="3" y="3" rx="2" />
            <path d="M15 3v18" />
          </svg>
        </button>
        <div className="flex flex-col gap-2.5">
          <button
            type="button"
            onClick={() => { onSelectTab('home'); onToggleCollapse(); }}
            title="Antigravity Menu"
            className={`rounded p-2 text-xs transition-colors ${activeTab === 'home' ? 'bg-sky-500/20 text-sky-300 border border-sky-500/40' : 'text-slate-400 hover:bg-slate-800 hover:text-slate-200'}`}
          >
            ☰
          </button>
          <button
            type="button"
            onClick={() => { onSelectTab('explorer'); onToggleCollapse(); }}
            title="Open File (Explorer)"
            className={`rounded p-2 text-xs transition-colors ${activeTab === 'explorer' ? 'bg-sky-500/20 text-sky-300 border border-sky-500/40' : 'text-slate-400 hover:bg-slate-800 hover:text-slate-200'}`}
          >
            📄
          </button>
          <button
            type="button"
            onClick={() => { onSelectTab('terminal'); onToggleCollapse(); }}
            title="Terminal"
            className={`rounded p-2 text-xs transition-colors ${activeTab === 'terminal' ? 'bg-sky-500/20 text-sky-300 border border-sky-500/40' : 'text-slate-400 hover:bg-slate-800 hover:text-slate-200'}`}
          >
            💻
          </button>
          <button
            type="button"
            onClick={() => { onSelectTab('history'); onToggleCollapse(); }}
            title="Background Tasks"
            className={`rounded p-2 text-xs transition-colors ${activeTab === 'history' ? 'bg-sky-500/20 text-sky-300 border border-sky-500/40' : 'text-slate-400 hover:bg-slate-800 hover:text-slate-200'}`}
          >
            ⏱
          </button>
          <button
            type="button"
            onClick={() => { onSelectTab('preview'); onToggleCollapse(); }}
            title="Browser Preview"
            className={`rounded p-2 text-xs transition-colors ${activeTab === 'preview' ? 'bg-sky-500/20 text-sky-300 border border-sky-500/40' : 'text-slate-400 hover:bg-slate-800 hover:text-slate-200'}`}
          >
            🌐
          </button>
        </div>
      </aside>
    );
  }

  return (
    <aside
      aria-label="Workspace Dock"
      style={{ width: isExpanded ? '100%' : `${width}px` }}
      className={`relative flex flex-col border-l border-slate-800 bg-[#0d0f12] text-slate-200 shrink-0 select-text h-full ${
        isExpanded ? 'w-full' : ''
      }`}
    >
      {/* Resizer handle */}
      {!isExpanded && (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize Workspace Dock"
          tabIndex={0}
          onMouseDown={onStartResize}
          className="absolute -left-1 top-0 bottom-0 w-2 cursor-col-resize hover:bg-sky-500/40 active:bg-sky-500/60 transition-colors z-20 group"
          title="Drag to resize dock"
        >
          <div className="h-full w-0.5 bg-transparent group-hover:bg-sky-400 group-active:bg-sky-400 mx-auto transition-colors" />
        </div>
      )}

      {/* Dock Top Bar (Antigravity-style tabs & controls) */}
      <div className="flex items-center justify-between border-b border-slate-800/80 bg-[#12151b] px-3 py-2 shrink-0 select-none">
        <div className="flex items-center gap-1.5 min-w-0">
          <button
            type="button"
            onClick={() => onSelectTab(activeTab === 'home' ? 'explorer' : 'home')}
            className={`flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
              activeTab === 'home'
                ? 'bg-slate-800 text-sky-300 border border-slate-700/80 shadow-sm'
                : 'text-slate-400 hover:bg-slate-800/60 hover:text-slate-200'
            }`}
          >
            <span>☰</span>
            <span>Menu</span>
          </button>

          {activeTab !== 'home' && (
            <div className="flex items-center gap-1 min-w-0">
              <span className="text-slate-600 text-xs shrink-0">/</span>
              {activeTab === 'terminal' && terminalTabs && terminalTabs.length > 0 ? (
                <div
                  className="flex items-center gap-1.5 overflow-x-auto max-w-[320px] py-0.5 [&::-webkit-scrollbar]:hidden"
                  style={{ scrollbarWidth: 'none', msOverflowStyle: 'none' }}
                >
                  {terminalTabs.map((tab) => (
                    <div
                      key={tab.id}
                      className={`group flex items-center gap-1 rounded-md px-2 py-0.5 text-xs font-mono transition-colors shrink-0 ${
                        tab.id === activeTerminalId
                          ? 'bg-slate-800 text-sky-300 border border-slate-700/80 shadow-sm font-medium'
                          : 'text-slate-400 hover:bg-slate-800/60 hover:text-slate-200 cursor-pointer'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => onSelectTerminal?.(tab.id)}
                        className="flex items-center gap-1 focus:outline-none"
                      >
                        <span className="text-[10px] text-slate-500">&gt;_</span>
                        <span>{tab.name}</span>
                      </button>
                      {terminalTabs.length > 1 && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onDeleteTerminal?.(tab.id);
                          }}
                          title={`Close ${tab.name}`}
                          className="text-slate-500 hover:text-rose-400 ml-0.5 text-[11px] leading-none px-0.5 rounded hover:bg-slate-700/60 transition-colors"
                        >
                          ×
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              ) : (
                <span className="rounded-md bg-slate-800 px-2.5 py-1 text-xs font-medium text-slate-200 border border-slate-700/80 flex items-center gap-1.5 shrink-0">
                  <span>
                    {activeTab === 'explorer' && '📁 Project Explorer'}
                    {activeTab === 'viewer' && '📄 File Viewer'}
                    {activeTab === 'terminal' && '💻 powershell.exe'}
                    {activeTab === 'problems' && '⚠ Problems'}
                    {activeTab === 'browser' && `🌐 ${currentBrowserTitle || 'Google'}`}
                    {activeTab === 'preview' && '🌐 Browser Preview'}
                    {activeTab === 'review' && '📝 Review'}
                    {activeTab === 'history' && '⏱ Background Tasks'}
                  </span>
                </span>
              )}
            </div>
          )}

          <button
            type="button"
            onClick={() => {
              if (activeTab === 'terminal' && onNewTerminal) {
                onNewTerminal();
              } else {
                onSelectTab('home');
              }
            }}
            title={activeTab === 'terminal' ? 'New Terminal' : 'Open Tools Overview'}
            aria-label={activeTab === 'terminal' ? 'New Terminal' : 'Open Tools Overview'}
            className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-200 text-xs transition-colors ml-1 cursor-pointer shrink-0"
          >
            +
          </button>

          {activeTab === 'terminal' && terminalTabs && terminalTabs.length > 1 && (
            <button
              type="button"
              onClick={() => activeTerminalId && onDeleteTerminal?.(activeTerminalId)}
              title="Close Terminal"
              aria-label="Close Terminal"
              className="rounded p-1 text-slate-400 hover:bg-rose-950/60 hover:text-rose-300 text-xs transition-colors ml-0.5 cursor-pointer shrink-0"
            >
              🗑
            </button>
          )}
        </div>

        <div className="flex items-center gap-1 text-slate-400">
          <button
            type="button"
            onClick={onToggleExpand}
            title={isExpanded ? 'Restore dock width' : 'Maximize dock'}
            aria-label={isExpanded ? 'Restore dock width' : 'Maximize dock'}
            className="rounded p-1 hover:bg-slate-800 hover:text-slate-200 text-xs transition-colors"
          >
            {isExpanded ? '❐' : '□'}
          </button>
          <button
            type="button"
            onClick={onToggleCollapse}
            title="Collapse dock"
            aria-label="Collapse dock"
            className="flex items-center justify-center rounded p-1 hover:bg-slate-800 hover:text-slate-200 transition-colors"
          >
            <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <rect width="18" height="18" x="3" y="3" rx="2" />
              <path d="M15 3v18" />
            </svg>
          </button>
        </div>
      </div>

      {/* Dock Content Body */}
      <div className="flex-1 overflow-hidden relative flex flex-col min-h-0">
        {/* 1. Antigravity Home / Quick Actions View (Image 1) */}
        <div
          role="tabpanel"
          aria-hidden={activeTab !== 'home'}
          className={`h-full overflow-y-auto p-4 space-y-5 ${
            activeTab === 'home' ? 'block' : 'hidden'
          }`}
        >
          {/* Search or enter a URL input */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setPendingBrowserUrl(searchQuery.trim() || null);
              setSearchQuery('');
              onSelectTab('browser');
            }}
            className="relative"
          >
            <span className="absolute left-3.5 top-2.5 text-xs text-slate-500">🔍</span>
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search or enter a URL"
              className="w-full rounded-2xl border border-slate-800 bg-[#161922] pl-9 pr-4 py-2 text-xs text-slate-200 placeholder:text-slate-500 outline-none focus:border-sky-500/60 shadow-inner"
            />
          </form>

          {/* Quick Actions List (Exact items from Antigravity Image 1) */}
          <div className="space-y-1">
            <button
              type="button"
              onClick={() => onSelectTab('review')}
              className="w-full flex items-center gap-3.5 rounded-xl px-3 py-2 text-xs font-medium text-slate-300 hover:bg-[#1a1e27] hover:text-sky-300 transition-colors text-left group"
            >
              <span className="text-sm opacity-80 group-hover:opacity-100">📝</span>
              <span className="flex-1">Review</span>
            </button>

            <button
              type="button"
              onClick={() => onSelectTab('explorer')}
              className="w-full flex items-center gap-3.5 rounded-xl px-3 py-2 text-xs font-medium text-slate-300 hover:bg-[#1a1e27] hover:text-sky-300 transition-colors text-left group"
            >
              <span className="text-sm opacity-80 group-hover:opacity-100">📁</span>
              <span className="flex-1">Project Explorer</span>
            </button>

            <button
              type="button"
              onClick={() => onSelectTab('terminal')}
              className="w-full flex items-center gap-3.5 rounded-xl px-3 py-2 text-xs font-medium text-slate-300 hover:bg-[#1a1e27] hover:text-sky-300 transition-colors text-left group"
            >
              <span className="text-sm opacity-80 group-hover:opacity-100">💻</span>
              <span className="flex-1">Terminal</span>
            </button>

            <button
              type="button"
              onClick={() => onSelectTab('problems')}
              className="w-full flex items-center gap-3.5 rounded-xl px-3 py-2 text-xs font-medium text-slate-300 hover:bg-[#1a1e27] hover:text-sky-300 transition-colors text-left group"
            >
              <span className="text-sm opacity-80 group-hover:opacity-100">⚠️</span>
              <span className="flex-1">Problems</span>
            </button>

            <button
              type="button"
              onClick={() => onSelectTab('browser')}
              className="w-full flex items-center gap-3.5 rounded-xl px-3 py-2 text-xs font-medium text-slate-300 hover:bg-[#1a1e27] hover:text-sky-300 transition-colors text-left group"
            >
              <span className="text-sm opacity-80 group-hover:opacity-100">🌐</span>
              <span className="flex-1">Browser</span>
            </button>

            <button
              type="button"
              onClick={() => onSelectTab('preview')}
              className="w-full flex items-center gap-3.5 rounded-xl px-3 py-2 text-xs font-medium text-slate-300 hover:bg-[#1a1e27] hover:text-sky-300 transition-colors text-left group"
            >
              <span className="text-sm opacity-80 group-hover:opacity-100">🌐</span>
              <span className="flex-1">{previewUrl ? 'Open Preview' : 'Browser Preview'}</span>
              {previewUrl && <span className="max-w-40 truncate font-mono text-[10px] text-emerald-300">{previewUrl}</span>}
            </button>

            <button
              type="button"
              onClick={() => {
                const inputEl = document.querySelector('textarea');
                if (inputEl) inputEl.focus();
              }}
              className="w-full flex items-center gap-3.5 rounded-xl px-3 py-2 text-xs font-medium text-slate-300 hover:bg-[#1a1e27] hover:text-sky-300 transition-colors text-left group"
            >
              <span className="text-sm opacity-80 group-hover:opacity-100">💬</span>
              <span className="flex-1">Side Question</span>
            </button>

            <button
              type="button"
              onClick={() => onSelectTab('history')}
              className="w-full flex items-center justify-between rounded-xl px-3 py-2 text-xs font-medium text-slate-300 hover:bg-[#1a1e27] hover:text-sky-300 transition-colors text-left group"
            >
              <div className="flex items-center gap-3.5">
                <span className="text-sm opacity-80 group-hover:opacity-100">🧩</span>
                <span>Plugins</span>
              </div>
              <span className="text-slate-600 text-[11px] group-hover:text-slate-400">›</span>
            </button>
          </div>

          {/* Background Tasks Section (Exact layout from Antigravity Image 1) */}
          <div className="pt-2 border-t border-slate-800/80">
            <div className="flex items-center justify-between mb-2.5 px-1">
              <span className="text-xs font-semibold text-slate-400 tracking-wide">Background Tasks</span>
              <span className="text-[11px] font-mono text-slate-500 font-semibold">{activeTaskCount}</span>
            </div>

            <div className="space-y-1">
              {recentTasks.map((task, idx) => (
                <div
                  key={`${task}-${idx}`}
                  onClick={() => onSelectTab('history')}
                  className="flex items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-xs text-slate-300 hover:bg-[#1a1e27] hover:text-slate-100 cursor-pointer transition-colors"
                >
                  <span className="text-[11px] text-slate-500">☑</span>
                  <span className="truncate">{task}</span>
                </div>
              ))}

              <button
                type="button"
                onClick={() => onSelectTab('history')}
                className="mt-2 block px-2 text-xs text-sky-400 hover:text-sky-300 hover:underline transition-colors text-left"
              >
                See all
              </button>
            </div>
          </div>
        </div>

        {/* 2. Open File / Project File Explorer */}
        <div
          role="tabpanel"
          aria-hidden={activeTab !== 'explorer'}
          className={`h-full overflow-hidden flex flex-col min-h-0 ${
            activeTab === 'explorer' ? 'flex' : 'hidden'
          }`}
        >
          {explorerContent}
        </div>

        {/* 3. Terminal Console */}
        <div
          role="tabpanel"
          aria-hidden={activeTab !== 'terminal'}
          className={`h-full overflow-hidden p-2 flex flex-col min-h-0 ${
            activeTab === 'terminal' ? 'flex' : 'hidden'
          }`}
        >
          <div className="flex-1 min-h-0 min-w-0 flex flex-col">
            {terminalContent}
          </div>
        </div>

        {/* 3b. Workspace Problems Panel */}
        <div
          role="tabpanel"
          aria-hidden={activeTab !== 'problems'}
          className={`h-full overflow-hidden flex flex-col min-h-0 ${
            activeTab === 'problems' ? 'flex' : 'hidden'
          }`}
        >
          {problemsContent || (
            <div className="p-4 text-xs text-slate-500">
              Problems scanner unavailable.
            </div>
          )}
        </div>

        {/* 4. History / Background Tasks Panel */}
        <div
          role="tabpanel"
          aria-hidden={activeTab !== 'history'}
          className={`h-full overflow-y-auto p-3 space-y-3 ${
            activeTab === 'history' ? 'block' : 'hidden'
          }`}
        >
          <div className="flex items-center justify-between pb-1 border-b border-slate-800">
            <button
              type="button"
              onClick={() => onSelectTab('home')}
              className="text-xs text-sky-400 hover:text-sky-300 hover:underline flex items-center gap-1"
            >
              <span>‹</span> All Tools
            </button>
            <span className="text-xs font-semibold text-slate-400">
              Task Activity & History
            </span>
          </div>
          {historyContent}
        </div>

        {/* 4b. Review Panel */}
        <div
          role="tabpanel"
          aria-hidden={activeTab !== 'review'}
          className={`h-full overflow-hidden flex flex-col min-h-0 ${
            activeTab === 'review' ? 'flex' : 'hidden'
          }`}
        >
          {reviewContent}
        </div>

        {/* 5. File Viewer Panel */}
        <div
          role="tabpanel"
          aria-hidden={activeTab !== 'viewer'}
          className={`h-full overflow-hidden p-2 flex flex-col min-h-0 ${
            activeTab === 'viewer' ? 'block' : 'hidden'
          }`}
        >
          {viewerContent}
        </div>

        {/* 6. In-App Browser Panel */}
        <div
          role="tabpanel"
          aria-hidden={activeTab !== 'browser'}
          className={`h-full w-full flex-1 min-w-0 overflow-hidden flex flex-col min-h-0 ${
            activeTab === 'browser' ? 'flex' : 'hidden'
          }`}
        >
          {browserContent || (
            <WorkspaceBrowserPanel
              initialUrl={pendingBrowserUrl || currentBrowserUrl || 'https://www.google.com'}
              onClose={() => onSelectTab('home')}
              onUrlChange={handleBrowserUrlChange}
            />
          )}
        </div>

        <div
          role="tabpanel"
          aria-hidden={activeTab !== 'preview'}
          className={`h-full w-full flex-1 min-w-0 overflow-hidden flex flex-col min-h-0 ${
            activeTab === 'preview' ? 'flex' : 'hidden'
          }`}
        >
          {previewContent}
        </div>

        {debugContent && (
          <div
            role="tabpanel"
            aria-hidden={activeTab !== 'debug'}
            className={`h-full w-full flex-1 min-w-0 overflow-hidden flex flex-col min-h-0 ${
              activeTab === 'debug' ? 'flex' : 'hidden'
            }`}
          >
            {debugContent}
          </div>
        )}
      </div>
    </aside>
  );
}
