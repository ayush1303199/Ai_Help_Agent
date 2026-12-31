import { useEffect, useMemo, useRef, useState, useCallback } from 'react';
import { normalizeProjectRoot } from './codingSessionStore';
import {
  loadWorkspaceDirectoryChildren,
  loadWorkspaceFileTree,
  readWorkspaceFile,
  type WorkspaceFileTreeNode,
} from './workspaceProjectApi';
import type { WorkspaceViewerTab } from './workspace/viewer/useWorkspaceFileViewer';
import { CodeMirrorReadOnlyViewer } from './workspace/viewer/CodeMirrorReadOnlyViewer';
import { runtimeConfig } from '../../config/runtimeConfig';
import { codingFetch } from './codingTransport';

interface AppliedFile {
  path: string;
}

export interface ViewerPropsContract {
  openTabs: WorkspaceViewerTab[];
  activeTab: WorkspaceViewerTab | null;
  worktreePath?: string | null;
  onSelectTab: (path: string) => void;
  onCloseTab: (path: string) => void;
  onCloseAllTabs: () => void;
  onRetry: () => void;
  onFileSaved?: (path: string, nextContent: string) => void;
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

interface CachedProjectTree {
  nodes: WorkspaceFileTreeNode[];
  expanded: Set<string>;
  truncated: boolean;
}

const fileTreeByProjectCache = new Map<string, CachedProjectTree>();
const fileTreeGenerationByProject = new Map<string, number>();

// eslint-disable-next-line react-refresh/only-export-components
export function evictProjectFileTreeCache(projectRoot: string): void {
  const key = normalizeProjectRoot(projectRoot);
  if (!key) return;
  fileTreeGenerationByProject.set(key, (fileTreeGenerationByProject.get(key) || 0) + 1);
  fileTreeByProjectCache.delete(key);
}

// eslint-disable-next-line react-refresh/only-export-components
export async function prewarmWorkspaceFileTrees(
  projectRoots: string[],
  signal?: AbortSignal,
): Promise<void> {
  for (const root of projectRoots) {
    if (signal?.aborted) return;
    if (!root || !root.trim()) continue;
    const key = normalizeProjectRoot(root);
    if (fileTreeByProjectCache.has(key)) continue;
    const generation = fileTreeGenerationByProject.get(key) || 0;
    try {
      const result = await loadWorkspaceFileTree('.', root, { lazy: true, signal });
      if (signal?.aborted) return;
      if ((fileTreeGenerationByProject.get(key) || 0) !== generation) continue;
      if (!fileTreeByProjectCache.has(key)) {
        fileTreeByProjectCache.set(key, {
          nodes: result.nodes,
          expanded: new Set(['.']),
          truncated: result.truncated,
        });
      }
    } catch {
      if (signal?.aborted) return;
    }
  }
}

function mergeTopLevelNodesPreservingChildren(
  freshTopLevel: WorkspaceFileTreeNode[],
  previousNodes: WorkspaceFileTreeNode[],
): WorkspaceFileTreeNode[] {
  const prevByPath = new Map(previousNodes.map((n) => [n.path, n]));
  return freshTopLevel.map((node) => {
    const prev = prevByPath.get(node.path);
    if (prev && prev.type === 'directory' && prev.childrenLoaded && prev.children) {
      return {
        ...node,
        children: prev.children,
        childrenLoaded: true,
      };
    }
    return node;
  });
}

function updateFolderChildrenInTree(
  items: WorkspaceFileTreeNode[],
  targetPath: string,
  children: WorkspaceFileTreeNode[],
): WorkspaceFileTreeNode[] {
  return items.map((item) => {
    if (item.path === targetPath) {
      return { ...item, children, childrenLoaded: true, hasChildren: children.length > 0 };
    }
    if (item.children && item.children.length > 0 && targetPath.startsWith(`${item.path}/`)) {
      return { ...item, children: updateFolderChildrenInTree(item.children, targetPath, children) };
    }
    return item;
  });
}

export function ProjectFileTreeExplorer({
  projectRoot,
  refreshVersion,
  appliedFiles,
  onOpenFile,
  viewerProps,
}: ProjectFileTreeExplorerProps) {
  const cacheKey = useMemo(() => normalizeProjectRoot(projectRoot), [projectRoot]);
  const initialCached = fileTreeByProjectCache.get(cacheKey);
  const [nodes, setNodes] = useState<WorkspaceFileTreeNode[]>(() => initialCached?.nodes || []);
  const [nodesOwnerKey, setNodesOwnerKey] = useState<string>(() => (initialCached ? cacheKey : ''));
  const [expanded, setExpanded] = useState<Set<string>>(() => (
    initialCached ? new Set(initialCached.expanded) : new Set(['.'])
  ));
  const [loadingFolders, setLoadingFolders] = useState<Set<string>>(() => new Set());
  const [selected, setSelected] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(!initialCached);
  const [truncated, setTruncated] = useState(Boolean(initialCached?.truncated));
  const [refreshAttempt, setRefreshAttempt] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [changeBadges, setChangeBadges] = useState<Map<string, 'NEW' | 'MODIFIED'>>(() => new Map());

  const activeCached = nodesOwnerKey === cacheKey ? null : fileTreeByProjectCache.get(cacheKey);
  const renderedNodes = useMemo(
    () => (nodesOwnerKey === cacheKey ? nodes : (activeCached?.nodes || [])),
    [activeCached?.nodes, cacheKey, nodes, nodesOwnerKey],
  );
  const renderedExpanded = useMemo(
    () => (nodesOwnerKey === cacheKey ? expanded : (activeCached?.expanded || new Set(['.']))),
    [activeCached?.expanded, cacheKey, expanded, nodesOwnerKey],
  );

  // Editor layout controls
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [containerWidth, setContainerWidth] = useState<number>(0);
  const isCompactLayout = containerWidth > 0 && containerWidth < 640;
  const userToggledTreeRef = useRef(false);
  const prevCompactRef = useRef(false);
  const [showTree, setShowTree] = useState<boolean>(true);
  const [wrapLines, setWrapLines] = useState<boolean>(true);
  const [copied, setCopied] = useState<boolean>(false);
  const [editableDraft, setEditableDraft] = useState<boolean>(false);
  const [draftContent, setDraftContent] = useState<string>('');
  const [savingFile, setSavingFile] = useState<boolean>(false);
  const [saveBadge, setSaveBadge] = useState<{ ok: boolean; label: string } | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);

