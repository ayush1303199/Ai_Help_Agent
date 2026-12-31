import { useCallback, useEffect, useState } from 'react';
import { runtimeConfig } from '../../config/runtimeConfig';
import { codingFetch } from './codingTransport';

export interface McpServerConfigItem {
  name: string;
  command: string;
  url: string;
  args: string[];
  env: Record<string, string>;
  enabled: boolean;
  status: string;
  toolsCount: number;
}

export function McpServersSettingsTab() {
  const [servers, setServers] = useState<McpServerConfigItem[]>([]);
  const [configPath, setConfigPath] = useState<string>('');
  const [loading, setLoading] = useState<boolean>(true);
  const [saving, setSaving] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [testingName, setTestingName] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<Record<string, { ok: boolean; label: string }>>({});

  const [newName, setNewName] = useState('');
  const [newTransport, setNewTransport] = useState<'command' | 'url'>('command');
  const [newCommandOrUrl, setNewCommandOrUrl] = useState('');
  const [newArgs, setNewArgs] = useState('');

  const loadConfig = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await codingFetch(`${runtimeConfig.services.http.baseUrl}/api/coding/mcp/config`);
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        detail?: string;
        configPath?: string;
        servers?: McpServerConfigItem[];
      };
      if (!res.ok || !data.ok) {
        throw new Error(data.detail || `Failed to load MCP config (HTTP ${res.status}).`);
      }
      setConfigPath(data.configPath || '');
      setServers(Array.isArray(data.servers) ? data.servers : []);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadConfig();
  }, [loadConfig]);

  const persistServers = useCallback(async (nextServers: McpServerConfigItem[], successNote: string) => {
    setSaving(true);
    setError(null);
    setStatusMessage(null);
    try {
      const res = await codingFetch(`${runtimeConfig.services.http.baseUrl}/api/coding/mcp/config`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ servers: nextServers }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        detail?: string;
        servers?: McpServerConfigItem[];
      };
      if (!res.ok || !data.ok) {
        throw new Error(data.detail || `Failed to save MCP config (HTTP ${res.status}).`);
      }
      setServers(Array.isArray(data.servers) ? data.servers : nextServers);
      setStatusMessage(successNote);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }, []);

  const handleAddServer = async (event: React.FormEvent) => {
    event.preventDefault();
    const cleanName = newName.trim();
    const cleanTarget = newCommandOrUrl.trim();
    if (!cleanName || !cleanTarget) return;
    const entry: McpServerConfigItem = {
      name: cleanName,
      command: newTransport === 'command' ? cleanTarget : '',
      url: newTransport === 'url' ? cleanTarget : '',
      args: newTransport === 'command' && newArgs.trim() ? newArgs.trim().split(/\s+/) : [],
      env: {},
      enabled: true,
      status: 'enabled',
      toolsCount: 0,
    };
    const next = [...servers.filter((s) => s.name !== cleanName), entry];
    await persistServers(next, `Saved MCP server '${cleanName}'.`);
    setNewName('');
    setNewCommandOrUrl('');
    setNewArgs('');
  };

  const handleTestServer = async (srv: McpServerConfigItem) => {
    setTestingName(srv.name);
    setError(null);
    try {
      const res = await codingFetch(`${runtimeConfig.services.http.baseUrl}/api/coding/mcp/test`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: srv.name,
          command: srv.command || undefined,
          url: srv.url || undefined,
          args: srv.args,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        toolsCount?: number;
        error?: string;
      };
      setTestResults((prev) => ({
        ...prev,
        [srv.name]: {
          ok: Boolean(data.ok),
          label: data.ok ? `OK (${data.toolsCount ?? 0} tools)` : (data.error || 'Probe failed'),
        },
      }));
    } catch (err) {
      setTestResults((prev) => ({
        ...prev,
        [srv.name]: { ok: false, label: err instanceof Error ? err.message : String(err) },
      }));
    } finally {
      setTestingName(null);
    }
  };

  return (
    <div data-testid="mcp-settings-panel" className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <div>
          <p className="text-xs font-semibold text-slate-200">MCP Servers</p>
          {configPath && (
            <p className="mt-0.5 truncate font-mono text-[10px] text-slate-500" title={configPath}>
              {configPath}
            </p>
          )}
        </div>
        <button
          type="button"
          onClick={() => void loadConfig()}
          disabled={loading}
          className="rounded border border-slate-700 bg-slate-800 px-2 py-1 text-[11px] text-slate-300 hover:border-sky-500/40"
        >
          Refresh
        </button>
      </div>

      {error && (
        <div className="rounded-lg border border-rose-500/40 bg-rose-950/30 px-3 py-2 text-xs text-rose-200">
          {error}
        </div>
      )}
      {statusMessage && (
        <div className="rounded-lg border border-emerald-500/40 bg-emerald-950/30 px-3 py-2 text-xs text-emerald-200">
          {statusMessage}
        </div>
      )}

      <div className="space-y-2">
        {loading ? (
          <p className="text-xs text-slate-400">Loading MCP configuration…</p>
        ) : servers.length === 0 ? (
          <p className="rounded-lg border border-dashed border-slate-800 bg-slate-900/40 px-3 py-3 text-xs text-slate-400">
            No MCP servers configured yet. Add one below (GitHub, Playwright, Docs, etc.).
          </p>
        ) : (
          servers.map((srv) => {
            const probe = testResults[srv.name];
            return (
              <div
                key={srv.name}
                data-testid={`mcp-server-row-${srv.name}`}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-900/60 px-3 py-2"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-semibold text-slate-100">{srv.name}</span>
                    <span
                      className={`rounded-full px-1.5 py-0.5 text-[10px] font-semibold uppercase ${
                        srv.enabled
                          ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                          : 'bg-slate-800 text-slate-400 border border-slate-700'
                      }`}
                    >
                      {srv.enabled ? 'Enabled' : 'Disabled'}
                    </span>
                    {probe && (
                      <span
                        className={`rounded px-1.5 py-0.5 text-[10px] font-mono ${
                          probe.ok ? 'bg-emerald-500/15 text-emerald-300' : 'bg-rose-500/15 text-rose-300'
                        }`}
                      >
                        {probe.label}
                      </span>
                    )}
                  </div>
                  <p className="mt-0.5 truncate font-mono text-[10px] text-slate-400">
                    {srv.url || `${srv.command} ${srv.args.join(' ')}`.trim()}
                  </p>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => {
                      const next = servers.map((item) =>
                        item.name === srv.name ? { ...item, enabled: !item.enabled } : item,
                      );
                      void persistServers(next, `${srv.enabled ? 'Disabled' : 'Enabled'} '${srv.name}'.`);
                    }}
                    className="rounded border border-slate-700 bg-slate-800 px-2 py-1 text-[10px] text-slate-200 hover:border-sky-500/40"
                  >
                    {srv.enabled ? 'Disable' : 'Enable'}
                  </button>
                  <button
                    type="button"
                    disabled={testingName === srv.name}
                    onClick={() => void handleTestServer(srv)}
                    className="rounded border border-sky-500/40 bg-sky-500/10 px-2 py-1 text-[10px] text-sky-200 hover:bg-sky-500/20 disabled:opacity-40"
                  >
                    {testingName === srv.name ? 'Testing…' : 'Test'}
                  </button>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => {
                      const next = servers.filter((item) => item.name !== srv.name);
                      void persistServers(next, `Removed '${srv.name}'.`);
                    }}
                    className="rounded border border-rose-500/40 bg-rose-500/10 px-2 py-1 text-[10px] text-rose-200 hover:bg-rose-500/20"
                  >
                    Remove
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>

      <form onSubmit={(e) => void handleAddServer(e)} className="space-y-2.5 rounded-lg border border-slate-800 bg-slate-900/40 p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-[11px] font-semibold text-slate-300">Add MCP Server</span>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => {
                setNewName('playwright');
                setNewTransport('command');
                setNewCommandOrUrl('npx');
                setNewArgs('-y @playwright/mcp@latest');
              }}
              className="rounded border border-slate-700 bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300 hover:text-white"
            >
              + Playwright
            </button>
            <button
              type="button"
              onClick={() => {
                setNewName('github');
                setNewTransport('command');
                setNewCommandOrUrl('npx');
                setNewArgs('-y @modelcontextprotocol/server-github');
              }}
              className="rounded border border-slate-700 bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300 hover:text-white"
            >
              + GitHub
            </button>
          </div>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <input
            aria-label="MCP Server Name"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder="Server name (e.g. docs)"
            className="rounded border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs text-slate-100 outline-none focus:border-sky-400"
          />
          <select
            aria-label="MCP Transport"
            value={newTransport}
            onChange={(e) => setNewTransport(e.target.value === 'url' ? 'url' : 'command')}
            className="rounded border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs text-slate-100 outline-none focus:border-sky-400"
          >
            <option value="command">Stdio Command</option>
            <option value="url">HTTP URL</option>
          </select>
        </div>
        <input
          aria-label="MCP Command or URL"
          value={newCommandOrUrl}
          onChange={(e) => setNewCommandOrUrl(e.target.value)}
          placeholder={newTransport === 'command' ? 'Command (e.g. npx)' : 'URL (e.g. http://localhost:3100/mcp)'}
          className="w-full rounded border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs text-slate-100 outline-none focus:border-sky-400"
        />
        {newTransport === 'command' && (
          <input
            aria-label="MCP Arguments"
            value={newArgs}
            onChange={(e) => setNewArgs(e.target.value)}
            placeholder="Arguments (space-separated, e.g. -y @playwright/mcp@latest)"
            className="w-full rounded border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs text-slate-100 outline-none focus:border-sky-400"
          />
        )}
        <button
          type="submit"
          data-testid="mcp-add-submit"
          disabled={!newName.trim() || !newCommandOrUrl.trim() || saving}
          className="rounded bg-emerald-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-emerald-400 disabled:opacity-40"
        >
          {saving ? 'Saving…' : 'Save MCP Server'}
        </button>
      </form>
    </div>
  );
}
