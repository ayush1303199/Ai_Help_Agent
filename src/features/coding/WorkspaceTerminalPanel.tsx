import React, { useEffect, useRef, useState } from 'react';
import type { CodingActivity } from './codingTransport';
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

    void (async () => {
      try {
        const [{ Terminal }, { FitAddon }] = await Promise.all([
          import('@xterm/xterm'),
          import('@xterm/addon-fit'),
          import('@xterm/xterm/css/xterm.css'),
        ]);
        if (cancelled || !xtermContainerRef.current) return;

        const term = new Terminal({
          cursorBlink: true,
          convertEol: false,
          scrollback: 5000,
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
      if (termInstance) {
        termInstance.dispose();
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

  // Auto-focus input on mount
  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  // Auto-refocus input whenever command finishes running or entries update (only if user is not selecting text)
  useEffect(() => {
    if (!terminal.busy) {
      const selection = window.getSelection();
      if (!selection || selection.toString().length === 0) {
        inputRef.current?.focus();
      }
    }
  }, [terminal.busy, terminal.entries.length]);

  // Auto-scroll output container to bottom when entries arrive or command runs
  useEffect(() => {
    if (outputRef.current) {
      outputRef.current.scrollTop = outputRef.current.scrollHeight;
    }
  }, [terminal.entries, terminal.command, terminal.busy]);

  const handleContainerClick = (e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest('button, a')) return;
    const selection = window.getSelection();
    if (selection && selection.toString().length > 0) return;
    inputRef.current?.focus();
  };

  // Enable pasting anywhere in the terminal directly into the active command input
  const handlePaste = (e: React.ClipboardEvent) => {
    if (document.activeElement !== inputRef.current) {
      e.preventDefault();
      const text = e.clipboardData.getData('text');
      if (text) {
        terminal.setCommand((prev) => prev + text);
        inputRef.current?.focus();
      }
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      void terminal.runCommand();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      terminal.navigateHistory('up');
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      terminal.navigateHistory('down');
    } else if (e.ctrlKey && e.key === 'c' && !window.getSelection()?.toString()) {
      // Ctrl+C with no selected text cancels current command input line and stops running services (matching PowerShell behavior)
      e.preventDefault();
      terminal.setCommand('');
      void terminal.stopActiveService();
    } else if (e.ctrlKey && e.key === 'a' && !terminal.command && outputRef.current) {
      // Ctrl+A when input is empty selects the entire terminal output so the user can easily copy everything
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
    const transcript = ptyText || buildTerminalTranscript({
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
      <div className="flex items-center justify-between px-3 py-1.5 border-b border-slate-800/80 bg-[#10131c] text-xs select-none shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-[11px] font-semibold text-slate-400 tracking-wide uppercase">
            {ptyMode ? 'ConPTY TTY' : 'PowerShell'}
          </span>
          {ptyError && (
            <span className="text-[10px] text-rose-400 truncate max-w-[200px]" title={ptyError}>
              {ptyError}
            </span>
          )}
          {copyStatus === 'copied' && (
            <span
              role="status"
              aria-live="polite"
              className="text-[10px] px-1.5 py-0.5 rounded text-emerald-400 bg-emerald-950/60 border border-emerald-800/60"
            >
              Transcript copied
            </span>
          )}
          {copyStatus === 'error' && (
            <span
              role="alert"
              aria-live="assertive"
              className="text-[10px] px-1.5 py-0.5 rounded text-rose-400 bg-rose-950/60 border border-rose-800/60"
            >
              Clipboard access denied
            </span>
          )}
        </div>
        <div className="flex items-center gap-1.5">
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

      {ptyMode ? (
        <div className="flex-1 min-h-0 min-w-0 bg-[#080a0f] flex flex-col relative">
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
      ) : (
        <div
          ref={outputRef}
        aria-live="polite"
        className="flex-1 min-h-0 min-w-0 overflow-y-auto overflow-x-hidden p-3 text-[12px] leading-relaxed text-slate-200 cursor-text selection:bg-sky-700/40 select-text terminal-scrollbar"
        onClick={(e) => {
          if ((e.target as HTMLElement).closest('button, a')) return;
          const selection = window.getSelection();
          if (selection && selection.toString().length > 0) return;
          inputRef.current?.focus();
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

          // Activity / Workflow events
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

        {/* 3. Live Active Prompt Line (always at end of output, matching PowerShell) */}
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
        </div>
      )}
    </section>
  );
}
