import React from 'react';

export interface CodingWorkspaceLayoutProps {
  leftSidebarArea?: React.ReactNode;
  isLeftSidebarOpen?: boolean;
  chatArea: React.ReactNode;
  dockArea: React.ReactNode;
  isDockExpanded?: boolean;
}

export function CodingWorkspaceLayout({
  leftSidebarArea,
  isLeftSidebarOpen = false,
  chatArea,
  dockArea,
  isDockExpanded = false,
}: CodingWorkspaceLayoutProps) {
  return (
    <div className="flex flex-1 flex-col lg:flex-row w-full min-h-0 overflow-hidden rounded-xl border border-slate-700/80 bg-slate-950/60 shadow-inner">
      {/* Left Sidebar (Antigravity-style Project & Readiness Panel) */}
      {leftSidebarArea && (
        <aside
          aria-label="Project and Readiness Sidebar"
          className={`${
            isLeftSidebarOpen ? 'flex' : 'hidden'
          } w-full lg:w-80 shrink-0 flex-col border-b lg:border-b-0 lg:border-r border-slate-800 bg-[#0c0d12] overflow-y-auto p-3 space-y-3 min-h-0`}
        >
          {leftSidebarArea}
        </aside>
      )}

      {/* Main chat column */}
      <section
        aria-label="Coding Agent Chat and Proposals"
        className={`flex-1 min-w-0 flex flex-col min-h-[240px] lg:min-h-0 overflow-hidden ${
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
