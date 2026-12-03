import { useState } from 'react';

export interface WorkspaceDebugPanelProps {
  projectRoot: string | null;
  activeFilePath?: string | null;
  onBackToTools?: () => void;
}

export function WorkspaceDebugPanel({
  projectRoot,
  activeFilePath,
  onBackToTools,
}: WorkspaceDebugPanelProps) {
  const [filePath, setFilePath] = useState<string>(activeFilePath || '');
  const [breakLine, setBreakLine] = useState<string>('1');
  const [expression, setExpression] = useState<string>('');
  const [busy, setBusy] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Record<string, unknown> | null>(null);

  const effectiveFile = filePath.trim() || activeFilePath || '';

  const handleRunInspect = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!projectRoot || !effectiveFile || !window.electronAPI?.runDeveloperDebugInspect || busy) return;
    setBusy(true);
    setError(null);
    try {
      const parsedLine = Number.parseInt(breakLine, 10);
      const res = await window.electronAPI.runDeveloperDebugInspect({
        filePath: effectiveFile,
        breakLine: Number.isFinite(parsedLine) && parsedLine > 0 ? parsedLine : undefined,
        expression: expression.trim() || undefined,
      });
      setResult(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col h-full min-h-0 bg-[#0b0e14] text-slate-200 p-3 space-y-3 overflow-y-auto">
      <div className="flex items-center justify-between gap-2 border-b border-slate-800 pb-2">
        <div>
          <h3 className="text-xs font-semibold text-amber-300">DAP Debugger &amp; Breakpoint Inspector</h3>
          <p className="text-[10px] text-slate-400">
            Inspect call stack, locals, and watch expressions via isolated DAP session
          </p>
        </div>
        {onBackToTools && (
          <button
            type="button"
            onClick={onBackToTools}
            className="rounded border border-slate-700 px-2 py-0.5 text-[10px] text-slate-300 hover:bg-slate-800"
          >
            Tools
          </button>
        )}
      </div>

      {!projectRoot ? (
        <div className="rounded-lg border border-dashed border-slate-700 p-4 text-center text-xs text-slate-500">
          Attach a project to run DAP breakpoint inspection.
        </div>
      ) : (
        <form onSubmit={(e) => void handleRunInspect(e)} className="space-y-2 rounded-xl border border-slate-800 bg-slate-900/60 p-3">
          <div className="grid grid-cols-3 gap-2">
            <input
              type="text"
              value={filePath || activeFilePath || ''}
              onChange={(e) => setFilePath(e.target.value)}
              placeholder="Relative file (e.g. src/index.ts)"
              className="col-span-2 rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs font-mono text-slate-100 outline-none focus:border-amber-400"
            />
            <input
              type="number"
              min={1}
              value={breakLine}
              onChange={(e) => setBreakLine(e.target.value)}
              placeholder="Line"
              className="rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs font-mono text-slate-100 outline-none focus:border-amber-400"
            />
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <input
              type="text"
              value={expression}
              onChange={(e) => setExpression(e.target.value)}
              placeholder="Optional watch expression (e.g. state.items.length)"
              className="flex-1 min-w-[160px] rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs font-mono text-slate-100 outline-none focus:border-amber-400"
            />
            <button
              type="submit"
              disabled={!effectiveFile || busy || typeof window.electronAPI?.runDeveloperDebugInspect !== 'function'}
              className="rounded bg-amber-500 px-3 py-1 text-[11px] font-semibold text-slate-950 hover:bg-amber-400 disabled:opacity-40"
            >
              {busy ? 'Inspecting…' : '▶ Run & Break'}
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-slate-800/80">
            <span className="text-[10px] text-slate-400 mr-1">Stepping:</span>
            {[
              { label: '▶ Continue', delta: 0 },
              { label: '⤵ Step Over', delta: 1 },
              { label: '↓ Step Into', delta: 1 },
              { label: '↑ Step Out', delta: 2 },
            ].map((step) => (
              <button
                key={step.label}
                type="button"
                disabled={!effectiveFile || busy || typeof window.electronAPI?.runDeveloperDebugInspect !== 'function'}
                onClick={() => {
                  const cur = Math.max(1, Number.parseInt(breakLine, 10) || 1);
                  const nextLine = cur + step.delta;
                  setBreakLine(String(nextLine));
                  void window.electronAPI?.runDeveloperDebugInspect?.({
                    filePath: effectiveFile,
                    breakLine: nextLine,
                    expression: expression.trim() || undefined,
                  }).then((res) => { if (res) setResult(res); }).catch((err) => {
                    setError(err instanceof Error ? err.message : String(err));
                  });
                }}
                className="rounded border border-slate-700 bg-slate-800/80 px-2 py-0.5 text-[10px] text-slate-200 hover:border-amber-400/50 disabled:opacity-40"
              >
                {step.label}
              </button>
            ))}
          </div>
        </form>
      )}

      {error && (
        <div className="rounded-lg border border-rose-500/40 bg-rose-950/30 p-2.5 text-xs text-rose-200">
          {error}
        </div>
      )}

      {result && (
        <div className="rounded-xl border border-slate-800 bg-slate-950/80 p-3 space-y-2">
          <div className="text-[11px] font-semibold text-emerald-300">DAP Inspection Output</div>
          <pre className="text-[11px] font-mono text-slate-300 whitespace-pre-wrap break-words max-h-80 overflow-y-auto">
            {JSON.stringify(result, null, 2)}
          </pre>
        </div>
      )}
    </div>
  );
}
