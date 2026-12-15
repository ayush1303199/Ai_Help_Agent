import React, { useEffect } from 'react';

export interface CodingWorkspaceLayoutProps {
  leftSidebarArea?: React.ReactNode;
  isLeftSidebarOpen?: boolean;
  onCloseLeftSidebar?: () => void;
  chatArea: React.ReactNode;
  dockArea: React.ReactNode;
  isDockExpanded?: boolean;
}

export function CodingWorkspaceLayout({
  leftSidebarArea,
  isLeftSidebarOpen = false,
  onCloseLeftSidebar,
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
      className="relative flex flex-1 flex-row w-full min-h-0 overflow-hidden bg-[#0c0e14]"
    >
      {leftSidebarArea && isLeftSidebarOpen && onCloseLeftSidebar && (
        <div
          aria-hidden="true"
          onClick={onCloseLeftSidebar}
          className="hidden max-lg:block fixed inset-0 z-30 bg-black/50 backdrop-blur-[1px]"
        />
      )}
      {/* Left Sidebar (Project & Readiness Panel) */}
      {leftSidebarArea && (
        <aside
          aria-label="Project and Readiness Sidebar"
          className={`${
            isLeftSidebarOpen ? 'flex' : 'hidden'
          } max-lg:absolute max-lg:inset-y-0 max-lg:left-0 max-lg:z-40 max-lg:w-[min(85vw,18rem)] max-lg:shadow-2xl lg:w-64 shrink-0 flex-col border-r border-slate-800/80 bg-[#0e1117] overflow-hidden p-0 min-h-0`}
        >
          {leftSidebarArea}
        </aside>
      )}

      {/* Main chat column */}
      <section
        aria-label="Coding Agent Chat and Proposals"
        className={`flex-1 min-w-0 flex flex-col min-h-0 overflow-hidden ${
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
