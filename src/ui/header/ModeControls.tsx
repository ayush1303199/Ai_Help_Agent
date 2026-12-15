import type { AppMode, AssistantMode } from '../../app/appTypes';

interface ModeControlsProps {
  appMode: AppMode;
  assistantMode: AssistantMode;
  disabled: boolean;
  onAppModeChange: (mode: AppMode) => void;
  onAssistantModeChange: (mode: AssistantMode) => void;
}

export function ModeControls({
  appMode,
  assistantMode,
  disabled,
  onAppModeChange,
  onAssistantModeChange,
}: ModeControlsProps) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <div
        className="flex items-center rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface)] p-0.5 shadow-[var(--shadow-sm)]"
        role="group"
        aria-label="Application mode"
      >
        <ModeButton active={appMode === 'assistant'} activeClass="bg-emerald-500 text-slate-950 shadow-sm" disabled={disabled} onClick={() => onAppModeChange('assistant')}>AI Assistant</ModeButton>
        <ModeButton active={appMode === 'meeting'} activeClass="bg-teal-500 text-slate-950 shadow-sm" disabled={disabled} onClick={() => onAppModeChange('meeting')}>Meeting</ModeButton>
        <ModeButton active={appMode === 'developer'} activeClass="bg-sky-500 text-slate-950 shadow-sm" disabled={disabled} onClick={() => onAppModeChange('developer')}>Developer</ModeButton>
        <ModeButton active={appMode === 'general'} activeClass="bg-violet-500 text-slate-950 shadow-sm" disabled={disabled} onClick={() => onAppModeChange('general')}>General</ModeButton>
      </div>
      <div
        className={`${appMode === 'assistant' ? '' : 'hidden'} flex items-center rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface)] p-0.5`}
        role="group"
        aria-label="AI mode"
      >
        <ModeButton active={assistantMode === 'direct'} activeClass="bg-emerald-500 text-slate-950 shadow-sm" onClick={() => onAssistantModeChange('direct')}>Direct</ModeButton>
        <ModeButton active={assistantMode === 'langchain'} activeClass="bg-teal-500 text-slate-950 shadow-sm" onClick={() => onAssistantModeChange('langchain')}>LangChain</ModeButton>
      </div>
    </div>
  );
}

interface ModeButtonProps {
  active: boolean;
  activeClass: string;
  disabled?: boolean;
  onClick: () => void;
  children: string;
}

function ModeButton({ active, activeClass, disabled = false, onClick, children }: ModeButtonProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-pressed={active}
      className={`ui-button rounded-[var(--radius-sm)] px-2.5 text-[11px] font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/80 ${active ? activeClass : 'text-slate-300 hover:bg-slate-800/80 hover:text-white'} disabled:cursor-not-allowed disabled:opacity-50`}
    >
      {children}
    </button>
  );
}
