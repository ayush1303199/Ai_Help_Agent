import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Globe, Plus, RotateCw, Square, Terminal, X } from 'lucide-react';
import { runtimeConfig } from '../../../../config/runtimeConfig';
import type {
  BrowserSubagentFrameEvent,
  BrowserSubagentStatusEvent,
} from '../../codingTransport';

export interface EmbeddedBrowserConsoleEntry {
  level: string;
  text: string;
  ts: number;
}

export interface EmbeddedBrowserNetworkEntry {
  url: string;
  method: string;
  status: number;
  statusText: string;
  ts: number;
}

export interface EmbeddedBrowserTabInfo {
  tabId: string;
  url: string;
  title: string;
  isLoading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  active: boolean;
  loadError?: string | null;
  controlledByAgent?: boolean;
  consoleEntries?: EmbeddedBrowserConsoleEntry[];
  networkEntries?: EmbeddedBrowserNetworkEntry[];
}

interface EmbeddedFramePayload {
  tabId: string;
  url: string;
  title: string;
  imageBase64: string;
  viewport: { width: number; height: number };
  loadError?: string | null;
  controlledByAgent?: boolean;
}

interface AgentOverlayPayload {
  active: boolean;
  phase?: 'thinking' | 'moving' | 'clicking' | 'typing' | 'scrolling' | 'inspecting' | 'waiting_approval' | 'passed' | 'failed';
  label?: string;
  targetBox?: { x: number; y: number; width: number; height: number };
  clickPoint?: { x: number; y: number };
  viewportW?: number;
  viewportH?: number;
  elapsedSec?: number;
  pendingUrl?: string;
  seq?: number;
}

interface WorkspaceLiveBrowserViewportProps {
  projectRoot?: string | null;
  status: BrowserSubagentStatusEvent | null;
  frame: BrowserSubagentFrameEvent | null;
  fallbackUrl: string;
  pendingNavigateUrl?: string | null;
  onPendingNavigateHandled?: () => void;
  onClose: () => void;
  onUrlChange: (url: string, title?: string) => void;
  onStopSubagent?: (runId?: string) => void | Promise<void>;
  onReloadRequest?: () => void;
}

function normalizeOmniboxUrl(rawInput: string): string {
  const raw = rawInput.trim();
  if (!raw) return 'about:blank';
  if (/^(https?|about|data):/i.test(raw)) return raw;
  if (/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/.*)?$/i.test(raw)) {
    return `http://${raw}`;
  }
  if (/^[^\s]+\.[^\s]+/.test(raw)) {
    return `https://${raw}`;
  }
  return `https://www.google.com/search?q=${encodeURIComponent(raw)}`;
}

function mapDomKeyToPlaywright(key: string): string {
  if (key === ' ') return 'Space';
  return key;
}

