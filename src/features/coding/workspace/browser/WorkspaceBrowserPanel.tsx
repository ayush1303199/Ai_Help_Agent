import React, { useCallback, useEffect, useRef, useState } from 'react';
import { runtimeConfig } from '../../../../config/runtimeConfig.ts';
import { codingFetch } from '../../codingTransport.ts';

interface WorkspaceBrowserPanelProps {
  initialUrl?: string;
  onClose?: () => void;
  onUrlChange?: (url: string, title?: string) => void;
}

interface BrowserSearchResult {
  title: string;
  url: string;
  displayUrl: string;
  snippet: string;
}

interface BrowserSearchResponse {
  results: BrowserSearchResult[];
  totalResults: number;
  startIndex: number;
  nextStartIndex: number | null;
  previousStartIndex: number | null;
}

interface BrowserSearchError {
  code: string | null;
  message: string;
}

const GOOGLE_SEARCH_PAGE_SIZE = 10;
const GOOGLE_SEARCH_MAX_START_INDEX = 91;

const isRecord = (value: unknown): value is Record<string, unknown> => (
  typeof value === 'object' && value !== null && !Array.isArray(value)
);

const parseBrowserSearchResponse = (value: unknown): BrowserSearchResponse | null => {
  if (!isRecord(value) || !Array.isArray(value.results)) return null;

  const results: BrowserSearchResult[] = [];
  for (const result of value.results) {
    if (
      isRecord(result)
      && typeof result.title === 'string'
      && typeof result.url === 'string'
      && typeof result.snippet === 'string'
    ) {
      let resultUrl: URL;
      try {
        resultUrl = new URL(result.url);
      } catch {
        continue;
      }
      if (
        (resultUrl.protocol !== 'http:' && resultUrl.protocol !== 'https:')
        || !resultUrl.hostname
        || resultUrl.username
        || resultUrl.password
      ) {
        continue;
      }
      results.push({
        title: result.title,
        url: result.url,
        displayUrl: resultUrl.hostname,
        snippet: result.snippet,
      });
    }
  }

  const pageIndex = (index: unknown): number | null => (
    typeof index === 'number'
      && Number.isInteger(index)
      && index >= 1
      && index <= GOOGLE_SEARCH_MAX_START_INDEX
      ? index
      : null
  );
  const startIndex = pageIndex(value.startIndex);
  if (startIndex === null || typeof value.totalResults !== 'number') return null;

  return {
    results,
    totalResults: Number.isFinite(value.totalResults) ? Math.max(0, value.totalResults) : 0,
    startIndex,
    nextStartIndex: pageIndex(value.nextStartIndex),
    previousStartIndex: pageIndex(value.previousStartIndex),
  };
};

const parseBrowserSearchError = (value: unknown): BrowserSearchError | null => {
  if (!isRecord(value) || !isRecord(value.detail)) return null;
  return {
    code: typeof value.detail.code === 'string' ? value.detail.code : null,
    message: typeof value.detail.message === 'string' ? value.detail.message : '',
  };
};

const isGoogleDomain = (hostname: string): boolean => (
  /^(?:[a-z0-9-]+\.)*google\.(?:com|[a-z]{2}|(?:co|com)\.[a-z]{2})$/i.test(hostname)
);

const isGoogleUrl = (targetUrl: string): boolean => {
  try {
    const parsedUrl = new URL(targetUrl);
    return (parsedUrl.protocol === 'http:' || parsedUrl.protocol === 'https:')
      && isGoogleDomain(parsedUrl.hostname);
  } catch {
    return false;
  }
};

const isGoogleSearchUrl = (targetUrl: string): boolean => {
  try {
    const parsedUrl = new URL(targetUrl);
    return (parsedUrl.protocol === 'http:' || parsedUrl.protocol === 'https:')
      && isGoogleDomain(parsedUrl.hostname)
      && parsedUrl.pathname === '/search';
  } catch {
    return false;
  }
};

const isGoogleHomeUrl = (targetUrl: string): boolean => {
  try {
    const parsedUrl = new URL(targetUrl);
    return (parsedUrl.protocol === 'http:' || parsedUrl.protocol === 'https:')
      && isGoogleDomain(parsedUrl.hostname)
      && (parsedUrl.pathname === '/' || parsedUrl.pathname === '')
      && !parsedUrl.search;
  } catch {
    return false;
  }
};

