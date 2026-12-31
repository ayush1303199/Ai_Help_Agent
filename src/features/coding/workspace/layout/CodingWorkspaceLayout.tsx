import React, { useEffect } from 'react';

export interface CodingWorkspaceLayoutProps {
  leftSidebarArea?: React.ReactNode;
  isLeftSidebarOpen?: boolean;
  onCloseLeftSidebar?: () => void;
  leftSidebarWidth?: number;
  onStartResizeLeftSidebar?: (event: React.MouseEvent) => void;
  chatArea: React.ReactNode;
  dockArea: React.ReactNode;
  isDockExpanded?: boolean;
}

export function CodingWorkspaceLayout({
  leftSidebarArea,
  isLeftSidebarOpen = false,
  onCloseLeftSidebar,
  leftSidebarWidth = 256,
  onStartResizeLeftSidebar,
  chatArea,
  dockArea,
  isDockExpanded = false,
}: CodingWorkspaceLayoutProps) {
  useEffect(() => {
    if (!isLeftSidebarOpen || !onCloseLeftSidebar) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onCloseLeftSidebar();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isLeftSidebarOpen, onCloseLeftSidebar]);

  return (
    <div
      className="relative flex flex-1 flex-row w-full min-h-0 gap-0 p-0 m-0 overflow-hidden bg-[var(--color-bg)]"
    >
      {leftSidebarArea && isLeftSidebarOpen && onCloseLeftSidebar && (
        <div
          aria-hidden="true"
          onClick={onCloseLeftSidebar}
          className="hidden max-lg:block lg:hidden fixed inset-0 z-30 bg-black/50 backdrop-blur-[1px]"
        />
      )}
      {/* Left Sidebar (Project & Readiness Panel) */}
      {leftSidebarArea && (
        <aside
          aria-label="Project and Readiness Sidebar"
          style={{ width: `${leftSidebarWidth}px` }}
          className={`${
            isLeftSidebarOpen ? 'flex' : 'hidden'
          } max-lg:absolute max-lg:inset-y-0 max-lg:left-0 max-lg:z-40 max-lg:w-[min(85vw,18rem)] max-lg:shadow-2xl lg:relative shrink-0 flex-col rounded-none border-y-0 border-l-0 border-r border-slate-800/70 bg-[var(--color-surface)] overflow-visible p-0 m-0 min-h-0`}
        >
          <div className="flex h-full w-full min-h-0 flex-col overflow-hidden">
            {leftSidebarArea}
          </div>
          {onStartResizeLeftSidebar && (
            <div
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize Project Sidebar"
              tabIndex={0}
              onMouseDown={onStartResizeLeftSidebar}
              className="group hidden lg:flex items-stretch justify-center absolute inset-y-0 -right-[3px] w-[6px] z-20 cursor-col-resize bg-transparent select-none"
              title="Drag to resize sidebar"
            >
              <span className="w-[2px] h-full bg-transparent group-hover:bg-sky-500/70 group-active:bg-sky-400/90 transition-colors duration-150 pointer-events-none" />
            </div>
          )}
        </aside>
      )}

      {/* Main chat column */}
      <section
        aria-label="Coding Agent Chat and Proposals"
        className={`flex-1 min-w-0 flex flex-col min-h-0 overflow-hidden rounded-none border-0 p-0 m-0 ${
          isDockExpanded ? 'hidden' : 'flex'
        }`}
      >
        {chatArea}
      </section>

      {/* Workspace dock column */}
      {dockArea}
    </div>
  );
}
