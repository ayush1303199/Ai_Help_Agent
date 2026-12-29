import React, { useCallback, useEffect, useState } from 'react';
import { authenticatedBackendFetch } from '../config/backendAuth';
import { runtimeConfig } from '../config/runtimeConfig';

interface PluginVariable {
  name: string;
  title: string;
  description: string;
  isSecret: boolean;
  hasValue: boolean;
  value: string;
}

interface PluginItem {
  id: string;
  name: string;
  displayName: string;
  version: string;
  description: string;
  enabled: boolean;
  source: string;
  counts: {
    skills: number;
    rules: number;
    agents: number;
    mcpServers: number;
  };
  variables: PluginVariable[];
}

export const PluginsSettingsTab: React.FC = () => {
  const [plugins, setPlugins] = useState<PluginItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [statusMessage, setStatusMessage] = useState('');
  const [busyPluginId, setBusyPluginId] = useState<string | null>(null);
  const [draftVars, setDraftVars] = useState<Record<string, Record<string, string>>>({});

  const baseUrl = runtimeConfig.services.http.baseUrl;

  const loadPlugins = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const response = await authenticatedBackendFetch(`${baseUrl}/api/plugins`);
      const data = await response.json();
      if (!response.ok || !data?.ok) {
        throw new Error(data?.detail || data?.error || 'Could not load plugins.');
      }
      const list: PluginItem[] = Array.isArray(data.plugins) ? data.plugins : [];
      setPlugins(list);
      const nextDrafts: Record<string, Record<string, string>> = {};
      for (const p of list) {
        const varsMap: Record<string, string> = {};
        for (const v of p.variables || []) {
          varsMap[v.name] = v.isSecret && v.hasValue ? '[REDACTED]' : (v.value || '');
        }
        nextDrafts[p.id] = varsMap;
      }
      setDraftVars(nextDrafts);
    } catch (err) {
      setError((err as Error).message || 'Could not load plugins.');
    } finally {
      setLoading(false);
    }
  }, [baseUrl]);

  useEffect(() => {
    void loadPlugins();
  }, [loadPlugins]);

  const togglePlugin = async (plugin: PluginItem) => {
    setBusyPluginId(plugin.id);
    setError('');
    setStatusMessage('');
    try {
      const response = await authenticatedBackendFetch(
        `${baseUrl}/api/plugins/${encodeURIComponent(plugin.id)}/toggle`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ enabled: !plugin.enabled }),
        },
      );
      const data = await response.json();
      if (!response.ok || !data?.ok) {
        throw new Error(data?.detail || data?.error || 'Could not update plugin state.');
      }
      setPlugins((prev) => prev.map((p) => (p.id === plugin.id ? data.plugin : p)));
      setStatusMessage(`${plugin.displayName} ${!plugin.enabled ? 'enabled' : 'disabled'}.`);
    } catch (err) {
      setError((err as Error).message || 'Could not update plugin state.');
    } finally {
      setBusyPluginId(null);
    }
  };

  const savePluginConfig = async (plugin: PluginItem) => {
    setBusyPluginId(plugin.id);
    setError('');
    setStatusMessage('');
    try {
      const response = await authenticatedBackendFetch(
        `${baseUrl}/api/plugins/${encodeURIComponent(plugin.id)}/config`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ variables: draftVars[plugin.id] || {} }),
        },
      );
      const data = await response.json();
      if (!response.ok || !data?.ok) {
        throw new Error(data?.detail || data?.error || 'Could not save plugin configuration.');
      }
      setPlugins((prev) => prev.map((p) => (p.id === plugin.id ? data.plugin : p)));
      setStatusMessage(`Saved configuration for ${plugin.displayName}.`);
    } catch (err) {
      setError((err as Error).message || 'Could not save plugin configuration.');
    } finally {
      setBusyPluginId(null);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <p className="text-sm font-medium text-slate-200">Installed Plugins</p>
          <p className="text-xs text-slate-400">
            Manage plugins from <code className="text-slate-300">~/.gemini/config/plugins/</code> and their MCP variables.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadPlugins()}
          disabled={loading}
          className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs text-slate-300 hover:border-slate-500 disabled:opacity-50"
        >
          {loading ? 'Refreshing...' : 'Refresh'}
        </button>
      </div>

      {error && (
        <div role="alert" className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
          {error}
        </div>
      )}
      {statusMessage && (
        <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-300">
          {statusMessage}
        </div>
      )}

      {!loading && plugins.length === 0 ? (
        <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4 text-xs text-slate-400">
          No plugins found in <code className="text-slate-300">~/.gemini/config/plugins/</code>.
        </div>
      ) : (
        <div className="space-y-3">
          {plugins.map((plugin) => {
            const busy = busyPluginId === plugin.id;
            const vars = plugin.variables || [];
            return (
              <div key={plugin.id} className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold text-slate-100">{plugin.displayName}</span>
                      <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-400">v{plugin.version}</span>
                      <span className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${plugin.enabled ? 'bg-emerald-500/15 text-emerald-300' : 'bg-slate-800 text-slate-400'}`}>
                        {plugin.enabled ? 'ENABLED' : 'DISABLED'}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-slate-400">{plugin.description}</p>
                    <div className="mt-2 flex flex-wrap gap-1.5 text-[10px] text-slate-300">
                      <span className="rounded border border-slate-700 bg-slate-800/80 px-2 py-0.5">
                        Skills: {plugin.counts.skills}
                      </span>
                      <span className="rounded border border-slate-700 bg-slate-800/80 px-2 py-0.5">
                        Rules: {plugin.counts.rules}
                      </span>
                      <span className="rounded border border-slate-700 bg-slate-800/80 px-2 py-0.5">
                        Agents: {plugin.counts.agents}
                      </span>
                      <span className="rounded border border-slate-700 bg-slate-800/80 px-2 py-0.5">
                        MCP Servers: {plugin.counts.mcpServers}
                      </span>
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void togglePlugin(plugin)}
                    className={`shrink-0 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors disabled:opacity-50 ${
                      plugin.enabled
                        ? 'border border-amber-500/40 bg-amber-500/10 text-amber-300 hover:bg-amber-500/20'
                        : 'bg-emerald-500 text-slate-950 hover:bg-emerald-400'
                    }`}
                  >
                    {plugin.enabled ? 'Disable' : 'Enable'}
                  </button>
                </div>

                {vars.length > 0 && (
                  <div className="mt-3 border-t border-slate-800 pt-3">
                    <p className="mb-2 text-xs font-medium text-slate-300">MCP Variables</p>
                    <div className="space-y-2">
                      {vars.map((v) => (
                        <div key={v.name}>
                          <label className="mb-1 block text-[11px] font-medium text-slate-300">
                            {v.title} <code className="text-slate-500">({v.name})</code>
                          </label>
                          {v.description && (
                            <p className="mb-1 text-[10px] text-slate-500">{v.description}</p>
                          )}
                          <input
                            type={v.isSecret ? 'password' : 'text'}
                            value={draftVars[plugin.id]?.[v.name] ?? ''}
                            onChange={(e) => {
                              const nextVal = e.target.value;
                              setDraftVars((prev) => ({
                                ...prev,
                                [plugin.id]: {
                                  ...(prev[plugin.id] || {}),
                                  [v.name]: nextVal,
                                },
                              }));
                            }}
                            placeholder={v.isSecret ? 'Enter secret value' : 'Enter value'}
                            autoComplete="new-password"
                            disabled={busy}
                            className="w-full rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs text-slate-100 outline-none focus:border-emerald-400 disabled:opacity-50"
                          />
                        </div>
                      ))}
                    </div>
                    <div className="mt-2.5 flex justify-end">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void savePluginConfig(plugin)}
                        className="rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-medium text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
                      >
                        {busy ? 'Saving...' : 'Save config'}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
