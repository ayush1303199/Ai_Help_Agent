import { useEffect, useMemo, useRef, useState, useCallback } from 'react';
import {
  loadWorkspaceFileTree,
  readWorkspaceFile,
  type WorkspaceFileTreeNode,
} from './workspaceProjectApi';
import type { WorkspaceViewerTab } from './workspace/viewer/useWorkspaceFileViewer';
import { CodeMirrorReadOnlyViewer } from './workspace/viewer/CodeMirrorReadOnlyViewer';

interface AppliedFile {
  path: string;
}

export interface ViewerPropsContract {
  openTabs: WorkspaceViewerTab[];
  activeTab: WorkspaceViewerTab | null;
  onSelectTab: (path: string) => void;
  onCloseTab: (path: string) => void;
  onCloseAllTabs: () => void;
  onRetry: () => void;
}

interface ProjectFileTreeExplorerProps {
  projectRoot: string;
  refreshVersion: string | number;
  appliedFiles: AppliedFile[];
  onOpenFile?: (path: string) => void;
  viewerProps?: ViewerPropsContract;
  onBackToTools?: () => void;
}

function formatSize(size?: number): string {
  if (size === undefined) return '';
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

function getFileIcon(name: string): string {
  const lower = name.toLowerCase();
  if (lower.endsWith('.tsx') || lower.endsWith('.jsx')) return '⚛️';
  if (lower.endsWith('.ts') || lower.endsWith('.js') || lower.endsWith('.mjs') || lower.endsWith('.cjs')) return '📜';
  if (lower.endsWith('.json') || lower.endsWith('.yml') || lower.endsWith('.yaml') || lower.endsWith('.toml') || lower.includes('config')) return '⚙️';
  if (lower.endsWith('.html') || lower.endsWith('.htm')) return '🌐';
  if (lower.endsWith('.css') || lower.endsWith('.scss') || lower.endsWith('.sass') || lower.endsWith('.less')) return '🎨';
  if (lower.endsWith('.md') || lower.endsWith('.txt') || lower.endsWith('.rst')) return '📝';
  if (lower.endsWith('.png') || lower.endsWith('.jpg') || lower.endsWith('.jpeg') || lower.endsWith('.svg') || lower.endsWith('.gif') || lower.endsWith('.ico')) return '🖼️';
  if (lower.endsWith('.gitignore') || lower.endsWith('.gitattributes')) return '🔀';
  if (lower.endsWith('.py')) return '🐍';
  if (lower.endsWith('.sh') || lower.endsWith('.bat') || lower.endsWith('.cmd') || lower.endsWith('.ps1')) return '⚡';
  if (lower.endsWith('.lock') || lower.endsWith('.lockb')) return '🔒';
  return '📄';
}

function filterTree(nodes: WorkspaceFileTreeNode[], query: string): WorkspaceFileTreeNode[] {
  if (!query) return nodes;
  return nodes.flatMap((node) => {
    const children = node.children ? filterTree(node.children, query) : [];
    return node.name.toLowerCase().includes(query) || children.length
      ? [{ ...node, children }]
      : [];
  });
}

export function ProjectFileTreeExplorer({
  projectRoot,
  refreshVersion,
  appliedFiles,
  onOpenFile,
  viewerProps,
}: ProjectFileTreeExplorerProps) {
  const [nodes, setNodes] = useState<WorkspaceFileTreeNode[]>([]);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(['.']));
  const [selected, setSelected] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(false);
  const [truncated, setTruncated] = useState(false);
  const [refreshAttempt, setRefreshAttempt] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [changeBadges, setChangeBadges] = useState<Map<string, 'NEW' | 'MODIFIED'>>(() => new Map());

  // Editor layout controls
  const [showTree, setShowTree] = useState<boolean>(true);
  const [wrapLines, setWrapLines] = useState<boolean>(true);
  const [copied, setCopied] = useState<boolean>(false);

  const previousPaths = useRef<Set<string> | null>(null);
  const previousRoot = useRef(projectRoot);

  const appliedFilesKey = useMemo(() => (
    appliedFiles
      .map((file) => file.path.replace(/\\/g, '/').replace(/^\.\//, ''))
      .join('\n')
  ), [appliedFiles]);

  useEffect(() => {
    let active = true;
    if (previousRoot.current !== projectRoot) {
      previousPaths.current = null;
      previousRoot.current = projectRoot;
    }
    setLoading(true);
    setError(null);

    void loadWorkspaceFileTree()
      .then((result) => {
        if (!active) return;
        const currentPaths = new Set<string>();
        const collectPaths = (items: WorkspaceFileTreeNode[]) => {
          items.forEach((node) => {
            currentPaths.add(node.path.replace(/\\/g, '/'));
            if (node.children) collectPaths(node.children);
          });
        };
        collectPaths(result.nodes);

        if (previousPaths.current) {
          const nextBadges = new Map<string, 'NEW' | 'MODIFIED'>();
          for (const path of appliedFilesKey.split('\n').filter(Boolean)) {
            if (currentPaths.has(path)) {
              nextBadges.set(path, previousPaths.current.has(path) ? 'MODIFIED' : 'NEW');
            }
          }
          setChangeBadges(nextBadges);
        } else {
          setChangeBadges(new Map());
        }

        previousPaths.current = currentPaths;
        setNodes(result.nodes);
        setTruncated(result.truncated);
        setExpanded(new Set(['.']));
      })
      .catch((reason: unknown) => {
        if (active) setError(reason instanceof Error ? reason.message : String(reason));
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => { active = false; };
  }, [projectRoot, refreshVersion, appliedFilesKey, refreshAttempt]);

  const visibleNodes = useMemo(() => filterTree(nodes, search.trim().toLowerCase()), [nodes, search]);
  const appliedPaths = useMemo(() => new Set(appliedFilesKey.split('\n').filter(Boolean)), [appliedFilesKey]);

  // Collect all folder paths for Expand All / Collapse All
  const allFolderPaths = useMemo(() => {
    const paths: string[] = [];
    const walk = (items: WorkspaceFileTreeNode[]) => {
      items.forEach((item) => {
        if (item.type === 'directory') {
          paths.push(item.path);
          if (item.children) walk(item.children);
        }
      });
    };
    walk(nodes);
    return paths;
  }, [nodes]);

  const areAllExpanded = useMemo(() => (
    allFolderPaths.length > 0 && allFolderPaths.every((p) => expanded.has(p))
  ), [allFolderPaths, expanded]);

  const toggleExpandAll = useCallback(() => {
    if (areAllExpanded) {
      setExpanded(new Set(['.']));
    } else {
      setExpanded(new Set(allFolderPaths));
    }
  }, [areAllExpanded, allFolderPaths]);

  const handleFileClick = useCallback(async (path: string) => {
    setSelected(path);
    if (viewerProps) {
      // If file is already open, just select its tab
      if (viewerProps.openTabs.some((t) => t.path === path)) {
        viewerProps.onSelectTab(path);
      } else {
        onOpenFile?.(path);
      }
    } else {
      onOpenFile?.(path);
      try {
        await readWorkspaceFile(path);
      } catch {
        // handled upstream
      }
    }
  }, [viewerProps, onOpenFile]);

  const toggleFolder = useCallback((folderPath: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(folderPath)) next.delete(folderPath);
      else next.add(folderPath);
      return next;
    });
  }, []);

  const handleCopyCode = async () => {
    if (!viewerProps?.activeTab?.content) return;
    try {
      await navigator.clipboard.writeText(viewerProps.activeTab.content);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Fallback
    }
  };

  const activeTab = viewerProps?.activeTab || null;
  const openTabs = viewerProps?.openTabs || [];

  const renderNode = (node: WorkspaceFileTreeNode, depth = 0) => {
    const isDirectory = node.type === 'directory';
    const isExpanded = expanded.has(node.path) || Boolean(search.trim());
    const isSelected = selected === node.path || activeTab?.path === node.path;
    const badge = appliedPaths.has(node.path.replace(/\\/g, '/'))
      ? changeBadges.get(node.path.replace(/\\/g, '/'))
      : null;

    return (
      <div key={node.path} className="flex flex-col">
        <button
          type="button"
          onClick={() => {
            if (isDirectory) {
              toggleFolder(node.path);
            } else {
              void handleFileClick(node.path);
            }
          }}
          className={`group flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-left text-xs transition-colors cursor-pointer ${
            isSelected
              ? 'bg-sky-500/20 text-sky-200 border-l-2 border-sky-400 font-medium'
              : 'text-slate-300 hover:bg-[#181d27] hover:text-slate-100'
          }`}
          style={{ paddingLeft: `${depth * 12 + 6}px` }}
        >
          {isDirectory ? (
            <span className="w-3 text-center text-[10px] text-slate-500 group-hover:text-slate-300 transition-transform">
              {isExpanded ? '▾' : '▸'}
            </span>
          ) : (
            <span className="w-3 text-center text-slate-600 text-[10px] select-none">•</span>
          )}

          <span className="text-xs shrink-0 select-none">
            {isDirectory ? (isExpanded ? '📂' : '📁') : getFileIcon(node.name)}
          </span>

          <span className="min-w-0 flex-1 truncate font-mono text-[11px] leading-tight">
            {node.name}
          </span>

          {isDirectory ? (
            node.children && (
              <span className="shrink-0 text-[10px] text-slate-500 font-mono">
                {node.children.length}
              </span>
            )
          ) : (
            <span className="shrink-0 text-[10px] text-slate-500 font-mono opacity-80 group-hover:opacity-100">
              {formatSize(node.size)}
            </span>
          )}

          {badge && (
            <span
              className={`rounded px-1 text-[9px] font-semibold tracking-wider shrink-0 ${
                badge === 'NEW'
                  ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                  : 'bg-amber-500/20 text-amber-300 border border-amber-500/30'
              }`}
            >
              {badge}
            </span>
          )}
        </button>

        {isDirectory && isExpanded && (
          <div className="flex flex-col border-l border-slate-800/60 ml-2">
            {(node.children || []).map((child) => renderNode(child, depth + 1))}
          </div>
        )}
      </div>
    );
  };

  return (
    <div
      aria-label="Project Explorer & Editor"
      className="flex flex-col h-full w-full flex-1 min-h-0 min-w-0 bg-[#0c0e14] text-slate-200 select-none overflow-hidden font-sans"
    >
      {/* 1. Unified Header Bar */}
      <div className="flex items-center justify-between px-3 py-1.5 border-b border-slate-800 bg-[#12151d] shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-xs font-semibold text-slate-200 flex items-center gap-1.5 truncate">
            <span>📁</span> Project Explorer
          </span>
          <span className="text-slate-600 text-xs font-mono">•</span>
          <span className="text-[11px] font-mono text-slate-400 truncate max-w-[200px]" title={projectRoot}>
            {projectRoot}
          </span>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {/* Toggle Sidebar/Tree Button */}
          <button
            type="button"
            onClick={() => setShowTree((prev) => !prev)}
            title={showTree ? 'Hide File Tree (Maximize Editor)' : 'Show File Tree'}
            className={`px-2 py-0.5 rounded text-[11px] font-medium transition-colors flex items-center gap-1 ${
              showTree
                ? 'bg-slate-800 text-sky-300 border border-slate-700/80'
                : 'text-slate-400 hover:bg-slate-800 hover:text-slate-200'
            }`}
          >
            <span>◫</span> {showTree ? 'Tree' : 'Show Tree'}
          </button>

          {allFolderPaths.length > 0 && showTree && (
            <button
              type="button"
              onClick={toggleExpandAll}
              title={areAllExpanded ? 'Collapse All Folders' : 'Expand All Folders'}
              className="px-2 py-0.5 rounded text-[11px] font-medium text-slate-400 hover:bg-slate-800 hover:text-slate-200 transition-colors"
            >
              {areAllExpanded ? '⊟' : '⊞'}
            </button>
          )}

          <button
            type="button"
            onClick={() => setRefreshAttempt((v) => v + 1)}
            disabled={loading}
            title="Refresh File Tree"
            className="flex items-center justify-center w-6 h-6 rounded text-slate-400 hover:bg-slate-800 hover:text-slate-200 text-xs transition-colors disabled:opacity-40"
          >
            ↻
          </button>
        </div>
      </div>

      {/* 2. Main Editor Split: Left = File Tree, Right = Code Viewer */}
      <div className="flex-1 min-h-0 flex overflow-hidden">
        {/* Left Column: File Tree Explorer */}
        {showTree && (
          <div className="w-56 min-w-[190px] max-w-[300px] shrink-0 border-r border-slate-800 flex flex-col bg-[#0f1219] overflow-hidden">
            {/* Search Filter Box */}
            <div className="p-2 border-b border-slate-800/80 shrink-0">
              <div className="relative flex items-center w-full">
                <span className="absolute left-2 text-xs text-slate-500 select-none">🔍</span>
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Filter files…"
                  className="w-full rounded-md border border-slate-800 bg-[#161a24] pl-6 pr-6 py-1 text-[11px] text-slate-100 placeholder:text-slate-500 outline-none focus:border-sky-500/70 focus:bg-[#1a1f2c] transition-colors font-mono"
                />
                {search && (
                  <button
                    type="button"
                    onClick={() => setSearch('')}
                    className="absolute right-1.5 text-slate-400 hover:text-slate-200 text-xs font-bold"
                  >
                    ×
                  </button>
                )}
              </div>
            </div>

            {error && (
              <div role="alert" className="p-1.5 mx-2 my-1 rounded bg-rose-500/10 border border-rose-500/30 text-rose-300 text-[10px]">
                {error}
              </div>
            )}
            {truncated && (
              <div role="status" className="p-1.5 mx-2 my-1 rounded bg-amber-500/10 border border-amber-500/20 text-amber-300 text-[9px]">
                Tree bounded at 20,000 entries.
              </div>
            )}

            {/* Tree Nodes List */}
            <div className="flex-1 min-h-0 overflow-y-auto terminal-scrollbar p-1.5 space-y-0.5">
              {loading && nodes.length === 0 ? (
                <div className="flex flex-col items-center justify-center h-28 gap-2 text-xs text-slate-500">
                  <div className="w-4 h-4 border-2 border-sky-400 border-t-transparent rounded-full animate-spin" />
                  <span className="text-[10px]">Scanning files…</span>
                </div>
              ) : !loading && visibleNodes.length === 0 ? (
                <div className="p-4 text-center text-xs text-slate-500">
                  {search ? `No files match "${search}"` : 'Directory is empty.'}
                </div>
              ) : (
                visibleNodes.map((node) => renderNode(node))
              )}
            </div>

            {/* Tree Footer entry count */}
            <div className="px-2.5 py-1 border-t border-slate-800/80 bg-[#12151d] text-[10px] text-slate-500 flex items-center justify-between shrink-0">
              <span>{nodes.length} items</span>
              <span className="font-mono text-[9px] text-slate-600">UTF-8</span>
            </div>
          </div>
        )}

        {/* Right Column: Code Editor / Viewer */}
        <div className="flex-1 min-w-0 flex flex-col bg-[#0a0c10] overflow-hidden">
          {activeTab ? (
            <>
              {/* File Tabs Bar */}
              <div className="flex items-center justify-between border-b border-slate-800/80 bg-[#12151d] px-2 py-1 shrink-0 overflow-x-auto select-none gap-1 [&::-webkit-scrollbar]:hidden" style={{ scrollbarWidth: 'none' }}>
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
                          onClick={() => viewerProps?.onSelectTab(tab.path)}
                          title={tab.path}
                          className="truncate max-w-[130px] text-left outline-none flex items-center gap-1"
                        >
                          <span className="text-[11px]">{getFileIcon(tab.name)}</span>
                          <span>{tab.name}</span>
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            viewerProps?.onCloseTab(tab.path);
                          }}
                          title={`Close ${tab.name}`}
                          className="text-slate-500 hover:text-rose-400 ml-0.5 text-[11px] leading-none px-0.5 rounded hover:bg-slate-700/60 transition-colors"
                        >
                          ×
                        </button>
                      </div>
                    );
                  })}
                </div>

                {/* Editor Action Buttons (Copy, Wrap Lines) */}
                <div className="flex items-center gap-1.5 shrink-0 pl-2">
                  <button
                    type="button"
                    onClick={() => setWrapLines((prev) => !prev)}
                    title={wrapLines ? 'Disable line wrap' : 'Enable line wrap'}
                    className={`rounded px-1.5 py-0.5 text-[10px] font-mono border transition-colors ${
                      wrapLines
                        ? 'border-sky-500/40 bg-sky-500/10 text-sky-300'
                        : 'border-slate-700 bg-slate-800/60 text-slate-400'
                    }`}
                  >
                    Wrap
                  </button>

                  <button
                    type="button"
                    onClick={handleCopyCode}
                    title="Copy file contents"
                    className="rounded border border-slate-700 bg-slate-800 px-2 py-0.5 text-[10px] text-slate-300 hover:border-slate-600 hover:text-slate-100 transition-colors"
                  >
                    {copied ? '✓ Copied' : 'Copy'}
                  </button>
                </div>
              </div>

              {/* Breadcrumb Info Bar */}
              <div className="flex items-center justify-between border-b border-slate-800/60 bg-[#0d1017] px-3 py-1 text-[11px] font-mono text-slate-400 shrink-0">
                <span className="truncate max-w-[320px] text-slate-300 font-semibold" title={activeTab.path}>
                  {activeTab.path}
                </span>
                <div className="flex items-center gap-2 text-[10px] shrink-0">
                  <span className="rounded bg-sky-500/10 px-1.5 py-0.2 text-[9px] text-sky-300 border border-sky-500/20 font-semibold">
                    READ ONLY
                  </span>
                  <span>{activeTab.lines.length} lines</span>
                </div>
              </div>

              {/* CodeMirror Code Content */}
              <div className="flex-1 min-h-0 overflow-hidden relative">
                {activeTab.loading ? (
                  <div className="flex flex-col items-center justify-center h-full gap-2 text-xs text-sky-400 font-mono">
                    <div className="w-5 h-5 border-2 border-sky-400 border-t-transparent rounded-full animate-spin" />
                    <span>Loading {activeTab.name}…</span>
                  </div>
                ) : activeTab.error ? (
                  <div className="p-4 text-xs text-rose-300 bg-rose-500/10 rounded m-3 border border-rose-500/30">
                    <p className="font-semibold mb-1">Failed to read file</p>
                    <p className="font-mono text-[11px]">{activeTab.error}</p>
                  </div>
                ) : (
                  <CodeMirrorReadOnlyViewer
                    content={activeTab.content}
                    path={activeTab.path}
                    wrapLines={wrapLines}
                  />
                )}
              </div>
            </>
          ) : (
            /* Empty State: No File Selected */
            <div className="flex flex-col items-center justify-center h-full text-center p-6 text-slate-500 select-none">
              <span className="text-4xl mb-3 opacity-60">📄</span>
              <h4 className="text-sm font-medium text-slate-300 mb-1">Select a file to inspect</h4>
              <p className="text-xs text-slate-500 max-w-xs">
                Click any file from the Project Explorer tree on the left to view its code with syntax highlighting and tabs.
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