export function WorkspaceLiveBrowserViewport({
  projectRoot,
  status,
  frame,
  fallbackUrl,
  pendingNavigateUrl,
  onPendingNavigateHandled,
  onUrlChange,
  onStopSubagent,
  onReloadRequest,
}: WorkspaceLiveBrowserViewportProps) {
  const [tabs, setTabs] = useState<EmbeddedBrowserTabInfo[]>([]);
  const [activeTabId, setActiveTabId] = useState<string | null>(null);
  const [liveFrame, setLiveFrame] = useState<EmbeddedFramePayload | null>(null);
  const [agentOverlay, setAgentOverlay] = useState<AgentOverlayPayload | null>(null);
  const [stageSize, setStageSize] = useState<{ width: number; height: number }>({ width: 0, height: 0 });
  const [wsConnected, setWsConnected] = useState(false);
  const [urlInput, setUrlInput] = useState(fallbackUrl || '');
  const [isEditingUrl, setIsEditingUrl] = useState(false);
  const [showDiagnostics, setShowDiagnostics] = useState(false);
  const [diagTab, setDiagTab] = useState<'console' | 'network'>('console');
  const [hoverCursor, setHoverCursor] = useState<string>('default');
  const [clickRipples, setClickRipples] = useState<Array<{ id: number; x: number; y: number }>>([]);
  const rippleSeqRef = useRef(0);

  const wsRef = useRef<WebSocket | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const lastMoveSentRef = useRef(0);

  const sendWs = useCallback((payload: Record<string, unknown>) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
    }
  }, []);

  useEffect(() => {
    let disposed = false;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    const wsBaseUrl = runtimeConfig.services.http.baseUrl.replace(/^http/i, 'ws');
    const rootParam = encodeURIComponent((projectRoot || '').trim() || '__default__');
    const wsUrl = `${wsBaseUrl}/ws/coding/browser?projectRoot=${rootParam}`;

    const connect = () => {
      if (disposed) return;
      const ws = new WebSocket(wsUrl);
      wsRef.current = ws;

      ws.onopen = () => {
        if (disposed) {
          ws.close();
          return;
        }
        setWsConnected(true);
      };

      ws.onmessage = (evt) => {
        if (disposed) return;
        try {
          const msg = JSON.parse(String(evt.data || '{}')) as Record<string, unknown>;
          if (msg.type === 'tabs_state' && Array.isArray(msg.tabs)) {
            const nextTabs = msg.tabs as EmbeddedBrowserTabInfo[];
            const nextActiveId = typeof msg.activeTabId === 'string' ? msg.activeTabId : null;
            setTabs(nextTabs);
            setActiveTabId(nextActiveId);
            const activeTab = nextTabs.find((t) => (nextActiveId ? t.tabId === nextActiveId : t.active)) || nextTabs[0];
            if (activeTab) {
              onUrlChange(activeTab.url || 'about:blank', activeTab.title || 'New Tab');
            }
          } else if (msg.type === 'frame') {
            const nextFrame: EmbeddedFramePayload = {
              tabId: String(msg.tabId || ''),
              url: String(msg.url || ''),
              title: String(msg.title || ''),
              imageBase64: String(msg.imageBase64 || ''),
              viewport: (msg.viewport as { width: number; height: number }) || { width: 1280, height: 800 },
              loadError: typeof msg.loadError === 'string' ? msg.loadError : null,
              controlledByAgent: Boolean(msg.controlledByAgent),
            };
            setLiveFrame(nextFrame);
            onUrlChange(nextFrame.url || 'about:blank', nextFrame.title || (nextFrame.url && nextFrame.url !== 'about:blank' ? undefined : 'New Tab'));
          } else if (msg.type === 'cursor_style' && typeof msg.cursor === 'string') {
            const allowed = new Set([
              'default', 'pointer', 'text', 'not-allowed', 'wait', 'progress',
              'grab', 'grabbing', 'move', 'crosshair', 'help', 'zoom-in', 'zoom-out',
              'col-resize', 'row-resize', 'ew-resize', 'ns-resize', 'nesw-resize', 'nwse-resize',
            ]);
            const nextCursor = msg.cursor.trim().toLowerCase();
            if (allowed.has(nextCursor)) {
              setHoverCursor(nextCursor);
            }
          } else if (msg.type === 'agent_overlay') {
            if (msg.active === false) {
              setAgentOverlay(null);
            } else {
              setAgentOverlay({
                active: true,
                phase: (typeof msg.phase === 'string' ? msg.phase : 'thinking') as AgentOverlayPayload['phase'],
                label: typeof msg.label === 'string' ? msg.label : '',
                targetBox: (msg.targetBox && typeof msg.targetBox === 'object') ? msg.targetBox as AgentOverlayPayload['targetBox'] : undefined,
                clickPoint: (msg.clickPoint && typeof msg.clickPoint === 'object') ? msg.clickPoint as AgentOverlayPayload['clickPoint'] : undefined,
                viewportW: typeof msg.viewportW === 'number' ? msg.viewportW : undefined,
                viewportH: typeof msg.viewportH === 'number' ? msg.viewportH : undefined,
                elapsedSec: typeof msg.elapsedSec === 'number' ? msg.elapsedSec : undefined,
                pendingUrl: typeof msg.pendingUrl === 'string' ? msg.pendingUrl : undefined,
                seq: typeof msg.seq === 'number' ? msg.seq : undefined,
              });
            }
          }
        } catch {
          // Ignore malformed frame JSON
        }
      };

      ws.onclose = () => {
        if (wsRef.current === ws) {
          wsRef.current = null;
        }
        setWsConnected(false);
        if (!disposed) {
          reconnectTimer = setTimeout(connect, 1200);
        }
      };
    };

    connect();
    return () => {
      disposed = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
    };
  }, [projectRoot, onUrlChange]);

  const activeTab = useMemo(
    () => tabs.find((t) => t.tabId === activeTabId) || tabs.find((t) => t.active) || null,
    [tabs, activeTabId],
  );

  useEffect(() => {
    if (!pendingNavigateUrl || !wsConnected) return;
    const normalized = normalizeOmniboxUrl(pendingNavigateUrl);
    sendWs({ type: 'navigate', tabId: activeTab?.tabId, url: normalized });
    onPendingNavigateHandled?.();
  }, [pendingNavigateUrl, wsConnected, activeTab?.tabId, sendWs, onPendingNavigateHandled]);

  const lastSentViewportRef = useRef<{ width: number; height: number }>({ width: 0, height: 0 });
  useEffect(() => {
    const el = viewportRef.current;
    if (!el || !wsConnected || typeof ResizeObserver === 'undefined') return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const emitResize = () => {
      const rect = el.getBoundingClientRect();
      const w = Math.max(320, Math.min(1920, Math.round(rect.width)));
      const h = Math.max(260, Math.min(1400, Math.round(rect.height)));
      if (rect.width > 0 && rect.height > 0) {
        setStageSize({ width: rect.width, height: rect.height });
      }
      if (
        Math.abs(w - lastSentViewportRef.current.width) >= 4
        || Math.abs(h - lastSentViewportRef.current.height) >= 4
      ) {
        lastSentViewportRef.current = { width: w, height: h };
        sendWs({ type: 'resize_viewport', width: w, height: h });
      }
    };
    emitResize();
    const ro = new ResizeObserver(() => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(emitResize, 150);
    });
    ro.observe(el);
    return () => {
      if (timer) clearTimeout(timer);
      ro.disconnect();
    };
  }, [wsConnected, sendWs]);

  const isAgentActive = Boolean(
    status
      ? ['started', 'blocked', 'using_browser', 'thinking'].includes(status.phase)
      : (activeTab?.controlledByAgent || liveFrame?.controlledByAgent),
  );

  useEffect(() => {
    if (status && ['completed', 'stopped', 'error'].includes(status.phase)) {
      setAgentOverlay(null);
    }
  }, [status]);

  const effectiveImageBase64 = (isAgentActive && frame?.imageBase64) ? frame.imageBase64 : (liveFrame?.imageBase64 || frame?.imageBase64 || '');
  const displayUrl = (isAgentActive && frame?.url)
    ? frame.url
    : (activeTab?.url || liveFrame?.url || frame?.url || status?.url || fallbackUrl || '');
  const displayTitle = (isAgentActive && frame?.title)
    ? frame.title
    : (activeTab?.title || liveFrame?.title || frame?.title || status?.origin || 'Embedded Browser');
  const activeLoadError = (isAgentActive && frame?.loadError)
    ? frame.loadError
    : (liveFrame?.loadError ?? activeTab?.loadError ?? null);
  const cursor = isAgentActive ? frame?.cursor : undefined;
  const vpWidth = agentOverlay?.viewportW || liveFrame?.viewport?.width || frame?.viewport?.width || 1280;
  const vpHeight = agentOverlay?.viewportH || liveFrame?.viewport?.height || frame?.viewport?.height || 800;
  const effectiveStageW = stageSize.width > 0 ? stageSize.width : vpWidth;
  const effectiveStageH = stageSize.height > 0 ? stageSize.height : vpHeight;
  const scaleX = effectiveStageW / vpWidth;
  const scaleY = effectiveStageH / vpHeight;
  const showOverlay = Boolean(agentOverlay?.active || isAgentActive);
  const overlayPhase = agentOverlay?.phase || (status?.phase === 'blocked' ? 'waiting_approval' : 'thinking');
  const overlayLabel = agentOverlay?.label
    || (overlayPhase === 'waiting_approval' ? `Waiting for approval${status?.origin ? ` (${status.origin})` : '...'}` : status?.label)
    || 'Thinking...';
  const overlayPoint = agentOverlay?.clickPoint
    ? { x: agentOverlay.clickPoint.x * scaleX, y: agentOverlay.clickPoint.y * scaleY }
    : cursor
      ? { x: cursor.x * scaleX, y: cursor.y * scaleY }
      : { x: effectiveStageW * 0.5, y: effectiveStageH * 0.35 };
  const overlayBox = agentOverlay?.targetBox
    ? {
        x: agentOverlay.targetBox.x * scaleX,
        y: agentOverlay.targetBox.y * scaleY,
        width: Math.max(16, agentOverlay.targetBox.width * scaleX),
        height: Math.max(16, agentOverlay.targetBox.height * scaleY),
      }
    : null;
  const pillLeft = Math.max(12, Math.min(Math.max(12, effectiveStageW - 220), overlayPoint.x + 14));
  const pillTop = Math.max(12, Math.min(Math.max(12, effectiveStageH - 44), overlayPoint.y + 14));

  useEffect(() => {
    if (!isEditingUrl) {
      setUrlInput(displayUrl === 'about:blank' ? '' : displayUrl);
    }
  }, [displayUrl, isEditingUrl]);

  const scaleEventCoords = useCallback((clientX: number, clientY: number) => {
    const imgEl = imgRef.current;
    if (!imgEl) return { x: 0, y: 0 };
    const rect = imgEl.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return { x: 0, y: 0 };
    const x = Math.max(0, Math.min(vpWidth, ((clientX - rect.left) / rect.width) * vpWidth));
    const y = Math.max(0, Math.min(vpHeight, ((clientY - rect.top) / rect.height) * vpHeight));
    return { x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10 };
  }, [vpWidth, vpHeight]);

  const handleNavigateSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const normalized = normalizeOmniboxUrl(urlInput);
    setUrlInput(normalized);
    setIsEditingUrl(false);
    sendWs({ type: 'navigate', tabId: activeTab?.tabId, url: normalized });
    viewportRef.current?.focus();
  };

  const spawnClickRipple = useCallback((clientX: number, clientY: number) => {
    const vpEl = viewportRef.current;
    if (!vpEl) return;
    const rect = vpEl.getBoundingClientRect();
    const rx = clientX - rect.left;
    const ry = clientY - rect.top;
    const id = ++rippleSeqRef.current;
    setClickRipples((prev) => [...prev.slice(-3), { id, x: rx, y: ry }]);
    window.setTimeout(() => {
      setClickRipples((prev) => prev.filter((r) => r.id !== id));
    }, 360);
  }, []);

  const handleViewportMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (isAgentActive || !imgRef.current) return;
    const now = performance.now();
    if (now - lastMoveSentRef.current < 30) return;
    lastMoveSentRef.current = now;
    const { x, y } = scaleEventCoords(e.clientX, e.clientY);
    sendWs({ type: 'input', kind: 'mouse_move', tabId: activeTab?.tabId, x, y });
  };

  const handleViewportClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (isAgentActive || !imgRef.current) return;
    viewportRef.current?.focus();
    spawnClickRipple(e.clientX, e.clientY);
    const { x, y } = scaleEventCoords(e.clientX, e.clientY);
    sendWs({ type: 'input', kind: 'click', tabId: activeTab?.tabId, x, y, button: 'left', clickCount: 1 });
  };

  const handleViewportDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (isAgentActive || !imgRef.current) return;
    const { x, y } = scaleEventCoords(e.clientX, e.clientY);
    sendWs({ type: 'input', kind: 'dblclick', tabId: activeTab?.tabId, x, y });
  };

  const handleViewportWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (isAgentActive || !imgRef.current) return;
    const { x, y } = scaleEventCoords(e.clientX, e.clientY);
    sendWs({
      type: 'input',
      kind: 'wheel',
      tabId: activeTab?.tabId,
      x,
      y,
      deltaX: e.deltaX,
      deltaY: e.deltaY,
    });
  };

  const handleViewportKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (isAgentActive) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'v') {
      return; // handled by onPaste
    }
    e.preventDefault();
    if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      sendWs({ type: 'input', kind: 'type_text', tabId: activeTab?.tabId, text: e.key });
      return;
    }
    sendWs({
      type: 'input',
      kind: 'keydown',
      tabId: activeTab?.tabId,
      key: mapDomKeyToPlaywright(e.key),
    });
  };

  const handleViewportKeyUp = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (isAgentActive) return;
    if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) return;
    sendWs({
      type: 'input',
      kind: 'keyup',
      tabId: activeTab?.tabId,
      key: mapDomKeyToPlaywright(e.key),
    });
  };

  const handleViewportPaste = (e: React.ClipboardEvent<HTMLDivElement>) => {
    if (isAgentActive) return;
    const text = e.clipboardData?.getData('text');
    if (text) {
      e.preventDefault();
      sendWs({ type: 'input', kind: 'paste', tabId: activeTab?.tabId, text });
    }
  };

  return (
    <section
      data-testid="browser-live-viewport"
      aria-label="Embedded Browser"
      className="relative flex h-full min-h-0 flex-col bg-[#08080a] text-slate-200"
    >
      {/* Antigravity Chrome Header: Tab Strip + Omnibox */}
      <div data-testid="embedded-chrome-bar" className="flex shrink-0 flex-col border-b border-slate-800/80 bg-[#101012]">
        {/* Multi-Tab Strip */}
        <div
          data-testid="browser-tab-strip"
          className="flex items-center gap-1 border-b border-slate-800/60 px-2 pt-1.5 pb-1"
        >
          <div
            className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto [&::-webkit-scrollbar]:hidden"
            style={{ scrollbarWidth: 'none' }}
          >
          {tabs.map((tab) => {
            const isTabActive = tab.tabId === activeTab?.tabId;
            return (
              <div
                key={tab.tabId}
                data-testid="browser-tab-item"
                data-active={isTabActive ? 'true' : 'false'}
                className={`group flex max-w-[170px] shrink-0 items-center gap-1.5 rounded-t-md border px-2 py-1 text-[11px] transition-colors ${
                  isTabActive
                    ? 'border-slate-700/90 border-b-transparent bg-[#08080a] text-slate-100 font-medium'
                    : 'border-transparent bg-transparent text-slate-400 hover:bg-slate-800/50 hover:text-slate-200'
                }`}
              >
                <button
                  type="button"
                  onClick={() => sendWs({ type: 'switch_tab', tabId: tab.tabId })}
                  className="flex min-w-0 flex-1 items-center gap-1.5 text-left cursor-pointer"
                  title={tab.url}
                >
                  {tab.isLoading ? (
                    <span className="h-2.5 w-2.5 shrink-0 animate-spin rounded-full border border-sky-400 border-t-transparent" />
                  ) : (
                    <Globe className={`h-3 w-3 shrink-0 ${tab.controlledByAgent ? 'text-sky-400' : 'text-slate-400'}`} />
                  )}
                  <span className="truncate">{tab.title || 'New Tab'}</span>
                </button>
                <button
                  type="button"
                  aria-label={`Close ${tab.title || 'tab'}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    sendWs({ type: 'close_tab', tabId: tab.tabId });
                  }}
                  className="rounded p-0.5 text-slate-500 opacity-70 hover:bg-slate-700/70 hover:text-rose-300 group-hover:opacity-100 cursor-pointer"
                >
                  <X className="h-2.5 w-2.5" />
                </button>
              </div>
            );
          })}
          </div>
          <button
            type="button"
            data-testid="browser-new-tab-btn"
            onClick={() => sendWs({ type: 'new_tab' })}
            title="New Tab"
            aria-label="New Tab"
            className="shrink-0 rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100 cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5" />
          </button>
        </div>

        {/* Navigation Omnibox */}
        <div className="flex items-center gap-1.5 px-2.5 py-1.5">
          <div className="flex items-center gap-0.5">
            <button
              type="button"
              disabled={!activeTab?.canGoBack}
              onClick={() => sendWs({ type: 'go_back', tabId: activeTab?.tabId })}
              aria-label="Back"
              title="Back"
              className="rounded p-1 text-slate-300 hover:bg-slate-800 disabled:text-slate-600 disabled:hover:bg-transparent disabled:opacity-50 cursor-pointer disabled:cursor-default"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              disabled={!activeTab?.canGoForward}
              onClick={() => sendWs({ type: 'go_forward', tabId: activeTab?.tabId })}
              aria-label="Forward"
              title="Forward"
              className="rounded p-1 text-slate-300 hover:bg-slate-800 disabled:text-slate-600 disabled:hover:bg-transparent disabled:opacity-50 cursor-pointer disabled:cursor-default"
            >
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => {
                sendWs({ type: 'reload', tabId: activeTab?.tabId });
                onReloadRequest?.();
              }}
              aria-label="Reload"
              title="Reload"
              className="rounded p-1 text-slate-300 hover:bg-slate-800 hover:text-white cursor-pointer"
            >
              <RotateCw className={`h-3.5 w-3.5 ${activeTab?.isLoading ? 'animate-spin text-sky-400' : ''}`} />
            </button>
          </div>

          <form onSubmit={handleNavigateSubmit} className="flex min-w-0 flex-1 items-center gap-1.5 rounded-md border border-slate-800 bg-slate-950/90 px-2.5 py-1 text-[11px] focus-within:border-sky-500/70">
            <Globe className="h-3 w-3 shrink-0 text-sky-400" aria-hidden="true" />
            <input
              type="text"
              data-testid="browser-url-input"
              value={urlInput}
              onFocus={() => setIsEditingUrl(true)}
              onBlur={() => setIsEditingUrl(false)}
              onChange={(e) => setUrlInput(e.target.value)}
              placeholder="Enter URL (e.g. http://127.0.0.1:5000)"
              className="min-w-0 flex-1 bg-transparent font-mono text-[11px] text-slate-200 placeholder:text-slate-500 outline-none"
            />
          </form>

          <span
            className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium ${
              isAgentActive
                ? 'border-sky-500/40 bg-sky-500/15 text-sky-300'
                : status?.phase === 'error'
                  ? 'border-rose-500/40 bg-rose-500/15 text-rose-300'
                  : 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
            }`}
          >
            {isAgentActive && <span className="h-1.5 w-1.5 rounded-full bg-sky-400 animate-pulse" />}
            <span>{isAgentActive ? '▶ Agent' : (wsConnected ? 'Browser' : 'Connecting')}</span>
          </span>
        </div>
      </div>

      {/* Interactive Live CDP Viewport */}
      <div
        ref={viewportRef}
        tabIndex={0}
        onMouseMove={handleViewportMouseMove}
        onMouseLeave={() => setHoverCursor('default')}
        onClick={handleViewportClick}
        onDoubleClick={handleViewportDoubleClick}
        onWheel={handleViewportWheel}
        onKeyDown={handleViewportKeyDown}
        onKeyUp={handleViewportKeyUp}
        onPaste={handleViewportPaste}
        style={{ cursor: isAgentActive ? 'default' : hoverCursor }}
        className="relative min-h-0 w-full flex-1 overflow-hidden bg-slate-950 p-0 outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-sky-500/60"
      >
        {activeLoadError ? (
          <div className="flex h-full w-full items-center justify-center p-4">
          <div
            data-testid="browser-unreachable-card"
            className="mx-auto max-w-sm rounded-xl border border-slate-800 bg-slate-900/90 p-5 text-center shadow-lg"
          >
            <Globe className="mx-auto mb-2.5 h-8 w-8 text-slate-500" aria-hidden="true" />
            <h4 className="text-sm font-semibold text-slate-100">This site can&apos;t be reached</h4>
            <p className="mt-1 break-all font-mono text-[11px] text-slate-400">{displayUrl}</p>
            <p className="mt-1.5 rounded border border-rose-500/30 bg-rose-950/40 px-2 py-1 font-mono text-[10px] text-rose-300">
              {activeLoadError}
            </p>
            <div className="mt-4 flex items-center justify-center gap-2">
              <button
                type="button"
                onClick={() => {
                  sendWs({ type: 'reload', tabId: activeTab?.tabId });
                  onReloadRequest?.();
                }}
                className="rounded-md bg-sky-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-sky-400 cursor-pointer"
              >
                Reload
              </button>
            </div>
          </div>
          </div>
        ) : effectiveImageBase64 ? (
          <div className="absolute inset-0 overflow-hidden bg-white">
            <img
              ref={imgRef}
              src={`data:image/jpeg;base64,${effectiveImageBase64}`}
              alt={displayTitle}
              draggable={false}
              style={{ cursor: 'inherit' }}
              className="block h-full w-full object-fill select-none"
            />
            {clickRipples.map((ripple) => (
              <span
                key={ripple.id}
                aria-hidden="true"
                className="pointer-events-none absolute z-10 h-6 w-6 -translate-x-1/2 -translate-y-1/2 animate-ping rounded-full border-2 border-sky-500/80 bg-sky-400/20"
                style={{ left: ripple.x, top: ripple.y }}
              />
            ))}
          </div>
        ) : (
          <div className="flex h-full w-full flex-col items-center justify-center px-4 text-center text-xs text-slate-400">
            {overlayPhase === 'waiting_approval' ? (
              <div
                data-testid="browser-waiting-approval-placeholder"
                className="max-w-xs rounded-xl border border-amber-500/40 bg-amber-950/20 px-4 py-3 text-amber-200 shadow-lg"
              >
                <p className="font-medium">
                  Waiting for approval to open {agentOverlay?.pendingUrl || status?.url || displayUrl || 'requested URL'}
                </p>
                <p className="mt-1 text-[10px] text-amber-300/80">Confirm the prompt in Coding Agent chat to begin.</p>
              </div>
            ) : (
              <>
                <p className="coding-live-shimmer font-medium text-slate-200">
                  {status?.label || 'Starting Embedded Browser...'}
                </p>
                <p className="mt-1 font-mono text-[10px] text-slate-500">{displayUrl}</p>
              </>
            )}
          </div>
        )}

        {/* Antigravity-Style In-Page Agent Overlay (strictly pointer-events-none) */}
        {showOverlay && !activeLoadError && (
          <div className="pointer-events-none absolute inset-0 z-20 overflow-hidden">
            <div
              data-testid="browser-agent-frame-glow"
              className={`absolute inset-0 transition-all duration-200 ${
                overlayPhase === 'waiting_approval'
                  ? 'ring-2 ring-inset ring-amber-400/70 shadow-[inset_0_0_24px_rgba(251,191,36,0.22)]'
                  : overlayPhase === 'passed'
                    ? 'ring-2 ring-inset ring-emerald-400/85 shadow-[inset_0_0_26px_rgba(52,211,153,0.28)]'
                    : overlayPhase === 'failed'
                      ? 'ring-2 ring-inset ring-rose-400/85 shadow-[inset_0_0_26px_rgba(251,113,133,0.28)]'
                      : overlayPhase === 'thinking'
                        ? 'ring-2 ring-inset ring-sky-400/55 shadow-[inset_0_0_22px_rgba(56,189,248,0.18)] animate-pulse'
                        : 'ring-2 ring-inset ring-cyan-400/85 shadow-[inset_0_0_26px_rgba(34,211,238,0.26)]'
              }`}
            />
            {overlayBox && (
              <div
                data-testid="browser-agent-target-box"
                style={{
                  transform: `translate3d(${overlayBox.x}px, ${overlayBox.y}px, 0)`,
                  width: `${overlayBox.width}px`,
                  height: `${overlayBox.height}px`,
                }}
                className={`absolute left-0 top-0 rounded border-2 transition-all duration-200 ease-out ${
                  overlayPhase === 'typing'
                    ? 'border-cyan-400 bg-cyan-400/15 shadow-[0_0_14px_rgba(34,211,238,0.35)]'
                    : 'border-sky-400 bg-sky-400/15 shadow-[0_0_14px_rgba(56,189,248,0.35)]'
                }`}
              />
            )}
            {overlayPhase === 'clicking' && (
              <div
                key={`ripple-${agentOverlay?.seq ?? 0}`}
                data-testid="browser-agent-click-ripple"
                style={{
                  left: `${overlayPoint.x}px`,
                  top: `${overlayPoint.y}px`,
                }}
                className="agent-click-ripple absolute h-8 w-8 rounded-full border-2 border-cyan-300 bg-cyan-400/20"
              />
            )}
            <div
              data-testid="browser-agent-cursor"
              style={{
                transform: `translate3d(${overlayPoint.x}px, ${overlayPoint.y}px, 0)`,
                transition: 'transform 240ms cubic-bezier(0.22, 1, 0.36, 1)',
              }}
              className="absolute left-0 top-0 -ml-1 -mt-1"
            >
              <svg className="h-5 w-5 drop-shadow-[0_2px_6px_rgba(0,0,0,0.75)]" viewBox="0 0 24 24" fill="none">
                <path
                  d="M4 3L19 11L12.5 13.5L10 20L4 3Z"
                  fill="#38bdf8"
                  stroke="#08080a"
                  strokeWidth="1.5"
                  strokeLinejoin="round"
                />
              </svg>
            </div>
            <div
              data-testid="browser-agent-action-pill"
              style={{
                transform: `translate3d(${pillLeft}px, ${pillTop}px, 0)`,
                transition: 'transform 240ms cubic-bezier(0.22, 1, 0.36, 1)',
              }}
              className="absolute left-0 top-0 inline-flex max-w-[210px] items-center gap-1.5 rounded-full border border-slate-700/90 bg-slate-950/95 px-2.5 py-1 text-[10px] font-medium text-sky-100 shadow-lg"
            >
              <span
                className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                  overlayPhase === 'waiting_approval'
                    ? 'bg-amber-400 animate-pulse'
                    : overlayPhase === 'passed'
                      ? 'bg-emerald-400'
                      : overlayPhase === 'failed'
                        ? 'bg-rose-400'
                        : 'bg-cyan-400 animate-pulse'
                }`}
              />
              <span className="truncate">{overlayLabel}</span>
            </div>
          </div>
        )}

        {/* Floating Bottom-Center Red Stop Pill */}
        {isAgentActive && onStopSubagent && (
          <div className="pointer-events-none absolute inset-x-0 bottom-4 z-30 flex justify-center">
            <button
              type="button"
              data-testid="browser-subagent-stop-btn"
              onClick={(e) => {
                e.stopPropagation();
                void onStopSubagent(status?.runId);
              }}
              className="pointer-events-auto inline-flex items-center gap-1.5 rounded-full border border-rose-500/60 bg-rose-600/95 px-3.5 py-1.5 text-xs font-semibold text-white shadow-lg transition-colors hover:bg-rose-500 cursor-pointer"
            >
              <Square className="h-3 w-3 fill-current" aria-hidden="true" />
              <span>Stop</span>
            </button>
          </div>
        )}
      </div>

      {/* Collapsible Console & Network Diagnostics Drawer (collapsed by default) */}
      {showDiagnostics && (
        <div
          data-testid="browser-diagnostics-drawer"
          className="flex h-32 shrink-0 flex-col border-t border-slate-800 bg-[#08080a] text-[10px]"
        >
          <div className="flex items-center justify-between border-b border-slate-800/80 px-2.5 py-1">
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setDiagTab('console')}
                className={`rounded px-2 py-0.5 font-medium cursor-pointer ${
                  diagTab === 'console' ? 'bg-slate-800 text-slate-100' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Console ({activeTab?.consoleEntries?.length || 0})
              </button>
              <button
                type="button"
                onClick={() => setDiagTab('network')}
                className={`rounded px-2 py-0.5 font-medium cursor-pointer ${
                  diagTab === 'network' ? 'bg-slate-800 text-slate-100' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Network ({activeTab?.networkEntries?.length || 0})
              </button>
            </div>
            <div className="flex items-center gap-1">
              <button
                type="button"
                data-testid="browser-clear-session-btn"
                onClick={() => sendWs({ type: 'clear_session' })}
                title="Clear cookies & storage for this project"
                className="rounded px-1.5 py-0.5 text-slate-400 hover:bg-slate-800 hover:text-amber-300 cursor-pointer"
              >
                Clear session
              </button>
              <button
                type="button"
                onClick={() => setShowDiagnostics(false)}
                aria-label="Close diagnostics"
                className="rounded p-0.5 text-slate-400 hover:bg-slate-800 hover:text-slate-200 cursor-pointer"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-2.5 py-1 font-mono">
            {diagTab === 'console' ? (
              activeTab?.consoleEntries?.length ? (
                activeTab.consoleEntries.map((entry, idx) => (
                  <div
                    key={`${entry.ts}-${idx}`}
                    className={`truncate py-0.5 ${
                      entry.level === 'error'
                        ? 'text-rose-300'
                        : entry.level === 'warning' || entry.level === 'dialog'
                          ? 'text-amber-300'
                          : 'text-slate-300'
                    }`}
                    title={entry.text}
                  >
                    <span className="mr-1.5 uppercase text-slate-500">[{entry.level}]</span>
                    {entry.text}
                  </div>
                ))
              ) : (
                <div className="py-2 text-slate-500">No console messages captured yet.</div>
              )
            ) : activeTab?.networkEntries?.length ? (
              activeTab.networkEntries.map((entry, idx) => (
                <div
                  key={`${entry.ts}-${idx}`}
                  className={`flex items-center justify-between gap-2 py-0.5 ${
                    entry.status >= 400 ? 'text-rose-300' : 'text-slate-300'
                  }`}
                >
                  <span className="truncate" title={entry.url}>
                    <span className="mr-1.5 text-slate-500">{entry.method}</span>
                    {entry.url}
                  </span>
                  <span className={`shrink-0 ${entry.status >= 400 ? 'text-rose-400 font-semibold' : 'text-emerald-400'}`}>
                    {entry.status}
                  </span>
                </div>
              ))
            ) : (
              <div className="py-2 text-slate-500">No network responses captured yet.</div>
            )}
          </div>
        </div>
      )}

      {/* Footer status strip */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-t border-slate-800/80 bg-[#101012] px-3 py-1.5 text-[10px] text-slate-400">
        <span className="truncate">{isAgentActive ? (status?.label || displayTitle) : displayTitle}</span>
        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            data-testid="browser-diagnostics-toggle"
            onClick={() => setShowDiagnostics((v) => !v)}
            className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] transition-colors cursor-pointer ${
              showDiagnostics ? 'bg-slate-800 text-slate-100' : 'text-slate-400 hover:bg-slate-800/70 hover:text-slate-200'
            }`}
            title="Toggle Console & Network Diagnostics"
          >
            <Terminal className="h-2.5 w-2.5" aria-hidden="true" />
            <span>
              DevTools
              {((activeTab?.consoleEntries?.some((e) => e.level === 'error') || activeTab?.networkEntries?.some((e) => e.status >= 400)))
                ? ' •'
                : ''}
            </span>
          </button>
          <span className="font-mono text-slate-500">
            {isAgentActive && status?.origin ? status.origin : (tabs.length ? `${tabs.length} tab${tabs.length > 1 ? 's' : ''}` : '')}
          </span>
        </div>
      </div>
    </section>
  );
}
