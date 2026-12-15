import {
  removeWorkspaceAllowedCommand,
  resolveEffectiveSandboxSettings,
  type CodingExecutionSettings,
} from './codingExecutionSettings';

interface CodingExecutionSettingsControlProps {
  settings: CodingExecutionSettings;
  brokerStatus: 'unknown' | 'syncing' | 'ready' | 'unavailable' | 'unauthorized' | 'untrusted';
  projectRoot?: string | null;
  disabled?: boolean;
  onChange: (settings: Partial<CodingExecutionSettings>) => void;
  onSynchronize: () => void;
}

export function CodingExecutionSettingsControl({
  settings,
  brokerStatus,
  projectRoot = null,
  disabled = false,
  onChange,
  onSynchronize,
}: CodingExecutionSettingsControlProps) {
  const effectiveSandbox = resolveEffectiveSandboxSettings(settings, projectRoot);
  const workspaceAllowPrefixes = effectiveSandbox.sandboxRules.allowRules;
  const statusLabel = {
    unknown: 'Not checked',
    syncing: 'Synchronizing…',
    ready: 'Ready',
    unavailable: 'Unavailable',
    unauthorized: 'Authorization required',
    untrusted: 'Workspace not authorized',
  }[brokerStatus];
  const statusClass = brokerStatus === 'ready'
    ? 'text-emerald-300'
    : brokerStatus === 'unavailable' || brokerStatus === 'unauthorized' || brokerStatus === 'untrusted'
      ? 'text-rose-300'
      : 'text-slate-400';

  return (
    <section aria-label="Coding Agent execution settings" className="mt-4 border-t border-slate-700 pt-3">
      <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Execution &amp; workspace trust</p>
      <label className="mt-3 block text-xs text-slate-300">
        <span className="mb-1 block">Execution and approval mode</span>
        <select
          aria-label="Execution and approval mode"
          value={settings.executionMode}
          onChange={(event) => onChange({
            executionMode: event.target.value === 'autonomous_auto_apply'
              ? 'autonomous_auto_apply'
              : 'inline_review',
          })}
          disabled={disabled}
          className="w-full rounded-md border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs text-slate-200 outline-none focus:border-sky-400 disabled:opacity-50"
        >
          <option value="inline_review">Inline Proposal Review</option>
          <option value="autonomous_auto_apply">Autonomous Auto-Apply &amp; Verify</option>
        </select>
      </label>
      <label className="mt-3 block text-xs text-slate-300">
        <span className="mb-1 block">Sandbox permission preset</span>
        <select
          aria-label="Sandbox permission preset"
          value={settings.sandboxPreset}
          onChange={(event) => {
            const next = event.target.value;
            onChange({
              sandboxPreset: next === 'AUTO' || next === 'REQUEST_REVIEW' ? next : 'DEFAULT',
            });
          }}
          disabled={disabled}
          className="w-full rounded-md border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs text-slate-200 outline-none focus:border-sky-400 disabled:opacity-50"
        >
          <option value="DEFAULT">Default (Sandboxed; ask outside)</option>
          <option value="AUTO">Auto (Sandboxed; auto-evaluate)</option>
          <option value="REQUEST_REVIEW">Request Review (Always ask)</option>
        </select>
      </label>
      <label className="mt-3 flex items-start gap-2 text-xs text-slate-300">
        <input
          type="checkbox"
          checked={settings.autoAuthorizeAttachedProject}
          onChange={(event) => onChange({ autoAuthorizeAttachedProject: event.target.checked })}
          disabled={disabled}
          className="mt-0.5"
        />
        <span>
          Auto-authorize the explicitly attached workspace
          <span className="mt-0.5 block text-[10px] text-slate-500">
            Syncs the selected project with the local broker before workflow execution.
          </span>
        </span>
      </label>
      <div className="mt-3 flex items-center justify-between gap-2 text-[11px]">
        <span>Broker status: <span role="status" className={statusClass}>{statusLabel}</span></span>
        <button
          type="button"
          onClick={onSynchronize}
          disabled={disabled || brokerStatus === 'syncing'}
          className="rounded border border-slate-600 px-2 py-1 text-slate-300 hover:border-sky-400 disabled:opacity-50"
        >
          Re-sync workspace
        </button>
      </div>
      <p className="mt-1 text-[10px] text-slate-500">
        Safe-to-auto-run read/verification commands run automatically inside <span className="font-mono text-slate-400">APPCONTAINER_JOB_CONTAINED</span>; mutating/network commands require inline approval.
      </p>
      {workspaceAllowPrefixes.length > 0 && (
        <div className="mt-2.5 rounded border border-slate-800 bg-slate-950/70 p-2">
          <p className="text-[10px] font-medium text-slate-400">Workspace allowed command prefixes</p>
          <div className="mt-1.5 flex flex-wrap gap-1">
            {workspaceAllowPrefixes.map((rule) => (
              <span
                key={rule}
                className="inline-flex items-center gap-1 rounded border border-emerald-500/30 bg-emerald-950/30 px-1.5 py-0.5 font-mono text-[10px] text-emerald-300"
              >
                {rule}
                <button
                  type="button"
                  aria-label={`Remove allowed command ${rule}`}
                  disabled={disabled}
                  onClick={() => {
                    const updated = removeWorkspaceAllowedCommand(projectRoot, rule);
                    onChange({
                      sandboxRules: updated.sandboxRules,
                      projectOverrides: updated.projectOverrides,
                    });
                  }}
                  className="text-slate-400 hover:text-rose-300 cursor-pointer"
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
