import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebglAddon } from '@xterm/addon-webgl';
import { runtimeConfig } from '../../config/runtimeConfig';
import { projectRunKey } from './codingSessionStore';
import { codingFetch, type CodingActivity } from './codingTransport';

export interface WorkspaceTerminalEntry {
  id: string;
  timestamp: string;
  label: string;
  detail: string;
  commandText?: string;
  cwd?: string;
}

interface UseWorkspaceTerminalOptions {
  activity: CodingActivity[];
  projectRoot: string | null;
  projectStatus?: string;
  brokerStatus: string;
  onSynchronizeBroker: () => void | Promise<void>;
  onPreviewReady?: (url: string) => void;
}

interface TabTerminalRuntime {
  term: Terminal;
  fitAddon: FitAddon;
  webglAddon: WebglAddon | null;
  container: HTMLDivElement;
  resizeObserver: ResizeObserver | null;
  lastCols: number;
  lastRows: number;
  disposables: Array<{ dispose: () => void }>;
}

function getVerifiedPreviewUrl(results: Array<Record<string, unknown>>): string | null {
  for (const result of results) {
    const readiness = result.serverReadiness;
    if (!readiness || typeof readiness !== 'object') continue;
    const info = readiness as Record<string, unknown>;
    const urlValue = result.previewUrl || info.previewUrl;
    if (
      info.listenerOwnershipStatus !== 'ATTRIBUTED'
      || info.httpReadinessStatus !== 'VERIFIED'
      || info.serverStartupStatus !== 'VERIFIED'
      || typeof urlValue !== 'string'
    ) continue;
    try {
      const url = new URL(urlValue);
      const port = Number(url.port);
      if (
        url.protocol === 'http:'
        && ['localhost', '127.0.0.1'].includes(url.hostname)
        && Number.isInteger(port)
        && port >= 1
        && port <= 65535
        && port === Number(info.port)
        && !url.username
        && !url.password
      ) return url.href;
    } catch {
      continue;
    }
  }
  return null;
}

