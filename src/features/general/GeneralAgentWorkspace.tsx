import { Bot, Copy, Loader2, Send, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { renderAnswerMarkdown } from '../../ui/answerMarkdown';
import {
  generalSafeObservationSummary,
  generalUserFailureMessage,
  generalUserProgressMessage,
  generalUserStatus,
} from './generalAgentPresentation';

interface GeneralAgentWorkspaceProps {
  generalTask: GeneralTaskState | null;
  generalGoal: string;
  generalClarification: string;
  generalFollowUp: string;
  generalBusy: boolean;
  generalTaskActive: boolean;
  generalError: string;
  generalStatusMessage: string;
  onGoalChange: (value: string) => void;
  onClarificationChange: (value: string) => void;
  onFollowUpChange: (value: string) => void;
  onStartTask: () => void;
  onRetry: () => void;
  onRevise: () => void;
  onTogglePause: () => void;
  onStop: () => void;
  onNewTask: () => void;
}

export function GeneralAgentWorkspace({
  generalTask,
  generalGoal,
  generalClarification,
  generalFollowUp,
  generalBusy,
  generalTaskActive,
  generalError,
  generalStatusMessage,
  onGoalChange,
  onClarificationChange,
  onFollowUpChange,
  onStartTask,
  onRetry,
  onRevise,
  onTogglePause,
  onStop,
  onNewTask,
}: GeneralAgentWorkspaceProps) {
  const [dismissedError, setDismissedError] = useState('');
  const [dismissedStatus, setDismissedStatus] = useState('');
  const [copiedAnswer, setCopiedAnswer] = useState(false);

  useEffect(() => {
    if (!generalError) setDismissedError('');
  }, [generalError]);

  useEffect(() => {
    if (!generalStatusMessage) setDismissedStatus('');
  }, [generalStatusMessage]);

  const showError = Boolean(generalError && generalError !== dismissedError);
  const showStatus = Boolean(generalStatusMessage && generalStatusMessage !== dismissedStatus);

  const handleCopyAnswer = (text: string) => {
    if (!text) return;
    void navigator.clipboard?.writeText(text).then(() => {
      setCopiedAnswer(true);
      setTimeout(() => setCopiedAnswer(false), 1500);
    }).catch(() => {});
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {showError && (
        <div role="alert" className="mb-2 flex items-center justify-between gap-2 rounded-[var(--radius-md)] border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
          <span className="min-w-0 break-words">{generalError}</span>
          <button
            type="button"
            onClick={() => setDismissedError(generalError)}
            aria-label="Dismiss error banner"
            title="Dismiss"
            className="shrink-0 rounded p-1 text-rose-200/80 transition-colors hover:bg-rose-500/20 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
      {showStatus && (
        <div role="status" className="mb-2 flex items-center justify-between gap-2 rounded-[var(--radius-md)] border border-violet-500/35 bg-violet-500/10 px-3 py-2 text-xs text-violet-200">
          <span className="min-w-0 break-words">{generalStatusMessage}</span>
          <button
            type="button"
            onClick={() => setDismissedStatus(generalStatusMessage)}
            aria-label="Dismiss status banner"
            title="Dismiss"
            className="shrink-0 rounded p-1 text-violet-200/80 transition-colors hover:bg-violet-500/20 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto pr-1">
        {!generalTask && (
          <div className="flex h-full min-h-[220px] flex-col items-center justify-center px-2 text-center">
            <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br from-violet-400/20 to-fuchsia-500/20">
              <Bot className="h-7 w-7 text-violet-300" />
            </div>
            <h2 className="mb-2 text-lg font-semibold text-[var(--color-text)] sm:text-xl">What do you want me to do?</h2>
            <p className="max-w-md text-sm text-[var(--color-muted)]">
              Describe the outcome naturally. I will choose a bounded, read-only path and ask before any external action.
            </p>
          </div>
        )}

        {generalTask && (
          <div className="rounded-[var(--radius-lg)] border border-violet-500/30 bg-[var(--color-surface)] p-4 shadow-[var(--shadow-sm)]">
            <div className="flex items-start justify-between gap-3">
              <p className="min-w-0 text-sm font-medium text-[var(--color-text)]">{generalTask.goal}</p>
            </div>
            <p className="mt-3 rounded-[var(--radius-md)] border border-violet-500/20 bg-[var(--color-bg)]/60 px-3 py-2 text-xs text-violet-100">
              {generalUserStatus(generalTask)}
            </p>
            {generalBusy && (
              <div className="mt-3 flex items-center gap-2 rounded-[var(--radius-md)] border border-sky-500/25 bg-sky-500/10 px-3 py-2 text-xs text-sky-100">
                <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" />
                <span>{generalUserProgressMessage(generalTask.progressMessage)}</span>
              </div>
            )}
            {generalTask.assistantResponse?.status === 'COMPLETED' && generalTask.assistantResponse.content && (
              <div className="mt-3 rounded-[var(--radius-md)] border border-emerald-500/30 bg-emerald-500/5 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-[10px] font-semibold uppercase tracking-wider text-emerald-300">Live agent answer</p>
                  <div className="flex items-center gap-2">
                    <span className="text-[10px] text-[var(--color-muted)]">
                      {generalTask.assistantResponse.evidenceAvailable ? 'Browser evidence captured' : 'No browser evidence'}
                    </span>
                    <button
                      type="button"
                      onClick={() => handleCopyAnswer(generalTask.assistantResponse?.content || '')}
                      aria-label="Copy answer"
                      title="Copy answer"
                      className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-[var(--color-muted)] transition-colors hover:text-emerald-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/80"
                    >
                      <Copy className="h-3 w-3" />
                      {copiedAnswer ? 'Copied' : 'Copy'}
                    </button>
                  </div>
                </div>
                <div className="mt-2 max-w-[75ch] text-sm leading-relaxed text-[var(--color-text)]">
                  {renderAnswerMarkdown(generalTask.assistantResponse.content)}
                </div>
                <p className="mt-2 text-[10px] text-[var(--color-muted)]">
                  Source: {generalTask.assistantResponse.evidenceAvailable ? 'Verified from the current page.' : 'Live provider response.'}
                </p>
              </div>
            )}
            {generalTask.providerError && (
              <div className="mt-3 rounded-[var(--radius-md)] border border-amber-500/35 bg-amber-500/10 p-3 text-xs text-amber-100">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <p className="font-medium">The request was not completed</p>
                  <button
                    type="button"
                    onClick={onRetry}
                    disabled={generalBusy}
                    aria-label="Retry live agent"
                    className="rounded-[var(--radius-sm)] border border-amber-300/50 px-2.5 py-1 text-[11px] text-amber-100 transition-colors hover:bg-amber-500/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300 disabled:opacity-40"
                  >
                    Retry live agent
                  </button>
                </div>
                <p className="mt-1">{generalUserFailureMessage(generalTask.providerError.category)}</p>
              </div>
            )}
            {generalTask.phase === 'WAITING_FOR_CONFIRMATION' && generalTask.pendingAction && (
              <div className="mt-3 rounded-[var(--radius-md)] border border-amber-400/40 bg-amber-500/10 p-3 text-xs text-amber-100">
                <p className="font-medium">Confirmation required before this external action.</p>
                <p className="mt-1">Requested action: {generalTask.pendingAction.target}. Nothing was sent, booked, or purchased.</p>
              </div>
            )}
            {generalTask.lastObservation && (
              <div className="mt-3 rounded-[var(--radius-md)] border border-violet-500/20 bg-[var(--color-bg)]/50 p-3 text-xs text-slate-200">
                <p className="text-[10px] font-semibold uppercase tracking-wider text-violet-300">Page check</p>
                <p className="mt-2 text-sm text-[var(--color-text)]">{generalSafeObservationSummary(generalTask.lastObservation)}</p>
              </div>
            )}
            {generalTask.missingInformation.length > 0 && (
              <div className="mt-3 rounded-[var(--radius-md)] border border-amber-500/30 bg-amber-500/10 p-3">
                <p className="text-[10px] font-semibold uppercase tracking-wider text-amber-200">Information needed before preparation</p>
                <div className="mt-2 space-y-1 text-[11px] text-amber-100">
                  {generalTask.missingInformation.map((item) => (
                    <p key={item.id}><span className="font-medium">{item.prompt}</span> <span className="text-amber-200/70">({item.reason})</span></p>
                  ))}
                </div>
                <div className="mt-3 flex gap-2">
                  <input
                    aria-label="Missing detail clarification"
                    value={generalClarification}
                    onChange={(event) => onClarificationChange(event.target.value)}
                    onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); onRevise(); } }}
                    placeholder="Add the missing detail..."
                    className="min-w-0 flex-1 rounded-[var(--radius-sm)] border border-amber-500/30 bg-[var(--color-bg)] px-2.5 py-1.5 text-xs text-[var(--color-text)] outline-none focus:border-amber-300 focus-visible:ring-2 focus-visible:ring-amber-300/60"
                  />
                  <button
                    type="button"
                    onClick={onRevise}
                    disabled={!generalClarification.trim() || generalBusy}
                    aria-label="Update plan"
                    className="rounded-[var(--radius-sm)] border border-amber-400/50 px-2.5 py-1.5 text-[11px] text-amber-100 hover:bg-amber-500/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300 disabled:opacity-40"
                  >
                    Update plan
                  </button>
                </div>
              </div>
            )}
            {generalTask.pendingAction && (
              <div className="mt-3 rounded-[var(--radius-md)] border border-amber-500/30 bg-amber-500/10 p-3 text-[11px] text-amber-100">
                <p className="font-medium">I’m ready to take the next safe step when you confirm it.</p>
                {generalTask.confirmationId && <p className="mt-1">Nothing has been sent or purchased yet.</p>}
              </div>
            )}
            {generalTask.executionActionId && (
              <div className="mt-3 rounded-[var(--radius-md)] border border-violet-500/20 bg-violet-500/5 p-3 text-[11px] text-slate-200">
                <p className="font-medium text-violet-200">I’m preparing the safest next step for this request.</p>
              </div>
            )}
          </div>
        )}
      </div>

      {!generalTask ? (
        <div className="sticky bottom-0 mt-3 shrink-0 border-t border-[var(--color-border)] bg-[var(--color-bg)]/95 pt-3 backdrop-blur">
          <div className="flex items-end gap-2">
            <textarea
              aria-label="General task goal input"
              value={generalGoal}
              onChange={(event) => onGoalChange(event.target.value)}
              onKeyDown={(event) => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); onStartTask(); } }}
              placeholder="Type naturally... (Enter to send, Shift+Enter for new line)"
              rows={2}
              className="min-w-0 flex-1 resize-none rounded-[var(--radius-lg)] border border-[var(--color-border)] bg-[var(--color-surface)] px-4 py-2.5 text-sm text-[var(--color-text)] placeholder-slate-500 outline-none focus:border-violet-400 focus:ring-2 focus:ring-violet-500/30"
            />
            <button
              type="button"
              onClick={onStartTask}
              disabled={!generalGoal.trim() || generalBusy}
              aria-label="Send general task"
              title={!generalGoal.trim() ? 'Enter a task description first' : 'Send'}
              className="flex shrink-0 items-center gap-1.5 rounded-[var(--radius-lg)] bg-violet-500 px-3.5 py-3 text-xs font-semibold text-slate-950 shadow-lg shadow-violet-500/20 transition-colors hover:bg-violet-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-300 disabled:cursor-not-allowed disabled:opacity-40"
            >
              {generalBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
              <span>Send</span>
            </button>
          </div>
          <p className="mt-1.5 text-[11px] text-[var(--color-muted)]">No external action is taken without your confirmation.</p>
        </div>
      ) : (
        <div className="sticky bottom-0 mt-3 shrink-0 space-y-2 border-t border-[var(--color-border)] bg-[var(--color-bg)]/95 pt-3 backdrop-blur">
          <div className="flex items-center gap-2">
            <input
              aria-label="Refine task follow-up"
              value={generalFollowUp}
              onChange={(event) => onFollowUpChange(event.target.value)}
              onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); onRevise(); } }}
              placeholder="Refine the task, e.g. prefer AC sleeper buses"
              className="min-w-0 flex-1 rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 text-xs text-[var(--color-text)] outline-none focus:border-violet-400 focus-visible:ring-2 focus-visible:ring-violet-400/60"
            />
            <button
              type="button"
              onClick={onRevise}
              disabled={!generalFollowUp.trim() || generalBusy}
              aria-label="Send refinement"
              className="shrink-0 rounded-[var(--radius-md)] border border-violet-400/50 bg-violet-500/15 px-3 py-2 text-xs font-medium text-violet-100 transition-colors hover:bg-violet-500/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-300 disabled:opacity-40"
            >
              Send
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {!['COMPLETED', 'COMPLETED_WITH_LIMITATIONS', 'BLOCKED', 'FAILED', 'CANCELLED'].includes(generalTask.phase) && (
              <button
                type="button"
                onClick={onTogglePause}
                disabled={generalBusy}
                aria-label={generalTask.paused ? 'Resume agent' : 'Pause agent'}
                className="rounded-[var(--radius-sm)] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-1.5 text-[11px] text-slate-200 hover:border-slate-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400 disabled:opacity-40"
              >
                {generalTask.paused ? 'Resume' : 'Pause'}
              </button>
            )}
            {!['COMPLETED', 'CANCELLED'].includes(generalTask.phase) && (
              <button
                type="button"
                onClick={onStop}
                disabled={generalBusy}
                aria-label="Stop Agent"
                className="rounded-[var(--radius-sm)] border border-rose-400/50 bg-rose-500/10 px-3 py-1.5 text-[11px] text-rose-200 hover:bg-rose-500/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400 disabled:opacity-40"
              >
                Stop Agent
              </button>
            )}
            {!generalTaskActive && (
              <button
                type="button"
                onClick={onNewTask}
                disabled={generalBusy}
                aria-label="Start new task"
                className="rounded-[var(--radius-sm)] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-1.5 text-[11px] text-slate-200 hover:border-violet-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400 disabled:opacity-40"
              >
                New task
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