const googlePageStartIndex = (targetUrl: string): number => {
  try {
    const parsedStart = Number(new URL(targetUrl).searchParams.get('start'));
    return Number.isInteger(parsedStart)
      && parsedStart >= 1
      && parsedStart <= GOOGLE_SEARCH_MAX_START_INDEX
      ? parsedStart
      : 1;
  } catch {
    return 1;
  }
};

const isLikelyUrl = (value: string): boolean => (
  /^https?:\/\//i.test(value)
  || /^(?:localhost|127\.0\.0\.1)(?::|\/|$)/i.test(value)
  || /^[\w-]+(?:\.[\w-]+)+(?:[:/]|$)/i.test(value)
);

export function WorkspaceBrowserPanel({
  initialUrl = 'https://www.google.com',
  onClose,
  onUrlChange,
}: WorkspaceBrowserPanelProps) {
  const [url, setUrl] = useState(initialUrl);
  const [inputUrl, setInputUrl] = useState(initialUrl);
  const [browserViewKey, setBrowserViewKey] = useState(0);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [canGoBack, setCanGoBack] = useState(false);
  const [canGoForward, setCanGoForward] = useState(false);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [googleSearchDraft, setGoogleSearchDraft] = useState(() => {
    try {
      return new URL(initialUrl).searchParams.get('q') || '';
    } catch {
      return '';
    }
  });
  const [googlePageStart, setGooglePageStart] = useState(() => googlePageStartIndex(initialUrl));
  const [googleSearchResults, setGoogleSearchResults] = useState<BrowserSearchResponse | null>(null);
  const [googleSearchError, setGoogleSearchError] = useState<BrowserSearchError | null>(null);
  const [isGoogleSearchLoading, setIsGoogleSearchLoading] = useState(false);
  const [googleSearchReloadKey, setGoogleSearchReloadKey] = useState(0);
  const isElectron = typeof window !== 'undefined' && Boolean(window.electronAPI);

  const addressContainerRef = useRef<HTMLDivElement>(null);
  const addressInputRef = useRef<HTMLInputElement>(null);
  const browserViewRef = useRef<ElectronBrowserViewElement | null>(null);
  const browserViewDomReadyRef = useRef(false);
  const currentUrlRef = useRef(url);
  const lastInitialUrlRef = useRef(initialUrl);
  const browserFrameSandbox = (() => {
    try {
      return new URL(url).origin === window.location.origin
        ? 'allow-scripts allow-forms allow-modals'
        : 'allow-scripts allow-same-origin allow-forms allow-modals';
    } catch {
      return 'allow-scripts allow-forms allow-modals';
    }
  })();

  useEffect(() => {
    currentUrlRef.current = url;
  }, [url]);

  const extractQueryFromUrl = useCallback((targetUrl: string): string | null => {
    try {
      const parsedUrl = new URL(targetUrl);
      if (isGoogleDomain(parsedUrl.hostname) && parsedUrl.pathname === '/search') {
        return parsedUrl.searchParams.get('q');
      }
    } catch {
      return null;
    }
    return null;
  }, []);
  const isWebGoogleSearch = !isElectron && isGoogleSearchUrl(url) && Boolean(extractQueryFromUrl(url));
  const isWebGoogleHome = !isElectron && isGoogleHomeUrl(url);
  const isWebGooglePage = isWebGoogleSearch || isWebGoogleHome;

  const navigateTo = useCallback((targetUrl: string, searchPhrase?: string) => {
    let clean = targetUrl.trim();
    if (!clean) return;

    setShowSuggestions(false);

    if (
      clean.toLowerCase() === 'localhost' ||
      clean.toLowerCase() === 'localhost:5174' ||
      clean.toLowerCase() === 'http://localhost:5174' ||
      clean.toLowerCase() === 'http://localhost:5174/' ||
      clean.toLowerCase() === 'ai help agent'
    ) {
      clean = 'http://localhost:5174/';
      setInputUrl(clean);
      setUrl(clean);
      setGoogleSearchDraft('');
      setGooglePageStart(1);
      setLoadError(null);
      setIsLoading(true);
      onUrlChange?.(clean, 'AI Help Agent');
      return;
    }

    if (
      clean.toLowerCase() === 'google' ||
      clean.toLowerCase() === 'google.com' ||
      clean.toLowerCase() === 'www.google.com'
    ) {
      clean = 'https://www.google.com';
      setInputUrl(clean);
      setUrl(clean);
      setGoogleSearchDraft('');
      setGooglePageStart(1);
      setLoadError(null);
      setIsLoading(isElectron);
      onUrlChange?.(clean, 'Google');
      return;
    }

    if (!/^https?:\/\//i.test(clean) && !clean.startsWith('localhost') && !clean.startsWith('127.0.0.1')) {
      if (clean.includes('.') && !clean.includes(' ')) {
        clean = `https://${clean}`;
      } else {
        const query = searchPhrase || clean;
        clean = `https://www.google.com/search?q=${encodeURIComponent(query)}`;
      }
    }

    if (clean.startsWith('localhost') || clean.startsWith('127.0.0.1')) {
      clean = `http://${clean}`;
    }

    setInputUrl(clean);
    setUrl(clean);
    setGoogleSearchDraft(extractQueryFromUrl(clean) || '');
    setGooglePageStart(googlePageStartIndex(clean));
    setLoadError(null);
    setIsLoading(isElectron || !isGoogleUrl(clean));

    let displayTitle = 'Browser';
    try {
      const parsedUrl = new URL(clean);
      displayTitle = extractQueryFromUrl(clean) || parsedUrl.hostname || displayTitle;
    } catch {
      displayTitle = clean;
    }
    onUrlChange?.(clean, displayTitle);
  }, [extractQueryFromUrl, isElectron, onUrlChange]);

  useEffect(() => {
    if (lastInitialUrlRef.current === initialUrl) return;
    lastInitialUrlRef.current = initialUrl;
    if (initialUrl && initialUrl !== currentUrlRef.current) navigateTo(initialUrl);
  }, [initialUrl, navigateTo]);

  useEffect(() => {
    const handleOutsideClick = (event: MouseEvent) => {
      if (
        addressContainerRef.current &&
        !addressContainerRef.current.contains(event.target as Node)
      ) {
        setShowSuggestions(false);
      }
    };

    window.addEventListener('mousedown', handleOutsideClick);
    return () => window.removeEventListener('mousedown', handleOutsideClick);
  }, []);

  useEffect(() => {
    if (!isElectron) return undefined;
    const subscribeToBrowserNavigation = window.electronAPI?.onBrowserNavigation;
    if (typeof subscribeToBrowserNavigation !== 'function') return undefined;
    return subscribeToBrowserNavigation((targetUrl) => navigateTo(targetUrl));
  }, [isElectron, navigateTo]);

  useEffect(() => {
    const browserView = browserViewRef.current;
    if (!isElectron || !browserView) return undefined;
    if (typeof browserView.isLoading !== 'function' || typeof browserView.getURL !== 'function') {
      setIsLoading(false);
      setLoadError('The embedded browser is unavailable. Restart the Electron app and try again.');
      return undefined;
    }

    const safeBrowserViewCall = <T,>(fn: () => T, fallback: T): T => {
      if (!browserViewDomReadyRef.current) return fallback;
      try {
        return fn();
      } catch {
        return fallback;
      }
    };

    const handleNavigation = (event: Event) => {
      const targetUrl = (event as Event & { url?: string }).url
        || safeBrowserViewCall(() => browserView.getURL(), '');
      if (!targetUrl) return;

      try {
        const parsedUrl = new URL(targetUrl);
        if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') return;
        setUrl(targetUrl);
        setInputUrl(targetUrl);
        setLoadError(null);
        onUrlChange?.(targetUrl, parsedUrl.hostname || 'Browser');
      } catch {
        return;
      }
    };
    const handleStartLoading = () => setIsLoading(true);
    const syncHistory = () => {
      setCanGoBack(
        Boolean(safeBrowserViewCall(() => typeof browserView.canGoBack === 'function' && browserView.canGoBack(), false)),
      );
      setCanGoForward(
        Boolean(safeBrowserViewCall(() => typeof browserView.canGoForward === 'function' && browserView.canGoForward(), false)),
      );
    };
    const handleStopLoading = () => {
      setIsLoading(false);
      syncHistory();
    };
    const handleDomReady = () => {
      browserViewDomReadyRef.current = true;
      handleStopLoading();
    };
    const handleLoadFailure = (event: Event) => {
      const failure = event as Event & {
        errorCode?: number;
        errorDescription?: string;
        isMainFrame?: boolean;
      };
      if (failure.isMainFrame === false || failure.errorCode === -3) return;
      setIsLoading(false);
      setLoadError(failure.errorDescription?.slice(0, 240) || 'This page could not be loaded.');
    };
    const handlePageTitle = (event: Event) => {
      const title = (event as Event & { title?: string }).title;
      const currentUrl = safeBrowserViewCall(() => browserView.getURL(), '');
      if (title && currentUrl) onUrlChange?.(currentUrl, title);
    };

    browserViewDomReadyRef.current = false;
    browserView.addEventListener('did-navigate', handleNavigation);
    browserView.addEventListener('did-navigate-in-page', handleNavigation);
    browserView.addEventListener('did-start-loading', handleStartLoading);
    browserView.addEventListener('did-stop-loading', handleStopLoading);
    browserView.addEventListener('dom-ready', handleDomReady);
    browserView.addEventListener('did-fail-load', handleLoadFailure);
    browserView.addEventListener('page-title-updated', handlePageTitle);
    try {
      const readyLoading = browserView.isLoading();
      browserViewDomReadyRef.current = true;
      if (!readyLoading) setIsLoading(false);
    } catch {
      // Wait for dom-ready before invoking imperative WebViewElement methods
    }

    return () => {
      browserViewDomReadyRef.current = false;
      browserView.removeEventListener('did-navigate', handleNavigation);
      browserView.removeEventListener('did-navigate-in-page', handleNavigation);
      browserView.removeEventListener('did-start-loading', handleStartLoading);
      browserView.removeEventListener('did-stop-loading', handleStopLoading);
      browserView.removeEventListener('dom-ready', handleDomReady);
      browserView.removeEventListener('did-fail-load', handleLoadFailure);
      browserView.removeEventListener('page-title-updated', handlePageTitle);
    };
  }, [isElectron, onUrlChange]);

  const handleAddressSubmit = (event?: React.FormEvent) => {
    event?.preventDefault();
    navigateTo(inputUrl);
  };

  const handleReload = () => {
    setLoadError(null);
    if (isWebGooglePage) {
      if (isWebGoogleSearch) {
        setGoogleSearchReloadKey((previousKey) => previousKey + 1);
      }
      return;
    }
    if (isElectron && browserViewRef.current && browserViewDomReadyRef.current) {
      try {
        browserViewRef.current.reload();
      } catch {
        setBrowserViewKey((previousKey) => previousKey + 1);
      }
    } else {
      setBrowserViewKey((previousKey) => previousKey + 1);
    }
    setIsLoading(true);
  };

  const handleBack = () => {
    const browserView = browserViewRef.current;
    if (!browserView || !browserViewDomReadyRef.current) return;
    try {
      if (
        typeof browserView.canGoBack === 'function' &&
        browserView.canGoBack() &&
        typeof browserView.goBack === 'function'
      ) {
        browserView.goBack();
      }
    } catch {
      // Ignore transient unready webview calls
    }
  };

  const handleForward = () => {
    const browserView = browserViewRef.current;
    if (!browserView || !browserViewDomReadyRef.current) return;
    try {
      if (
        typeof browserView.canGoForward === 'function' &&
        browserView.canGoForward() &&
        typeof browserView.goForward === 'function'
      ) {
        browserView.goForward();
      }
    } catch {
      // Ignore transient unready webview calls
    }
  };

  const searchQuery = extractQueryFromUrl(url);
  const submitGoogleSearch = (event: React.FormEvent) => {
    event.preventDefault();
    const query = googleSearchDraft.trim();
    if (query) navigateTo(`https://www.google.com/search?q=${encodeURIComponent(query)}`);
  };
  const shouldShowSearchSuggestion = showSuggestions
    && Boolean(inputUrl.trim())
    && !isLikelyUrl(inputUrl.trim());

  useEffect(() => {
    if (!isWebGoogleSearch || !searchQuery) {
      setGoogleSearchError(null);
      setGoogleSearchResults(null);
      setIsGoogleSearchLoading(false);
      return undefined;
    }

    const controller = new AbortController();
    const loadGoogleResults = async () => {
      setIsGoogleSearchLoading(true);
      setGoogleSearchError(null);
      try {
        const response = await codingFetch(`${runtimeConfig.httpUrl}/api/browser/search`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ query: searchQuery, start: googlePageStart }),
          signal: controller.signal,
        });
        let responseBody: unknown;
        try {
          responseBody = await response.json();
        } catch {
          throw new Error('The search service returned an unreadable response.');
        }

        if (!response.ok) {
          const apiError = parseBrowserSearchError(responseBody);
          if (apiError) {
            setGoogleSearchError(apiError);
            setGoogleSearchResults(null);
            return;
          }
          throw new Error(
            `Google Search request failed (HTTP ${response.status}).`,
          );
        }

        const parsedResults = parseBrowserSearchResponse(responseBody);
        if (!parsedResults) throw new Error('The search service returned invalid results.');
        setGoogleSearchResults(parsedResults);
      } catch (error) {
        if (controller.signal.aborted) return;
        setGoogleSearchResults(null);
        setGoogleSearchError({
          code: null,
          message: error instanceof Error ? error.message : 'Google Search could not be completed.',
        });
      } finally {
        if (!controller.signal.aborted) setIsGoogleSearchLoading(false);
      }
    };

    void loadGoogleResults();
    return () => controller.abort();
  }, [googlePageStart, googleSearchReloadKey, isWebGoogleSearch, searchQuery]);

  return (
    <div className="relative flex h-full w-full flex-1 min-h-0 min-w-0 flex-col overflow-hidden bg-[#0c0e14] font-sans text-slate-200">
      <div className="relative z-30 flex shrink-0 items-center gap-1.5 border-b border-slate-800 bg-[#12151d] px-3 py-2">
        <button
          type="button"
          onClick={handleBack}
          disabled={!isElectron || !canGoBack}
          title="Back"
          aria-label="Back"
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded text-xs text-slate-400 transition-colors hover:bg-slate-800 hover:text-slate-200 disabled:opacity-30 disabled:hover:bg-transparent"
        >
          ←
        </button>
        <button
          type="button"
          onClick={handleForward}
          disabled={!isElectron || !canGoForward}
          title="Forward"
          aria-label="Forward"
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded text-xs text-slate-400 transition-colors hover:bg-slate-800 hover:text-slate-200 disabled:opacity-30 disabled:hover:bg-transparent"
        >
          →
        </button>
        <button
          type="button"
          onClick={handleReload}
          title="Reload"
          aria-label="Reload"
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded text-xs text-slate-400 transition-colors hover:bg-slate-800 hover:text-slate-200"
        >
          ↻
        </button>

        <div ref={addressContainerRef} className="relative min-w-0 flex-1">
          <form onSubmit={handleAddressSubmit} className="flex w-full items-center">
            <div className="flex min-w-0 flex-1 items-center gap-1.5 rounded-lg border border-slate-800 bg-[#1a1e27] px-2.5 py-1 text-xs transition-colors focus-within:border-sky-500/60 focus-within:bg-[#1e2330]">
              <span className="select-none text-[11px] text-emerald-400" aria-hidden="true">🔒</span>
              <input
                ref={addressInputRef}
                type="text"
                value={inputUrl}
                onFocus={() => setShowSuggestions(true)}
                onChange={(event) => {
                  setInputUrl(event.target.value);
                  setShowSuggestions(true);
                }}
                placeholder="Search or enter a URL"
                aria-label="Search or enter a URL"
                className="min-w-0 flex-1 border-none bg-transparent font-mono text-[11px] text-slate-100 outline-none placeholder:text-slate-500"
              />
            </div>
          </form>

          {shouldShowSearchSuggestion && (
            <button
              type="button"
              onClick={() => navigateTo(inputUrl.trim(), inputUrl.trim())}
              className="absolute left-0 right-0 top-full z-50 mt-1.5 flex items-center gap-2.5 rounded-xl border border-slate-700/80 bg-[#1a1e28] px-3 py-2 text-left text-xs shadow-2xl transition-colors hover:bg-[#252b38]"
            >
              <span className="text-slate-400" aria-hidden="true">🔍</span>
              <span className="min-w-0 flex-1 truncate font-medium text-slate-100">
                Search Google for “{inputUrl.trim()}”
              </span>
              <span className="shrink-0 font-mono text-[11px] text-slate-400">Enter ↵</span>
            </button>
          )}
        </div>

        {onClose && (
          <button
            type="button"
            onClick={onClose}
            title="Close browser view"
            aria-label="Close browser view"
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded text-xs text-slate-400 transition-colors hover:bg-rose-950/60 hover:text-rose-300"
          >
            ✕
          </button>
        )}
      </div>

      {isWebGooglePage ? (
        isWebGoogleHome ? (
          <main className="flex min-h-0 min-w-0 flex-1 items-center justify-center overflow-y-auto bg-white px-5 py-10 text-slate-800">
            <section className="w-full max-w-xl text-center">
              <h1 className="mb-8 text-6xl font-medium tracking-tight text-[#4285f4]">Google</h1>
              <form onSubmit={submitGoogleSearch} className="flex w-full items-center gap-2 rounded-full border border-slate-200 px-5 py-3 shadow-sm transition-shadow focus-within:shadow-md hover:shadow-md">
                <span aria-hidden="true" className="text-slate-400">⌕</span>
                <input
                  type="search"
                  value={googleSearchDraft}
                  onChange={(event) => setGoogleSearchDraft(event.target.value)}
                  aria-label="Search Google"
                  placeholder="Search Google"
                  className="min-w-0 flex-1 border-0 bg-transparent text-sm outline-none"
                />
                <button
                  type="submit"
                  disabled={!googleSearchDraft.trim()}
                  className="rounded-full bg-slate-100 px-4 py-2 text-sm text-slate-700 transition-colors hover:bg-slate-200 disabled:opacity-50"
                >
                  Search
                </button>
              </form>
              <p className="mt-5 text-xs text-slate-500">
                Web search uses Google&apos;s official Programmable Search API.
              </p>
            </section>
          </main>
        ) : (
          <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-white text-slate-800">
            <header className="shrink-0 border-b border-slate-200 px-5 py-4 sm:px-8">
              <form onSubmit={submitGoogleSearch} className="flex w-full max-w-3xl items-center gap-3">
                <button
                  type="button"
                  onClick={() => navigateTo('https://www.google.com')}
                  aria-label="Google home"
                  className="shrink-0 text-2xl font-medium text-[#4285f4]"
                >
                  Google
                </button>
                <div className="flex min-w-0 flex-1 items-center gap-2 rounded-full border border-slate-200 px-4 py-2 shadow-sm focus-within:shadow-md">
                  <input
                    type="search"
                    value={googleSearchDraft}
                    onChange={(event) => setGoogleSearchDraft(event.target.value)}
                    aria-label="Search Google"
                    className="min-w-0 flex-1 border-0 bg-transparent text-sm outline-none"
                  />
                  <button
                    type="submit"
                    disabled={!googleSearchDraft.trim()}
                    aria-label="Search"
                    className="rounded-full px-2 text-sky-700 disabled:opacity-40"
                  >
                    ⌕
                  </button>
                </div>
              </form>
              <div className="ml-0 mt-4 flex max-w-3xl items-center gap-2 text-xs text-slate-500 sm:ml-24">
                <span className="border-b-2 border-blue-600 px-2 pb-2 text-blue-700">All</span>
                {googleSearchResults && (
                  <span>{googleSearchResults.totalResults.toLocaleString()} results</span>
                )}
              </div>
            </header>

            <main aria-live="polite" className="min-h-0 flex-1 overflow-y-auto px-5 py-5 sm:px-8">
              <div className="ml-0 max-w-3xl sm:ml-24">
                {isGoogleSearchLoading && (
                  <div role="status" className="flex items-center gap-3 py-6 text-sm text-slate-600">
                    <span className="h-4 w-4 animate-spin rounded-full border-2 border-slate-300 border-t-blue-600" />
                    Searching Google…
                  </div>
                )}

                {!isGoogleSearchLoading && googleSearchError && (
                  <section className="rounded-xl border border-amber-200 bg-amber-50 p-5">
                    <h2 className="font-medium text-slate-900">
                      {googleSearchError.code === 'GOOGLE_SEARCH_NOT_CONFIGURED'
                        ? 'Google Search setup required'
                        : 'Google Search is temporarily unavailable'}
                    </h2>
                    <p className="mt-2 break-words text-sm leading-6 text-slate-700">
                      {googleSearchError.message || 'Check the server configuration and try again.'}
                    </p>
                    <button
                      type="button"
                      onClick={handleReload}
                      className="mt-4 rounded-lg border border-amber-300 px-3 py-1.5 text-sm text-slate-800 hover:bg-amber-100"
                    >
                      Try again
                    </button>
                  </section>
                )}

                {!isGoogleSearchLoading && !googleSearchError && googleSearchResults && (
                  <>
                    {googleSearchResults.results.length > 0 ? (
                      <div className="space-y-7">
                        {googleSearchResults.results.map((result) => (
                          <article key={result.url} className="max-w-2xl">
                            <p className="truncate text-xs text-slate-600">{result.displayUrl}</p>
                            <a
                              href={result.url}
                              onClick={(event) => {
                                event.preventDefault();
                                navigateTo(result.url);
                              }}
                              className="mt-1 inline-block text-xl leading-7 text-[#1a0dab] hover:underline"
                            >
                              {result.title}
                            </a>
                            <p className="mt-1 text-sm leading-6 text-slate-700">{result.snippet}</p>
                          </article>
                        ))}
                      </div>
                    ) : (
                      <p className="py-6 text-sm text-slate-600">
                        No results found for <span className="font-medium">{searchQuery}</span>.
                      </p>
                    )}

                    {(googleSearchResults.previousStartIndex || googleSearchResults.nextStartIndex) && (
                      <nav aria-label="Search result pages" className="mt-10 flex items-center gap-3">
                        <button
                          type="button"
                          disabled={!googleSearchResults.previousStartIndex}
                          onClick={() => {
                            const previousStart = googleSearchResults.previousStartIndex;
                            if (previousStart) navigateTo(`https://www.google.com/search?q=${encodeURIComponent(searchQuery || '')}&start=${previousStart}`);
                          }}
                          className="rounded-lg border border-slate-300 px-4 py-2 text-sm text-slate-700 hover:bg-slate-50 disabled:opacity-40"
                        >
                          Previous
                        </button>
                        <span className="text-xs text-slate-500">
                          Page {Math.floor((googleSearchResults.startIndex - 1) / GOOGLE_SEARCH_PAGE_SIZE) + 1}
                        </span>
                        <button
                          type="button"
                          disabled={!googleSearchResults.nextStartIndex}
                          onClick={() => {
                            const nextStart = googleSearchResults.nextStartIndex;
                            if (nextStart) navigateTo(`https://www.google.com/search?q=${encodeURIComponent(searchQuery || '')}&start=${nextStart}`);
                          }}
                          className="rounded-lg border border-slate-300 px-4 py-2 text-sm text-slate-700 hover:bg-slate-50 disabled:opacity-40"
                        >
                          Next
                        </button>
                      </nav>
                    )}
                  </>
                )}
              </div>
            </main>
          </div>
        )
      ) : (
        <div className="relative min-h-0 min-w-0 flex-1 overflow-hidden bg-white">
          {isLoading && (
            <div role="status" aria-label="Loading page" className="absolute left-0 right-0 top-0 z-10 h-1 bg-sky-950/20">
              <div className="h-full w-1/3 animate-pulse bg-sky-400" />
            </div>
          )}
          {loadError && (
            <div className="absolute inset-0 z-20 flex items-center justify-center bg-[#0c0e14] p-6 text-center">
              <div className="max-w-md">
                <h3 className="text-sm font-semibold text-slate-100">Page couldn&apos;t be loaded</h3>
                <p className="mt-2 break-words text-xs text-slate-400">{loadError}</p>
                <button
                  type="button"
                  onClick={handleReload}
                  className="mt-4 rounded-md border border-slate-700 px-3 py-1.5 text-xs text-slate-200 hover:bg-slate-800"
                >
                  Retry
                </button>
              </div>
            </div>
          )}
          {isElectron ? (
            <webview
              key={browserViewKey}
              ref={browserViewRef}
              src={url}
              title="In-App Workspace Browser"
              allowpopups=""
              className="block h-full w-full border-none bg-white outline-none"
            />
          ) : (
            <iframe
              key={browserViewKey}
              src={url}
              title="In-App Workspace Browser"
              sandbox={browserFrameSandbox}
              onLoad={() => setIsLoading(false)}
              onError={() => setIsLoading(false)}
              className="h-full w-full border-none bg-white outline-none"
            />
          )}
        </div>
      )}
    </div>
  );
}
