import {
  getCapabilityState,
  getProviderModelValidationError,
} from '../config/providerRegistry.helpers';

interface ConfiguredProvider {
  id: string;
  label: string;
  adapterType: string;
  model: string;
  baseURL?: string;
  enabled: boolean;
  priority: number;
  status?: string;
  assistantCapable?: boolean;
  developerToolCalling?: boolean;
  developerToolCallingVerified?: boolean;
  developerStatus?: string;
  hasApiKey?: boolean;
  capabilities?: { stt?: boolean };
  capabilityStates?: Record<string, 'SUPPORTED' | 'UNSUPPORTED' | 'UNKNOWN'>;
  failureCategory?: string;
  failureDetails?: {
    category?: string;
    reason?: string;
    statusCode?: number | null;
    rawMessage?: string;
    requestCapture?: { method?: string; url?: string; body?: string };
  };
  configurationValid?: boolean;
  configurationError?: { code?: string; message?: string };
  lastLatencyMs?: number;
}

interface ConfiguredProvidersPanelProps {
  providers: ConfiguredProvider[];
  activeProviderId: string | null;
  speechProviderId: string;
  onSpeechProviderChange: (providerId: string) => void;
  allowWeakFallback?: boolean;
  onAllowWeakFallbackChange?: (enabled: boolean) => void;
  approvedRoots?: string[];
  onAddApprovedRoot?: (folderPath: string) => string | null;
  onRemoveApprovedRoot?: (folderPath: string) => void;
  onQuickSelectProvider?: (adapterType: string) => void;
  selfTestingProviderId: string | null;
  providerRefreshing: boolean;
  onRefresh: () => void;
  onMove: (provider: ConfiguredProvider, direction: -1 | 1) => void;
  onToggle: (provider: ConfiguredProvider) => void;
  onRemove: (provider: ConfiguredProvider) => void;
  onEdit: (provider: ConfiguredProvider) => void;
  onSetActive: (provider: ConfiguredProvider) => void;
  onSelfTest: (provider: ConfiguredProvider) => void;
}

