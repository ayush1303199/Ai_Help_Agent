import { useCallback, useEffect, useRef, useState } from 'react';
import { normalizeProjectRoot } from '../../codingSessionStore';
import { readWorkspaceFile } from '../../workspaceProjectApi';

export interface WorkspaceViewerTab {
  path: string;
  name: string;
  content: string;
  lines: string[];
  loading: boolean;
  error: string | null;
  isBinary: boolean;
  seq: number;
}

export const MAX_VIEWER_TABS = 8;
const MAX_FILE_SIZE_BYTES = 2097152; // 2MB boundary

function isBinaryContent(sample: string): boolean {
  const checkLength = Math.min(sample.length, 512);
  for (let i = 0; i < checkLength; i += 1) {
    if (sample.charCodeAt(i) === 0) return true;
  }
  return false;
}

export interface UseWorkspaceFileViewerResult {
  openTabs: WorkspaceViewerTab[];
  activeFilePath: string | null;
  activeTab: WorkspaceViewerTab | null;
  openFile: (path: string, options?: { forceReload?: boolean }) => Promise<void>;
  refreshFile: (path: string) => Promise<void>;
  markTabSaved: (path: string, nextContent: string) => void;
  closeTab: (path: string) => void;
  selectTab: (path: string) => void;
  closeAllTabs: () => void;
  retryActiveFile: () => void;
}