  const activeViewerPath = viewerProps?.activeTab?.path || null;
  const activeViewerContent = viewerProps?.activeTab?.content || '';

  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const updateWidth = () => setContainerWidth(el.clientWidth);
    updateWidth();
    const ro = new ResizeObserver((entries) => {
      const nextWidth = entries[0]?.contentRect?.width ?? el.clientWidth;
      setContainerWidth(nextWidth);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    if (isCompactLayout && !prevCompactRef.current) {
      userToggledTreeRef.current = false;
      if (activeViewerPath) setShowTree(false);
    } else if (!isCompactLayout && prevCompactRef.current) {
      userToggledTreeRef.current = false;
      setShowTree(true);
    } else if (isCompactLayout && activeViewerPath && !userToggledTreeRef.current) {
      setShowTree(false);
    }
    prevCompactRef.current = isCompactLayout;
  }, [isCompactLayout, activeViewerPath]);

  useEffect(() => {
    setEditableDraft(false);
    setDraftContent(activeViewerContent);
    setSaveBadge(null);
    setSaveError(null);
    // Reset draft only when switching the active file path.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeViewerPath]);

  useEffect(() => {
    if (!editableDraft) {
      setDraftContent(activeViewerContent);
    }
  }, [activeViewerContent, editableDraft]);

  const draftHasChanges = Boolean(editableDraft && viewerProps?.activeTab && draftContent !== activeViewerContent);

  const handleSaveDraft = useCallback(async (contentOverride?: string) => {
    const tab = viewerProps?.activeTab;
    if (!tab?.path || !editableDraft || savingFile) return;
    const textToSave = typeof contentOverride === 'string' ? contentOverride : draftContent;
    if (textToSave === tab.content) return;
    setSavingFile(true);
    setSaveError(null);
    setSaveBadge(null);
    try {
      const response = await codingFetch(`${runtimeConfig.services.http.baseUrl}/api/coding/write-file`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectRoot: projectRoot || undefined,
          worktreePath: viewerProps?.worktreePath || undefined,
          path: tab.path,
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
      viewerProps?.onFileSaved?.(tab.path, textToSave);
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
      setSaveError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingFile(false);
    }
  }, [draftContent, editableDraft, projectRoot, savingFile, viewerProps]);

  const previousPaths = useRef<Set<string> | null>(null);
  const previousRoot = useRef(projectRoot);
  const treeAbortRef = useRef<AbortController | null>(null);
  const folderAbortMapRef = useRef<Map<string, AbortController>>(new Map());

  const appliedFilesKey = useMemo(() => (
    appliedFiles
      .map((file) => file.path.replace(/\\/g, '/').replace(/^\.\//, ''))
      .join('\n')
  ), [appliedFiles]);

  useEffect(() => {
    let active = true;
    const key = normalizeProjectRoot(projectRoot);
    const generation = fileTreeGenerationByProject.get(key) || 0;
    if (treeAbortRef.current) {
      treeAbortRef.current.abort();
      treeAbortRef.current = null;
    }
    for (const ctrl of folderAbortMapRef.current.values()) {
      ctrl.abort();
    }
    folderAbortMapRef.current.clear();

    if (previousRoot.current !== projectRoot) {
      previousPaths.current = null;
      previousRoot.current = projectRoot;
    }

    const cached = fileTreeByProjectCache.get(key);
    if (cached && refreshAttempt === 0) {
      // 0 ms instant switch from per-project cache
      setNodes(cached.nodes);
      setNodesOwnerKey(key);
      setExpanded(new Set(cached.expanded));
      setTruncated(cached.truncated);
      setLoading(false);
      setError(null);
    } else if (!cached) {
      setNodes([]);
      setNodesOwnerKey(key);
      setLoading(true);
      setError(null);
    }

    const controller = new AbortController();
    treeAbortRef.current = controller;

    const runFetch = () => {
      if (!active || controller.signal.aborted) return;
      void loadWorkspaceFileTree('.', projectRoot, { lazy: true, signal: controller.signal })
        .then((result) => {
          if (!active || controller.signal.aborted) return;
          if ((fileTreeGenerationByProject.get(key) || 0) !== generation) return;
          const prevEntry = fileTreeByProjectCache.get(key);
          const mergedNodes = prevEntry
            ? mergeTopLevelNodesPreservingChildren(result.nodes, prevEntry.nodes)
            : result.nodes;
          const currentPaths = new Set<string>();
          const collectPaths = (items: WorkspaceFileTreeNode[]) => {
            items.forEach((node) => {
              currentPaths.add(node.path.replace(/\\/g, '/'));
              if (node.children) collectPaths(node.children);
            });
          };
          collectPaths(mergedNodes);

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
          const nextExpanded = prevEntry?.expanded ? new Set(prevEntry.expanded) : new Set(['.']);
          fileTreeByProjectCache.set(key, {
            nodes: mergedNodes,
            expanded: nextExpanded,
            truncated: result.truncated,
          });
          setNodes(mergedNodes);
          setNodesOwnerKey(key);
          setTruncated(result.truncated);
          setExpanded(nextExpanded);
        })
        .catch((reason: unknown) => {
          if (!active || controller.signal.aborted) return;
          if ((reason as { name?: string })?.name === 'AbortError') return;
          if (!cached) {
            setError(reason instanceof Error ? reason.message : String(reason));
          }
        })
        .finally(() => {
          if (active && !controller.signal.aborted) {
            setLoading(false);
          }
        });
    };

    // Stale-while-revalidate: 300ms debounce when cached; immediate shallow fetch when cold
    const timer = cached && refreshAttempt === 0
      ? window.setTimeout(runFetch, 300)
      : (runFetch(), null);

    return () => {
      active = false;
      if (timer !== null) window.clearTimeout(timer);
      controller.abort();
    };
  }, [projectRoot, refreshVersion, appliedFilesKey, refreshAttempt]);

  const visibleNodes = useMemo(() => filterTree(renderedNodes, search.trim().toLowerCase()), [renderedNodes, search]);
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
    walk(renderedNodes);
    return paths;
  }, [renderedNodes]);

  const areAllExpanded = useMemo(() => (
    allFolderPaths.length > 0 && allFolderPaths.every((p) => renderedExpanded.has(p))
  ), [allFolderPaths, renderedExpanded]);

  const toggleExpandAll = useCallback(() => {
    if (areAllExpanded) {
      setExpanded(new Set(['.']));
    } else {
      setExpanded(new Set(allFolderPaths));
    }
  }, [areAllExpanded, allFolderPaths]);

  const handleFileClick = useCallback(async (path: string) => {
    setSelected(path);
    if (isCompactLayout) {
      userToggledTreeRef.current = false;
      setShowTree(false);
    }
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
  }, [isCompactLayout, viewerProps, onOpenFile]);

  const toggleFolder = useCallback((node: WorkspaceFileTreeNode) => {
    const folderPath = node.path;
    const isCurrentlyExpanded = expanded.has(folderPath);
    const nextExpanded = new Set(expanded);
    if (isCurrentlyExpanded) nextExpanded.delete(folderPath);
    else nextExpanded.add(folderPath);
    setExpanded(nextExpanded);

    const key = normalizeProjectRoot(projectRoot);
    const cached = fileTreeByProjectCache.get(key);
    if (cached) {
      fileTreeByProjectCache.set(key, { ...cached, expanded: new Set(nextExpanded) });
    }

    if (!isCurrentlyExpanded && node.type === 'directory' && node.childrenLoaded === false) {
      const generation = fileTreeGenerationByProject.get(key) || 0;
      const existingCtrl = folderAbortMapRef.current.get(folderPath);
      if (existingCtrl) existingCtrl.abort();
      const ctrl = new AbortController();
      folderAbortMapRef.current.set(folderPath, ctrl);
      setLoadingFolders((prev) => new Set(prev).add(folderPath));
      void loadWorkspaceDirectoryChildren(folderPath, projectRoot, ctrl.signal)
        .then((children) => {
          if (ctrl.signal.aborted) return;
          if ((fileTreeGenerationByProject.get(key) || 0) !== generation) return;
          setNodes((prevNodes) => {
            const updated = updateFolderChildrenInTree(prevNodes, folderPath, children);
            const curCache = fileTreeByProjectCache.get(key);
            fileTreeByProjectCache.set(key, {
              nodes: updated,
              expanded: curCache?.expanded || new Set(nextExpanded),
              truncated: Boolean(curCache?.truncated),
            });
            return updated;
          });
        })
        .catch((err: unknown) => {
          if ((err as { name?: string })?.name === 'AbortError') return;
        })
        .finally(() => {
          folderAbortMapRef.current.delete(folderPath);
          setLoadingFolders((prev) => {
            if (!prev.has(folderPath)) return prev;
            const next = new Set(prev);
            next.delete(folderPath);
            return next;
          });
        });
    }
  }, [expanded, projectRoot]);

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
    const isExpanded = renderedExpanded.has(node.path) || Boolean(search.trim());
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
              toggleFolder(node);
            } else {
              void handleFileClick(node.path);
            }
          }}
          className={`group flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-left text-xs transition-colors cursor-pointer ${
            isSelected
              ? 'bg-sky-500/20 text-sky-200 border-l-2 border-sky-400 font-medium'
              : 'text-slate-300 hover:bg-[#18181b] hover:text-slate-100'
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
            loadingFolders.has(node.path) ? (
              <span className="shrink-0 text-[10px] text-sky-400 font-mono">...</span>
            ) : node.childrenLoaded && node.children ? (
              <span className="shrink-0 text-[10px] text-slate-500 font-mono">
                {node.children.length}
              </span>
            ) : node.hasChildren ? (
              <span className="shrink-0 text-[10px] text-slate-600 font-mono">+</span>
            ) : null
          ) : (
            <span className="shrink-0 text-[10px] text-slate-500 font-mono opacity-80 group-hover:opacity-100">
              {formatSize(node.size)}
            </span>
          )}

          {badge && (
            <span
              className={`rounded px-1 text-[10px] font-semibold tracking-wider shrink-0 ${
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
      ref={containerRef}
      aria-label="Project Explorer & Editor"
      className="flex flex-col h-full w-full flex-1 min-h-0 min-w-0 bg-[#08080a] text-slate-200 select-none overflow-hidden font-sans"
    >
      {/* 1. Unified Header Bar */}
      <div className="flex items-center justify-between px-3 py-1.5 border-b border-slate-800 bg-[#101012] shrink-0">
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
            onClick={() => {
              userToggledTreeRef.current = true;
              setShowTree((prev) => !prev);
            }}
            title={showTree ? 'Hide File Tree (Maximize Editor)' : 'Show File Tree'}
            className={`px-2 py-0.5 rounded text-[11px] font-medium transition-colors flex items-center gap-1 ${
              showTree
                ? 'bg-slate-800 text-sky-300 border border-slate-700/80'
                : 'text-slate-400 hover:bg-slate-800 hover:text-slate-200'
            }`}
          >
            <span>◫</span> {showTree ? 'Hide Files' : 'Files'}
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
      <div className="relative flex-1 min-h-0 flex overflow-hidden">
        {showTree && isCompactLayout && (
          <div
            aria-hidden="true"
            onClick={() => {
              userToggledTreeRef.current = true;
              setShowTree(false);
            }}
            className="absolute inset-0 z-10 bg-black/40"
          />
        )}
        {/* Left Column: File Tree Explorer */}
        {showTree && (
          <div
            className={
              isCompactLayout
                ? 'absolute inset-y-0 left-0 z-20 w-64 max-w-[85%] shadow-2xl border-r border-slate-700/80 flex flex-col bg-[#08080a] overflow-hidden'
                : 'w-56 min-w-[190px] max-w-[300px] shrink-0 border-r border-slate-800 flex flex-col bg-[#08080a] overflow-hidden'
            }
          >
            {/* Search Filter Box */}
            <div className="p-2 border-b border-slate-800/80 shrink-0">
              <div className="relative flex items-center w-full">
                <span className="absolute left-2 text-xs text-slate-500 select-none">🔍</span>
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Filter files…"
                  className="w-full rounded-md border border-slate-800 bg-[#101012] pl-6 pr-6 py-1 text-[11px] text-slate-100 placeholder:text-slate-500 outline-none focus:border-sky-500/70 focus:bg-[#18181b] transition-colors font-mono"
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
              <div role="status" className="p-1.5 mx-2 my-1 rounded bg-amber-500/10 border border-amber-500/20 text-amber-300 text-[10px]">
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
            <div className="px-2.5 py-1 border-t border-slate-800/80 bg-[#101012] text-[10px] text-slate-500 flex items-center justify-between shrink-0">
              <span>{nodes.length} items</span>
              <span className="font-mono text-[10px] text-slate-600">UTF-8</span>
            </div>
          </div>
        )}

        {/* Right Column: Code Editor / Viewer */}
        <div className="flex-1 min-w-0 flex flex-col bg-[#08080a] overflow-hidden">
          {activeTab ? (
            <>
              {/* File Tabs Bar */}
              <div className="flex items-center justify-between border-b border-slate-800/80 bg-[#101012] px-2 py-1 shrink-0 overflow-x-auto select-none gap-1 [&::-webkit-scrollbar]:hidden" style={{ scrollbarWidth: 'none' }}>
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
                          {tab.path === activeTab.path && draftHasChanges && (
                            <span className="text-amber-400 font-bold" title="Unsaved changes">•</span>
                          )}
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

                {/* Editor Action Buttons (Edit, Save, Copy, Wrap Lines) */}
                <div className="flex items-center gap-1.5 shrink-0 pl-2">
                  {!activeTab.loading && !activeTab.error && !activeTab.isBinary && (
                    <>
                      <button
                        type="button"
                        data-testid="viewer-edit-toggle"
                        onClick={() => {
                          setSaveError(null);
                          setSaveBadge(null);
                          setEditableDraft((prev) => {
                            const next = !prev;
                            setDraftContent(activeTab.content);
                            return next;
                          });
                        }}
                        title={editableDraft ? 'Switch back to Read-Only mode' : 'Switch to Edit mode (Ctrl+S to save directly)'}
                        className={`rounded px-1.5 py-0.5 text-[10px] font-mono border transition-colors ${
                          editableDraft
                            ? 'border-amber-400/60 bg-amber-500/20 text-amber-200'
                            : 'border-slate-700 bg-slate-800/60 text-slate-300 hover:border-amber-500/40'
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
                          className="rounded border border-emerald-500/50 bg-emerald-600/80 px-1.5 py-0.5 text-[10px] font-semibold text-white hover:bg-emerald-500 disabled:opacity-40"
                        >
                          {savingFile ? 'Saving…' : 'Save (Ctrl+S)'}
                        </button>
                      )}
                    </>
                  )}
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
              <div className="flex items-center justify-between border-b border-slate-800/60 bg-[#08080a] px-3 py-1 text-[11px] font-mono text-slate-400 shrink-0">
                <span className="truncate max-w-[320px] text-slate-300 font-semibold" title={activeTab.path}>
                  {activeTab.path}
                </span>
                <div className="flex items-center gap-2 text-[10px] shrink-0">
                  <span
                    className={`rounded px-1.5 py-0.5 text-[10px] border font-semibold ${
                      editableDraft
                        ? 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                        : 'bg-sky-500/10 text-sky-300 border-sky-500/20'
                    }`}
                  >
                    {editableDraft ? (draftHasChanges ? 'EDITING •' : 'EDITING') : 'READ ONLY'}
                  </span>
                  {saveBadge && (
                    <span
                      className={`rounded px-1.5 py-0.5 text-[10px] border ${
                        saveBadge.ok
                          ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                          : 'border-amber-500/40 bg-amber-500/15 text-amber-200'
                      }`}
                    >
                      {saveBadge.label}
                    </span>
                  )}
                  <span>{activeTab.lines.length} lines</span>
                </div>
              </div>
              {saveError && (
                <div className="border-b border-rose-500/30 bg-rose-950/30 px-3 py-1 text-[11px] text-rose-200 shrink-0">
                  {saveError}
                </div>
              )}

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
                    content={editableDraft ? draftContent : activeTab.content}
                    path={activeTab.path}
                    wrapLines={wrapLines}
                    editableDraft={editableDraft}
                    onDraftChange={(next) => setDraftContent(next)}
                    onSaveDraft={(next) => void handleSaveDraft(next)}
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