export function ConfiguredProvidersPanel({
  providers,
  activeProviderId,
  speechProviderId,
  onSpeechProviderChange,
  allowWeakFallback = false,
  onAllowWeakFallbackChange,
  approvedRoots = [],
  onAddApprovedRoot,
  onRemoveApprovedRoot,
  onQuickSelectProvider,
  selfTestingProviderId,
  providerRefreshing,
  onRefresh,
  onMove,
  onToggle,
  onRemove,
  onEdit,
  onSetActive,
  onSelfTest,
}: ConfiguredProvidersPanelProps) {
  return (
    <div className="mb-5 rounded-lg border border-slate-700 bg-slate-800/60 p-3">
      <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1"><p className="text-xs font-medium text-slate-200">Configured providers</p><p className="text-[11px] leading-relaxed text-slate-500">Lower priority runs first; quota errors fall through enabled providers.</p></div>
        <button type="button" onClick={onRefresh} disabled={providerRefreshing} className="text-[11px] text-emerald-300 hover:text-emerald-200 disabled:cursor-not-allowed disabled:opacity-50">{providerRefreshing ? 'Refreshing...' : 'Refresh'}</button>
      </div>
      {onQuickSelectProvider && (
        <div data-testid="provider-quick-onboarding" className="mb-3 flex flex-wrap items-center gap-1.5 rounded-md border border-slate-700/80 bg-slate-900/70 px-2.5 py-2">
          <span className="mr-1 text-[10px] font-medium uppercase tracking-wide text-slate-400">Quick Setup:</span>
          <button
            type="button"
            onClick={() => onQuickSelectProvider('gemini')}
            className="rounded border border-sky-500/40 bg-sky-500/10 px-2 py-0.5 text-[10px] font-medium text-sky-200 hover:bg-sky-500/20 cursor-pointer"
          >
            Gemini (Free / Paid)
          </button>
          <button
            type="button"
            onClick={() => onQuickSelectProvider('nvidia')}
            className="rounded border border-emerald-500/40 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-medium text-emerald-200 hover:bg-emerald-500/20 cursor-pointer"
          >
            NVIDIA NIM (Free 1M)
          </button>
          <button
            type="button"
            onClick={() => onQuickSelectProvider('ollama')}
            className="rounded border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[10px] font-medium text-amber-200 hover:bg-amber-500/20 cursor-pointer"
          >
            Local Ollama (Offline)
          </button>
        </div>
      )}
      {providers.length === 0 ? <p className="mb-3 text-[11px] text-slate-500">No runtime providers configured yet.</p> : <div className="mb-3 space-y-2">{providers.map((provider, index) => {
        const status = String(provider.status || 'unknown').toLowerCase();
        const statusClass = ['ready', 'configured', 'enabled'].includes(status)
          ? 'text-emerald-300'
          : ['unknown', 'checking'].includes(status)
            ? 'text-amber-300'
            : 'text-rose-300';
        const failureCategory = provider.failureDetails?.category || provider.failureCategory;
        const modelValidationError = getProviderModelValidationError(provider.adapterType, provider.model);
        const configurationError = provider.configurationError?.message
          || (provider.configurationValid === false ? 'Provider configuration is invalid. Edit it to review the endpoint and model.' : '');
        const modelError = modelValidationError || configurationError;
        const capabilityNames = [
          ['toolCalling', 'TOOL CALLS'],
          ['streaming', 'STREAMING'],
          ['vision', 'VISION'],
          ['structuredOutput', 'STRUCTURED OUTPUT'],
          ['stt', 'SPEECH'],
        ] as const;
        return <div key={provider.id} className="rounded-md border border-slate-700 bg-slate-900 px-2.5 py-2.5">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="w-5 shrink-0 text-[11px] text-slate-500">{provider.priority}</span>
            <span className="min-w-[10rem] flex-1 truncate text-xs text-slate-200">{provider.label} <span className="text-slate-500">· {provider.adapterType} · {provider.model}</span></span>
            <span className={`text-[10px] ${provider.enabled ? 'text-emerald-300' : 'text-slate-500'}`}>{provider.enabled ? 'ON' : 'OFF'}</span>
            <span className={`text-[10px] ${failureCategory ? 'text-rose-300' : statusClass}`}>{failureCategory || provider.status || 'unknown'}</span>
            {typeof provider.lastLatencyMs === 'number' && provider.lastLatencyMs > 0 && (
              <span
                data-testid={`provider-latency-${provider.id}`}
                className={`rounded border px-1 py-0.5 text-[9px] font-mono ${
                  provider.lastLatencyMs <= 2000
                    ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                    : provider.lastLatencyMs <= 8000
                      ? 'border-amber-500/40 bg-amber-500/10 text-amber-300'
                      : 'border-rose-500/40 bg-rose-500/10 text-rose-300'
                }`}
              >
                {provider.lastLatencyMs >= 1000 ? `${(provider.lastLatencyMs / 1000).toFixed(1)}s` : `${provider.lastLatencyMs}ms`}
              </span>
            )}
            <div className="ml-auto flex shrink-0 items-center gap-2">
              {activeProviderId === provider.id
                ? <span className="text-[11px] text-emerald-300">Active</span>
                : <button type="button" onClick={() => onSetActive(provider)} disabled={!provider.enabled || Boolean(modelError)} className="text-[11px] text-emerald-300 disabled:opacity-40">Make active</button>}
              <button type="button" onClick={() => onEdit(provider)} className="text-[11px] text-sky-300">Edit</button>
              <button type="button" onClick={() => onSelfTest(provider)} disabled={selfTestingProviderId === provider.id} className="text-[11px] text-violet-300 disabled:opacity-40">{selfTestingProviderId === provider.id ? 'Testing...' : 'Self-test'}</button>
              <button onClick={() => onMove(provider, -1)} disabled={index === 0} className="text-[11px] text-slate-400 disabled:opacity-30" aria-label="Move provider up">↑</button>
              <button onClick={() => onMove(provider, 1)} disabled={index === providers.length - 1} className="text-[11px] text-slate-400 disabled:opacity-30" aria-label="Move provider down">↓</button>
              <button onClick={() => onToggle(provider)} className="text-[11px] text-amber-300">{provider.enabled ? 'Disable' : 'Enable'}</button>
              {modelValidationError && <button onClick={() => onEdit(provider)} className="text-[11px] text-emerald-300">Choose model</button>}
              <button onClick={() => onRemove(provider)} className="text-[11px] text-rose-300">Remove</button>
            </div>
          </div>
          <div className="mt-2 flex flex-wrap gap-1.5 text-[10px]">
            <span className={`rounded border px-1.5 py-0.5 ${provider.assistantCapable ? 'border-emerald-500/40 text-emerald-300' : 'border-slate-700 text-slate-500'}`}>ASSISTANT CAPABLE</span>
            {capabilityNames.map(([capability, label]) => {
              const state = modelError
                ? 'UNKNOWN'
                : provider.capabilityStates?.[capability] || getCapabilityState(provider.adapterType, provider.model, capability);
              const stateClass = state === 'SUPPORTED'
                ? 'border-emerald-500/40 text-emerald-300'
                : state === 'UNSUPPORTED'
                  ? 'border-rose-500/40 text-rose-300'
                  : 'border-slate-700 text-slate-500';
              return <span key={capability} className={`rounded border px-1.5 py-0.5 ${stateClass}`}>{label}: {state}</span>;
            })}
          </div>
          {modelError && <p role="alert" className="mt-2 text-[11px] text-rose-300">{modelError}</p>}
          {provider.failureDetails?.reason && (
            <p className="mt-2 text-[11px] leading-relaxed text-rose-200">
              {provider.failureDetails.reason}
              {provider.failureDetails.statusCode ? ` (HTTP ${provider.failureDetails.statusCode})` : ''}
            </p>
          )}
          {provider.failureDetails?.rawMessage && (
            <details className="mt-2 text-[10px] text-slate-400">
              <summary className="cursor-pointer">Details</summary>
              <pre className="mt-1 whitespace-pre-wrap break-words rounded bg-slate-950 p-2">{provider.failureDetails.rawMessage}</pre>
            </details>
          )}
          {provider.failureDetails?.requestCapture?.body && (
            <details className="mt-2 text-[10px] text-slate-400">
              <summary className="cursor-pointer">Captured self-test request (API key excluded)</summary>
              <p className="mt-1 break-all">{provider.failureDetails.requestCapture.method} {provider.failureDetails.requestCapture.url}</p>
              <pre className="mt-1 whitespace-pre-wrap break-words rounded bg-slate-950 p-2">{provider.failureDetails.requestCapture.body}</pre>
            </details>
          )}
        </div>;
      })}</div>}
      <div className="mb-4 rounded-md border border-slate-700 bg-slate-900 p-2.5">
        <label htmlFor="speech-provider-select" className="mb-1 block text-[11px] font-medium text-slate-300">Meeting speech provider</label>
        <select
          id="speech-provider-select"
          value={speechProviderId}
          onChange={(event) => onSpeechProviderChange(event.target.value)}
          className="w-full rounded-md border border-slate-700 bg-slate-800 px-2 py-2 text-xs text-slate-100"
        >
          <option value="">Automatic — prefer OpenAI/Groq, then Gemini</option>
          {providers.filter((provider) => provider.capabilities?.stt).map((provider) => (
            <option key={provider.id} value={provider.id} disabled={!provider.enabled || !provider.hasApiKey}>
              {provider.label} · {provider.adapterType}{!provider.enabled ? ' (disabled)' : !provider.hasApiKey ? ' (API key unavailable)' : ''}
            </option>
          ))}
        </select>
        <p className="mt-1 text-[10px] leading-relaxed text-slate-500">
          Automatic mode prefers enabled, key-configured Groq/OpenAI speech providers by priority, then uses Gemini native audio transcription. Select a provider explicitly to override automatic choice.
        </p>
      </div>
      {onAllowWeakFallbackChange && (
        <div className="mb-3 rounded-md border border-slate-700 bg-slate-900 p-2.5">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0 flex-1">
              <p className="text-[11px] font-medium text-slate-200">Allow weak/lite &amp; local fallback on 429 cooldown</p>
              <p className="mt-0.5 text-[10px] leading-relaxed text-slate-500">
                Default OFF (high-accuracy mode). When ON, Coding Agent falls back to Gemini Lite or local Ollama if the primary model hits 429 rate-limit cooldown.
              </p>
            </div>
            <button
              type="button"
              data-testid="toggle-weak-fallback-429"
              aria-pressed={allowWeakFallback}
              onClick={() => onAllowWeakFallbackChange(!allowWeakFallback)}
              className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer ${
                allowWeakFallback
                  ? 'border-emerald-400/60 bg-emerald-500/20 text-emerald-200 hover:bg-emerald-500/30'
                  : 'border-slate-600 bg-slate-800 text-slate-300 hover:bg-slate-700'
              }`}
            >
              <span className={`h-2 w-2 rounded-full ${allowWeakFallback ? 'bg-emerald-400' : 'bg-slate-500'}`} aria-hidden="true" />
              <span>{allowWeakFallback ? 'ON' : 'OFF'}</span>
            </button>
          </div>
        </div>
      )}
      {onAddApprovedRoot && onRemoveApprovedRoot && (
        <div className="mb-1 rounded-md border border-slate-700 bg-slate-900 p-2.5" data-testid="approved-roots-panel">
          <p className="text-[11px] font-medium text-slate-200">Approved extra folders (multi-root)</p>
          <p className="mt-0.5 text-[10px] leading-relaxed text-slate-500">
            Search/read/proposal scope in addition to the active workspace. Protected OS and credential paths (C:\Windows, Program Files, .ssh, .gnupg, .aws, browser stores) are always blocked.
          </p>
          <form
            className="mt-2 flex items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              const input = event.currentTarget.elements.namedItem('approvedRootInput') as HTMLInputElement | null;
              const errorBox = event.currentTarget.parentElement?.querySelector('[data-testid="approved-root-error"]') as HTMLElement | null;
              const val = String(input?.value || '').trim();
              if (!val) return;
              const err = onAddApprovedRoot(val);
              if (err) {
                if (errorBox) {
                  errorBox.textContent = err;
                  errorBox.classList.remove('hidden');
                }
              } else {
                if (input) input.value = '';
                if (errorBox) {
                  errorBox.textContent = '';
                  errorBox.classList.add('hidden');
                }
              }
            }}
          >
            <input
              name="approvedRootInput"
              type="text"
              placeholder="e.g. C:\xampp\htdocs\shared_lib"
              className="min-w-0 flex-1 rounded-md border border-slate-700 bg-slate-800 px-2 py-1.5 text-[11px] text-slate-100 placeholder:text-slate-500"
            />
            <button
              type="submit"
              data-testid="add-approved-root-btn"
              className="shrink-0 rounded-md border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1.5 text-[11px] font-medium text-emerald-200 hover:bg-emerald-500/25 cursor-pointer"
            >
              + Allow Folder
            </button>
          </form>
          <p data-testid="approved-root-error" role="alert" className="mt-1.5 hidden text-[10px] text-rose-300" />
          {approvedRoots.length > 0 && (
            <ul className="mt-2 space-y-1">
              {approvedRoots.map((root) => (
                <li key={root} className="flex items-center justify-between gap-2 rounded border border-slate-700/70 bg-slate-800/70 px-2 py-1 text-[10px] text-slate-300">
                  <span className="min-w-0 truncate font-mono">{root}</span>
                  <button
                    type="button"
                    onClick={() => onRemoveApprovedRoot(root)}
                    className="shrink-0 text-rose-300 hover:text-rose-200 cursor-pointer"
                  >
                    Remove
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
