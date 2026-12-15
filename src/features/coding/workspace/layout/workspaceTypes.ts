export type WorkspaceDockTab = 'home' | 'explorer' | 'terminal' | 'problems' | 'debug' | 'history' | 'review' | 'viewer' | 'artifacts' | 'memory' | 'browser' | 'preview';

export const MIN_DOCK_WIDTH = 340;
export const MAX_DOCK_WIDTH = 850;
export const DEFAULT_DOCK_WIDTH = 440;

export interface WorkspaceLayoutState {
  activeTab: WorkspaceDockTab;
  dockWidth: number;
  isCollapsed: boolean;
  isExpanded: boolean;
}

export interface WorkspaceDockTabConfig {
  id: WorkspaceDockTab;
  label: string;
  icon?: string;
  badge?: string | number;
}
