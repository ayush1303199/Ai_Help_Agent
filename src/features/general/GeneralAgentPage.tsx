import { useEffect, useState } from 'react';
import { historyTitle, type HistorySession } from '../../history/historyService';
import { AgentProviderSelect } from '../provider-selection/AgentProviderSelect';
import { useAgentProviderSelection, type AgentProviderOption } from '../provider-selection/useAgentProviderSelection';
import { GeneralAgentWorkspace } from './GeneralAgentWorkspace';
import { useGeneralAgentController } from './useGeneralAgentController';

interface GeneralAgentPageProps {
  active: boolean;
  providers: AgentProviderOption[];
  onProviderStorageError: (message: string) => void;
  onBusyChange: (busy: boolean) => void;
  onHistoryEntry: (entry: HistorySession) => void;
}

export function GeneralAgentPage({ active, providers, onProviderStorageError, onBusyChange, onHistoryEntry }: GeneralAgentPageProps) {
  const { providerId, setProviderId } = useAgentProviderSelection('general', providers, onProviderStorageError);
  const controller = useGeneralAgentController({ providerId });
  const [optionsOpen, setOptionsOpen] = useState(false);

  useEffect(() => {
    onBusyChange(controller.busy);
  }, [controller.busy, onBusyChange]);

  useEffect(() => {
    const response = controller.task?.assistantResponse;
    if (!controller.task || !response?.content || !['COMPLETED', 'COMPLETED_WITH_LIMITATIONS'].includes(controller.task.phase)) return;
    const messages: HistorySession['messages'] = [
      { role: 'user', content: controller.task.goal },
      { role: 'assistant', content: response.content },
    ];
    onHistoryEntry({
      id: `general-${controller.task.taskId}`,
      mode: 'general',
      title: historyTitle(messages),
      messages,
      updatedAt: new Date().toISOString(),
    });
  }, [controller.task, onHistoryEntry]);

  return (
    <section hidden={!active} className={`${active ? 'flex' : 'hidden'} mx-auto h-[calc(100dvh-73px)] min-h-0 w-full max-w-4xl min-w-0 flex-col px-3 py-3 sm:px-4 sm:py-4`}>
      <div className="mb-2 rounded-[var(--radius-lg)] border border-[var(--color-border)] bg-[var(--color-surface)]/80 px-3 py-2 shadow-[var(--shadow-sm)]">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <span className="rounded-full border border-violet-500/40 bg-violet-500/15 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-violet-200">
              General Agent
            </span>
            <span className="truncate text-xs text-[var(--color-muted)]">
              Bounded read-only path; asks before any external action
            </span>
          </div>
          <button
            type="button"
            onClick={() => setOptionsOpen((open) => !open)}
            aria-expanded={optionsOpen}
            aria-label="Toggle General Agent provider options"
            className="rounded-[var(--radius-sm)] border border-[var(--color-border)] bg-[var(--color-surface-elevated)] px-2.5 py-1 text-[11px] font-medium text-slate-200 transition-colors hover:border-violet-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400/80"
          >
            {optionsOpen ? 'Hide Provider' : 'Provider'}
          </button>
        </div>
        {optionsOpen && (
          <div className="mt-2 border-t border-[var(--color-border)] pt-2">
            <AgentProviderSelect agentId="general" providers={providers} value={providerId} onChange={setProviderId} />
          </div>
        )}
      </div>
      <GeneralAgentWorkspace
        generalTask={controller.task}
        generalGoal={controller.goal}
        generalClarification={controller.clarification}
        generalFollowUp={controller.followUp}
        generalBusy={controller.busy}
        generalTaskActive={controller.taskActive}
        generalError={controller.error}
        generalStatusMessage={controller.statusMessage}
        onGoalChange={controller.setGoal}
        onClarificationChange={controller.setClarification}
        onFollowUpChange={controller.setFollowUp}
        onStartTask={() => void controller.startTask()}
        onRetry={() => void controller.retry()}
        onRevise={() => void controller.revise()}
        onTogglePause={() => void controller.togglePause()}
        onStop={() => void controller.stop()}
        onNewTask={controller.newTask}
      />
    </section>
  );
}