function normalizeDisplayPath(root: string | null): string {
  if (!root) return 'C:\\workspace';
  let formatted = root.replace(/\//g, '\\');
  if (formatted.startsWith('\\') && formatted.length > 2 && formatted[2] === ':') {
    formatted = formatted.slice(1);
  }
  return formatted;
}

function formatDisplayCwd(rootDisplay: string, virtualCwd: string): string {
  if (!virtualCwd || virtualCwd === '.') return rootDisplay;
  const normalized = virtualCwd.replace(/\//g, '\\');
  if (/^[a-zA-Z]:\\/.test(normalized) || normalized.startsWith('\\\\')) {
    return normalized;
  }
  return rootDisplay.endsWith('\\') ? `${rootDisplay}${normalized}` : `${rootDisplay}\\${normalized}`;
}

export function readXtermBufferText(term: Terminal): string {
  const buf = term.buffer.active;
  const lines: string[] = [];
  for (let i = 0; i < buf.length; i += 1) {
    const line = buf.getLine(i);
    if (line) {
      lines.push(line.translateToString(true));
    }
  }
  while (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }
  return lines.join('\n');
}

const TERMINAL_RING_MAX_LINES = 120;
const recentTerminalLinesByProject = new Map<string, string[]>();

function stripAnsiEscapeSequences(raw: string): string {
  return String(raw || '')
    // eslint-disable-next-line no-control-regex
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
    // eslint-disable-next-line no-control-regex
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '');
}

function appendRecentTerminalOutput(targetProjectRoot: string | null | undefined, chunk: string): void {
  if (!targetProjectRoot || !chunk) return;
  const key = targetProjectRoot.trim().replace(/[\\/]+$/, '').toLowerCase();
  if (!key) return;
  const clean = stripAnsiEscapeSequences(chunk).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const incomingLines = clean.split('\n');
  const existing = recentTerminalLinesByProject.get(key) || [];
  let next: string[];
  if (existing.length > 0 && incomingLines.length > 0) {
    next = [...existing.slice(0, -1), `${existing[existing.length - 1]}${incomingLines[0]}`, ...incomingLines.slice(1)];
  } else {
    next = [...existing, ...incomingLines];
  }
  if (next.length > TERMINAL_RING_MAX_LINES) {
    next = next.slice(-TERMINAL_RING_MAX_LINES);
  }
  recentTerminalLinesByProject.set(key, next);
}

export function getRecentTerminalOutput(targetProjectRoot: string | null | undefined, maxLines = 80): string {
  if (!targetProjectRoot) return '';
  const key = targetProjectRoot.trim().replace(/[\\/]+$/, '').toLowerCase();
  if (!key) return '';
  const lines = recentTerminalLinesByProject.get(key) || [];
  if (lines.length === 0) return '';
  const bounded = Math.max(1, Math.min(TERMINAL_RING_MAX_LINES, maxLines));
  return lines.slice(-bounded).join('\n').trim();
}

export type SandboxPrewarmState = 'IDLE' | 'WARMING' | 'READY' | 'FAILED';
export type TerminalMode = 'sandbox' | 'host';

export interface TerminalTab {
  id: string;
  title: string;
  sessionId: string;
  mode: TerminalMode;
  boundProjectRoot: string | null;
  lastExitCode: number | null;
  entries: WorkspaceTerminalEntry[];
  history: string[];
  historyIndex: number;
  virtualCwd: string;
  command: string;
  busy: boolean;
  connectionState: SandboxPrewarmState;
}

function stripBootstrapLines(text: string): string {
  if (!text || !text.includes('[SUPERVISOR][BOOTSTRAP]')) return text;
  return text
    .split(/\r?\n/)
    .filter((line) => !line.includes('[SUPERVISOR][BOOTSTRAP]'))
    .join('\n');
}

function createTerminalTab(
  index: number,
  initialConnectionState: SandboxPrewarmState = 'IDLE',
  mode: TerminalMode = 'host',
  boundProjectRoot: string | null = null,
): TerminalTab {
  const suffix = Math.random().toString(36).slice(2, 8);
  return {
    id: `tab-${Date.now()}-${suffix}`,
    title: mode === 'host'
      ? `Host PS ${Math.max(1, index)}`
      : (index <= 1 ? 'PowerShell' : `PowerShell ${index}`),
    sessionId: mode === 'host'
      ? `host-shell-${index}-${suffix}`
      : (index <= 1 ? 'warm-shell' : `warm-shell-${index}-${suffix}`),
    mode,
    boundProjectRoot,
    lastExitCode: null,
    entries: [],
    history: [],
    historyIndex: -1,
    virtualCwd: '.',
    command: '',
    busy: false,
    connectionState: initialConnectionState,
  };
}

export function useWorkspaceTerminal({
  projectRoot,
  onPreviewReady,
}: UseWorkspaceTerminalOptions) {
  const isElectronTransport = typeof window !== 'undefined' && Boolean(window.electronAPI?.executeDeveloperTool);
  const activeProjectKey = projectRunKey(projectRoot);
  const activeProjectKeyRef = useRef<string>(activeProjectKey);
  activeProjectKeyRef.current = activeProjectKey;

  const [tabsByProject, setTabsByProject] = useState<Record<string, TerminalTab[]>>(() => {
    const initConn: SandboxPrewarmState = !projectRoot ? 'IDLE' : isElectronTransport ? 'READY' : 'WARMING';
    return {
      [activeProjectKey]: [createTerminalTab(1, initConn, 'host', projectRoot)],
    };
  });
  const tabsByProjectRef = useRef<Record<string, TerminalTab[]>>(tabsByProject);
  tabsByProjectRef.current = tabsByProject;
  const [activeTabIdByProject, setActiveTabIdByProject] = useState<Record<string, string>>({});
  const [activeServiceId, setActiveServiceId] = useState<string | null>(null);

  const tabs = useMemo(() => {
    const existing = tabsByProject[activeProjectKey];
    if (existing && existing.length > 0) return existing;
    return [];
  }, [tabsByProject, activeProjectKey]);

  const allTabs = useMemo(() => Object.values(tabsByProject).flat(), [tabsByProject]);

  const activeTabId = activeTabIdByProject[activeProjectKey] || '';
  const setActiveTabId = useCallback((nextId: string, key = activeProjectKeyRef.current) => {
    setActiveTabIdByProject((prev) => (prev[key] === nextId ? prev : { ...prev, [key]: nextId }));
  }, []);

  const effectiveActiveTabId = useMemo(
    () => (tabs.some((t) => t.id === activeTabId) ? activeTabId : tabs[0]?.id || ''),
    [tabs, activeTabId],
  );
  const activeTab = useMemo(
    () => tabs.find((t) => t.id === effectiveActiveTabId) || tabs[0],
    [tabs, effectiveActiveTabId],
  );
  const sandboxState: SandboxPrewarmState = !projectRoot
    ? 'IDLE'
    : isElectronTransport
      ? 'READY'
      : (activeTab?.connectionState || 'WARMING');
  const activeTabIdRef = useRef<string>(effectiveActiveTabId);
  activeTabIdRef.current = effectiveActiveTabId;
  const activeSessionIdRef = useRef<string>(activeTab?.sessionId || 'host-shell-1');
  activeSessionIdRef.current = activeTab?.sessionId || 'host-shell-1';

  const manualEntries = useMemo(() => activeTab?.entries || [], [activeTab?.entries]);
  const command = activeTab?.command || '';
  const busy = Boolean(activeTab?.busy);
  const history = activeTab?.history || [];
  const historyIndex = activeTab?.historyIndex ?? -1;
  const virtualCwd = activeTab?.virtualCwd || '.';

  const findTabBySessionId = useCallback((tabSessionId: string): TerminalTab | undefined => {
    for (const projectTabs of Object.values(tabsByProjectRef.current)) {
      const match = projectTabs.find((t) => t.sessionId === tabSessionId);
      if (match) return match;
    }
    return undefined;
  }, []);

  const updateTabById = useCallback((
    targetId: string,
    updater: (tab: TerminalTab) => TerminalTab,
  ) => {
    setTabsByProject((prev) => {
      let changed = false;
      const next: Record<string, TerminalTab[]> = {};
      for (const [key, list] of Object.entries(prev)) {
        let listChanged = false;
        const nextList = list.map((t) => {
          if (t.id !== targetId) return t;
          const updated = updater(t);
          if (updated !== t) listChanged = true;
          return updated;
        });
        if (listChanged) changed = true;
        next[key] = listChanged ? nextList : list;
      }
      if (!changed) return prev;
      tabsByProjectRef.current = next;
      return next;
    });
  }, []);

  const updateTabBySessionId = useCallback((
    tabSessionId: string,
    updater: (tab: TerminalTab) => TerminalTab,
  ) => {
    setTabsByProject((prev) => {
      let changed = false;
      const next: Record<string, TerminalTab[]> = {};
      for (const [key, list] of Object.entries(prev)) {
        let listChanged = false;
        const nextList = list.map((t) => {
          if (t.sessionId !== tabSessionId) return t;
          const updated = updater(t);
          if (updated !== t) listChanged = true;
          return updated;
        });
        if (listChanged) changed = true;
        next[key] = listChanged ? nextList : list;
      }
      if (!changed) return prev;
      tabsByProjectRef.current = next;
      return next;
    });
  }, []);

  const setManualEntries = useCallback((
    updater: WorkspaceTerminalEntry[] | ((prev: WorkspaceTerminalEntry[]) => WorkspaceTerminalEntry[]),
    tabId = activeTabIdRef.current,
  ) => {
    updateTabById(tabId, (tab) => ({
      ...tab,
      entries: typeof updater === 'function' ? updater(tab.entries) : updater,
    }));
  }, [updateTabById]);

  const setCommand = useCallback((nextCmd: string | ((prev: string) => string), tabId = activeTabIdRef.current) => {
    updateTabById(tabId, (tab) => ({
      ...tab,
      command: typeof nextCmd === 'function' ? nextCmd(tab.command) : nextCmd,
    }));
  }, [updateTabById]);

  const setBusy = useCallback((nextBusy: boolean, tabId = activeTabIdRef.current) => {
    updateTabById(tabId, (tab) => ({ ...tab, busy: nextBusy }));
  }, [updateTabById]);

  const setHistory = useCallback((updater: string[] | ((prev: string[]) => string[]), tabId = activeTabIdRef.current) => {
    updateTabById(tabId, (tab) => ({
      ...tab,
      history: typeof updater === 'function' ? updater(tab.history) : updater,
    }));
  }, [updateTabById]);

  const setHistoryIndex = useCallback((nextIdx: number, tabId = activeTabIdRef.current) => {
    updateTabById(tabId, (tab) => ({ ...tab, historyIndex: nextIdx }));
  }, [updateTabById]);

  const setVirtualCwd = useCallback((nextCwd: string, tabId = activeTabIdRef.current) => {
    updateTabById(tabId, (tab) => (tab.virtualCwd === nextCwd ? tab : { ...tab, virtualCwd: nextCwd }));
  }, [updateTabById]);

  // Ref-managed xterm.js runtimes and WebSockets (zero React re-renders on I/O hot path)
  const executionSeqRef = useRef<number>(0);
  const activeExecutionByTabRef = useRef<Map<string, number>>(new Map());
  const currentProjectRef = useRef<string | null>(projectRoot);
  const activeStreamRef = useRef<{ cancel: () => void } | null>(null);
  const tabCounterRef = useRef<number>(1);
  const tabCountersByProjectRef = useRef<Record<string, number>>({ [activeProjectKey]: 1 });
  const wsMapRef = useRef<Map<string, WebSocket>>(new Map());
  const intentionalCloseSetRef = useRef<Set<WebSocket>>(new Set());
  const xtermMapRef = useRef<Map<string, TabTerminalRuntime>>(new Map());
  const pendingOutputBySessionRef = useRef<Map<string, string>>(new Map());
  const lastCwdBySessionRef = useRef<Map<string, string>>(new Map());
  const pendingWsRequestsRef = useRef<Map<string, {
    sessionId: string;
    onStdout: (chunk: string) => void;
    onStderr: (chunk: string) => void;
    onDone: (payload: Record<string, unknown>) => void;
  }>>(new Map());

  const setTabConnectionState = useCallback((tabSessionId: string, nextState: SandboxPrewarmState) => {
    updateTabBySessionId(tabSessionId, (t) => (
      t.connectionState !== nextState ? { ...t, connectionState: nextState } : t
    ));
  }, [updateTabBySessionId]);

  const writeToSessionTerminal = useCallback((tabSessionId: string, data: string) => {
    if (!data) return;
    const ownerTab = findTabBySessionId(tabSessionId);
    appendRecentTerminalOutput(ownerTab?.boundProjectRoot || currentProjectRef.current, data);
    const runtime = xtermMapRef.current.get(tabSessionId);
    if (runtime) {
      try {
        runtime.term.write(data);
      } catch {
        // ignore write errors during teardown
      }
      return;
    }
    const existing = pendingOutputBySessionRef.current.get(tabSessionId) || '';
    pendingOutputBySessionRef.current.set(tabSessionId, (existing + data).slice(-65536));
  }, []);

  const sendResizeIfChanged = useCallback((tabSessionId: string, runtime: TabTerminalRuntime) => {
    const { cols, rows } = runtime.term;
    if (cols <= 0 || rows <= 0) return;
    if (runtime.lastCols === cols && runtime.lastRows === rows) return;
    runtime.lastCols = cols;
    runtime.lastRows = rows;
    const ws = wsMapRef.current.get(tabSessionId);
    if (ws && ws.readyState === WebSocket.OPEN) {
      try {
        ws.send(JSON.stringify({ type: 'resize', cols, rows }));
      } catch {
        // ignore socket send error during teardown
      }
    }
  }, []);

  const disposeTabTerminal = useCallback((tabSessionId: string) => {
    const runtime = xtermMapRef.current.get(tabSessionId);
    if (!runtime) return;
    xtermMapRef.current.delete(tabSessionId);
    pendingOutputBySessionRef.current.delete(tabSessionId);
    lastCwdBySessionRef.current.delete(tabSessionId);
    try {
      runtime.resizeObserver?.disconnect();
    } catch {
      // ignore
    }
    for (const d of runtime.disposables) {
      try {
        d.dispose();
      } catch {
        // ignore
      }
    }
    try {
      runtime.webglAddon?.dispose();
    } catch {
      // ignore
    }
    try {
      runtime.term.dispose();
    } catch {
      // ignore
    }
  }, []);

  const disposeAllTerminals = useCallback(() => {
    for (const sessionId of Array.from(xtermMapRef.current.keys())) {
      disposeTabTerminal(sessionId);
    }
    pendingOutputBySessionRef.current.clear();
    lastCwdBySessionRef.current.clear();
  }, [disposeTabTerminal]);

  useEffect(() => {
    const handleProjectRemovalCheck = (event: Event) => {
      const detail = (event as CustomEvent<{ projectRoot?: string; blocked?: boolean; reason?: string }>).detail;
      if (!detail?.projectRoot) return;
      const key = projectRunKey(detail.projectRoot);
      if ((tabsByProjectRef.current[key] || []).some((tab) => tab.busy)) {
        detail.blocked = true;
        detail.reason = 'A terminal command is still active for this project.';
      }
    };
    const handleProjectRemoving = (event: Event) => {
      const detail = (event as CustomEvent<{ projectRoot?: string }>).detail;
      if (!detail?.projectRoot) return;
      const key = projectRunKey(detail.projectRoot);
      const removedTabs = tabsByProjectRef.current[key] || [];
      for (const tab of removedTabs) {
        activeExecutionByTabRef.current.delete(tab.id);
        const ws = wsMapRef.current.get(tab.sessionId);
        if (ws) {
          intentionalCloseSetRef.current.add(ws);
          try {
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({ type: 'close', closeWorker: true }));
            }
            ws.close();
          } catch {
            // Socket teardown can race with the backend removal request.
          }
          wsMapRef.current.delete(tab.sessionId);
        }
        disposeTabTerminal(tab.sessionId);
      }
      if (Object.prototype.hasOwnProperty.call(tabsByProjectRef.current, key)) {
        const nextTabsSync = { ...tabsByProjectRef.current };
        delete nextTabsSync[key];
        tabsByProjectRef.current = nextTabsSync;
      }
      setTabsByProject((previous) => {
        if (!Object.prototype.hasOwnProperty.call(previous, key)) return previous;
        const next = { ...previous };
        delete next[key];
        tabsByProjectRef.current = next;
        return next;
      });
      setActiveTabIdByProject((previous) => {
        if (!Object.prototype.hasOwnProperty.call(previous, key)) return previous;
        const next = { ...previous };
        delete next[key];
        return next;
      });
      delete tabCountersByProjectRef.current[key];
    };
    window.addEventListener('coding:project-removal-check', handleProjectRemovalCheck);
    window.addEventListener('coding:project-removing', handleProjectRemoving);
    return () => {
      window.removeEventListener('coding:project-removal-check', handleProjectRemovalCheck);
      window.removeEventListener('coding:project-removing', handleProjectRemoving);
    };
  }, [disposeTabTerminal]);

  const registerTabContainer = useCallback((tabSessionId: string, container: HTMLDivElement | null) => {
    if (!container) {
      return;
    }
    const existing = xtermMapRef.current.get(tabSessionId);
    if (existing && existing.container === container) {
      return;
    }
    if (existing) {
      disposeTabTerminal(tabSessionId);
    }
    if (typeof window === 'undefined' || /jsdom/i.test(window.navigator?.userAgent || '')) {
      return;
    }

    try {
      const term = new Terminal({
        cursorBlink: true,
        convertEol: false,
        scrollback: 10000,
        fontSize: 12,
        lineHeight: 1.35,
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace',
        theme: {
          background: '#0c0e14',
          foreground: '#e2e8f0',
          cursor: '#34d399',
          selectionBackground: '#0369a166',
        },
      });
      const fitAddon = new FitAddon();
      term.loadAddon(fitAddon);
      container.innerHTML = '';
      term.open(container);

      let webglAddon: WebglAddon | null = null;
      try {
        const candidateWebgl = new WebglAddon();
        candidateWebgl.onContextLoss(() => {
          try {
            candidateWebgl.dispose();
          } catch {
            // fallback to canvas renderer
          }
        });
        term.loadAddon(candidateWebgl);
        webglAddon = candidateWebgl;
      } catch {
        webglAddon = null;
      }

      const disposables: Array<{ dispose: () => void }> = [];

      // Copy selection on Ctrl+C when text is selected; otherwise forward \x03 to ConPTY
      term.attachCustomKeyEventHandler((event) => {
        if (event.type === 'keydown' && event.ctrlKey && !event.altKey && !event.metaKey && event.key.toLowerCase() === 'c') {
          if (term.hasSelection()) {
            const selected = term.getSelection();
            if (selected && typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
              void navigator.clipboard.writeText(selected).catch(() => undefined);
            }
            return false;
          }
        }
        return true;
      });

      // Full VS Code OSC 633 shell integration: A (prompt), B (input), P;Cwd=<path>, D;<exitCode>
      disposables.push(
        term.parser.registerOscHandler(633, (oscData) => {
          if (oscData.startsWith('P;Cwd=')) {
            const nextRawCwd = oscData.slice(6).trim();
            if (nextRawCwd && lastCwdBySessionRef.current.get(tabSessionId) !== nextRawCwd) {
              lastCwdBySessionRef.current.set(tabSessionId, nextRawCwd);
              const rootNow = findTabBySessionId(tabSessionId)?.boundProjectRoot || currentProjectRef.current;
              let normCwd = normalizeDisplayPath(nextRawCwd).replace(/\\+$/, '');
              if (/^[a-zA-Z]:$/.test(normCwd)) {
                normCwd = `${normCwd}\\`;
              }
              let nextDisplayCwd = normCwd || '.';
              if (rootNow) {
                const normRoot = normalizeDisplayPath(rootNow).replace(/\\+$/, '');
                if (normCwd.toLowerCase() === normRoot.toLowerCase()) {
                  nextDisplayCwd = '.';
                } else if (normCwd.toLowerCase().startsWith(`${normRoot.toLowerCase()}\\`)) {
                  nextDisplayCwd = normCwd.slice(normRoot.length + 1);
                }
              }
              updateTabBySessionId(tabSessionId, (t) => (
                t.virtualCwd !== nextDisplayCwd ? { ...t, virtualCwd: nextDisplayCwd } : t
              ));
            }
            return true;
          }
          if (oscData === 'D' || oscData.startsWith('D;')) {
            const codePart = oscData === 'D' ? '0' : oscData.slice(2).split(';')[0].trim();
            const parsedCode = codePart === '' ? 0 : Number.parseInt(codePart, 10);
            if (!Number.isNaN(parsedCode)) {
              updateTabBySessionId(tabSessionId, (t) => (
                t.lastExitCode !== parsedCode ? { ...t, lastExitCode: parsedCode } : t
              ));
            }
            return true;
          }
          if (oscData === 'A' || oscData === 'B' || oscData.startsWith('C')) {
            return true;
          }
          return true;
        }),
      );

      const runtime: TabTerminalRuntime = {
        term,
        fitAddon,
        webglAddon,
        container,
        resizeObserver: null,
        lastCols: 0,
        lastRows: 0,
        disposables,
      };

      disposables.push(
        term.onData((data) => {
          const ws = wsMapRef.current.get(tabSessionId);
          if (ws && ws.readyState === WebSocket.OPEN) {
            try {
              ws.send(JSON.stringify({ type: 'input', data }));
            } catch {
              // ignore send error
            }
          }
        }),
      );

      disposables.push(
        term.onResize(({ cols, rows }) => {
          if (cols <= 0 || rows <= 0) return;
          if (runtime.lastCols === cols && runtime.lastRows === rows) return;
          runtime.lastCols = cols;
          runtime.lastRows = rows;
          const ws = wsMapRef.current.get(tabSessionId);
          if (ws && ws.readyState === WebSocket.OPEN) {
            try {
              ws.send(JSON.stringify({ type: 'resize', cols, rows }));
            } catch {
              // ignore
            }
          }
        }),
      );

      const safeFit = () => {
        if (container.clientWidth <= 0 || container.clientHeight <= 0) return;
        try {
          fitAddon.fit();
          sendResizeIfChanged(tabSessionId, runtime);
        } catch {
          // ignore layout timing errors
        }
      };

      if (typeof ResizeObserver !== 'undefined') {
        const ro = new ResizeObserver(() => safeFit());
        ro.observe(container);
        runtime.resizeObserver = ro;
      }

      xtermMapRef.current.set(tabSessionId, runtime);

      const buffered = pendingOutputBySessionRef.current.get(tabSessionId);
      if (buffered) {
        pendingOutputBySessionRef.current.delete(tabSessionId);
        term.write(buffered);
      }

      requestAnimationFrame(() => {
        safeFit();
        if (activeSessionIdRef.current === tabSessionId) {
          term.focus();
        }
      });
    } catch {
      // ignore xterm initialization failures in headless test environments
    }
  }, [disposeTabTerminal, sendResizeIfChanged]);

  const closeAllSockets = useCallback(() => {
    for (const [, ws] of wsMapRef.current.entries()) {
      intentionalCloseSetRef.current.add(ws);
      try {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'close', closeWorker: true }));
          ws.close();
        } else if (ws.readyState === WebSocket.CONNECTING) {
          ws.close();
        }
      } catch {
        // ignore close errors
      }
    }
    wsMapRef.current.clear();
    pendingWsRequestsRef.current.clear();
  }, []);

  const getOrOpenTerminalSocket = useCallback((
    tabSessionId: string,
    mode: TerminalMode = 'host',
    explicitRoot?: string | null,
  ): Promise<WebSocket> => {
    const tabRoot = explicitRoot || findTabBySessionId(tabSessionId)?.boundProjectRoot || currentProjectRef.current || projectRoot;
    if (!tabRoot) {
      return Promise.reject(new Error('Attach a trusted workspace before opening terminal.'));
    }
    const existing = wsMapRef.current.get(tabSessionId);
    if (existing && existing.readyState === WebSocket.OPEN) {
      return Promise.resolve(existing);
    }
    if (existing && existing.readyState === WebSocket.CONNECTING) {
      return new Promise((resolve, reject) => {
        const onOpen = () => {
          existing.removeEventListener('open', onOpen);
          existing.removeEventListener('error', onErr);
          resolve(existing);
        };
        const onErr = () => {
          existing.removeEventListener('open', onOpen);
          existing.removeEventListener('error', onErr);
          reject(new Error('Terminal WebSocket connection failed.'));
        };
        existing.addEventListener('open', onOpen);
        existing.addEventListener('error', onErr);
      });
    }

    const runtime = xtermMapRef.current.get(tabSessionId);
    const initCols = runtime && runtime.term.cols > 0 ? runtime.term.cols : 120;
    const initRows = runtime && runtime.term.rows > 0 ? runtime.term.rows : 30;
    const wsBaseUrl = runtimeConfig.services.http.baseUrl.replace(/^http/i, 'ws');
    const url = `${wsBaseUrl}/ws/coding/terminal?workspaceRoot=${encodeURIComponent(tabRoot)}&sessionId=${encodeURIComponent(tabSessionId)}&mode=${encodeURIComponent(mode)}&cols=${initCols}&rows=${initRows}`;
    const ws = new WebSocket(url);
    wsMapRef.current.set(tabSessionId, ws);

    ws.onmessage = (event) => {
      if (wsMapRef.current.get(tabSessionId) !== ws) return;
      try {
        const msg = JSON.parse(String(event.data || '{}')) as Record<string, unknown>;
        const msgType = String(msg.type || '');
        if (msgType === 'output' && typeof msg.data === 'string') {
          // Zero-React-re-render hot path: write straight to xterm.js
          writeToSessionTerminal(tabSessionId, msg.data);
          return;
        }
        if (msgType === 'ready') {
          const isOk = msg.ok !== false;
          setTabConnectionState(tabSessionId, isOk ? 'READY' : 'FAILED');
          if (!isOk && typeof msg.reason === 'string' && msg.reason) {
            writeToSessionTerminal(tabSessionId, `\r\n\x1b[31m[Supervisor Gate] ${msg.reason}\x1b[0m\r\n`);
          } else {
            const rt = xtermMapRef.current.get(tabSessionId);
            if (rt) {
              rt.lastCols = 0;
              rt.lastRows = 0;
              sendResizeIfChanged(tabSessionId, rt);
            }
          }
          return;
        }
        if (msgType === 'exit') {
          const code = msg.exitCode ?? 0;
          writeToSessionTerminal(tabSessionId, `\r\n\x1b[33m[Shell exited with code ${String(code)}]\x1b[0m\r\n`);
          setTabConnectionState(tabSessionId, 'FAILED');
          return;
        }
        if (msgType === 'error' && typeof msg.reason === 'string') {
          writeToSessionTerminal(tabSessionId, `\r\n\x1b[31m[Terminal Error] ${msg.reason}\x1b[0m\r\n`);
          return;
        }
        const reqId = String(msg.requestId || '');
        const handler = reqId ? pendingWsRequestsRef.current.get(reqId) : undefined;
        if (!handler) return;
        if (msgType === 'stdout' && typeof msg.data === 'string') {
          handler.onStdout(msg.data);
        } else if (msgType === 'stderr' && typeof msg.data === 'string') {
          handler.onStderr(msg.data);
        } else if (msgType === 'done') {
          pendingWsRequestsRef.current.delete(reqId);
          handler.onDone(msg);
        }
      } catch {
        // ignore malformed frames
      }
    };

    ws.onclose = () => {
      if (wsMapRef.current.get(tabSessionId) === ws) {
        wsMapRef.current.delete(tabSessionId);
      }
      if (!intentionalCloseSetRef.current.has(ws)) {
        setTabConnectionState(tabSessionId, 'FAILED');
      } else {
        intentionalCloseSetRef.current.delete(ws);
      }
    };

    return new Promise((resolve, reject) => {
      const onOpen = () => {
        ws.removeEventListener('open', onOpen);
        ws.removeEventListener('error', onErr);
        resolve(ws);
      };
      const onErr = () => {
        ws.removeEventListener('open', onOpen);
        ws.removeEventListener('error', onErr);
        reject(new Error('Terminal WebSocket connection failed.'));
      };
      ws.addEventListener('open', onOpen);
      ws.addEventListener('error', onErr);
    });
  }, [findTabBySessionId, projectRoot, sendResizeIfChanged, setTabConnectionState, writeToSessionTerminal]);

  // Preserve background projects' terminals & sockets across project focus switches;
  // lazily create the first tab for each newly focused project and refit existing ones.
  useEffect(() => {
    currentProjectRef.current = projectRoot;
    const key = projectRunKey(projectRoot);
    const existing = tabsByProjectRef.current[key];
    if (!existing || existing.length === 0) {
      const nextConnState: SandboxPrewarmState = !projectRoot ? 'IDLE' : isElectronTransport ? 'READY' : 'WARMING';
      const freshTab = createTerminalTab(1, nextConnState, 'host', projectRoot);
      tabCountersByProjectRef.current[key] = 1;
      tabCounterRef.current = 1;
      setTabsByProject((prev) => {
        if (prev[key] && prev[key].length > 0) return prev;
        const next = { ...prev, [key]: [freshTab] };
        tabsByProjectRef.current = next;
        return next;
      });
      setActiveTabId(freshTab.id, key);
      return;
    }
    tabCounterRef.current = tabCountersByProjectRef.current[key] || existing.length;
    const currentActiveId = activeTabIdByProject[key] || existing[0]?.id;
    const targetTab = existing.find((t) => t.id === currentActiveId) || existing[0];
    if (targetTab) {
      const runtime = xtermMapRef.current.get(targetTab.sessionId);
      if (runtime) {
        requestAnimationFrame(() => {
          if (runtime.container.clientWidth > 0 && runtime.container.clientHeight > 0) {
            try {
              runtime.fitAddon.fit();
              sendResizeIfChanged(targetTab.sessionId, runtime);
            } catch {
              // ignore layout timing errors
            }
          }
        });
      }
    }
  }, [activeTabIdByProject, isElectronTransport, projectRoot, sendResizeIfChanged, setActiveTabId]);

  // Open persistent WebSocket once per tab session when projectRoot is attached (no polling loop)
  const activeTabBoundProjectRoot = activeTab?.boundProjectRoot ?? null;
  const activeTabSessionId = activeTab?.sessionId || 'host-shell-1';
  const activeTabMode: TerminalMode = activeTab?.mode || 'host';
  useEffect(() => {
    if (!projectRoot || isElectronTransport || !activeTabBoundProjectRoot || projectRunKey(activeTabBoundProjectRoot) !== activeProjectKey) {
      return undefined;
    }
    let cancelled = false;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    const targetSessionId = activeTabSessionId;
    const targetMode: TerminalMode = activeTabMode;
    const targetRoot = activeTabBoundProjectRoot;
    const existingWs = wsMapRef.current.get(targetSessionId);
    if (existingWs && (existingWs.readyState === WebSocket.OPEN || existingWs.readyState === WebSocket.CONNECTING)) {
      return undefined;
    }
    setTabConnectionState(targetSessionId, 'WARMING');

    const connectOnce = (attempt: number) => {
      if (cancelled) return;
      void getOrOpenTerminalSocket(targetSessionId, targetMode, targetRoot).catch(() => {
        if (cancelled) return;
        if (attempt < 3) {
          retryTimer = setTimeout(() => connectOnce(attempt + 1), 600);
        } else {
          setTabConnectionState(targetSessionId, 'FAILED');
        }
      });
    };

    connectOnce(1);
    return () => {
      cancelled = true;
      if (retryTimer) clearTimeout(retryTimer);
    };
  }, [activeProjectKey, activeTabBoundProjectRoot, activeTabMode, activeTabSessionId, getOrOpenTerminalSocket, isElectronTransport, projectRoot, setTabConnectionState]);

  useEffect(() => {
    return () => {
      closeAllSockets();
      disposeAllTerminals();
    };
  }, [closeAllSockets, disposeAllTerminals]);

  const createTab = (mode: TerminalMode = 'host') => {
    const key = activeProjectKeyRef.current;
    const nextNum = (tabCountersByProjectRef.current[key] || (tabsByProjectRef.current[key]?.length || 1)) + 1;
    tabCountersByProjectRef.current[key] = nextNum;
    tabCounterRef.current = nextNum;
    const nextConnState: SandboxPrewarmState = !projectRoot ? 'IDLE' : isElectronTransport ? 'READY' : 'WARMING';
    const nextTab = createTerminalTab(nextNum, nextConnState, mode, projectRoot);
    setTabsByProject((prev) => {
      const next = { ...prev, [key]: [...(prev[key] || []), nextTab] };
      tabsByProjectRef.current = next;
      return next;
    });
    setActiveTabId(nextTab.id, key);
  };

  const switchTab = (tabId: string) => {
    const target = tabs.find((t) => t.id === tabId);
    if (!target) return;
    setActiveTabId(tabId, activeProjectKeyRef.current);
    const runtime = xtermMapRef.current.get(target.sessionId);
    if (runtime) {
      requestAnimationFrame(() => {
        if (runtime.container.clientWidth > 0 && runtime.container.clientHeight > 0) {
          try {
            runtime.fitAddon.fit();
            sendResizeIfChanged(target.sessionId, runtime);
          } catch {
            // ignore
          }
        }
        runtime.term.focus();
      });
    }
  };

  const closeTab = (tabId: string) => {
    const key = activeProjectKeyRef.current;
    const projectTabs = tabsByProjectRef.current[key] || tabs;
    const target = projectTabs.find((t) => t.id === tabId);
    if (!target) return;
    if (projectTabs.length <= 1) {
      const rt = xtermMapRef.current.get(target.sessionId);
      if (rt) {
        rt.term.clear();
        rt.term.focus();
      }
      updateTabById(tabId, (tab) => ({ ...tab, entries: [], command: '', busy: false, virtualCwd: '.' }));
      return;
    }
    activeExecutionByTabRef.current.delete(tabId);
    const remaining = projectTabs.filter((t) => t.id !== tabId);
    setTabsByProject((prev) => {
      const next = { ...prev, [key]: remaining };
      tabsByProjectRef.current = next;
      return next;
    });
    if (effectiveActiveTabId === tabId && remaining[0]) {
      setActiveTabId(remaining[0].id, key);
    }
    const ws = wsMapRef.current.get(target.sessionId);
    if (ws) {
      intentionalCloseSetRef.current.add(ws);
      try {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'close', closeWorker: true }));
        }
        ws.close();
      } catch {
        // ignore close errors
      }
      wsMapRef.current.delete(target.sessionId);
    }
    disposeTabTerminal(target.sessionId);
  };

  const clearEntries = () => {
    const rt = xtermMapRef.current.get(activeSessionIdRef.current);
    if (rt) {
      rt.term.clear();
    }
    setManualEntries([]);
  };

  const focusActiveTerminal = useCallback(() => {
    const rt = xtermMapRef.current.get(activeSessionIdRef.current);
    rt?.term.focus();
  }, []);

  const getActiveTerminalText = useCallback((): string => {
    const rt = xtermMapRef.current.get(activeSessionIdRef.current);
    if (!rt) return '';
    return readXtermBufferText(rt.term);
  }, []);

  const getActiveTerminalTailText = useCallback((maxLines = 40): string => {
    const full = getActiveTerminalText();
    if (!full) return '';
    const lines = full.split(/\r?\n/);
    return lines.slice(-Math.max(1, maxLines)).join('\n');
  }, [getActiveTerminalText]);

  // Clean up active stream on unmount
  useEffect(() => {
    return () => {
      if (activeStreamRef.current) {
        activeStreamRef.current.cancel();
        activeStreamRef.current = null;
      }
    };
  }, []);

  const displayRoot = useMemo(() => normalizeDisplayPath(projectRoot), [projectRoot]);
  const displayCwd = useMemo(() => formatDisplayCwd(displayRoot, virtualCwd), [displayRoot, virtualCwd]);

  const entries = useMemo(
    () => [...manualEntries].slice(-500),
    [manualEntries],
  );

  const append = (label: string, detail: string, commandText?: string): string => {
    const entryId = `terminal-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
    setManualEntries((previous) => [
      ...previous,
      {
        id: entryId,
        timestamp: new Date().toISOString(),
        label,
        detail,
        commandText,
        cwd: displayCwd,
      },
    ].slice(-200));
    return entryId;
  };

  const navigateHistory = (direction: 'up' | 'down') => {
    if (history.length === 0) return;
    if (direction === 'up') {
      const nextIndex = historyIndex === -1 ? history.length - 1 : Math.max(0, historyIndex - 1);
      setHistoryIndex(nextIndex);
      setCommand(history[nextIndex] || '');
    } else {
      if (historyIndex === -1) return;
      const nextIndex = historyIndex + 1;
      if (nextIndex >= history.length) {
        setHistoryIndex(-1);
        setCommand('');
      } else {
        setHistoryIndex(nextIndex);
        setCommand(history[nextIndex] || '');
      }
    }
  };

  const startStreamingWorkerOutput = (serviceId: string | undefined, workerId: string | undefined, targetEntryId: string) => {
    if (activeStreamRef.current) {
      activeStreamRef.current.cancel();
    }
    let cancelled = false;
    let lastStdout = '';
    let lastStderr = '';

    const interval = setInterval(async () => {
      if (cancelled) return;
      try {
        let out = '';
        let err = '';
        let isAlive = true;
        if (typeof window !== 'undefined' && window.electronAPI?.readDeveloperRuntimeServiceOutput && serviceId) {
          const statusRes = await window.electronAPI.readDeveloperRuntimeServiceOutput(serviceId);
          if (statusRes && typeof statusRes === 'object') {
            out = String((statusRes as Record<string, unknown>).stdout || '');
            err = String((statusRes as Record<string, unknown>).stderr || '');
            isAlive = Boolean((statusRes as Record<string, unknown>).isAlive);
          }
        } else if (workerId) {
          const res = await codingFetch(`${runtimeConfig.services.http.baseUrl}/api/coding/supervisor/worker-output?workerId=${encodeURIComponent(workerId)}&workspaceRoot=${encodeURIComponent(projectRoot || '')}`);
          if (res.ok) {
            const statusRes = (await res.json()) as Record<string, unknown>;
            out = String(statusRes.stdout || '');
            err = String(statusRes.stderr || '');
            isAlive = Boolean(statusRes.isAlive);
          }
        }

        if (out !== lastStdout || err !== lastStderr) {
          lastStdout = out;
          lastStderr = err;
          const combined = [out, err].filter(Boolean).join('\n');
          setManualEntries((prev) => {
            const idx = prev.findIndex((e) => e.id === targetEntryId);
            if (idx >= 0) {
              const updated = [...prev];
              updated[idx] = {
                ...updated[idx],
                detail: combined || updated[idx].detail,
              };
              return updated;
            }
            return prev;
          });
        }

        if (!isAlive) {
          cancelled = true;
          clearInterval(interval);
          setActiveServiceId(null);
        }
      } catch {
        // ignore background poll errors
      }
    }, 500);

    activeStreamRef.current = {
      cancel: () => {
        cancelled = true;
        clearInterval(interval);
      },
    };
  };

  const stopActiveService = async () => {
    if (activeStreamRef.current) {
      activeStreamRef.current.cancel();
      activeStreamRef.current = null;
    }
    setActiveServiceId(null);
    if (typeof window !== 'undefined' && window.electronAPI?.stopAllDeveloperRuntimeServices) {
      try {
        await window.electronAPI.stopAllDeveloperRuntimeServices();
      } catch {
        // ignore stop error
      }
    }
    append('[STOP]', 'Terminated running service.', '^C');
  };

  const sendServiceInput = async (stdinText: string) => {
    if (!activeServiceId || typeof window === 'undefined' || !window.electronAPI?.writeDeveloperRuntimeServiceStdin) {
      return false;
    }
    try {
      await window.electronAPI.writeDeveloperRuntimeServiceStdin(activeServiceId, stdinText, true);
      append('[STDIN]', stdinText);
      return true;
    } catch (error) {
      append('[ERROR]', error instanceof Error ? error.message : String(error));
      return false;
    }
  };

  const runCommand = async (rawCommand = command) => {
    const targetTabId = activeTabIdRef.current;
    if (activeExecutionByTabRef.current.has(targetTabId) || busy) return;

    const trimmed = rawCommand.trim();
    if (!trimmed) {
      setCommand('', targetTabId);
      return;
    }

    const executionId = ++executionSeqRef.current;
    activeExecutionByTabRef.current.set(targetTabId, executionId);
    setBusy(true, targetTabId);

    const runRoot = activeTab?.boundProjectRoot || projectRoot;

    const isStale = () => (
      activeExecutionByTabRef.current.get(targetTabId) !== executionId
    );

    setHistory((prev) => (prev[prev.length - 1] === trimmed ? prev : [...prev, trimmed].slice(-50)), targetTabId);
    setHistoryIndex(-1, targetTabId);

    const [rawName = ''] = trimmed.split(/\s+/);
    const name = rawName.toLowerCase();

    try {
      if (name === 'clear' || name === 'cls') {
        if (isStale()) return;
        const rt = xtermMapRef.current.get(activeTab?.sessionId || 'host-shell-1');
        rt?.term.clear();
        setManualEntries([], targetTabId);
        setCommand('', targetTabId);
        return;
      }

      if (!runRoot) {
        throw new Error('Attach a trusted workspace before running terminal commands.');
      }

      let result: unknown = null;
      if (typeof window !== 'undefined' && window.electronAPI?.executeDeveloperTool) {
        result = await window.electronAPI.executeDeveloperTool('execute_workspace_commands', {
          commands: [trimmed],
          workspaceRoot: runRoot,
          projectRoot: runRoot,
          cwd: virtualCwd,
          virtualCwd,
          autoAuthorizeAttachedProject: true,
          userApproved: true,
        });
      } else {
        const tabSessionId = activeTab?.sessionId || 'host-shell-1';
        const ws = await getOrOpenTerminalSocket(tabSessionId, activeTab?.mode || 'host', runRoot);
        if (isStale()) return;
        setCommand('', targetTabId);
        if (xtermMapRef.current.has(tabSessionId)) {
          ws.send(JSON.stringify({ type: 'input', data: `${trimmed}\r` }));
          return;
        }
        const optimisticId = append('', '', trimmed);
        let accStdout = '';
        let accStderr = '';
        const requestId = `term-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

        const donePayload = await new Promise<Record<string, unknown>>((resolve, reject) => {
          const timeoutTimer = window.setTimeout(() => {
            pendingWsRequestsRef.current.delete(requestId);
            reject(new Error('Terminal command timed out waiting for response.'));
          }, 125000);

          pendingWsRequestsRef.current.set(requestId, {
            sessionId: tabSessionId,
            onStdout: (chunk: string) => {
              if (isStale()) return;
              accStdout += stripBootstrapLines(chunk);
              const combined = [accStdout, accStderr].filter(Boolean).join('\n');
              setManualEntries((prev) => prev.map((e) => (e.id === optimisticId ? { ...e, detail: combined } : e)), targetTabId);
            },
            onStderr: (chunk: string) => {
              if (isStale()) return;
              accStderr += stripBootstrapLines(chunk);
              const combined = [accStdout, accStderr].filter(Boolean).join('\n');
              setManualEntries((prev) => prev.map((e) => (e.id === optimisticId ? { ...e, label: accStdout ? '' : '[ERR]', detail: combined } : e)), targetTabId);
            },
            onDone: (payload: Record<string, unknown>) => {
              window.clearTimeout(timeoutTimer);
              resolve(payload);
            },
          });

          ws.send(JSON.stringify({
            type: 'exec',
            requestId,
            command: trimmed,
            cwd: displayCwd,
            sessionId: tabSessionId,
          }));
        });

        if (isStale()) return;

        if (donePayload.processIsolationGate === 'APPCONTAINER_JOB_CONTAINED') {
          setTabConnectionState(tabSessionId, 'READY');
        }
        if (typeof donePayload.cwd === 'string' && donePayload.cwd && projectRoot) {
          const normRoot = normalizeDisplayPath(projectRoot).replace(/\\+$/, '');
          const normCwd = normalizeDisplayPath(donePayload.cwd).replace(/\\+$/, '');
          if (normCwd.toLowerCase() === normRoot.toLowerCase()) {
            setVirtualCwd('.', targetTabId);
          } else if (normCwd.toLowerCase().startsWith(`${normRoot.toLowerCase()}\\`)) {
            setVirtualCwd(normCwd.slice(normRoot.length + 1), targetTabId);
          }
        }
        const finalOut = stripBootstrapLines(typeof donePayload.stdout === 'string' ? donePayload.stdout : accStdout);
        const finalErr = stripBootstrapLines(typeof donePayload.stderr === 'string' ? donePayload.stderr : accStderr);
        const gate = String(donePayload.processIsolationGate || '');
        if (donePayload.ok) {
          const combined = [finalOut, finalErr].filter(Boolean).join('\n');
          setManualEntries((prev) => prev.map((e) => (e.id === optimisticId ? { ...e, label: finalErr && !finalOut ? '[ERR]' : '', detail: combined } : e)), targetTabId);
        } else if (gate === 'BLOCKED') {
          const reason = String(donePayload.reason || finalErr || 'Verified Windows process isolation is required.');
          setManualEntries((prev) => prev.map((e) => (e.id === optimisticId ? {
            ...e,
            label: '[GATE]',
            detail: `Command execution blocked: verified Windows process isolation is required before executing project binaries.\nSecurity status: ${reason}\nHost execution was prevented to preserve workstation isolation (hostFallback: ZERO).`,
          } : e)), targetTabId);
        } else {
          const combined = [finalOut, finalErr || String(donePayload.reason || '')].filter(Boolean).join('\n');
          setManualEntries((prev) => prev.map((e) => (e.id === optimisticId ? { ...e, label: '[ERR]', detail: combined || 'Command failed.' } : e)), targetTabId);
        }
        return;
      }

      if (isStale()) return;

      if (result && typeof result === 'object') {
        const res = result as Record<string, unknown>;
        const ok = Boolean(res.ok);
        const data = (res.data && typeof res.data === 'object' ? res.data : {}) as Record<string, unknown>;
        const error = (res.error && typeof res.error === 'object' ? res.error : null) as Record<string, unknown> | null;

        const results = Array.isArray(data.results) ? (data.results as Array<Record<string, unknown>>) : [];
        const firstResult = results[0] || {};
        const verifiedPreviewUrl = ok ? getVerifiedPreviewUrl(results) : null;
        if (verifiedPreviewUrl) onPreviewReady?.(verifiedPreviewUrl);

        const rawStdout = typeof data.rawStdout === 'string' && data.rawStdout ? data.rawStdout
          : typeof data.stdout === 'string' && data.stdout ? data.stdout
          : typeof firstResult.stdout === 'string' ? firstResult.stdout : '';
        const rawStderr = typeof data.rawStderr === 'string' && data.rawStderr ? data.rawStderr
          : typeof data.stderr === 'string' && data.stderr ? data.stderr
          : typeof firstResult.stderr === 'string' ? firstResult.stderr : '';

        const workerPid = (data.workerPid || data.pid || firstResult.pid) as number | string | undefined;
        const workerId = (data.workerId || firstResult.workerId) as string | undefined;
        const serviceId = (data.serviceId || firstResult.serviceId) as string | undefined;
        const isServerCmd = /\b(?:npm\s+start|npm\s+run\s+dev|npm\s+run\s+start|node\s+server|node\s+app|vite|serve)\b/i.test(trimmed);
        const isService = Boolean(data.serviceStarted || firstResult.serviceStarted || (workerPid && isServerCmd));

        if (ok) {
          const output = [rawStdout, rawStderr].filter(Boolean).join('\n');
          const entryId = append(rawStderr && !rawStdout ? '[ERR]' : '', output, trimmed);
          if (isService && (serviceId || workerId)) {
            if (serviceId) setActiveServiceId(serviceId);
            startStreamingWorkerOutput(serviceId, workerId, entryId);
          }
        } else {
          const errorCode = String(error?.code || data.reasonCode || firstResult.reasonCode || 'COMMAND_FAILED');
          const exitSuffix = typeof firstResult.exitCode === 'number' && firstResult.exitCode !== 0
            ? ` (exit code ${firstResult.exitCode})`
            : '';
          const errorMsg = String(error?.message || data.reason || firstResult.reason || `Command execution failed${exitSuffix}.`);

          if (errorCode === 'PROCESS_ISOLATION_BLOCKED' || errorCode === 'SUPERVISOR_UNAVAILABLE' || errorCode === 'BROKER_UNAVAILABLE') {
            append(
              '[GATE]',
              `Command execution blocked: verified Windows process isolation is required before executing project binaries.\nSecurity status: ${errorMsg}\nHost execution was prevented to preserve workstation isolation (hostFallback: ZERO).`,
              trimmed,
            );
          } else {
            const combinedErr = [rawStdout, rawStderr || errorMsg].filter(Boolean).join('\n');
            append(rawStderr ? '[ERR]' : `[${errorCode}]`, combinedErr || `Command failed with code ${errorCode}`, trimmed);
          }
        }
        return;
      }
    } catch (error) {
      if (!isStale()) {
        append('[ERROR]', error instanceof Error ? error.message : String(error), trimmed);
      }
    } finally {
      const isOwner = activeExecutionByTabRef.current.get(targetTabId) === executionId;
      if (isOwner) {
        activeExecutionByTabRef.current.delete(targetTabId);
        setBusy(false, targetTabId);
        setCommand('', targetTabId);
      }
    }
  };

  useEffect(() => {
    if (typeof window === 'undefined' || window.electronAPI?.executeDeveloperTool) {
      return undefined;
    }
    const handleBeforeUnload = () => {
      const openRoots = Array.from(new Set(
        Object.values(tabsByProjectRef.current)
          .flat()
          .map((t) => t.boundProjectRoot)
          .filter((root): root is string => Boolean(root)),
      ));
      for (const root of openRoots) {
        void codingFetch(`${runtimeConfig.services.http.baseUrl}/api/coding/terminal/close`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ workspaceRoot: root }),
          keepalive: true,
        }).catch(() => undefined);
      }
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
    };
  }, []);

  const interruptRunningCommand = async () => {
    const tabRoot = activeTab?.boundProjectRoot || projectRoot;
    if (!tabRoot) return;
    const targetTabId = activeTabIdRef.current;
    const targetSessionId = activeTab?.sessionId || 'host-shell-1';
    activeExecutionByTabRef.current.delete(targetTabId);
    for (const [reqId, pending] of pendingWsRequestsRef.current.entries()) {
      if (pending.sessionId === targetSessionId) {
        pendingWsRequestsRef.current.delete(reqId);
      }
    }
    setBusy(false, targetTabId);
    const activeWs = wsMapRef.current.get(targetSessionId);
    if (activeWs && activeWs.readyState === WebSocket.OPEN) {
      try {
        activeWs.send(JSON.stringify({ type: 'input', data: '\x03' }));
        xtermMapRef.current.get(targetSessionId)?.term.focus();
        return;
      } catch {
        // Fallback to HTTP interrupt below
      }
    }
    try {
      await codingFetch(`${runtimeConfig.services.http.baseUrl}/api/coding/terminal/interrupt`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workspaceRoot: tabRoot, sessionId: targetSessionId }),
      });
    } catch {
      // Ignore interrupt transport errors
    }
    append('[INTERRUPTED]', '^C', undefined);
  };

  return {
    entries,
    tabs,
    allTabs,
    activeTabId: effectiveActiveTabId,
    activeSessionId: activeTab?.sessionId || 'host-shell-1',
    activeTabMode: activeTab?.mode || 'host',
    lastExitCode: activeTab?.lastExitCode ?? null,
    sandboxState,
    isElectronTransport,
    registerTabContainer,
    focusActiveTerminal,
    getActiveTerminalText,
    getActiveTerminalTailText,
    getRecentTerminalOutput,
    createTab,
    switchTab,
    closeTab,
    clearEntries,
    command,
    setCommand,
    busy,
    activeServiceId,
    runCommand,
    sendServiceInput,
    stopActiveService,
    interruptRunningCommand,
    displayRoot,
    displayCwd,
    virtualCwd,
    history,
    historyIndex,
    navigateHistory,
    copy: async () => {
      const xtermText = getActiveTerminalText();
      if (xtermText) {
        await navigator.clipboard.writeText(xtermText);
        return;
      }
      await navigator.clipboard.writeText(
        entries.map((entry) => (entry.commandText ? `PS ${entry.cwd || displayCwd}> ${entry.commandText}\n${entry.detail}` : `${entry.timestamp} ${entry.label} ${entry.detail}`)).join('\n\n'),
      );
    },
  };
}
