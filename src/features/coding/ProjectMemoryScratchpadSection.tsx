import { useCallback, useEffect, useState } from 'react';
import { runtimeConfig } from '../../config/runtimeConfig';
import { codingFetch } from './codingTransport';

export interface ProjectMemoryEntry {
  key: string;
  note: string;
  category: string;
  source?: string;
  tags?: string[];
  updatedAt?: number;
}

interface ProjectMemoryScratchpadSectionProps {
  projectRoot: string | null;
}

const CATEGORIES = ['scratchpad', 'architecture', 'decision', 'rule', 'fix'] as const;

export function ProjectMemoryScratchpadSection({ projectRoot }: ProjectMemoryScratchpadSectionProps) {
  const [entries, setEntries] = useState<ProjectMemoryEntry[]>([]);
  const [keyInput, setKeyInput] = useState('');
  const [noteInput, setNoteInput] = useState('');
  const [category, setCategory] = useState<(typeof CATEGORIES)[number]>('rule');
  const [saving, setSaving] = useState(false);

  const loadEntries = useCallback(async () => {
    if (!projectRoot) {
      setEntries([]);
      return;
    }
    try {
      const res = await codingFetch(
        `${runtimeConfig.services.http.baseUrl}/api/coding/memory?projectRoot=${encodeURIComponent(projectRoot)}`,
      );
      if (!res.ok) return;
      const body = (await res.json()) as { entries?: ProjectMemoryEntry[] };
      if (Array.isArray(body?.entries)) {
        setEntries(body.entries);
      }
    } catch {
      // Non-fatal in offline/mocked UI tests
    }
  }, [projectRoot]);

  useEffect(() => {
    void loadEntries();
  }, [loadEntries]);

  const handleSave = async () => {
    if (!projectRoot || !keyInput.trim() || !noteInput.trim()) return;
    setSaving(true);
    try {
      const res = await codingFetch(`${runtimeConfig.services.http.baseUrl}/api/coding/memory`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectRoot,
          key: keyInput.trim(),
          note: noteInput.trim(),
          category,
        }),
      });
      if (res.ok) {
        const body = (await res.json()) as { entries?: ProjectMemoryEntry[] };
        if (Array.isArray(body?.entries)) {
          setEntries(body.entries);
        }
        setKeyInput('');
        setNoteInput('');
      }
    } catch {
      // ignore cleanly
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (entryKey: string) => {
    if (!projectRoot || !entryKey) return;
    try {
      const res = await codingFetch(
        `${runtimeConfig.services.http.baseUrl}/api/coding/memory?projectRoot=${encodeURIComponent(projectRoot)}&key=${encodeURIComponent(entryKey)}`,
        { method: 'DELETE' },
      );
      if (res.ok) {
        const body = (await res.json()) as { entries?: ProjectMemoryEntry[] };
        if (Array.isArray(body?.entries)) {
          setEntries(body.entries);
        }
      }
    } catch {
      // ignore cleanly
    }
  };

  return (
    <div className="mt-4 border-t border-slate-700 pt-3">
      <div className="flex items-center justify-between gap-2">
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
            Project Memory &amp; Scratchpad
          </p>
          <p className="mt-1 text-[11px] text-slate-400">
            Persistent architectural rules, decisions, and fix summaries auto-loaded on each Coding turn.
          </p>
        </div>
        {projectRoot && (
          <button
            type="button"
            onClick={() => void loadEntries()}
            className="text-[11px] text-sky-300 hover:text-sky-200"
          >
            Refresh
          </button>
        )}
      </div>
      {!projectRoot ? (
        <p className="mt-2 text-xs text-slate-500">Attach a project to manage project memory.</p>
      ) : (
        <div className="mt-2 space-y-2">
          <div className="flex gap-1.5">
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value as (typeof CATEGORIES)[number])}
              className="rounded-md border border-slate-700 bg-slate-950 px-2 py-1 text-[11px] text-slate-200"
            >
              {CATEGORIES.map((cat) => (
                <option key={cat} value={cat}>{cat}</option>
              ))}
            </select>
            <input
              value={keyInput}
              onChange={(e) => setKeyInput(e.target.value)}
              placeholder="Key (e.g. auth-rule)"
              className="min-w-0 flex-1 rounded-md border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-200 outline-none focus:border-sky-400"
            />
          </div>
          <div className="flex gap-1.5">
            <input
              value={noteInput}
              onChange={(e) => setNoteInput(e.target.value)}
              placeholder="Rule, architecture note, or fix summary..."
              className="min-w-0 flex-1 rounded-md border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-200 outline-none focus:border-sky-400"
            />
            <button
              type="button"
              onClick={() => void handleSave()}
              disabled={saving || !keyInput.trim() || !noteInput.trim()}
              className="rounded-md border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1 text-[11px] text-emerald-300 hover:bg-emerald-500/20 disabled:opacity-40"
            >
              {saving ? 'Saving…' : 'Save'}
            </button>
          </div>
          {entries.length === 0 ? (
            <p className="text-xs text-slate-500">No persisted memory notes for this project yet.</p>
          ) : (
            <div className="max-h-36 space-y-1 overflow-y-auto rounded-md border border-slate-800 bg-slate-950/70 p-2">
              {entries.map((entry) => (
                <div
                  key={entry.key}
                  className="flex items-start justify-between gap-2 border-b border-slate-800/60 pb-1 last:border-b-0 last:pb-0 text-[11px]"
                >
                  <div className="min-w-0">
                    <span className="mr-1.5 rounded bg-sky-500/15 px-1.5 py-0.5.5 text-[10px] uppercase text-sky-300">
                      {entry.category}
                    </span>
                    <span className="font-mono text-slate-200">{entry.key}:</span>{' '}
                    <span className="text-slate-400">{entry.note}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleDelete(entry.key)}
                    title="Remove memory entry"
                    className="shrink-0 text-[10px] text-slate-500 hover:text-rose-300"
                  >
                    ✕
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
