import { useCallback, useEffect, useRef, useState } from 'react';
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
  openFile: (path: string) => Promise<void>;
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
  const isMountedRef = useRef<boolean>(true);
  const pendingReadsRef = useRef<Map<string, Promise<{ path: string; content: string }>>>(new Map());

  openTabsRef.current = openTabs;

  // Track component mount status
  useEffect(() => {
    isMountedRef.current = true;
    const pendingReads = pendingReadsRef.current;
    return () => {
      isMountedRef.current = false;
      pendingReads.clear();
    };
  }, []);

  // When project changes, invalidate all open tabs immediately to prevent cross-project contamination
  useEffect(() => {
    if (currentProjectRootRef.current !== projectRoot) {
      currentProjectRootRef.current = projectRoot;
      setOpenTabs([]);
      setActiveFilePath(null);
      pendingReadsRef.current.clear();
    }
  }, [projectRoot]);

  const fetchFileContent = useCallback(
    async (targetPath: string, seq: number, boundProjectRoot: string) => {
      const cacheKey = `${boundProjectRoot}:${targetPath}`;
      let readPromise = pendingReadsRef.current.get(cacheKey);

      if (!readPromise) {
        readPromise = readWorkspaceFile(targetPath);
        pendingReadsRef.current.set(cacheKey, readPromise);
      }

      try {
        const result = await readPromise;

        // Discard if component unmounted
        if (!isMountedRef.current) return;

        // Guard 1: Stale project check
        if (currentProjectRootRef.current !== boundProjectRoot) return;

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
        if (currentProjectRootRef.current !== boundProjectRoot) return;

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
        pendingReadsRef.current.delete(cacheKey);
      }
    },
    []
  );

  const openFile = useCallback(
    async (path: string) => {
      const boundProjectRoot = currentProjectRootRef.current;
      if (!boundProjectRoot) return;

      const normalizedPath = path.replace(/\\/g, '/').replace(/^\.\//, '');
      const fileName = normalizedPath.split('/').pop() || normalizedPath;

      // 1. If tab already open, activate it and return
      const existing = openTabsRef.current.find((t) => t.path === normalizedPath);
      if (existing) {
        setActiveFilePath(normalizedPath);
        // If it previously had an error, retry loading
        if (existing.error) {
          const nextSeq = existing.seq + 1;
          setOpenTabs((prev) =>
            prev.map((t) =>
              t.path === normalizedPath ? { ...t, loading: true, error: null, seq: nextSeq } : t
            )
          );
          void fetchFileContent(normalizedPath, nextSeq, boundProjectRoot);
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
    closeTab,
    selectTab,
    closeAllTabs,
    retryActiveFile,
  };
}
