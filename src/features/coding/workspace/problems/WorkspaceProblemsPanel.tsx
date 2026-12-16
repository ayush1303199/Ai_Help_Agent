import { useCallback, useEffect, useMemo, useState } from 'react';

export interface WorkspaceProblemItem {
  filePath: string;
  line: number;
  column: number;
  severity: 'error' | 'warning';
  message: string;
  provider?: string;
  rule?: string;
}

export interface WorkspaceProblemsPanelProps {
  projectRoot: string | null;
  refreshKey?: string | number;
  priorityFiles?: string[];
  onOpenProblemFile: (filePath: string) => void;
  onBackToTools?: () => void;
}

export function WorkspaceProblemsPanel({
  projectRoot,
  refreshKey,
  priorityFiles = [],
  onOpenProblemFile,
  onBackToTools,
}: WorkspaceProblemsPanelProps) {
  const [problems, setProblems] = useState<WorkspaceProblemItem[]>([]);
  const [scannedFiles, setScannedFiles] = useState<number>(0);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [severityFilter, setSeverityFilter] = useState<'all' | 'error' | 'warning'>('all');

  const isIpcAvailable = typeof window !== 'undefined' && Boolean(window.electronAPI?.getWorkspaceProblems);

  const scanWorkspaceProblems = useCallback(async () => {
    if (!projectRoot || typeof window === 'undefined' || !window.electronAPI?.getWorkspaceProblems) {
      setProblems([]);
      setScannedFiles(0);
      setError(projectRoot ? 'Desktop app required for live IPC.' : null);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const result = await window.electronAPI.getWorkspaceProblems({ files: priorityFiles.slice(0, 15) });
      setProblems(Array.isArray(result?.problems) ? result.problems : []);
      setScannedFiles(Number(result?.scannedFiles) || 0);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [priorityFiles, projectRoot]);

  useEffect(() => {
    void scanWorkspaceProblems();
  }, [scanWorkspaceProblems, refreshKey]);

  const counts = useMemo(() => {
    let errors = 0;
    let warnings = 0;
    for (const item of problems) {
      if (item.severity === 'warning') warnings += 1;
      else errors += 1;
    }
    return { errors, warnings };
  }, [problems]);

  const filteredProblems = useMemo(() => {
    if (severityFilter === 'all') return problems;
    return problems.filter((item) => item.severity === severityFilter);
  }, [problems, severityFilter]);

  if (!projectRoot) {
    return (
      <div className="p-4 text-xs text-slate-400">
        Attach a workspace project to scan TypeScript, JavaScript, and Python problems.
      </div>
    );
  }

  return (
    <div className="h-full flex flex-col min-h-0 bg-[#0d0f12] text-slate-200">
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 border-b border-slate-800/80 bg-[#12151b] shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          {onBackToTools && (
            <button
              type="button"
              onClick={onBackToTools}
              className="text-xs text-sky-400 hover:text-sky-300 hover:underline mr-1"
            >
              ‹ All Tools
            </button>
          )}
          <span className="text-xs font-semibold text-slate-200">Problems</span>
          <span className="rounded px-1.5 py-0.5 text-[10px] font-mono bg-rose-500/15 text-rose-300 border border-rose-500/30">
            {counts.errors} error{counts.errors === 1 ? '' : 's'}
          </span>
          <span className="rounded px-1.5 py-0.5 text-[10px] font-mono bg-amber-500/15 text-amber-300 border border-amber-500/30">
            {counts.warnings} warning{counts.warnings === 1 ? '' : 's'}
          </span>
          <span className="text-[10px] text-slate-500 font-mono">
            {scannedFiles} files scanned
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          {(['all', 'error', 'warning'] as const).map((filterKey) => (
            <button
              key={filterKey}
              type="button"
              onClick={() => setSeverityFilter(filterKey)}
              className={`rounded px-2 py-0.5 text-[10px] font-medium capitalize transition-colors ${
                severityFilter === filterKey
                  ? 'bg-sky-500/20 text-sky-200 border border-sky-500/40'
                  : 'text-slate-400 hover:text-slate-200 border border-slate-800'
              }`}
            >
              {filterKey}
            </button>
          ))}
          <button
            type="button"
            onClick={() => void scanWorkspaceProblems()}
            disabled={loading}
            className="rounded border border-slate-700 bg-slate-800 px-2 py-0.5 text-[11px] text-slate-200 hover:border-sky-500/50 disabled:opacity-40"
          >
            {loading ? 'Scanning…' : 'Rescan'}
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-2 space-y-1.5 min-h-0">
        {error && (
          <div
            role={isIpcAvailable ? 'alert' : 'status'}
            className={`rounded-lg border p-2.5 text-xs ${
              isIpcAvailable
                ? 'border-rose-500/40 bg-rose-500/10 text-rose-200'
                : 'border-slate-700/80 bg-slate-900/60 text-slate-400'
            }`}
          >
            {error}
          </div>
        )}
        {!loading && !error && filteredProblems.length === 0 && (
          <div className="rounded-lg border border-dashed border-slate-800 p-6 text-center text-xs text-slate-400">
            No {severityFilter === 'all' ? '' : `${severityFilter} `}problems found across {scannedFiles} scanned workspace files.
          </div>
        )}
        {filteredProblems.map((problem, idx) => (
          <button
            key={`${problem.filePath}:${problem.line}:${problem.column}:${idx}`}
            type="button"
            onClick={() => onOpenProblemFile(problem.filePath)}
            className="w-full text-left rounded-lg border border-slate-800/80 bg-[#12161f] hover:border-sky-500/50 hover:bg-[#171c27] px-3 py-2 transition-colors"
          >
            <div className="flex items-center justify-between gap-2 text-[11px]">
              <div className="flex items-center gap-2 min-w-0">
                <span className={problem.severity === 'warning' ? 'text-amber-400' : 'text-rose-400'}>
                  {problem.severity === 'warning' ? '▲' : '✕'}
                </span>
                <span className="font-mono text-sky-300 truncate">{problem.filePath}</span>
                <span className="font-mono text-slate-500 shrink-0">
                  :{problem.line}:{problem.column}
                </span>
              </div>
              <span className="text-[10px] font-mono text-slate-500 shrink-0">
                {problem.provider || 'lsp'}{problem.rule ? ` · ${problem.rule}` : ''}
              </span>
            </div>
            <p className="mt-1 text-xs text-slate-200 break-words">{problem.message}</p>
          </button>
        ))}
      </div>
    </div>
  );
}
