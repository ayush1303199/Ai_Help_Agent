import { useCallback, useEffect, useRef, useState } from 'react';
import {
  DEFAULT_DOCK_WIDTH,
  MAX_DOCK_WIDTH,
  MIN_DOCK_WIDTH,
  type WorkspaceDockTab,
  type WorkspaceLayoutState,
} from './workspaceTypes';

export interface UseWorkspaceLayoutOptions {
  initialTab?: WorkspaceDockTab;
  initialWidth?: number;
  initialCollapsed?: boolean;
}

export interface UseWorkspaceLayoutResult extends WorkspaceLayoutState {
  setActiveTab: (tab: WorkspaceDockTab) => void;
  setDockWidth: (width: number) => void;
  toggleCollapse: () => void;
  setIsCollapsed: (collapsed: boolean | ((prev: boolean) => boolean)) => void;
  toggleExpand: () => void;
  setIsExpanded: (expanded: boolean | ((prev: boolean) => boolean)) => void;
  startResizing: (e: React.MouseEvent) => void;
  isResizing: boolean;
}

export function useWorkspaceLayout(options: UseWorkspaceLayoutOptions = {}): UseWorkspaceLayoutResult {
  const [activeTab, setActiveTab] = useState<WorkspaceDockTab>(options.initialTab ?? 'home');
  const [dockWidth, setDockWidthState] = useState<number>(() => {
    const raw = options.initialWidth ?? DEFAULT_DOCK_WIDTH;
    return Math.min(MAX_DOCK_WIDTH, Math.max(MIN_DOCK_WIDTH, raw));
  });
  const [isCollapsed, setIsCollapsed] = useState<boolean>(options.initialCollapsed ?? false);
  const [isExpanded, setIsExpanded] = useState<boolean>(false);
  const [isResizing, setIsResizing] = useState<boolean>(false);

  const resizeStateRef = useRef<{ startX: number; startWidth: number } | null>(null);

  const setDockWidth = useCallback((width: number) => {
    setDockWidthState(Math.min(MAX_DOCK_WIDTH, Math.max(MIN_DOCK_WIDTH, width)));
  }, []);

  const toggleCollapse = useCallback(() => {
    setIsCollapsed((prev) => {
      const next = !prev;
      if (next) {
        setIsExpanded(false);
      }
      return next;
    });
  }, []);

  const toggleExpand = useCallback(() => {
    setIsExpanded((prev) => !prev);
  }, []);

  const startResizing = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    resizeStateRef.current = {
      startX: e.clientX,
      startWidth: dockWidth,
    };
    setIsResizing(true);
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
  }, [dockWidth]);

  useEffect(() => {
    if (!isResizing) return;

    const handleMouseMove = (e: MouseEvent) => {
      if (!resizeStateRef.current) return;
      const deltaX = resizeStateRef.current.startX - e.clientX;
      const nextWidth = Math.min(
        MAX_DOCK_WIDTH,
        Math.max(MIN_DOCK_WIDTH, resizeStateRef.current.startWidth + deltaX)
      );
      setDockWidthState(nextWidth);
    };

    const handleMouseUp = () => {
      resizeStateRef.current = null;
      setIsResizing(false);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };

    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);

    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };
  }, [isResizing]);

  return {
    activeTab,
    dockWidth,
    isCollapsed,
    isExpanded,
    isResizing,
    setActiveTab,
    setDockWidth,
    toggleCollapse,
    setIsCollapsed,
    toggleExpand,
    setIsExpanded,
    startResizing,
  };
}
