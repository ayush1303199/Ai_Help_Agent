import { useCallback, useEffect, useRef, useState } from 'react';

interface WorkspaceBrowserPreviewPanelProps {
  projectRoot: string | null;
  detectedUrl: string | null;
}

interface PreviewInspection {
  available: boolean;
  url: string;
  title: string;
  httpStatus: number | null;
  httpStatusText: string;
  isLoading: boolean;
  lastError: string | null;
  logs: Array<{
    type: 'log' | 'warning' | 'error';
    message: string;
    line: number | null;
    source: string;
    timestamp: string;
  }>;
}

function normalizeLoopbackPreviewUrl(value: string): string | null {
  if (!value || value !== value.trim()) return null;
  try {
    const url = new URL(value);
    const port = Number(url.port);
    if (
      url.protocol !== 'http:'
      || !['localhost', '127.0.0.1'].includes(url.hostname)
      || !url.port
      || !Number.isInteger(port)
      || port < 1
      || port > 65535
      || url.username
      || url.password
    ) return null;
    return url.href;
  } catch {
    return null;
  }
}

function emptyInspection(): PreviewInspection {
  return {
    available: false,
    url: '',
    title: '',
    httpStatus: null,
    httpStatusText: '',
    isLoading: false,
    lastError: null,
    logs: [],
  };
}

