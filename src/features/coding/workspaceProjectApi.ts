import { runtimeConfig } from '../../config/runtimeConfig';
import { codingFetch } from './codingTransport';

export interface WorkspaceDirectoryEntry {
  name: string;
  type: 'file' | 'directory';
  size?: number;
  lastModified?: string;
  hasChildren?: boolean;
}

export interface WorkspaceFileTreeNode extends WorkspaceDirectoryEntry {
  path: string;
  children?: WorkspaceFileTreeNode[];
  childrenLoaded?: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export async function listWorkspaceDirectory(
  path: string,
  projectRoot?: string | null,
  signal?: AbortSignal,
): Promise<WorkspaceDirectoryEntry[]> {
  if (window.electronAPI?.listDeveloperDirectory) {
    if (!projectRoot || !String(projectRoot).trim()) {
      return [];
    }
    if (window.electronAPI.getDeveloperProjectState) {
      try {
        const state = await window.electronAPI.getDeveloperProjectState();
        if (state?.status !== 'PROJECT_ATTACHED') {
          return [];
        }
      } catch {
        return [];
      }
    }
    return window.electronAPI.listDeveloperDirectory(path);
  }
  const rootQuery = projectRoot ? `&projectRoot=${encodeURIComponent(projectRoot)}` : '';
  const response = await codingFetch(
    `${runtimeConfig.services.http.baseUrl}/api/coding/list-directory?path=${encodeURIComponent(path)}${rootQuery}&depth=1`,
    signal ? { signal } : undefined,
  );
  if (!response.ok) throw new Error(`Workspace listing failed with HTTP ${response.status}.`);
  const value: unknown = await response.json();
  if (!Array.isArray(value)) throw new Error('Workspace listing returned an invalid response.');
  return value.flatMap((entry): WorkspaceDirectoryEntry[] => (
    typeof entry === 'object' && entry !== null
      && typeof entry.name === 'string'
      && (entry.type === 'file' || entry.type === 'directory')
      ? [{
          name: entry.name,
          type: entry.type,
          ...(typeof entry.size === 'number' && Number.isFinite(entry.size) ? { size: entry.size } : {}),
          ...(typeof (entry as Record<string, unknown>).lastModified === 'string' ? { lastModified: (entry as Record<string, unknown>).lastModified as string } : {}),
          ...(typeof (entry as Record<string, unknown>).hasChildren === 'boolean' ? { hasChildren: (entry as Record<string, unknown>).hasChildren as boolean } : {}),
        }]
      : []
  ));
}

export async function openProjectInExplorer(
  targetPath: string,
  projectRoot?: string | null,
  useActiveElectronProject = false,
): Promise<{ shown: boolean; error?: string }> {
  if (useActiveElectronProject && window.electronAPI?.showDeveloperProjectInFolder) {
    const result = await window.electronAPI.showDeveloperProjectInFolder();
    return { shown: Boolean(result?.shown) };
  }
  const response = await codingFetch(`${runtimeConfig.services.http.baseUrl}/api/coding/open-in-explorer`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      path: targetPath,
      projectRoot: projectRoot || targetPath,
    }),
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    const detail = payload?.detail;
    const msg = typeof detail === 'string'
      ? detail
      : detail && typeof detail.message === 'string'
        ? detail.message
        : `Show in File Explorer failed (HTTP ${response.status}).`;
    return { shown: false, error: msg };
  }
  const data = await response.json().catch(() => ({}));
  return { shown: Boolean((data as { shown?: unknown })?.shown !== false) };
}

export async function readWorkspaceFile(path: string, projectRoot?: string | null): Promise<{ path: string; content: string }> {
  if (window.electronAPI?.readDeveloperFile) {
    return window.electronAPI.readDeveloperFile(path);
  }
  const rootQuery = projectRoot ? `&projectRoot=${encodeURIComponent(projectRoot)}` : '';
  const response = await codingFetch(
    `${runtimeConfig.services.http.baseUrl}/api/coding/read-file?path=${encodeURIComponent(path)}${rootQuery}`,
  );
  if (!response.ok) throw new Error(`Workspace file read failed with HTTP ${response.status}.`);
  const value: unknown = await response.json();
  if (!isRecord(value) || typeof value.path !== 'string' || typeof value.content !== 'string') {
    throw new Error('Workspace file read returned an invalid response.');
  }
  return { path: value.path, content: value.content };
}

const SKIP_TREE_RECURSE_DIRS = new Set([
  'venv',
  '.venv',
  'node_modules',
  '.git',
  '__pycache__',
  '.ai-help-agent',
  'dist',
  'build',
  'target',
  '.next',
  '.turbo',
  '.cache',
  'coverage',
  'out',
  'vendor',
  '.pytest_cache',
  '.mypy_cache',
  '.ruff_cache',
  '.tox',
]);

function entriesToTreeNodes(basePath: string, entries: WorkspaceDirectoryEntry[]): WorkspaceFileTreeNode[] {
  return entries.map((entry) => {
    const nodePath = basePath === '.' ? entry.name : `${basePath}/${entry.name}`;
    return entry.type === 'directory'
      ? {
          ...entry,
          path: nodePath,
          children: [],
          childrenLoaded: false,
        }
      : {
          ...entry,
          path: nodePath,
        };
  });
}

export async function loadWorkspaceDirectoryChildren(
  dirPath: string,
  projectRoot?: string | null,
  signal?: AbortSignal,
): Promise<WorkspaceFileTreeNode[]> {
  const entries = await listWorkspaceDirectory(dirPath, projectRoot, signal);
  return entriesToTreeNodes(dirPath, entries);
}

export async function loadWorkspaceFileTree(
  startPath = '.',
  projectRoot?: string | null,
  options?: { lazy?: boolean; signal?: AbortSignal },
): Promise<{ nodes: WorkspaceFileTreeNode[]; truncated: boolean }> {
  const lazy = options?.lazy !== false;
  if (lazy) {
    const entries = await listWorkspaceDirectory(startPath, projectRoot, options?.signal);
    return {
      nodes: entriesToTreeNodes(startPath, entries),
      truncated: false,
    };
  }
  const root: WorkspaceFileTreeNode[] = [];
  const pending: Array<{ path: string; nodes: WorkspaceFileTreeNode[]; depth: number }> = [
    { path: startPath, nodes: root, depth: 0 },
  ];
  let visited = 0;
  let truncated = false;
  while (pending.length > 0) {
    const current = pending.shift();
    if (!current) break;
    if (current.depth >= 32 || visited >= 20000) {
      truncated = true;
      continue;
    }
    const entries = await listWorkspaceDirectory(current.path, projectRoot, options?.signal);
    for (const entry of entries) {
      if (visited >= 20000) {
        truncated = true;
        break;
      }
      visited += 1;
      const path = current.path === '.' ? entry.name : `${current.path}/${entry.name}`;
      const node: WorkspaceFileTreeNode = { ...entry, path };
      current.nodes.push(node);
      if (entry.type === 'directory') {
        node.children = [];
        node.childrenLoaded = !SKIP_TREE_RECURSE_DIRS.has(entry.name.toLowerCase());
        if (!SKIP_TREE_RECURSE_DIRS.has(entry.name.toLowerCase())) {
          pending.push({ path, nodes: node.children, depth: current.depth + 1 });
        }
      }
    }
  }
  return { nodes: root, truncated };
}
