import { useCallback, useEffect, useState } from 'react';
import { runtimeConfig } from '../../config/runtimeConfig';
import { codingFetch } from './codingTransport';

interface WorkspaceMemoryPanelProps {
  projectRoot?: string | null;
  onEntriesCountChange?: (count: number) => void;
}

const DEFAULT_MEMORY_TEMPLATE = `# Project Memory

## Commands & Ports
- 

## Architecture & Conventions
- 

## Known Gotchas
- 
`;

export function WorkspaceMemoryPanel({
  projectRoot = null,
  onEntriesCountChange,
}: WorkspaceMemoryPanelProps) {
  const [content, setContent] = useState<string>('');
  const [savedContent, setSavedContent] = useState<string>('');
  const [exists, setExists] = useState<boolean>(false);
  const [loading, setLoading] = useState<boolean>(false);
  const [saving, setSaving] = useState<boolean>(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadMemory = useCallback(async () => {
    if (!projectRoot) {
      setContent('');
      setSavedContent('');
      setExists(false);
      onEntriesCountChange?.(0);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const url = `${runtimeConfig.services.http.baseUrl}/api/coding/project-memory?projectRoot=${encodeURIComponent(projectRoot)}`;
      const res = await codingFetch(url);
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        exists?: boolean;
        content?: string;
        entriesCount?: number;
        detail?: string;
      };
      if (!res.ok || !data.ok) {
        throw new Error(data.detail || `Failed to load project memory (HTTP ${res.status}).`);
      }
      const nextContent = String(data.content || '');
      setExists(Boolean(data.exists));
      setContent(nextContent);
      setSavedContent(nextContent);
      onEntriesCountChange?.(Number(data.entriesCount || 0));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [onEntriesCountChange, projectRoot]);

  useEffect(() => {
    void loadMemory();
  }, [loadMemory]);

  const persistMemory = useCallback(async (nextText: string, note: string) => {
    if (!projectRoot || saving) return;
    setSaving(true);
    setError(null);
    setStatusMessage(null);
    try {
      const res = await codingFetch(`${runtimeConfig.services.http.baseUrl}/api/coding/project-memory`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectRoot,
          content: nextText,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        exists?: boolean;
        content?: string;
        entriesCount?: number;
        detail?: string;
      };
      if (!res.ok || !data.ok) {
        throw new Error(data.detail || `Failed to save project memory (HTTP ${res.status}).`);
      }
      const persisted = String(data.content || '');
      setExists(Boolean(data.exists));
      setContent(persisted);
      setSavedContent(persisted);
      onEntriesCountChange?.(Number(data.entriesCount || 0));
      setStatusMessage(note);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }, [onEntriesCountChange, projectRoot, saving]);

  if (!projectRoot) {
    return (
      <div data-testid="project-memory-panel" className="flex h-full items-center justify-center p-6 text-xs text-slate-500">
        Attach a project folder to view or edit its persistent <code>.agents/memory.md</code>.
      </div>
    );
  }

  const hasChanges = content !== savedContent;

  return (
    <div data-testid="project-memory-panel" className="flex h-full min-h-0 flex-col bg-[#0a0c10] text-slate-200">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 bg-[#0f1117] px-3 py-2 shrink-0">
        <div className="min-w-0">
          <p className="text-xs font-semibold text-slate-100">.agents/memory.md</p>
          <p className="text-[10px] text-slate-400">
            {exists ? 'Auto-injected into coding conversations (max 1500 chars)' : 'Not created yet — save notes below'}
          </p>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          {!content && (
            <button
              type="button"
              onClick={() => setContent(DEFAULT_MEMORY_TEMPLATE)}
              className="rounded border border-slate-700 bg-slate-800 px-2 py-1 text-[10px] text-slate-300 hover:text-white"
            >
              Template
            </button>
          )}
          <button
            type="button"
            data-testid="project-memory-save"
            disabled={!hasChanges || saving}
            onClick={() => void persistMemory(content, 'Saved .agents/memory.md')}
            className="rounded bg-emerald-600 px-2.5 py-1 text-[10px] font-semibold text-white hover:bg-emerald-500 disabled:opacity-40"
          >
            {saving ? 'Saving…' : 'Save (Ctrl+S)'}
          </button>
          <button
            type="button"
            data-testid="project-memory-clear"
            disabled={(!exists && !content) || saving}
            onClick={() => void persistMemory('', 'Cleared .agents/memory.md')}
            className="rounded border border-rose-500/40 bg-rose-500/10 px-2 py-1 text-[10px] text-rose-200 hover:bg-rose-500/20 disabled:opacity-40"
          >
            Clear
          </button>
        </div>
      </div>

      {error && (
        <div className="border-b border-rose-500/30 bg-rose-950/30 px-3 py-1.5 text-[11px] text-rose-200 shrink-0">
          {error}
        </div>
      )}
      {statusMessage && (
        <div className="border-b border-emerald-500/30 bg-emerald-950/30 px-3 py-1.5 text-[11px] text-emerald-200 shrink-0">
          {statusMessage}
        </div>
      )}

      <div className="min-h-0 flex-1 p-3">
        {loading ? (
          <p className="text-xs text-slate-400">Loading project memory…</p>
        ) : (
          <textarea
            aria-label="Project memory markdown"
            value={content}
            onChange={(e) => setContent(e.target.value)}
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
                e.preventDefault();
                if (hasChanges && !saving) {
                  void persistMemory(content, 'Saved .agents/memory.md');
                }
              }
            }}
            placeholder="# Project Memory&#10;&#10;## Commands & Ports&#10;- Dev port: 5000"
            className="h-full w-full resize-none rounded-lg border border-slate-800 bg-[#0d1017] p-3 font-mono text-xs text-slate-100 outline-none focus:border-sky-500/60"
          />
        )}
      </div>
    </div>
  );
}
