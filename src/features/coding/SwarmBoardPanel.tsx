import React, { useState } from 'react';
import type { SwarmBoardEventPayload } from './codingTransport';

interface SwarmBoardPanelProps {
  swarmBoardState: SwarmBoardEventPayload | null;
  onDismiss: () => void;
}

type SwarmTab = 'overview' | 'board' | 'graph';

function statusTone(status: string): string {
  const s = String(status || '').toLowerCase();
  if (s === 'done' || s === 'completed') {
    return 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30';
  }
  if (s === 'failed') {
    return 'bg-rose-500/15 text-rose-300 border-rose-500/30';
  }
  if (s === 'running') {
    return 'bg-sky-500/15 text-sky-300 border-sky-500/30';
  }
  return 'bg-slate-700/40 text-slate-300 border-slate-600/40';
}

export const SwarmBoardPanel: React.FC<SwarmBoardPanelProps> = ({
  swarmBoardState,
  onDismiss,
}) => {
  const [activeTab, setActiveTab] = useState<SwarmTab>('overview');

  if (!swarmBoardState) return null;

  const workers = swarmBoardState.workers || [];
  const entries = swarmBoardState.entries || [];
  const ownershipEntries = Object.entries(swarmBoardState.ownership || {});
  const completedCount = workers.filter((w) => w.status === 'done').length;
  const isTerminal = swarmBoardState.status === 'completed' || swarmBoardState.status === 'failed';

  return (
    <div
      data-testid="swarm-board-panel"
      className="mx-3 my-2 rounded-xl border border-slate-700/80 bg-slate-900/90 p-3 text-xs text-slate-200 shadow-lg"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-2">
        <div className="flex items-center gap-2">
          <span className="rounded bg-cyan-500/20 px-2 py-0.5 font-mono text-[11px] font-semibold text-cyan-300">
            /swarm
          </span>
          <span className="font-semibold text-slate-100">
            Swarm Board ({completedCount}/{workers.length})
          </span>
          <span className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${statusTone(swarmBoardState.status)}`}>
            {swarmBoardState.status}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          {(['overview', 'board', 'graph'] as SwarmTab[]).map((tab) => (
            <button
              key={tab}
              type="button"
              data-testid={`swarm-tab-${tab}`}
              onClick={() => setActiveTab(tab)}
              className={`rounded-md px-2 py-0.5 text-[11px] capitalize transition ${
                activeTab === tab
                  ? 'bg-cyan-500/20 text-cyan-200 border border-cyan-500/40'
                  : 'text-slate-400 hover:bg-slate-800 hover:text-slate-200 border border-transparent'
              }`}
            >
              {tab}
            </button>
          ))}
          {isTerminal && (
            <button
              type="button"
              onClick={onDismiss}
              className="ml-1 rounded border border-slate-700 px-2 py-0.5 text-[11px] text-slate-300 hover:bg-slate-800"
            >
              Dismiss
            </button>
          )}
        </div>
      </div>

      {swarmBoardState.goal && (
        <p className="mt-2 truncate text-[11px] text-slate-300" title={swarmBoardState.goal}>
          <span className="text-slate-400">Goal:</span> {swarmBoardState.goal}
        </p>
      )}

      {activeTab === 'overview' && (
        <div className="mt-2.5 space-y-2.5" data-testid="swarm-overview-tab">
          <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
            {workers.map((w) => (
              <div
                key={w.id}
                className="rounded-lg border border-slate-800 bg-slate-950/60 px-2.5 py-2"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-cyan-300">
                    {w.role}
                  </span>
                  <div className="flex items-center gap-1.5">
                    {typeof w.elapsedMs === 'number' && (
                      <span className="font-mono text-[10px] text-slate-400">
                        {(w.elapsedMs / 1000).toFixed(1)}s
                      </span>
                    )}
                    <span className={`rounded-full border px-1.5 py-0.5 text-[10px] ${statusTone(w.status)}`}>
                      {w.status}
                    </span>
                  </div>
                </div>
                <p className="mt-1 line-clamp-2 text-[11px] text-slate-300">{w.task}</p>
                {w.targetPaths && w.targetPaths.length > 0 && (
                  <p className="mt-1 truncate font-mono text-[10px] text-slate-400">
                    {w.targetPaths.join(', ')}
                  </p>
                )}
              </div>
            ))}
          </div>
          {ownershipEntries.length > 0 && (
            <div className="rounded-lg border border-slate-800 bg-slate-950/50 p-2">
              <div className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                Active File Ownership
              </div>
              <div className="flex flex-wrap gap-1.5">
                {ownershipEntries.map(([filePath, owner]) => (
                  <span
                    key={filePath}
                    className="rounded border border-slate-700/70 bg-slate-900 px-1.5 py-0.5 font-mono text-[10px] text-slate-300"
                  >
                    {filePath} → {owner}
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {activeTab === 'board' && (
        <div
          className="mt-2.5 max-h-56 space-y-1.5 overflow-y-auto pr-1"
          data-testid="swarm-board-tab"
        >
          {entries.length === 0 ? (
            <p className="text-[11px] text-slate-400">No message board posts yet.</p>
          ) : (
            entries.map((entry) => (
              <div
                key={entry.seq}
                className="rounded-lg border border-slate-800 bg-slate-950/60 px-2.5 py-1.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <span className="font-mono text-[10px] text-slate-500">#{entry.seq}</span>
                    <span className="font-mono text-[10px] font-semibold text-cyan-300">
                      @{entry.fromWorker}
                    </span>
                    <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300">
                      {entry.topic}
                    </span>
                  </div>
                </div>
                <p className="mt-1 whitespace-pre-wrap text-[11px] text-slate-200">{entry.content}</p>
              </div>
            ))
          )}
        </div>
      )}

      {activeTab === 'graph' && (
        <div className="mt-2.5 space-y-2" data-testid="swarm-graph-tab">
          <div className="flex flex-col items-center gap-2 rounded-lg border border-slate-800 bg-slate-950/50 p-2.5">
            <div className="rounded-md border border-indigo-500/40 bg-indigo-500/15 px-3 py-1 font-mono text-[11px] text-indigo-200">
              Coordinator (Brief)
            </div>
            <div className="h-3 w-px bg-slate-700" />
            <div className="flex flex-wrap items-center justify-center gap-2">
              {workers.map((w) => (
                <div
                  key={w.id}
                  className={`rounded-md border px-2.5 py-1 text-[11px] ${statusTone(w.status)}`}
                >
                  <div className="font-mono text-[10px] font-semibold">{w.role}</div>
                  <div className="max-w-[140px] truncate text-[10px] opacity-90">{w.task}</div>
                </div>
              ))}
            </div>
            <div className="h-3 w-px bg-slate-700" />
            <div className={`rounded-md border px-3 py-1 font-mono text-[11px] ${statusTone(swarmBoardState.status)}`}>
              Synthesis ({completedCount}/{workers.length} done)
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
