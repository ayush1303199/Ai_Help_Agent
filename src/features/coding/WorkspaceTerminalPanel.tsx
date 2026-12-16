import React, { useEffect, useRef, useState } from 'react';
import '@xterm/xterm/css/xterm.css';
import type { AgentTerminalEntry, CodingActivity } from './codingTransport';
import { projectRunKey } from './codingSessionStore';
import { useWorkspaceTerminal } from './useWorkspaceTerminal';
import { buildTerminalTranscript } from './terminalTranscript';
import { parseAnsiSegments } from './terminalAnsi';
import { applyVt100Chunk, createVt100Buffer, type Vt100BufferState } from './terminalVt100';

interface WorkspaceTerminalPanelProps {
  activity: CodingActivity[];
  projectRoot: string | null;
  projectStatus?: string;
  brokerStatus: string;
  onSynchronizeBroker: () => void | Promise<void>;
  onPreviewReady?: (url: string) => void;
  onFixWithAi?: (promptText: string) => void;
  agentTerminalEntries?: AgentTerminalEntry[];
  agentTerminalRunSeq?: number;
  onClearAgentTerminalEntries?: () => void;
  forceAgentTabSignal?: number;
}

export function WorkspaceTerminalPanel(props: WorkspaceTerminalPanelProps) {
  const terminal = useWorkspaceTerminal(props);
  const outputRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [copyStatus, setCopyStatus] = useState<'idle' | 'copied' | 'error'>('idle');
  const [stdinValue, setStdinValue] = useState('');
  const [ptyMode, setPtyMode] = useState<boolean>(false);
  const [ptySessionId, setPtySessionId] = useState<string | null>(null);
  const [ptyBuffer, setPtyBuffer] = useState<Vt100BufferState>(() => createVt100Buffer());
  const [ptyError, setPtyError] = useState<string | null>(null);
  const [xtermActive, setXtermActive] = useState<boolean>(false);
  const ptyScreenRef = useRef<HTMLDivElement>(null);
  const xtermContainerRef = useRef<HTMLDivElement>(null);
  const xtermRef = useRef<import('@xterm/xterm').Terminal | null>(null);
  const ptyRawHistoryRef = useRef<string>('');
  const copyTimeoutRef = useRef<number | null>(null);
  const canUseConPty = Boolean(
    props.projectRoot && typeof window !== 'undefined' && window.electronAPI?.spawnDeveloperPty,
  );
  const useXtermWebSocket = !terminal.isElectronTransport && Boolean(props.projectRoot);
  const [agentTabSelected, setAgentTabSelected] = useState(false);
  const agentEntries = props.agentTerminalEntries || [];
  const hasRunningAgentCmd = agentEntries.some((entry) => entry.status === 'running');
  const agentProjectName = (props.projectRoot || '').split(/[\\/]/).filter(Boolean).pop() || 'workspace';

  useEffect(() => {
    if ((props.agentTerminalRunSeq || 0) > 0) {
      setAgentTabSelected(true);
    }
  }, [props.agentTerminalRunSeq]);

  useEffect(() => {
    if ((props.forceAgentTabSignal || 0) > 0) {
      setAgentTabSelected(true);
    }
  }, [props.forceAgentTabSignal]);

  useEffect(() => {
    if (!ptyMode || !ptySessionId || typeof window === 'undefined') return undefined;
    const unsubData = window.electronAPI?.onDeveloperPtyData?.((evt) => {
      if (evt.sessionId === ptySessionId && evt.data) {
        ptyRawHistoryRef.current = (ptyRawHistoryRef.current + evt.data).slice(-65536);
        setPtyBuffer((prev) => applyVt100Chunk(prev, evt.data));
        try {
          xtermRef.current?.write(evt.data);
        } catch {
          // ignore xterm write errors during teardown
        }
      }
    });
    const unsubExit = window.electronAPI?.onDeveloperPtyExit?.((evt) => {
      if (evt.sessionId === ptySessionId) {
        const exitNotice = `\r\n[ConPTY exited with code ${evt.code}]\r\n`;
        ptyRawHistoryRef.current = (ptyRawHistoryRef.current + exitNotice).slice(-65536);
        setPtyBuffer((prev) => applyVt100Chunk(prev, exitNotice));
        try {
          xtermRef.current?.write(exitNotice);
        } catch {
          // ignore xterm write errors during teardown
        }
        setPtySessionId(null);
      }
    });
    return () => {
      unsubData?.();
      unsubExit?.();
    };
  }, [ptyMode, ptySessionId]);

  useEffect(() => {
    if (!ptyMode || !ptySessionId || typeof window === 'undefined') {
      setXtermActive(false);
      return undefined;
    }
    const isJsdom = /jsdom/i.test(window.navigator?.userAgent || '');
    if (isJsdom || !xtermContainerRef.current) {
      setXtermActive(false);
      return undefined;
    }

    let cancelled = false;
    let resizeObserver: ResizeObserver | null = null;
    let dataDisposable: { dispose: () => void } | null = null;
    let resizeDisposable: { dispose: () => void } | null = null;
    let termInstance: import('@xterm/xterm').Terminal | null = null;
    let webglAddon: import('@xterm/addon-webgl').WebglAddon | null = null;

    void (async () => {
      try {
        const [{ Terminal }, { FitAddon }, { WebglAddon }] = await Promise.all([
          import('@xterm/xterm'),
          import('@xterm/addon-fit'),
          import('@xterm/addon-webgl'),
        ]);
        if (cancelled || !xtermContainerRef.current) return;

        const term = new Terminal({
          cursorBlink: true,
          convertEol: false,
          scrollback: 10000,
          fontSize: 12,
          lineHeight: 1.35,
          fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace',
          theme: {
            background: '#080a0f',
            foreground: '#e2e8f0',
            cursor: '#34d399',
            selectionBackground: '#0369a166',
          },
        });
        const fitAddon = new FitAddon();
        term.loadAddon(fitAddon);
        xtermContainerRef.current.innerHTML = '';
        term.open(xtermContainerRef.current);
        try {
          const wgl = new WebglAddon();
          wgl.onContextLoss(() => {
            if (webglAddon === wgl) webglAddon = null;
            try { wgl.dispose(); } catch { /* ignore */ }
          });
          term.loadAddon(wgl);
          webglAddon = wgl;
        } catch {
          webglAddon = null;
        }
        termInstance = term;
        xtermRef.current = term;

        const safeFit = () => {
          try {
            fitAddon.fit();
            if (term.cols > 0 && term.rows > 0) {
              void window.electronAPI?.resizeDeveloperPty?.({
                sessionId: ptySessionId,
                cols: term.cols,
                rows: term.rows,
              });
            }
          } catch {
            // container might not have layout yet
          }
        };

        if (ptyRawHistoryRef.current) {
          term.write(ptyRawHistoryRef.current);
        }
        dataDisposable = term.onData((data) => {
          void window.electronAPI?.writeDeveloperPty?.({ sessionId: ptySessionId, data });
        });
        resizeDisposable = term.onResize(({ cols, rows }) => {
          void window.electronAPI?.resizeDeveloperPty?.({ sessionId: ptySessionId, cols, rows });
        });
        if (typeof ResizeObserver !== 'undefined') {
          resizeObserver = new ResizeObserver(() => safeFit());
          resizeObserver.observe(xtermContainerRef.current);
        }
        setXtermActive(true);
        requestAnimationFrame(() => {
          if (!cancelled) {
            safeFit();
            term.focus();
          }
        });
      } catch {
        if (!cancelled) {
          setXtermActive(false);
        }
      }
    })();

    return () => {
      cancelled = true;
      resizeObserver?.disconnect();
      dataDisposable?.dispose();
      resizeDisposable?.dispose();
      try { webglAddon?.dispose(); } catch { /* ignore */ }
      webglAddon = null;
      if (termInstance) {
        try { termInstance.dispose(); } catch { /* ignore */ }
      }
      if (xtermRef.current === termInstance) {
        xtermRef.current = null;
      }
      setXtermActive(false);
    };
  }, [ptyMode, ptySessionId]);

  useEffect(() => {
    if (ptyMode && !xtermActive && ptyScreenRef.current) {
      ptyScreenRef.current.scrollTop = ptyScreenRef.current.scrollHeight;
      ptyScreenRef.current.focus();
    }
  }, [ptyMode, xtermActive, ptyBuffer.lines.length]);

  useEffect(() => {
    return () => {
      if (ptySessionId && typeof window !== 'undefined' && window.electronAPI?.closeDeveloperPty) {
        void window.electronAPI.closeDeveloperPty({ sessionId: ptySessionId });
      }
    };
  }, [ptySessionId]);

  const togglePtyMode = async () => {
    setPtyError(null);
    if (ptyMode) {
      if (ptySessionId && window.electronAPI?.closeDeveloperPty) {
        await window.electronAPI.closeDeveloperPty({ sessionId: ptySessionId }).catch(() => undefined);
      }
      ptyRawHistoryRef.current = '';
      setPtySessionId(null);
      setXtermActive(false);
      setPtyMode(false);
      return;
    }
    if (!window.electronAPI?.spawnDeveloperPty) {
      setPtyError('Interactive ConPTY requires attached desktop workspace.');
      return;
    }
    try {
      ptyRawHistoryRef.current = '';
      setPtyBuffer(createVt100Buffer());
      const res = await window.electronAPI.spawnDeveloperPty({ cols: 110, rows: 28 });
      setPtySessionId(res.sessionId);
      setPtyMode(true);
    } catch (err) {
      setPtyError(err instanceof Error ? err.message : String(err));
    }
  };

  const handlePtyKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!ptySessionId || !window.electronAPI?.writeDeveloperPty) return;
    let payload = '';
    if (e.ctrlKey && e.key.toLowerCase() === 'c') {
      if (window.getSelection()?.toString()) return;
      payload = '\x03';
    } else if (e.ctrlKey && e.key.toLowerCase() === 'd') {
      payload = '\x04';
    } else if (e.ctrlKey && e.key.toLowerCase() === 'l') {
      payload = '\x0c';
    } else if (e.key === 'Enter') {
      payload = '\r';
    } else if (e.key === 'Backspace') {
      payload = '\x7f';
    } else if (e.key === 'Tab') {
      payload = '\t';
    } else if (e.key === 'Escape') {
      payload = '\x1b';
    } else if (e.key === 'ArrowUp') {
      payload = '\x1b[A';
    } else if (e.key === 'ArrowDown') {
      payload = '\x1b[B';
    } else if (e.key === 'ArrowRight') {
      payload = '\x1b[C';
    } else if (e.key === 'ArrowLeft') {
      payload = '\x1b[D';
    } else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      payload = e.key;
    }
    if (payload) {
      e.preventDefault();
      void window.electronAPI.writeDeveloperPty({ sessionId: ptySessionId, data: payload });
    }
  };

  useEffect(() => {
    return () => {
      if (copyTimeoutRef.current !== null) {
        window.clearTimeout(copyTimeoutRef.current);
      }
    };
  }, []);

  const userScrolledUpRef = useRef(false);

  const handleOutputScroll = () => {
    const el = outputRef.current;
    if (!el) return;
    userScrolledUpRef.current = el.scrollHeight - el.scrollTop - el.clientHeight > 32;
  };

  const { focusActiveTerminal } = terminal;
  useEffect(() => {
    const handleProjectRemoving = (event: Event) => {
      const detail = (event as CustomEvent<{ projectRoot?: string }>).detail;
      if (!detail?.projectRoot || !props.projectRoot) return;
      if (projectRunKey(detail.projectRoot) !== projectRunKey(props.projectRoot)) return;
      if (ptySessionId && window.electronAPI?.closeDeveloperPty) {
        void window.electronAPI.closeDeveloperPty({ sessionId: ptySessionId }).catch(() => undefined);
      }
      setPtySessionId(null);
      setPtyMode(false);
      setXtermActive(false);
    };
    window.addEventListener('coding:project-removing', handleProjectRemoving);
    return () => window.removeEventListener('coding:project-removing', handleProjectRemoving);
  }, [props.projectRoot, ptySessionId]);

  useEffect(() => {
    if (useXtermWebSocket) {
      focusActiveTerminal();
    } else {
      inputRef.current?.focus({ preventScroll: true });
    }
  }, [useXtermWebSocket, focusActiveTerminal]);

  useEffect(() => {
    if (useXtermWebSocket) return;
    if (!terminal.busy) {
      const selection = window.getSelection();
      if (!selection || selection.toString().length === 0) {
        inputRef.current?.focus({ preventScroll: true });
      }
    }
  }, [useXtermWebSocket, terminal.busy, terminal.entries.length]);

  useEffect(() => {
    if (useXtermWebSocket) return;
    if (outputRef.current && !userScrolledUpRef.current) {
      const sel = window.getSelection();
      if (!sel || sel.toString().length === 0) {
        outputRef.current.scrollTop = outputRef.current.scrollHeight;
      }
    }
  }, [useXtermWebSocket, terminal.entries, terminal.command, terminal.busy]);

  const handleContainerClick = (e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest('button, a')) return;
    if (e.detail >= 2) return;
    const selection = window.getSelection();
    if (selection && selection.toString().length > 0) return;
    if (useXtermWebSocket) {
      terminal.focusActiveTerminal();
    } else {
      inputRef.current?.focus({ preventScroll: true });
    }
  };

  const handlePaste = (e: React.ClipboardEvent) => {
    if (useXtermWebSocket) return;
    if (document.activeElement !== inputRef.current) {
      e.preventDefault();
      const text = e.clipboardData.getData('text');
      if (text) {
        terminal.setCommand((prev) => prev + text);
        inputRef.current?.focus({ preventScroll: true });
      }
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      userScrolledUpRef.current = false;
      void terminal.runCommand();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      terminal.navigateHistory('up');
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      terminal.navigateHistory('down');
    } else if (e.ctrlKey && e.key.toLowerCase() === 'l') {
      e.preventDefault();
      userScrolledUpRef.current = false;
      terminal.clearEntries();
    } else if (e.ctrlKey && e.key.toLowerCase() === 'c') {
      const sel = window.getSelection()?.toString();
      if (sel && sel.length > 0) {
        return;
      }
      e.preventDefault();
      if (terminal.busy) {
        void terminal.interruptRunningCommand();
        return;
      }
      if (terminal.command) {
        terminal.setCommand('');
        return;
      }
      void terminal.stopActiveService();
    } else if (e.ctrlKey && e.key === 'a' && !terminal.command && outputRef.current) {
      e.preventDefault();
      const range = document.createRange();
      range.selectNodeContents(outputRef.current);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
    }
  };

  const handleCopyAll = async (e: React.MouseEvent<HTMLButtonElement>) => {
    e.preventDefault();
    e.stopPropagation();

    const ptyText = ptyMode ? ptyBuffer.lines.join('\n').trimEnd() : '';
    const xtermText = !ptyMode && useXtermWebSocket ? terminal.getActiveTerminalText() : '';
    const transcript = ptyText || xtermText || buildTerminalTranscript({
      entries: terminal.entries,
      displayCwd: terminal.displayCwd,
      displayRoot: terminal.displayRoot,
      activeCommand: terminal.command,
    });

    let success = false;
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        try {
          await navigator.clipboard.writeText(transcript);
          success = true;
        } catch {
          success = false;
        }
      }

      if (!success && typeof document !== 'undefined') {
        const textarea = document.createElement('textarea');
        textarea.value = transcript;
        textarea.setAttribute('readonly', '');
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        textarea.style.pointerEvents = 'none';
        document.body.appendChild(textarea);
        textarea.focus();
        textarea.select();
        try {
          success = document.execCommand('copy');
        } catch {
          success = false;
        } finally {
          document.body.removeChild(textarea);
        }
      }
    } catch {
      success = false;
    }

    setCopyStatus(success ? 'copied' : 'error');
    if (copyTimeoutRef.current !== null) {
      window.clearTimeout(copyTimeoutRef.current);
    }
    copyTimeoutRef.current = window.setTimeout(() => {
      setCopyStatus('idle');
    }, 2500);
  };

  return (
    <section
      aria-label="Integrated workspace terminal"
      className="flex flex-col h-full w-full flex-1 min-h-0 min-w-0 bg-[#0c0e14] text-slate-200 select-text overflow-hidden font-mono"
      onClick={handleContainerClick}
      onPaste={handlePaste}
    >
      {/* Terminal Toolbar */}
      <div className="flex flex-wrap items-center justify-between px-2.5 py-1.5 border-b border-slate-800/80 bg-[#10131c] text-xs select-none shrink-0 gap-x-2 gap-y-1.5">
        <div className="flex items-center gap-1.5 min-w-[220px] max-w-full flex-1 overflow-x-auto">
          {ptyMode ? (
            <span className="text-[11px] font-semibold text-slate-400 tracking-wide uppercase shrink-0">
              ConPTY TTY
            </span>
          ) : (
            <div className="flex items-center gap-1.5 min-w-max" role="tablist" aria-label="Terminal tabs">
              {terminal.tabs.map((tab) => {
                const isActive = !agentTabSelected && tab.id === terminal.activeTabId;
                const isHostTab = tab.mode === 'host';
                return (
                  <div
                    key={tab.id}
                    className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 text-[11px] font-medium transition-colors shrink-0 ${
                      isActive
                        ? isHostTab
                          ? 'border-amber-500/50 bg-slate-800/90 text-slate-100'
                          : 'border-sky-500/40 bg-slate-800/90 text-slate-100'
                        : 'border-slate-800/80 bg-slate-900/60 text-slate-400 hover:text-slate-200 hover:border-slate-700'
                    }`}
                  >
                    <button
                      type="button"
                      role="tab"
                      aria-selected={isActive}
                      onClick={() => {
                        setAgentTabSelected(false);
                        terminal.switchTab(tab.id);
                      }}
                      className="cursor-pointer focus:outline-none whitespace-nowrap inline-flex items-center gap-1.5"
                    >
                      <span>{tab.title}</span>
                      <span
                        title={isHostTab ? 'Unsandboxed local shell — manual use only' : 'AppContainer isolated shell'}
                        className={`rounded px-1 py-0.5 leading-none text-[9px] font-semibold tracking-wider uppercase ${
                          isHostTab
                            ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                            : 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                        }`}
                      >
                        {isHostTab ? 'HOST' : 'SANDBOX'}
                      </span>
                    </button>
                    {terminal.tabs.length > 1 && (
                      <button
                        type="button"
                        aria-label={`Close ${tab.title}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          terminal.closeTab(tab.id);
                        }}
                        className="text-slate-500 hover:text-rose-300 cursor-pointer leading-none ml-0.5"
                      >
                        ×
                      </button>
                    )}
                  </div>
                );
              })}
              <button
                type="button"
                role="tab"
                data-testid="terminal-tab-agent"
                aria-selected={agentTabSelected}
                onClick={() => setAgentTabSelected(true)}
                className={`inline-flex items-center gap-1.5 rounded border px-2 py-0.5 text-[11px] font-medium transition-colors shrink-0 cursor-pointer whitespace-nowrap ${
                  agentTabSelected
                    ? 'border-sky-500/50 bg-slate-800/90 text-slate-100'
                    : 'border-slate-800/80 bg-slate-900/60 text-slate-400 hover:text-slate-200 hover:border-slate-700'
                }`}
                title="Mirrored Coding Agent commands & output (AppContainer isolated)"
              >
                {hasRunningAgentCmd && (
                  <span className="h-1.5 w-1.5 rounded-full bg-sky-400 animate-pulse" />
                )}
                <span>Agent</span>
                <span className="rounded px-1 py-0.5 leading-none text-[8px] font-semibold tracking-wider uppercase bg-sky-500/15 text-sky-300 border border-sky-500/30">
                  APPCONTAINER_JOB_CONTAINED
                </span>
              </button>
              <button
                type="button"
                aria-label="New terminal tab"
                title="New Sandbox Tab (AppContainer isolated)"
                onClick={() => {
                  setAgentTabSelected(false);
                  terminal.createTab('sandbox');
                }}
                className="inline-flex items-center gap-1 rounded border border-emerald-600/50 bg-emerald-950/40 px-1.5 py-0.5 text-[11px] font-semibold text-emerald-300 hover:text-white hover:bg-emerald-800/50 cursor-pointer shrink-0 whitespace-nowrap"
              >
                <span>+</span>
                <span className="rounded px-1 py-0.5 leading-none text-[8px] font-semibold tracking-wider uppercase bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                  SANDBOX
                </span>
              </button>
              {!terminal.isElectronTransport && props.projectRoot && (
                <button
                  type="button"
                  aria-label="New host terminal tab"
                  title="Unsandboxed local shell — manual use only"
                  onClick={() => {
                    setAgentTabSelected(false);
                    terminal.createTab('host');
                  }}
                  className="inline-flex items-center gap-1 rounded border border-amber-500/50 bg-amber-950/40 px-1.5 py-0.5 text-[11px] font-semibold text-amber-300 hover:text-amber-100 hover:bg-amber-800/40 cursor-pointer shrink-0 whitespace-nowrap"
                >
                  <span>+</span>
                  <span className="rounded px-1 py-0.5 leading-none text-[8px] font-semibold tracking-wider uppercase bg-amber-500/20 text-amber-300 border border-amber-500/40">
                    HOST
                  </span>
                </button>
              )}
            </div>
          )}
          {ptyError && (
            <span className="text-[10px] text-rose-400 truncate max-w-[200px]" title={ptyError}>
              {ptyError}
            </span>
          )}
          {copyStatus === 'copied' && (
            <span
              role="status"
              aria-live="polite"
              className="text-[10px] px-1.5 py-0.5 rounded text-emerald-400 bg-emerald-950/60 border border-emerald-800/60 shrink-0 whitespace-nowrap"
            >
              Transcript copied
            </span>
          )}
          {copyStatus === 'error' && (
            <span
              role="alert"
              aria-live="assertive"
              className="text-[10px] px-1.5 py-0.5 rounded text-rose-400 bg-rose-950/60 border border-rose-800/60 shrink-0 whitespace-nowrap"
            >
              Clipboard access denied
            </span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-1.5 shrink-0 max-w-full">
          {!ptyMode && terminal.lastExitCode !== null && (
            <span
              data-testid="terminal-last-exit"
              className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-mono shrink-0 whitespace-nowrap ${
                terminal.lastExitCode === 0
                  ? 'border-emerald-500/30 bg-emerald-950/30 text-emerald-300'
                  : 'border-rose-500/40 bg-rose-950/40 text-rose-300'
              }`}
              title={`Last command exit code: ${terminal.lastExitCode}`}
            >
              exit {terminal.lastExitCode}
            </span>
          )}
          {!ptyMode && terminal.lastExitCode !== null && terminal.lastExitCode !== 0 && props.onFixWithAi && (
            <button
              type="button"
              onClick={() => {
                const tail = terminal.getActiveTerminalTailText(40);
                const prompt = [
                  `Fix the failing command in the workspace terminal (exit code ${terminal.lastExitCode}, cwd: ${terminal.displayCwd}):`,
                  '```text',
                  tail || '(no terminal output captured)',
                  '```',
                ].join('\n');
                props.onFixWithAi?.(prompt);
              }}
              className="rounded border border-sky-500/50 bg-sky-500/15 px-2 py-0.5 text-[10px] font-semibold text-sky-200 hover:bg-sky-500/25 shrink-0 whitespace-nowrap cursor-pointer"
            >
              Fix with AI
            </button>
          )}
          {!ptyMode && props.projectRoot && (
            <span
              className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[10px] font-medium shrink-0 whitespace-nowrap ${
                terminal.busy
                  ? 'border-amber-500/40 bg-amber-950/40 text-amber-300'
                  : terminal.sandboxState === 'WARMING'
                    ? 'border-sky-500/40 bg-sky-950/40 text-sky-300'
                    : terminal.sandboxState === 'FAILED'
                      ? 'border-rose-500/40 bg-rose-950/40 text-rose-300'
                      : 'border-emerald-500/30 bg-emerald-950/30 text-emerald-300'
              }`}
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  terminal.busy
                    ? 'bg-amber-400 animate-pulse'
                    : terminal.sandboxState === 'WARMING'
                      ? 'bg-sky-400 animate-pulse'
                      : terminal.sandboxState === 'FAILED'
                        ? 'bg-rose-400'
                        : 'bg-emerald-400'
                }`}
              />
              {terminal.busy
                ? 'Running...'
                : terminal.sandboxState === 'WARMING'
                  ? 'Connecting...'
                  : terminal.sandboxState === 'FAILED'
                    ? 'Disconnected'
                    : 'Connected'}
            </span>
          )}
          {!ptyMode && (terminal.busy || (useXtermWebSocket && terminal.sandboxState === 'READY')) && (
            <button
              type="button"
              onClick={() => void terminal.interruptRunningCommand()}
              className="rounded border border-rose-500/40 bg-rose-950/30 px-1.5 py-0.5 text-[10px] font-medium text-rose-300 hover:bg-rose-500/20 shrink-0 whitespace-nowrap cursor-pointer"
            >
              Stop (Ctrl+C)
            </button>
          )}
          {ptyMode && ptyBuffer.altScreenActive && (
            <span className="rounded border border-sky-500/40 bg-sky-500/10 px-1.5 py-0.5 text-[10px] text-sky-300">
              Alt-Screen TUI
            </span>
          )}
          {canUseConPty && (
            <button
              type="button"
              onClick={() => void togglePtyMode()}
              title="Toggle native ConPTY / VT100 interactive shell"
              className={`rounded border px-2 py-0.5 text-[10px] font-medium transition-colors ${
                ptyMode
                  ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-200'
                  : 'border-slate-700/60 bg-slate-800/60 text-slate-300 hover:border-sky-500/50'
              }`}
            >
              {ptyMode ? 'Close ConPTY' : 'ConPTY Live'}
            </button>
          )}
          <button
            type="button"
            onClick={handleCopyAll}
            title="Copy complete terminal transcript with prompt paths"
            aria-label="Copy All"
            className="flex items-center gap-1.5 px-2 py-0.5 text-[11px] font-medium text-slate-300 hover:text-white bg-slate-800/60 hover:bg-slate-700/60 active:bg-slate-700 border border-slate-700/60 rounded transition-colors focus:outline-none focus:ring-1 focus:ring-sky-500 cursor-pointer"
          >
            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" />
            </svg>
            <span>Copy All</span>
          </button>
        </div>
      </div>

      {agentTabSelected && (
        <div
          data-testid="agent-terminal-view"
          className="flex-1 min-h-0 min-w-0 bg-[#080a0f] flex flex-col overflow-hidden font-mono text-[12px]"
        >
          <div className="flex items-center justify-between gap-2 border-b border-slate-800/80 bg-[#0d1017] px-3 py-1.5 text-[10px] shrink-0">
            <div className="flex items-center gap-2">
              <span className="font-semibold text-slate-200">Coding Agent Command Mirror</span>
              <span className="rounded border border-sky-500/30 bg-sky-500/15 px-1.5 py-0.5 text-[9px] font-semibold text-sky-300">
                APPCONTAINER_JOB_CONTAINED
              </span>
            </div>
            {agentEntries.length > 0 && props.onClearAgentTerminalEntries && (
              <button
                type="button"
                onClick={props.onClearAgentTerminalEntries}
                className="rounded border border-slate-700 px-2 py-0.5 text-[10px] text-slate-400 hover:bg-slate-800 hover:text-slate-200"
              >
                Clear
              </button>
            )}
          </div>
          <div className="flex-1 min-h-0 overflow-y-auto p-3 space-y-3 terminal-scrollbar select-text">
            {agentEntries.length === 0 ? (
              <div className="rounded border border-dashed border-slate-800 p-4 text-center text-xs text-slate-500">
                Approved Coding Agent commands and their AppContainer output will stream here automatically.
              </div>
            ) : (
              agentEntries.map((entry) => {
                const ansiRe = new RegExp(`${String.fromCharCode(27)}\\[[0-9;?]*[ -/]*[@-~]`, 'g');
                const cleanOut = entry.stdout.replace(ansiRe, '');
                const cleanErr = entry.stderr.replace(ansiRe, '');
                return (
                  <div key={entry.runId} className="space-y-1 border-b border-slate-800/60 pb-2.5 last:border-b-0">
                    <div className="flex items-center gap-1.5 text-slate-100 font-semibold break-all">
                      <span className="text-sky-300 shrink-0">PS {agentProjectName}&gt;</span>
                      <span>{entry.commands.join(' && ') || 'workspace command'}</span>
                    </div>
                    {cleanOut && (
                      <pre className="whitespace-pre-wrap break-words text-[11px] leading-relaxed text-slate-300 pl-2">
                        {cleanOut}
                      </pre>
                    )}
                    {cleanErr && (
                      <pre className="whitespace-pre-wrap break-words text-[11px] leading-relaxed text-rose-300 pl-2">
                        {cleanErr}
                      </pre>
                    )}
                    <div className="flex flex-wrap items-center gap-2 pl-2 text-[10px]">
                      <span
                        className={
                          entry.status === 'running'
                            ? 'text-sky-300'
                            : entry.status === 'passed'
                              ? 'text-emerald-400'
                              : 'text-rose-400'
                        }
                      >
                        [
                        {entry.status === 'running'
                          ? `running · ${entry.isolation}`
                          : `exit ${entry.exitCode ?? 0} · ${entry.status === 'passed' ? 'Passed' : 'Failed'} · ${entry.isolation}`}
                        ]
                      </span>
                      {(entry.detectedUrls || []).map((url) => (
                        <a
                          key={url}
                          href={url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-emerald-300 underline hover:text-emerald-200"
                        >
                          {url}
                        </a>
                      ))}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}
      {ptyMode ? (
        <div className={agentTabSelected ? 'hidden' : 'flex-1 min-h-0 min-w-0 bg-[#080a0f] flex flex-col relative'}>
          <div
            ref={xtermContainerRef}
            data-testid="conpty-xterm-host"
            className={xtermActive ? 'flex-1 min-h-0 min-w-0 p-2 overflow-hidden' : 'hidden'}
          />
          {!xtermActive && (
            <div
              ref={ptyScreenRef}
              tabIndex={0}
              role="textbox"
              aria-label="Interactive ConPTY terminal screen"
              onKeyDown={handlePtyKeyDown}
              onPaste={(event) => {
                if (!ptySessionId || !window.electronAPI?.writeDeveloperPty) return;
                const pasted = event.clipboardData.getData('text');
                if (pasted) {
                  event.preventDefault();
                  void window.electronAPI.writeDeveloperPty({ sessionId: ptySessionId, data: pasted });
                }
              }}
              className="flex-1 min-h-0 min-w-0 overflow-y-auto overflow-x-auto p-3 text-[12px] leading-relaxed text-slate-100 bg-[#080a0f] outline-none focus:ring-1 focus:ring-inset focus:ring-emerald-500/40 font-mono select-text terminal-scrollbar"
            >
              {ptyBuffer.lines.map((lineText, idx) => (
                <div key={idx} className="whitespace-pre min-h-[1.25em]">
                  {parseAnsiSegments(lineText, 'text-slate-200').map((seg, sIdx) => (
                    <span key={sIdx} className={seg.className}>
                      {seg.text}
                    </span>
                  ))}
                  {idx === ptyBuffer.cursorRow && (
                    <span className="inline-block w-1.5 h-3.5 bg-emerald-400/90 align-middle animate-pulse ml-0.5" />
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      ) : useXtermWebSocket ? (
        <div className={agentTabSelected ? 'hidden' : 'flex-1 min-h-0 min-w-0 bg-[#0c0e14] flex flex-col relative overflow-hidden'}>
          {(terminal.allTabs || terminal.tabs).map((tab) => {
            const isActive = tab.id === terminal.activeTabId;
            return (
              <div
                key={tab.id}
                data-testid={`xterm-tab-${tab.sessionId}`}
                data-terminal-project={tab.boundProjectRoot || ''}
                data-terminal-active={isActive ? 'true' : 'false'}
                ref={(el) => terminal.registerTabContainer(tab.sessionId, el)}
                className={isActive ? 'flex-1 min-h-0 min-w-0 p-1.5 overflow-hidden' : 'hidden'}
              />
            );
          })}
        </div>
      ) : (
        <div
          ref={outputRef}
          aria-live="polite"
          className={agentTabSelected ? 'hidden' : 'flex-1 min-h-0 min-w-0 overflow-y-auto overflow-x-hidden p-3 text-[12px] leading-relaxed text-slate-200 cursor-text selection:bg-sky-700/40 select-text terminal-scrollbar'}
          onScroll={handleOutputScroll}
          onClick={(e) => {
            if ((e.target as HTMLElement).closest('button, a')) return;
            if (e.detail >= 2) return;
            const selection = window.getSelection();
            if (selection && selection.toString().length > 0) return;
            inputRef.current?.focus({ preventScroll: true });
          }}
          onPaste={handlePaste}
        >
        {/* Windows PowerShell Welcome Banner */}
        <div className="text-slate-300 select-text mb-3 space-y-0.5 font-mono">
          <div>Windows PowerShell 5.1</div>
          <div>Copyright (C) Microsoft Corporation. All rights reserved.</div>
        </div>

        {/* Streamed Output & Command History */}
        {terminal.entries.map((entry) => {
          if (entry.commandText !== undefined) {
            return (
              <div key={entry.id} className="mt-2 mb-2 select-text font-mono">
                <div className="text-slate-100 font-semibold break-words select-text">
                  <span className="text-slate-300 select-text">PS {entry.cwd || terminal.displayCwd || terminal.displayRoot}&gt;&nbsp;</span>
                  <span className="text-slate-100 select-text">{entry.commandText}</span>
                </div>
                {entry.detail && (() => {
                  const defaultTone = entry.label === '[ERROR]'
                    ? 'text-rose-400'
                    : entry.label === '[GATE]'
                      ? 'text-amber-300/90'
                      : 'text-slate-300';
                  const segments = parseAnsiSegments(entry.detail, defaultTone);
                  return (
                    <pre className="mt-1 whitespace-pre-wrap break-words select-text font-mono">
                      {segments.map((seg, segIdx) => (
                        <span key={segIdx} className={seg.className}>
                          {seg.text}
                        </span>
                      ))}
                    </pre>
                  );
                })()}
              </div>
            );
          }

          return (
            <div key={entry.id} className="mt-1 text-slate-400 break-words select-text font-mono">
              <time className="text-slate-600 select-text mr-2">
                {new Date(entry.timestamp).toLocaleTimeString()}
              </time>
              <span className="font-semibold text-sky-400 mr-2 select-text">{entry.label}</span>
              <span className="text-slate-300 whitespace-pre-wrap select-text">{entry.detail}</span>
            </div>
          );
        })}

        {/* Interactive stdin bar when a background runtime service is active */}
        {terminal.activeServiceId && (
          <form
            className="mt-2 flex items-center gap-2 rounded border border-emerald-500/30 bg-emerald-950/20 px-2 py-1"
            onSubmit={(event) => {
              event.preventDefault();
              const val = stdinValue;
              setStdinValue('');
              void terminal.sendServiceInput(val);
            }}
          >
            <span className="text-[10px] font-semibold uppercase tracking-wider text-emerald-300 shrink-0">
              stdin
            </span>
            <input
              type="text"
              value={stdinValue}
              onChange={(event) => setStdinValue(event.target.value)}
              placeholder="Send input to running process (Enter)…"
              className="flex-1 min-w-0 bg-transparent text-xs text-slate-100 outline-none placeholder:text-slate-500"
            />
            <button
              type="button"
              onClick={() => void terminal.stopActiveService()}
              className="rounded border border-rose-500/40 px-1.5 py-0.5 text-[10px] text-rose-300 hover:bg-rose-500/10 shrink-0"
            >
              Ctrl+C Stop
            </button>
          </form>
        )}

        {/* Live Active Prompt Line */}
        {!terminal.busy && (
        <form
          className="mt-2 flex items-center min-w-0 cursor-text select-text"
          onClick={() => inputRef.current?.focus()}
          onSubmit={(event) => {
            event.preventDefault();
            void terminal.runCommand();
            inputRef.current?.focus();
          }}
        >
          <span
            className="text-slate-300 font-semibold shrink-0 select-text cursor-text"
            onClick={() => inputRef.current?.focus()}
          >
            PS {terminal.displayCwd || terminal.displayRoot}&gt;
          </span>
          <input
            ref={inputRef}
            aria-label="PowerShell command line"
            value={terminal.command}
            onChange={(event) => terminal.setCommand(event.target.value)}
            onKeyDown={handleKeyDown}
            disabled={terminal.busy}
            autoFocus
            spellCheck={false}
            autoComplete="off"
            className="flex-1 min-w-[60px] bg-transparent border-none outline-none text-slate-100 font-mono text-[12px] ml-1.5 p-0 focus:ring-0 focus:outline-none caret-sky-400 select-text"
          />
          <button
            type="submit"
            title="Execute command (Enter)"
            aria-label="Execute command"
            disabled={terminal.busy}
            tabIndex={-1}
            className="sr-only"
          >
            Enter
          </button>
        </form>
        )}
        </div>
      )}
    </section>
  );
}
