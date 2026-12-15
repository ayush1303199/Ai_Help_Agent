import { useState } from 'react';
import type { DeveloperDiffFile } from './codingDiff';

interface InlineProposalActionCardProps {
  files: DeveloperDiffFile[];
  state?: string;
  busy: boolean;
  deleteConfirmationRequired: boolean;
  deleteConfirmed: boolean;
  brokerApproval?: boolean;
  onDeleteConfirmationChange: (confirmed: boolean) => void;
  onApprove: () => void;
  onApply: () => void;
  onReject: () => void;
  onUndo: () => void;
  onOpenInViewer?: (filePath: string) => void;
  trace?: { stage?: string; verificationStatus?: string } | null;
}

function getDiffStats(lines: string[]): { additions: number; deletions: number } {
  let additions = 0;
  let deletions = 0;
  for (const line of lines) {
    if (line.startsWith('+') && !line.startsWith('+++')) additions += 1;
    else if (line.startsWith('-') && !line.startsWith('---')) deletions += 1;
  }
  return { additions, deletions };
}

export function InlineProposalActionCard({
  files,
  state,
  busy,
  deleteConfirmationRequired,
  deleteConfirmed,
  brokerApproval = false,
  onDeleteConfirmationChange,
  onApprove,
  onApply,
  onReject,
  onUndo,
  onOpenInViewer,
  trace,
}: InlineProposalActionCardProps) {
  const [expandedFile, setExpandedFile] = useState<string | null>(null);
  const counts = files.reduce<Record<string, number>>((result, file) => {
    result[file.operation] = (result[file.operation] || 0) + 1;
    return result;
  }, {});

  return (
    <section className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[10px]">
        <div className="flex flex-wrap gap-1.5">
          <span className="rounded-full border border-slate-700 bg-slate-950 px-2 py-1 text-slate-300">
            {files.length} file operation{files.length === 1 ? '' : 's'}
          </span>
          {Object.entries(counts).map(([operation, count]) => (
            <span key={operation} className="rounded-full border border-slate-700 bg-slate-950 px-2 py-1 text-slate-400">
              {operation.replace('_', ' ')} · {count}
            </span>
          ))}
        </div>
        <span role="status" className="text-slate-400">
          {trace?.stage?.replace(/_/g, ' ') || state || 'Proposal ready'}
          {trace?.verificationStatus ? ` · ${trace.verificationStatus}` : ''}
        </span>
      </div>
      {deleteConfirmationRequired && state === 'awaiting_approval' && (
        <label className="mt-3 flex cursor-pointer items-start gap-2 rounded-md border border-rose-500/30 bg-rose-500/5 p-2 text-[11px] text-rose-100">
          <input
            type="checkbox"
            checked={deleteConfirmed}
            onChange={(event) => onDeleteConfirmationChange(event.target.checked)}
            disabled={busy}
            className="mt-0.5 accent-rose-400"
          />
          <span>Confirm the listed deletion targets in this proposal before applying.</span>
        </label>
      )}
      <div className="mt-2.5 flex flex-wrap gap-1.5">
        {files.map((file) => {
          const key = `${file.operation}:${file.sourcePath || ''}:${file.path}`;
          const stats = getDiffStats(file.lines);
          return (
            <div key={key} className="inline-flex max-w-full items-center gap-1 rounded-md border border-slate-700 bg-slate-950 px-2 py-1 text-[10px]">
              <button
                type="button"
                aria-expanded={expandedFile === key}
                onClick={() => setExpandedFile((current) => current === key ? null : key)}
                className="inline-flex items-center gap-1.5 truncate text-left text-slate-200 hover:text-sky-200"
                title={`${file.operation}: ${file.path}`}
              >
                <span className="font-semibold uppercase text-slate-400">{file.operation.replace('_', ' ')}</span>
                <span className="font-mono text-slate-200">{file.path}</span>
                <span className="font-mono text-emerald-400">+{stats.additions}</span>
                <span className="font-mono text-rose-400">-{stats.deletions}</span>
              </button>
              {onOpenInViewer && file.operation !== 'delete_directory' && (
                <button
                  type="button"
                  onClick={() => onOpenInViewer(file.path)}
                  className="ml-1 rounded border border-slate-700 px-1.5 py-0.5 text-[10px] text-sky-300 hover:border-sky-400/60 hover:bg-sky-500/10"
                >
                  Open in Viewer
                </button>
              )}
            </div>
          );
        })}
      </div>
      {files.map((file) => {
        const key = `${file.operation}:${file.sourcePath || ''}:${file.path}`;
        if (expandedFile !== key) return null;
        return (
          <div key={key} className="mt-2 overflow-hidden rounded-md border border-slate-700 bg-slate-950">
            <p className="border-b border-slate-700 px-2 py-1.5 text-xs font-medium text-slate-200">
              {file.sourcePath ? `${file.sourcePath} → ${file.path}` : file.path}
            </p>
            {file.operation === 'delete_directory'
              ? <p className="px-2 py-2 text-xs text-rose-200">The directory and its contents will be removed after confirmation above.</p>
              : <pre className="max-h-80 overflow-auto p-2 text-[11px] leading-relaxed">{file.lines.map((line, index) => (
                <span key={`${file.path}-${index}`} className={`flex gap-2 px-1 ${line.startsWith('+') && !line.startsWith('+++') ? 'bg-emerald-500/10 text-emerald-200' : line.startsWith('-') && !line.startsWith('---') ? 'bg-rose-500/10 text-rose-200' : 'text-slate-400'}`}>
                  <span className="w-7 shrink-0 select-none text-right text-[10px] text-slate-600">{index + 1}</span>
                  <span className="min-w-0 flex-1 whitespace-pre-wrap">{line || ' '}</span>
                </span>
              ))}</pre>}
          </div>
        );
      })}
      <div className="mt-3 flex flex-wrap justify-end gap-2">
        {state === 'awaiting_approval' && (
          <>
            <button
              type="button"
              onClick={onApprove}
              disabled={busy || (deleteConfirmationRequired && !deleteConfirmed)}
              aria-label="Accept and Verify proposal"
              title={deleteConfirmationRequired && !deleteConfirmed ? 'Confirm deletion targets above before accepting' : 'Accept and verify this proposal'}
              className="rounded-[var(--radius-sm)] bg-amber-400 px-3 py-1.5 text-[11px] font-semibold text-slate-950 transition-colors hover:bg-amber-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300 disabled:cursor-not-allowed disabled:opacity-40"
            >
              {brokerApproval ? 'Accept & Verify' : files.length > 1 ? 'Accept All' : 'Apply Changes'}
            </button>
            <button
              type="button"
              onClick={onReject}
              disabled={busy}
              aria-label="Reject proposal"
              className="rounded-[var(--radius-sm)] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-1.5 text-[11px] text-slate-200 transition-colors hover:border-rose-400/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400 disabled:opacity-40"
            >
              Reject
            </button>
          </>
        )}
        {state === 'approved' && (
          <button
            type="button"
            onClick={onApply}
            disabled={busy}
            aria-label="Apply and verify changes"
            className="rounded-[var(--radius-sm)] bg-emerald-400 px-3 py-1.5 text-[11px] font-semibold text-slate-950 transition-colors hover:bg-emerald-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-300 disabled:opacity-40"
          >
            Apply and verify
          </button>
        )}
        {state === 'completed' && (
          <button
            type="button"
            onClick={onUndo}
            disabled={busy}
            aria-label="Undo last applied proposal"
            className="rounded-[var(--radius-sm)] border border-rose-400/60 bg-rose-500/10 px-3 py-1.5 text-[11px] font-medium text-rose-200 transition-colors hover:bg-rose-500/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400 disabled:opacity-40"
          >
            Undo / Revert{files.length > 1 ? ' (All)' : ''}
          </button>
        )}
      </div>
    </section>
  );
}