export function WorkspaceBrowserPreviewPanel({
  projectRoot,
  detectedUrl,
}: WorkspaceBrowserPreviewPanelProps) {
  const [previewId, setPreviewId] = useState(() => window.crypto.randomUUID());
  const [address, setAddress] = useState(detectedUrl || '');
  const [activeUrl, setActiveUrl] = useState('');
  const [history, setHistory] = useState<string[]>([]);
  const [historyIndex, setHistoryIndex] = useState(-1);
  const [canGoBack, setCanGoBack] = useState(false);
  const [canGoForward, setCanGoForward] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [loading, setLoading] = useState(false);
  const [navigationError, setNavigationError] = useState('');
  const [inspection, setInspection] = useState<PreviewInspection>(emptyInspection);
  const [inspectionError, setInspectionError] = useState('');
  const webviewRef = useRef<ElectronBrowserViewElement | null>(null);
  const projectRootRef = useRef(projectRoot);
  const lastDetectedUrlRef = useRef(detectedUrl);
  const isElectron = typeof window !== 'undefined' && Boolean(window.electronAPI?.openDeveloperBrowserPreview);

  useEffect(() => {
    if (projectRootRef.current === projectRoot) return;
    projectRootRef.current = projectRoot;
    lastDetectedUrlRef.current = detectedUrl;
    setPreviewId(window.crypto.randomUUID());
    setActiveUrl('');
    setHistory([]);
    setHistoryIndex(-1);
    setCanGoBack(false);
    setCanGoForward(false);
    setInspection(emptyInspection());
    setNavigationError('');
    setInspectionError('');
    setAddress(detectedUrl || '');
  }, [detectedUrl, projectRoot]);

  useEffect(() => {
    if (!detectedUrl) {
      lastDetectedUrlRef.current = null;
      return;
    }
    if (detectedUrl === lastDetectedUrlRef.current) return;
    lastDetectedUrlRef.current = detectedUrl;
    setAddress(detectedUrl);
  }, [detectedUrl]);

  const navigate = useCallback(async (target = address, addHistory = true) => {
    const normalizedUrl = normalizeLoopbackPreviewUrl(target);
    if (!normalizedUrl) {
      setNavigationError('Enter an http://localhost:<port> or http://127.0.0.1:<port> URL.');
      return;
    }
    if (!projectRoot) {
      setNavigationError('Attach a project before opening Browser Preview.');
      return;
    }
    setLoading(true);
    setNavigationError('');
    try {
      let authorizedUrl = normalizedUrl;
      if (window.electronAPI?.openDeveloperBrowserPreview) {
        const result = await window.electronAPI.openDeveloperBrowserPreview(previewId, normalizedUrl);
        const normalizedAuthorizedUrl = normalizeLoopbackPreviewUrl(result.url);
        if (!result.allowed || !normalizedAuthorizedUrl) {
          throw new Error('The main process did not authorize this preview URL.');
        }
        authorizedUrl = normalizedAuthorizedUrl;
      }
      setActiveUrl(authorizedUrl);
      setAddress(authorizedUrl);
      setInspection(emptyInspection());
      if (addHistory) {
        const nextHistory = [...history.slice(0, historyIndex + 1), authorizedUrl];
        setHistory(nextHistory);
        setHistoryIndex(nextHistory.length - 1);
      }
    } catch (error) {
      setNavigationError(error instanceof Error ? error.message : String(error));
    } finally {
      setLoading(false);
    }
  }, [address, history, historyIndex, previewId, projectRoot]);

  useEffect(() => {
    if (!activeUrl || !window.electronAPI?.inspectDeveloperBrowserPreview) return undefined;
    let cancelled = false;
    const refresh = async () => {
      try {
        const result = await window.electronAPI?.inspectDeveloperBrowserPreview?.(previewId);
        if (!cancelled && result) {
          setInspection(result);
          setInspectionError('');
          setLoading(result.isLoading);
          if (result.url && normalizeLoopbackPreviewUrl(result.url)) setAddress(result.url);
        }
      } catch (error) {
        if (!cancelled) setInspectionError(error instanceof Error ? error.message : String(error));
      }
    };
    void refresh();
    const timer = window.setInterval(() => { void refresh(); }, 1200);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [activeUrl, previewId]);

  useEffect(() => {
    const view = webviewRef.current;
    if (!view) return undefined;
    const updateAddress = () => {
      const currentUrl = view.getURL();
      setCanGoBack(view.canGoBack());
      setCanGoForward(view.canGoForward());
      if (normalizeLoopbackPreviewUrl(currentUrl)) {
        setAddress(currentUrl);
        setActiveUrl(currentUrl);
      }
    };
    view.addEventListener('did-navigate', updateAddress);
    view.addEventListener('did-navigate-in-page', updateAddress);
    view.addEventListener('did-stop-loading', updateAddress);
    return () => {
      view.removeEventListener('did-navigate', updateAddress);
      view.removeEventListener('did-navigate-in-page', updateAddress);
      view.removeEventListener('did-stop-loading', updateAddress);
    };
  }, [activeUrl, previewId]);

  const handleBack = () => {
    if (isElectron && webviewRef.current?.canGoBack()) {
      webviewRef.current.goBack();
      return;
    }
    const previousIndex = historyIndex - 1;
    if (previousIndex < 0) return;
    setHistoryIndex(previousIndex);
    void navigate(history[previousIndex], false);
  };

  const handleForward = () => {
    if (isElectron && webviewRef.current?.canGoForward()) {
      webviewRef.current.goForward();
      return;
    }
    const nextIndex = historyIndex + 1;
    if (nextIndex >= history.length) return;
    setHistoryIndex(nextIndex);
    void navigate(history[nextIndex], false);
  };

  const openExternal = async () => {
    if (!activeUrl) return;
    try {
      if (window.electronAPI?.openDeveloperBrowserPreview) {
        await window.electronAPI.openDeveloperBrowserPreview(previewId, activeUrl, true);
      } else {
        window.open(activeUrl, '_blank', 'noopener,noreferrer');
      }
    } catch (error) {
      setNavigationError(error instanceof Error ? error.message : String(error));
    }
  };

  const logs = inspection.logs;

  return (
    <section className="flex h-full min-h-0 flex-col bg-slate-950 text-slate-200" aria-label="Browser Preview">
      <form
        className="flex shrink-0 items-center gap-1.5 border-b border-slate-800 bg-slate-900/80 p-2"
        onSubmit={(event) => {
          event.preventDefault();
          void navigate();
        }}
      >
        <button type="button" onClick={handleBack} disabled={!activeUrl || (isElectron ? !canGoBack : historyIndex <= 0)} aria-label="Back" title="Back" className="rounded border border-slate-700 px-2 py-1 text-xs disabled:opacity-40">←</button>
        <button type="button" onClick={handleForward} disabled={!activeUrl || (isElectron ? !canGoForward : historyIndex >= history.length - 1)} aria-label="Forward" title="Forward" className="rounded border border-slate-700 px-2 py-1 text-xs disabled:opacity-40">→</button>
        <button type="button" onClick={() => isElectron ? webviewRef.current?.reload() : setReloadKey((key) => key + 1)} disabled={!activeUrl} aria-label="Reload" title="Reload" className="rounded border border-slate-700 px-2 py-1 text-xs disabled:opacity-40">↻</button>
        <input
          aria-label="Browser Preview address"
          value={address}
          onChange={(event) => setAddress(event.target.value)}
          placeholder="http://localhost:5000"
          className="min-w-0 flex-1 rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-xs outline-none focus:border-sky-500"
        />
        <button type="submit" disabled={loading || !projectRoot} className="rounded bg-sky-500 px-3 py-1.5 text-xs font-semibold text-slate-950 disabled:opacity-40">Go</button>
        <button type="button" onClick={() => void openExternal()} disabled={!activeUrl} className="rounded border border-slate-700 px-2.5 py-1.5 text-xs disabled:opacity-40">Open External</button>
      </form>

      {detectedUrl && detectedUrl !== activeUrl && (
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-emerald-900/60 bg-emerald-950/30 px-3 py-2 text-xs">
          <span className="min-w-0 truncate text-emerald-200">Verified local server ready: <code>{detectedUrl}</code></span>
          <button type="button" onClick={() => void navigate(detectedUrl)} disabled={!projectRoot || loading} className="shrink-0 rounded bg-emerald-500 px-3 py-1.5 font-semibold text-slate-950 disabled:opacity-40">Open Preview</button>
        </div>
      )}

      {(navigationError || inspectionError) && (
        <div role="alert" className="shrink-0 border-b border-rose-900/60 bg-rose-950/40 px-3 py-2 text-xs text-rose-200">
          {navigationError || inspectionError}
        </div>
      )}

      <div className="relative min-h-0 flex-1 overflow-hidden bg-white">
        {!activeUrl ? (
          <div className="flex h-full items-center justify-center bg-slate-950 p-6 text-center text-sm text-slate-400">
            {projectRoot ? 'Start a local project server to see its verified preview URL here.' : 'Attach a project to use Browser Preview.'}
          </div>
        ) : isElectron ? (
          <webview
            key={`${previewId}:${reloadKey}`}
            ref={webviewRef}
            src={activeUrl}
            partition={`coding-preview-${previewId}`}
            className="h-full w-full"
            aria-label="Local project preview"
          />
        ) : (
          <iframe
            key={`${activeUrl}:${reloadKey}`}
            title="Local project preview"
            src={activeUrl}
            sandbox="allow-scripts allow-same-origin allow-forms"
            className="h-full w-full border-0"
            onLoad={() => setLoading(false)}
          />
        )}
      </div>

      <footer className="flex shrink-0 items-center justify-between gap-3 border-t border-slate-800 bg-slate-900/80 px-3 py-2 text-[11px]">
        <div className="min-w-0 truncate">
          <span className={inspection.lastError ? 'text-rose-300' : 'text-slate-400'}>
            {loading ? 'Loading' : inspection.lastError ? inspection.lastError : inspection.title || (activeUrl ? 'Preview ready' : 'Idle')}
          </span>
          {inspection.httpStatus !== null && <span className="ml-2 text-slate-500">HTTP {inspection.httpStatus}{inspection.httpStatusText ? ` ${inspection.httpStatusText}` : ''}</span>}
        </div>
        <span className="shrink-0 text-slate-500">{isElectron ? `${logs.length} runtime messages` : 'Runtime inspection is limited by browser cross-origin rules'}</span>
      </footer>

      {isElectron && logs.length > 0 && (
        <details className="max-h-36 shrink-0 overflow-auto border-t border-slate-800 bg-slate-950">
          <summary className="cursor-pointer px-3 py-2 text-xs text-slate-300">Runtime console ({logs.length})</summary>
          <ul className="space-y-1 px-3 pb-2 font-mono text-[10px]">
            {logs.map((entry, index) => (
              <li key={`${entry.timestamp}-${index}`} className={entry.type === 'error' ? 'text-rose-300' : entry.type === 'warning' ? 'text-amber-300' : 'text-slate-400'}>
                {entry.type.toUpperCase()}{entry.line ? `:${entry.line}` : ''} {entry.message}
              </li>
            ))}
          </ul>
        </details>
      )}

      {!isElectron && activeUrl && (
        <p className="shrink-0 border-t border-slate-800 bg-slate-950 px-3 py-2 text-[11px] text-slate-500">
          If the preview is blank, the local server may block iframe embedding with X-Frame-Options or Content-Security-Policy. Use Open External to view it separately.
        </p>
      )}
    </section>
  );
}
