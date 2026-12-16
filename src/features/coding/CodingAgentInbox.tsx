import { useMemo, useState } from 'react';
import type { CodingTaskLifecycleStatus } from './codingSessionStore';
import type { CodingInboxTaskItem } from './useCodingAgentController';

type InboxFilter = 'all' | 'needs_action' | 'running' | 'review';

interface CodingAgentInboxProps {
  tasks: CodingInboxTaskItem[];
  onSelectTask: (task: CodingInboxTaskItem, options?: { openReview?: boolean }) => void;
  onStopTask: (runKey: string) => void;
  onClose: () => void;
}

function formatRelativeAge(isoDate: string): string {
  const ts = Date.parse(isoDate);
  if (!Number.isFinite(ts)) return 'just now';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return `${diffSec}s`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h`;
  return `${Math.floor(diffHr / 24)}d`;
}

function statusPillMeta(status: CodingTaskLifecycleStatus): { label: string; className: string } {
  switch (status) {
    case 'needs_approval':
      return {
        label: 'Needs Approval',
        className: 'border-amber-500/40 bg-amber-500/15 text-amber-200',
      };
    case 'running':
      return {
        label: 'Running',
        className: 'border-sky-500/40 bg-sky-500/15 text-sky-200 animate-pulse',
      };
    case 'ready_for_review':
      return {
        label: 'Ready for Review',
        className: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200',
      };
    case 'failed':
      return {
        label: 'Failed',
        className: 'border-rose-500/40 bg-rose-500/15 text-rose-200',
      };
    case 'completed':
    default:
      return {
        label: 'Completed',
        className: 'border-slate-700 bg-slate-800/80 text-slate-300',
      };
  }
}

export function CodingAgentInbox({
  tasks,
  onSelectTask,
  onStopTask,
  onClose,
}: CodingAgentInboxProps) {
  const [filter, setFilter] = useState<InboxFilter>('all');

  const filteredTasks = useMemo(() => {
    if (filter === 'needs_action') return tasks.filter((t) => t.status === 'needs_approval');
    if (filter === 'running') return tasks.filter((t) => t.status === 'running');
    if (filter === 'review') return tasks.filter((t) => t.status === 'ready_for_review');
    return tasks;
  }, [filter, tasks]);

  const sections = useMemo(() => {
    const groups: Array<{ id: string; title: string; items: CodingInboxTaskItem[] }> = [
      { id: 'needs_action', title: 'Needs Action', items: filteredTasks.filter((t) => t.status === 'needs_approval') },
      { id: 'running', title: 'Running', items: filteredTasks.filter((t) => t.status === 'running') },
      { id: 'review', title: 'Ready for Review', items: filteredTasks.filter((t) => t.status === 'ready_for_review') },
      { id: 'completed', title: 'Recent Completed', items: filteredTasks.filter((t) => t.status === 'completed' || t.status === 'failed') },
    ];
    return groups.filter((g) => g.items.length > 0);
  }, [filteredTasks]);

  const filterChips: Array<{ id: InboxFilter; label: string }> = [
    { id: 'all', label: 'All' },
    { id: 'needs_action', label: 'Needs Action' },
    { id: 'running', label: 'Running' },
    { id: 'review', label: 'Review' },
  ];

  return (
    <div
      data-testid="agent-inbox-panel"
      className="flex h-full min-h-0 flex-1 flex-col bg-[#0a0d14] text-slate-100"
    >
      <div className="flex items-center justify-between border-b border-slate-800/80 bg-[#0f131d] px-5 py-3 shrink-0">
        <div>
          <h2 className="text-sm font-semibold text-white">Agent Inbox</h2>
          <p className="text-[11px] text-slate-400">
            Active and recent coding runs across workspaces and Git worktrees
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded-md border border-slate-700 bg-slate-800/80 px-2.5 py-1 text-xs text-slate-200 hover:border-slate-600 hover:bg-slate-700"
        >
          Back to Chat
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-1.5 border-b border-slate-800/60 bg-[#0c1018] px-5 py-2 shrink-0">
        {filterChips.map((chip) => (
          <button
            key={chip.id}
            type="button"
            data-testid={`inbox-filter-${chip.id}`}
            onClick={() => setFilter(chip.id)}
            className={`rounded-full border px-3 py-1 text-[11px] font-medium transition-colors ${
              filter === chip.id
                ? 'border-sky-500/60 bg-sky-500/20 text-sky-200'
                : 'border-slate-800 bg-slate-900/70 text-slate-400 hover:border-slate-700 hover:text-slate-200'
            }`}
          >
            {chip.label}
          </button>
        ))}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4 space-y-5">
        {sections.length === 0 ? (
          <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-slate-800 bg-slate-900/30 p-10 text-center">
            <p className="text-sm font-medium text-slate-300">No tasks in this view</p>
            <p className="mt-1 text-xs text-slate-500">
              Start a coding task in any project or worktree to monitor it here.
            </p>
          </div>
        ) : (
          sections.map((section) => (
            <div key={section.id} className="space-y-2">
              <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                <span>{section.title}</span>
                <span className="rounded bg-slate-800/80 px-1.5 py-0.2 text-[10px] text-slate-300">
                  {section.items.length}
                </span>
              </div>
              <div className="space-y-1.5">
                {section.items.map((task) => {
                  const pill = statusPillMeta(task.status);
                  const hasDiff = task.diffTotals.additions > 0 || task.diffTotals.deletions > 0;
                  return (
                    <div
                      key={`${task.runKey}:${task.conversationId}`}
                      data-testid="inbox-task-row"
                      role="button"
                      tabIndex={0}
                      onClick={() => onSelectTask(task)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          onSelectTask(task);
                        }
                      }}
                      className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-800/80 bg-[#111622] px-3.5 py-2.5 text-left transition-colors hover:border-sky-500/40 hover:bg-[#151b2a] cursor-pointer"
                    >
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-semibold text-sky-300">
                            {task.projectName}
                          </span>
                          <span className="truncate text-xs font-semibold text-slate-100">
                            {task.title}
                          </span>
                          {task.worktreeBranch && (
                            <span className="rounded border border-violet-500/40 bg-violet-500/15 px-1.5 py-0.2 text-[10px] font-mono text-violet-200">
                              Worktree · {task.worktreeBranch}
                            </span>
                          )}
                        </div>
                        {task.latestActivityLabel &&
                          task.latestActivityLabel.trim().toLowerCase() !== pill.label.trim().toLowerCase() && (
                          <p className="truncate text-[11px] text-slate-400">
                            {task.latestActivityLabel}
                          </p>
                        )}
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        {hasDiff && (
                          <span className="font-mono text-[10px]">
                            <span className="text-emerald-400">+{task.diffTotals.additions}</span>{' '}
                            <span className="text-rose-400">-{task.diffTotals.deletions}</span>
                          </span>
                        )}
                        <span className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${pill.className}`}>
                          {pill.label}
                        </span>
                        <span className="text-[10px] font-mono text-slate-500 w-7 text-right">
                          {formatRelativeAge(task.updatedAt)}
                        </span>
                        {task.status === 'ready_for_review' && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onSelectTask(task, { openReview: true });
                            }}
                            className="rounded border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-medium text-emerald-200 hover:bg-emerald-500/25"
                          >
                            Review
                          </button>
                        )}
                        {task.status === 'running' && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onStopTask(task.runKey);
                            }}
                            className="rounded border border-rose-500/40 bg-rose-500/15 px-2 py-0.5 text-[10px] font-medium text-rose-200 hover:bg-rose-500/25"
                          >
                            Stop
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
