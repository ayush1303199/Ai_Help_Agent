import React, { useCallback, useRef, useState } from 'react';
import type { WorkspaceDockTab } from './workspaceTypes';
import { WorkspaceBrowserPanel } from '../browser/WorkspaceBrowserPanel';
import { runtimeConfig } from '../../../../config/runtimeConfig';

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
  artifactsContent?: React.ReactNode;
  memoryContent?: React.ReactNode;
  browserContent?: React.ReactNode;
  previewContent?: React.ReactNode;
  previewUrl?: string | null;
  activeTaskCount?: number;
  recentTasks?: string[];
  artifactCount?: number;
  memoryCount?: number;
  reviewSummary?: { filesCount: number; totalAdditions: number; totalDeletions: number } | null;
  modifiedFiles?: Array<{ path: string; additions: number; deletions: number }>;
  onOpenModifiedFile?: (filePath: string) => void;
  onOpenMcpSettings?: () => void;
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
  artifactsContent,
  memoryContent,
  browserContent,
  previewContent,
  previewUrl,
  activeTaskCount = 0,
  recentTasks = DEFAULT_RECENT_TASKS,
  artifactCount = 0,
  memoryCount = 0,
  reviewSummary = null,
  modifiedFiles = [],
  onOpenModifiedFile,
  onOpenMcpSettings,
}: WorkspaceDockProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [pendingBrowserUrl, setPendingBrowserUrl] = useState<string | null>(null);
  const [currentBrowserUrl, setCurrentBrowserUrl] = useState('https://www.google.com');
  const [currentBrowserTitle, setCurrentBrowserTitle] = useState('Google');
  const [sideQuestionOpen, setSideQuestionOpen] = useState(false);
  const [sideQuestionInput, setSideQuestionInput] = useState('');
  const [sideQuestionAnswer, setSideQuestionAnswer] = useState('');
  const [sideQuestionBusy, setSideQuestionBusy] = useState(false);
  const [sideQuestionError, setSideQuestionError] = useState<string | null>(null);
  const sideSocketRef = useRef<WebSocket | null>(null);

  const closeSideSocket = useCallback(() => {
    const sock = sideSocketRef.current;
    sideSocketRef.current = null;
    if (sock && (sock.readyState === WebSocket.OPEN || sock.readyState === WebSocket.CONNECTING)) {
      try {
        sock.close();
      } catch {
        // ignore close failures
      }
    }
  }, []);

  const submitSideQuestion = useCallback(() => {
    const question = sideQuestionInput.trim();
    if (!question || sideQuestionBusy) return;
    closeSideSocket();
    setSideQuestionBusy(true);
    setSideQuestionAnswer('');
    setSideQuestionError(null);
    const requestId = typeof crypto !== 'undefined' && crypto.randomUUID
      ? crypto.randomUUID()
      : `side-${Date.now()}`;
    const generalWsUrl = `${runtimeConfig.wsUrl.replace(/\/+$/, '')}/general`;
    try {
      const socket = new WebSocket(generalWsUrl);
      sideSocketRef.current = socket;
      socket.onopen = () => {
        socket.send(JSON.stringify({
          type: 'chat',
          mode: 'general',
          general: true,
          requestId,
          messages: [
            {
              role: 'system',
              content: 'Answer concisely and directly as a quick side-question helper without modifying project files.',
            },
            { role: 'user', content: question },
          ],
        }));
      };
      socket.onmessage = (event) => {
        try {
          const msg = JSON.parse(String(event.data || '{}')) as Record<string, unknown>;
          if (msg.type === 'chunk' && typeof msg.delta === 'string') {
            setSideQuestionAnswer((prev) => prev + msg.delta);
          } else if (msg.type === 'done') {
            if (typeof msg.content === 'string' && msg.content.trim()) {
              setSideQuestionAnswer(msg.content);
            }
            setSideQuestionBusy(false);
            closeSideSocket();
          } else if (msg.type === 'error') {
            setSideQuestionError(typeof msg.message === 'string' ? msg.message : 'Side question failed.');
            setSideQuestionBusy(false);
            closeSideSocket();
          }
        } catch {
          // ignore malformed frame
        }
      };
      socket.onerror = () => {
        setSideQuestionError('Could not connect to side-question service.');
        setSideQuestionBusy(false);
        closeSideSocket();
      };
      socket.onclose = () => {
        setSideQuestionBusy(false);
        if (sideSocketRef.current === socket) sideSocketRef.current = null;
      };
    } catch (err) {
      setSideQuestionError(err instanceof Error ? err.message : 'Failed to send side question.');
      setSideQuestionBusy(false);
    }
  }, [closeSideSocket, sideQuestionBusy, sideQuestionInput]);
  const handleBrowserUrlChange = useCallback((newUrl: string, title?: string) => {
    setCurrentBrowserUrl(newUrl);
    setPendingBrowserUrl(null);
    if (title) setCurrentBrowserTitle(title);
  }, []);

  if (isCollapsed) {
    return null;
  }

  const normalizedDockQuery = searchQuery.trim().toLowerCase();
  const matchesDockTool = (label: string, keywords = '') => (
    !normalizedDockQuery || `${label} ${keywords}`.toLowerCase().includes(normalizedDockQuery)
  );
  const anyDockToolMatches = !normalizedDockQuery || [
    'review diff git changes',
    'artifacts plan walkthrough',
    'memory project notes',
    'files explorer editor',
    'terminal shell console',
    'problems diagnostics lint',
    'browser web search',
    'browser preview localhost',
    'side question quick ask',
    'plugins mcp servers',
  ].some((entry) => entry.includes(normalizedDockQuery));

  return (
    <aside
      aria-label="Workspace Dock"
      style={isExpanded ? undefined : { width: `${width}px` }}
      className={`relative flex max-w-full flex-col rounded-none border-y-0 border-r-0 border-l border-slate-800/70 bg-[var(--color-surface)] text-[var(--color-text)] select-text h-full overflow-visible p-0 m-0 max-lg:absolute max-lg:inset-y-0 max-lg:right-0 max-lg:z-30 max-lg:shadow-2xl ${
        isExpanded ? 'flex-1 min-w-0' : 'shrink-0'
      }`}
    >
      {/* Resizer handle (invisible 6px hit-zone, 2px centered hairline on hover/drag) */}
      {!isExpanded && (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize Workspace Dock"
          tabIndex={0}
          onMouseDown={onStartResize}
          className="group absolute inset-y-0 -left-[3px] w-[6px] z-20 flex items-stretch justify-center cursor-col-resize bg-transparent select-none"
          title="Drag to resize dock"
        >
          <span className="w-[2px] h-full bg-transparent group-hover:bg-sky-500/70 group-active:bg-sky-400/90 transition-colors duration-150 pointer-events-none" />
        </div>
      )}

      {/* Dock Top Bar (Antigravity-style tabs & controls) */}
      <div className="flex h-11 items-center justify-between border-b border-slate-800/70 bg-[#12151b] px-3 shrink-0 select-none">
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
                    {activeTab === 'artifacts' && '📋 Artifacts'}
                    {activeTab === 'memory' && '🧠 Project Memory'}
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
              const raw = searchQuery.trim();
              const normalizedUrl = /^localhost(:\d+)?(\/.*)?$/i.test(raw)
                ? `http://${raw}`
                : raw;
              setPendingBrowserUrl(normalizedUrl || null);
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
              placeholder="Filter tools or enter a URL"
              className="w-full rounded-2xl border border-slate-800 bg-[#161922] pl-9 pr-4 py-2 text-xs text-slate-200 placeholder:text-slate-500 outline-none focus:border-sky-500/60 shadow-inner"
            />
          </form>

          {/* Overview Quick-Jump Sections */}
          <div className="space-y-1">
            {matchesDockTool('Review', 'diff git changes') && (
            <button
              type="button"
              onClick={() => onSelectTab('review')}
              className="w-full flex items-center gap-3.5 rounded-xl px-3 py-2 text-xs font-medium text-slate-300 hover:bg-[#1a1e27] hover:text-sky-300 transition-colors text-left group"
            >
              <span className="text-sm opacity-80 group-hover:opacity-100">📝</span>
              <span className="flex-1">Review</span>
              {reviewSummary && reviewSummary.filesCount > 0 && (
                <span className="font-mono text-[10px] font-semibold">
                  <span className="text-emerald-400">+{reviewSummary.totalAdditions}</span>{' '}
                  <span className="text-rose-400">-{reviewSummary.totalDeletions}</span>
                </span>
              )}
            </button>
            )}

            {matchesDockTool('Artifacts', 'plan walkthrough') && (
            <button
              type="button"
              onClick={() => onSelectTab('artifacts')}
              className="w-full flex items-center gap-3.5 rounded-xl px-3 py-2 text-xs font-medium text-slate-300 hover:bg-[#1a1e27] hover:text-sky-300 transition-colors text-left group"
            >
              <span className="text-sm opacity-80 group-hover:opacity-100">📋</span>
              <span className="flex-1">Artifacts</span>
              {artifactCount > 0 && (
                <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-sky-300">
                  {artifactCount}
                </span>
              )}
            </button>
            )}

            {matchesDockTool('Memory', 'project notes') && (
            <button
              type="button"
              data-testid="overview-memory-button"
              onClick={() => onSelectTab('memory')}
              className="w-full flex items-center gap-3.5 rounded-xl px-3 py-2 text-xs font-medium text-slate-300 hover:bg-[#1a1e27] hover:text-sky-300 transition-colors text-left group"
            >
              <span className="text-sm opacity-80 group-hover:opacity-100">🧠</span>
              <span className="flex-1">Memory</span>
              {memoryCount > 0 && (
                <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-emerald-300">
                  {memoryCount}
                </span>
              )}
            </button>
            )}

            {matchesDockTool('Files', 'explorer editor') && (
            <button
              type="button"
              onClick={() => onSelectTab('explorer')}
              className="w-full flex items-center gap-3.5 rounded-xl px-3 py-2 text-xs font-medium text-slate-300 hover:bg-[#1a1e27] hover:text-sky-300 transition-colors text-left group"
            >
              <span className="text-sm opacity-80 group-hover:opacity-100">📁</span>
              <span className="flex-1">Files</span>
            </button>
            )}

            {matchesDockTool('Terminal', 'shell console') && (
            <button
              type="button"
              onClick={() => onSelectTab('terminal')}
              className="w-full flex items-center gap-3.5 rounded-xl px-3 py-2 text-xs font-medium text-slate-300 hover:bg-[#1a1e27] hover:text-sky-300 transition-colors text-left group"
            >
              <span className="text-sm opacity-80 group-hover:opacity-100">💻</span>
              <span className="flex-1">Terminal</span>
            </button>
            )}

            {!normalizedDockQuery && modifiedFiles.length > 0 && (
              <div className="mt-2 rounded-xl border border-slate-800/80 bg-[#12161f] p-2">
                <p className="mb-1 px-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                  Modified Files ({modifiedFiles.length})
                </p>
                <div className="space-y-0.5">
                  {modifiedFiles.slice(0, 6).map((mf) => (
                    <button
                      key={mf.path}
                      type="button"
                      onClick={() => {
                        if (onOpenModifiedFile) onOpenModifiedFile(mf.path);
                        else onSelectTab('review');
                      }}
                      className="flex w-full items-center justify-between gap-2 rounded px-1.5 py-1 text-left font-mono text-[11px] text-slate-300 hover:bg-slate-800/70 hover:text-sky-200"
                    >
                      <span className="truncate">{mf.path}</span>
                      <span className="shrink-0 text-[10px]">
                        <span className="text-emerald-400">+{mf.additions}</span>{' '}
                        <span className="text-rose-400">-{mf.deletions}</span>
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {matchesDockTool('Problems', 'diagnostics lint') && (
            <button
              type="button"
              onClick={() => onSelectTab('problems')}
              className="w-full flex items-center gap-3.5 rounded-xl px-3 py-2 text-xs font-medium text-slate-300 hover:bg-[#1a1e27] hover:text-sky-300 transition-colors text-left group"
            >
              <span className="text-sm opacity-80 group-hover:opacity-100">⚠️</span>
              <span className="flex-1">Problems</span>
            </button>
            )}

            {matchesDockTool('Browser', 'web search') && (
            <button
              type="button"
              onClick={() => onSelectTab('browser')}
              className="w-full flex items-center gap-3.5 rounded-xl px-3 py-2 text-xs font-medium text-slate-300 hover:bg-[#1a1e27] hover:text-sky-300 transition-colors text-left group"
            >
              <span className="text-sm opacity-80 group-hover:opacity-100">🌐</span>
              <span className="flex-1">Browser</span>
            </button>
            )}

            {matchesDockTool('Browser Preview', 'localhost') && (
            <button
              type="button"
              onClick={() => onSelectTab('preview')}
              className="w-full flex items-center gap-3.5 rounded-xl px-3 py-2 text-xs font-medium text-slate-300 hover:bg-[#1a1e27] hover:text-sky-300 transition-colors text-left group"
            >
              <span className="text-sm opacity-80 group-hover:opacity-100">🌐</span>
              <span className="flex-1">{previewUrl ? 'Open Preview' : 'Browser Preview'}</span>
              {previewUrl && <span className="max-w-40 truncate font-mono text-[10px] text-emerald-300">{previewUrl}</span>}
            </button>
            )}

            {matchesDockTool('Side Question', 'quick ask') && (
            <button
              type="button"
              onClick={() => {
                setSideQuestionOpen((prev) => {
                  const next = !prev;
                  if (!next) {
                    closeSideSocket();
                    setSideQuestionBusy(false);
                  }
                  return next;
                });
              }}
              aria-expanded={sideQuestionOpen}
              className={`w-full flex items-center gap-3.5 rounded-xl px-3 py-2 text-xs font-medium transition-colors text-left group ${
                sideQuestionOpen
                  ? 'bg-[#1a1e27] text-sky-300'
                  : 'text-slate-300 hover:bg-[#1a1e27] hover:text-sky-300'
              }`}
            >
              <span className="text-sm opacity-80 group-hover:opacity-100">💬</span>
              <span className="flex-1">Side Question</span>
            </button>
            )}

            {sideQuestionOpen && (
              <div
                data-testid="dock-side-question-panel"
                className="mx-1 rounded-xl border border-slate-700/80 bg-[#141821] p-2.5 space-y-2"
              >
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-medium text-slate-300">Quick Side Question</span>
                  <button
                    type="button"
                    aria-label="Close side question"
                    onClick={() => {
                      closeSideSocket();
                      setSideQuestionBusy(false);
                      setSideQuestionOpen(false);
                    }}
                    className="rounded px-1 text-xs text-slate-400 hover:bg-slate-800 hover:text-slate-200"
                  >
                    ✕
                  </button>
                </div>
                <form
                  onSubmit={(event) => {
                    event.preventDefault();
                    submitSideQuestion();
                  }}
                  className="flex items-center gap-1.5"
                >
                  <input
                    type="text"
                    value={sideQuestionInput}
                    onChange={(event) => setSideQuestionInput(event.target.value)}
                    placeholder="Ask a quick question..."
                    className="min-w-0 flex-1 rounded-lg border border-slate-700 bg-[#0d1017] px-2.5 py-1.5 text-xs text-slate-200 placeholder:text-slate-500 outline-none focus:border-sky-500/70"
                  />
                  <button
                    type="submit"
                    disabled={!sideQuestionInput.trim() || sideQuestionBusy}
                    className="shrink-0 rounded-lg bg-sky-600 px-2.5 py-1.5 text-[11px] font-medium text-white hover:bg-sky-500 disabled:opacity-40"
                  >
                    {sideQuestionBusy ? '...' : 'Ask'}
                  </button>
                </form>
                {sideQuestionError && (
                  <p className="text-[11px] text-rose-300">{sideQuestionError}</p>
                )}
                {(sideQuestionAnswer || sideQuestionBusy) && (
                  <div className="max-h-40 overflow-y-auto rounded-lg border border-slate-800 bg-[#0c0f16] p-2 text-[11px] leading-relaxed text-slate-200 whitespace-pre-wrap">
                    {sideQuestionAnswer || 'Thinking...'}
                  </div>
                )}
              </div>
            )}

            {matchesDockTool('Plugins', 'mcp servers') && (
            <button
              type="button"
              onClick={() => {
                if (onOpenMcpSettings) {
                  onOpenMcpSettings();
                } else {
                  onSelectTab('history');
                }
              }}
              className="w-full flex items-center justify-between rounded-xl px-3 py-2 text-xs font-medium text-slate-300 hover:bg-[#1a1e27] hover:text-sky-300 transition-colors text-left group"
            >
              <div className="flex items-center gap-3.5">
                <span className="text-sm opacity-80 group-hover:opacity-100">🧩</span>
                <span>Plugins</span>
              </div>
              <span className="text-slate-600 text-[11px] group-hover:text-slate-400">›</span>
            </button>
            )}

            {!anyDockToolMatches && (
              <div className="rounded-xl border border-dashed border-slate-800 px-3 py-3 text-center text-[11px] text-slate-400">
                No matching tools. Press <span className="font-mono text-sky-300">Enter</span> to open or search in Browser.
              </div>
            )}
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

        {/* 4c. Artifacts Panel */}
        {artifactsContent && (
          <div
            role="tabpanel"
            aria-hidden={activeTab !== 'artifacts'}
            className={`h-full overflow-hidden flex flex-col min-h-0 ${
              activeTab === 'artifacts' ? 'flex' : 'hidden'
            }`}
          >
            {artifactsContent}
          </div>
        )}

        {/* 4d. Project Memory Panel */}
        {memoryContent && (
          <div
            role="tabpanel"
            aria-hidden={activeTab !== 'memory'}
            className={`h-full overflow-hidden flex flex-col min-h-0 ${
              activeTab === 'memory' ? 'flex' : 'hidden'
            }`}
          >
            {memoryContent}
          </div>
        )}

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