export function useWorkspaceFileViewer(projectRoot: string | null): UseWorkspaceFileViewerResult {
  const [openTabs, setOpenTabs] = useState<WorkspaceViewerTab[]>([]);
  const [activeFilePath, setActiveFilePath] = useState<string | null>(null);

  const currentProjectRootRef = useRef<string | null>(projectRoot);
  const openTabsRef = useRef<WorkspaceViewerTab[]>([]);
  const activeFilePathRef = useRef<string | null>(activeFilePath);
  const tabsByProjectRef = useRef<Map<string, { openTabs: WorkspaceViewerTab[]; activeFilePath: string | null }>>(new Map());
  const isMountedRef = useRef<boolean>(true);
  const pendingReadsRef = useRef<Map<string, Promise<{ path: string; content: string }>>>(new Map());
  const projectGenerationRef = useRef<Map<string, number>>(new Map());

  openTabsRef.current = openTabs;
  activeFilePathRef.current = activeFilePath;

  // Track component mount status
  useEffect(() => {
    isMountedRef.current = true;
    const pendingReads = pendingReadsRef.current;
    return () => {
      isMountedRef.current = false;
      pendingReads.clear();
    };
  }, []);

  useEffect(() => {
    const handleProjectRemoving = (event: Event) => {
      const detail = (event as CustomEvent<{ projectRoot?: string }>).detail;
      if (!detail?.projectRoot) return;
      const key = normalizeProjectRoot(detail.projectRoot);
      projectGenerationRef.current.set(key, (projectGenerationRef.current.get(key) || 0) + 1);
      tabsByProjectRef.current.delete(key);
      for (const pendingKey of pendingReadsRef.current.keys()) {
        if (pendingKey.startsWith(`${key}:`)) pendingReadsRef.current.delete(pendingKey);
      }
      if (currentProjectRootRef.current && normalizeProjectRoot(currentProjectRootRef.current) === key) {
        currentProjectRootRef.current = null;
        openTabsRef.current = [];
        activeFilePathRef.current = null;
        setOpenTabs([]);
        setActiveFilePath(null);
      }
    };
    window.addEventListener('coding:project-removing', handleProjectRemoving);
    return () => window.removeEventListener('coding:project-removing', handleProjectRemoving);
  }, []);

  // Cache open tabs per project for 0 ms project switching without cross-project contamination
  useEffect(() => {
    if (currentProjectRootRef.current !== projectRoot) {
      const prevRoot = currentProjectRootRef.current;
      if (prevRoot) {
        tabsByProjectRef.current.set(normalizeProjectRoot(prevRoot), {
          openTabs: openTabsRef.current,
          activeFilePath: activeFilePathRef.current,
        });
      }
      currentProjectRootRef.current = projectRoot;
      const cached = projectRoot ? tabsByProjectRef.current.get(normalizeProjectRoot(projectRoot)) : undefined;
      setOpenTabs(cached?.openTabs ?? []);
      setActiveFilePath(cached?.activeFilePath ?? null);
      pendingReadsRef.current.clear();
    }
  }, [projectRoot]);

  const fetchFileContent = useCallback(
    async (targetPath: string, seq: number, boundProjectRoot: string) => {
      const cacheKey = `${normalizeProjectRoot(boundProjectRoot)}:${targetPath}`;
      const projectKey = normalizeProjectRoot(boundProjectRoot);
      const generation = projectGenerationRef.current.get(projectKey) || 0;
      let readPromise = pendingReadsRef.current.get(cacheKey);

      if (!readPromise) {
        readPromise = readWorkspaceFile(targetPath, boundProjectRoot);
        pendingReadsRef.current.set(cacheKey, readPromise);
      }

      try {
        const result = await readPromise;

        // Discard if component unmounted
        if (!isMountedRef.current) return;
        if ((projectGenerationRef.current.get(projectKey) || 0) !== generation) return;

        // Guard 1: Stale project check
        if (
          !currentProjectRootRef.current
          || normalizeProjectRoot(currentProjectRootRef.current) !== normalizeProjectRoot(boundProjectRoot)
        ) return;

        // Guard 2: Tab existence check
        const tabStillExists = openTabsRef.current.some((t) => t.path === targetPath);
        if (!tabStillExists) return;

        // Binary check
        const isBinary = isBinaryContent(result.content);
        const lines = isBinary ? [] : result.content.split(/\r?\n/);

        setOpenTabs((prev) =>
          prev.map((tab) => {
            if (tab.path !== targetPath) return tab;
            // Guard 3: Sequence check (newer request in progress)
            if (tab.seq !== seq) return tab;
            return {
              ...tab,
              content: isBinary ? '' : result.content,
              lines,
              loading: false,
              error: null,
              isBinary,
            };
          })
        );
      } catch (err) {
        if (!isMountedRef.current) return;
        if ((projectGenerationRef.current.get(projectKey) || 0) !== generation) return;
        if (
          !currentProjectRootRef.current
          || normalizeProjectRoot(currentProjectRootRef.current) !== normalizeProjectRoot(boundProjectRoot)
        ) return;

        const rawMessage = err instanceof Error ? err.message : String(err);
        let errorMsg = rawMessage;
        if (rawMessage.toLowerCase().includes('too large') || rawMessage.toLowerCase().includes('size limit')) {
          errorMsg = `File exceeds maximum size limit (${Math.floor(MAX_FILE_SIZE_BYTES / 1024 / 1024)}MB).`;
        }

        setOpenTabs((prev) =>
          prev.map((tab) => {
            if (tab.path !== targetPath) return tab;
            if (tab.seq !== seq) return tab;
            return {
              ...tab,
              loading: false,
              error: errorMsg,
              isBinary: false,
            };
          })
        );
      } finally {
        if (pendingReadsRef.current.get(cacheKey) === readPromise) pendingReadsRef.current.delete(cacheKey);
      }
    },
    []
  );

  const openFile = useCallback(
    async (path: string, options?: { forceReload?: boolean }) => {
      const boundProjectRoot = currentProjectRootRef.current;
      if (!boundProjectRoot) return;

      const normalizedPath = path.replace(/\\/g, '/').replace(/^\.\//, '');
      const fileName = normalizedPath.split('/').pop() || normalizedPath;
      const forceReload = Boolean(options?.forceReload);

      // 1. If tab already open, activate it and optionally force-reload from disk
      const existing = openTabsRef.current.find((t) => t.path === normalizedPath);
      if (existing) {
        setActiveFilePath(normalizedPath);
        if (existing.error || forceReload) {
          const cacheKey = `${normalizeProjectRoot(boundProjectRoot)}:${normalizedPath}`;
          pendingReadsRef.current.delete(cacheKey);
          const nextSeq = existing.seq + 1;
          setOpenTabs((prev) =>
            prev.map((t) =>
              t.path === normalizedPath
                ? { ...t, loading: existing.error ? true : t.loading, error: null, seq: nextSeq }
                : t
            )
          );
          await fetchFileContent(normalizedPath, nextSeq, boundProjectRoot);
        }
        return;
      }

      // 2. New tab: enforce predictable resource limit (max 8 tabs)
      // When limit reached, evict the oldest inactive tab to avoid discarding the active tab
      const nextSeq = 1;
      const newTab: WorkspaceViewerTab = {
        path: normalizedPath,
        name: fileName,
        content: '',
        lines: [],
        loading: true,
        error: null,
        isBinary: false,
        seq: nextSeq,
      };

      setOpenTabs((prev) => {
        if (prev.length >= MAX_VIEWER_TABS) {
          // Find first inactive tab index to replace
          const inactiveIndex = prev.findIndex((t) => t.path !== activeFilePath);
          if (inactiveIndex !== -1) {
            const next = [...prev];
            next.splice(inactiveIndex, 1);
            return [...next, newTab];
          }
          // Fallback: remove first
          return [...prev.slice(1), newTab];
        }
        return [...prev, newTab];
      });

      setActiveFilePath(normalizedPath);
      void fetchFileContent(normalizedPath, nextSeq, boundProjectRoot);
    },
    [activeFilePath, fetchFileContent]
  );

  const refreshFile = useCallback(
    async (path: string) => {
      await openFile(path, { forceReload: true });
    },
    [openFile]
  );

  const markTabSaved = useCallback((path: string, nextContent: string) => {
    const normalizedPath = path.replace(/\\/g, '/').replace(/^\.\//, '');
    const nextLines = nextContent.split(/\r?\n/);
    setOpenTabs((prev) =>
      prev.map((tab) =>
        tab.path === normalizedPath
          ? {
              ...tab,
              content: nextContent,
              lines: nextLines,
              loading: false,
              error: null,
              isBinary: false,
            }
          : tab
      )
    );
  }, []);

  const closeTab = useCallback(
    (path: string) => {
      setOpenTabs((prev) => {
        const remaining = prev.filter((t) => t.path !== path);
        if (activeFilePath === path) {
          const nextActive = remaining.length > 0 ? remaining[remaining.length - 1].path : null;
          setActiveFilePath(nextActive);
        }
        return remaining;
      });
    },
    [activeFilePath]
  );

  const selectTab = useCallback((path: string) => {
    setActiveFilePath(path);
  }, []);

  const closeAllTabs = useCallback(() => {
    setOpenTabs([]);
    setActiveFilePath(null);
    pendingReadsRef.current.clear();
  }, []);

  const retryActiveFile = useCallback(() => {
    const boundProjectRoot = currentProjectRootRef.current;
    if (!boundProjectRoot || !activeFilePath) return;

    const currentTab = openTabsRef.current.find((t) => t.path === activeFilePath);
    if (!currentTab) return;

    const nextSeq = currentTab.seq + 1;
    setOpenTabs((prev) =>
      prev.map((t) => (t.path === activeFilePath ? { ...t, loading: true, error: null, seq: nextSeq } : t))
    );
    void fetchFileContent(activeFilePath, nextSeq, boundProjectRoot);
  }, [activeFilePath, fetchFileContent]);

  const activeTab = openTabs.find((t) => t.path === activeFilePath) || null;

  return {
    openTabs,
    activeFilePath,
    activeTab,
    openFile,
    refreshFile,
    markTabSaved,
    closeTab,
    selectTab,
    closeAllTabs,
    retryActiveFile,
  };
}
