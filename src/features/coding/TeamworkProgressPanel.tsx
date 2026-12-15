import React, { useState } from 'react';
import type {
  TeamworkEventPayload,
  TeamworkIntegrityMode,
  TeamworkMilestone,
} from './codingTransport';

export interface TeamworkRunUiState {
  runId: string;
  phase: string;
  status: string;
  activeRole: string;
  message?: string;
  promptArtifact?: TeamworkEventPayload['promptArtifact'];
  planArtifact?: { runId: string; milestones: TeamworkMilestone[] };
  gates?: Record<string, { passed?: boolean; status?: string; reason?: string }>;
}

interface TeamworkProgressPanelProps {
  teamworkState: TeamworkRunUiState | null;
  onApprove: (runId: string, integrityMode: TeamworkIntegrityMode) => void;
  onCancel: (runId: string) => void;
  onDismiss: () => void;
}

const INTEGRITY_MODES: Array<{ value: TeamworkIntegrityMode; label: string; hint: string }> = [
  { value: 'strict', label: 'Strict', hint: 'Requires passing sandboxed command receipts' },
  { value: 'standard', label: 'Standard', hint: 'Requires sandboxed execution receipts' },
  { value: 'exploratory', label: 'Exploratory', hint: 'Allows exploratory sign-off' },
];

function statusBadgeStyle(status: string): string {
  const upper = status.toUpperCase();
  if (upper.includes('COMPLETED') || upper.includes('PASSED')) {
    return 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30';
  }
  if (upper.includes('FAIL') || upper.includes('CANCEL')) {
    return 'bg-rose-500/15 text-rose-300 border-rose-500/30';
  }
  if (upper.includes('AWAITING')) {
    return 'bg-amber-500/15 text-amber-300 border-amber-500/30';
  }
  return 'bg-sky-500/15 text-sky-300 border-sky-500/30';
}

export const TeamworkProgressPanel: React.FC<TeamworkProgressPanelProps> = ({
  teamworkState,
  onApprove,
  onCancel,
  onDismiss,
}) => {
  const [selectedIntegrity, setSelectedIntegrity] = useState<TeamworkIntegrityMode>(
    teamworkState?.promptArtifact?.integrityMode || 'strict',
  );

  if (!teamworkState) return null;

  const isPhase1 = teamworkState.phase === 'PHASE_1_SCOPING' && teamworkState.status === 'AWAITING_APPROVAL';
  const isTerminal = ['COMPLETED', 'FAILED', 'CANCELLED'].includes(teamworkState.status.toUpperCase());
  const milestones = teamworkState.planArtifact?.milestones || [];
  const gates = Object.entries(teamworkState.gates || {});

  return (
    <div
      data-testid="teamwork-progress-panel"
      className="mx-3 my-2 rounded-xl border border-slate-700/80 bg-slate-900/90 p-3.5 text-xs text-slate-200 shadow-lg"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-2.5">
        <div className="flex items-center gap-2">
          <span className="rounded bg-indigo-500/20 px-2 py-0.5 font-mono text-[11px] font-semibold text-indigo-300">
            /teamwork
          </span>
          <span className="font-semibold text-slate-100">
            {teamworkState.phase === 'PHASE_1_SCOPING' ? 'Phase 1: Scoping Interview' : 'Phase 2: Autonomous Execution'}
          </span>
          <span className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${statusBadgeStyle(teamworkState.status)}`}>
            {teamworkState.status}
          </span>
        </div>
        <div className="flex items-center gap-2">
          <span className="rounded border border-slate-700 bg-slate-800/80 px-2 py-0.5 text-[11px] text-slate-300">
            Role: <strong className="text-slate-100">{teamworkState.activeRole || 'Sentinel'}</strong>
          </span>
          {isTerminal && (
            <button
              type="button"
              onClick={onDismiss}
              className="rounded border border-slate-700 px-2 py-0.5 text-[11px] text-slate-300 hover:bg-slate-800"
            >
              Dismiss
            </button>
          )}
        </div>
      </div>

      {teamworkState.message && (
        <p className="mt-2 text-[11px] text-slate-300">{teamworkState.message}</p>
      )}

      {isPhase1 && teamworkState.promptArtifact && (
        <div className="mt-3 space-y-2.5">
          <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-2.5">
            <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
              Scoping Prompt Artifact ({teamworkState.runId})
            </div>
            <div className="mt-1 text-slate-100">
              <span className="font-semibold text-slate-300">Goal: </span>
              {teamworkState.promptArtifact.goal}
            </div>
            <div className="mt-1 text-[11px] text-slate-400">
              Isolation: <code className="text-emerald-300">{teamworkState.promptArtifact.processIsolationGate}</code>{' '}
              (hostFallback: <code className="text-emerald-300">{teamworkState.promptArtifact.hostFallback}</code>)
            </div>
            {teamworkState.promptArtifact.acceptanceCriteria.length > 0 && (
              <ul className="mt-2 list-disc space-y-0.5 pl-4 text-[11px] text-slate-300">
                {teamworkState.promptArtifact.acceptanceCriteria.map((item, idx) => (
                  <li key={idx}>{item}</li>
                ))}
              </ul>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="flex items-center gap-2 text-[11px] text-slate-300">
              <span>Integrity Mode:</span>
              <select
                value={selectedIntegrity}
                onChange={(e) => setSelectedIntegrity(e.target.value as TeamworkIntegrityMode)}
                className="rounded border border-slate-700 bg-slate-800 px-2 py-1 text-xs text-slate-100"
              >
                {INTEGRITY_MODES.map((m) => (
                  <option key={m.value} value={m.value}>
                    {m.label} — {m.hint}
                  </option>
                ))}
              </select>
            </label>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => onCancel(teamworkState.runId)}
                className="rounded-md border border-slate-700 px-3 py-1 text-xs font-medium text-slate-300 hover:bg-slate-800"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => onApprove(teamworkState.runId, selectedIntegrity)}
                className="rounded-md bg-indigo-600 px-3 py-1 text-xs font-semibold text-white hover:bg-indigo-500"
              >
                Approve & Start Teamwork
              </button>
            </div>
          </div>
        </div>
      )}

      {milestones.length > 0 && (
        <div className="mt-3 space-y-1.5">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
            Milestone Roadmap
          </div>
          <div className="grid gap-1.5">
            {milestones.map((m) => (
              <div
                key={m.id}
                className="flex items-center justify-between rounded-lg border border-slate-800 bg-slate-950/50 px-2.5 py-1.5"
              >
                <div className="flex items-center gap-2">
                  <span className="font-mono text-[11px] font-semibold text-indigo-300">{m.id}</span>
                  <span className="text-slate-200">{m.title}</span>
                  <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-400">
                    {m.role}
                  </span>
                </div>
                <span className={`rounded-full border px-2 py-0.5 text-[10px] ${statusBadgeStyle(m.status)}`}>
                  {m.status}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {gates.length > 0 && (
        <div className="mt-3">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
            Adversarial Verification Gates
          </div>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {gates.map(([gateName, gate]) => (
              <span
                key={gateName}
                title={gate.reason || ''}
                className={`rounded-full border px-2.5 py-0.5 text-[10px] font-medium ${statusBadgeStyle(
                  gate.passed ? 'PASSED' : gate.status || 'FAILED',
                )}`}
              >
                {gateName}: {gate.passed ? 'PASS' : gate.status || 'FAIL'}
              </span>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
