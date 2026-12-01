import React, { useEffect, useRef, useState } from 'react';
import type { CodingActivity } from './codingTransport';
import { useWorkspaceTerminal, type WorkspaceTerminalEntry } from './useWorkspaceTerminal';

export interface BuildTerminalTranscriptOptions {
  entries: WorkspaceTerminalEntry[];
  displayCwd?: string;
  displayRoot?: string;
  activeCommand?: string;
}

export function buildTerminalTranscript(options: BuildTerminalTranscriptOptions): string {
  const lines: string[] = [
    'Windows PowerShell 5.1',
    'Copyright (C) Microsoft Corporation. All rights reserved.',
    '',
  ];

  const fallbackPath = options.displayCwd || options.displayRoot || 'C:\\workspace';

  for (const entry of options.entries) {
    if (entry.commandText !== undefined) {
      const entryPath = entry.cwd || fallbackPath;
      lines.push(`PS ${entryPath}> ${entry.commandText}`);
      if (entry.detail) {
        lines.push(entry.detail);
      }
      lines.push('');
    } else {
      const timeStr = entry.timestamp ? `${new Date(entry.timestamp).toLocaleTimeString()} ` : '';
      lines.push(`${timeStr}${entry.label} ${entry.detail}`);
      lines.push('');
    }
  }

  const activePath = options.displayCwd || options.displayRoot || 'C:\\workspace';
  const activeCmd = options.activeCommand || '';
  lines.push(activeCmd ? `PS ${activePath}> ${activeCmd}` : `PS ${activePath}>`);

  return lines.join('\n');
}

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
  const copyTimeoutRef = useRef<number | null>(null);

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

    const transcript = buildTerminalTranscript({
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
          <span className="text-[11px] font-semibold text-slate-400 tracking-wide uppercase">PowerShell</span>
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

      {/* Interactive Terminal Body (Full height scroll region with native copy & paste) */}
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
                {entry.detail && (
                  <pre
                    className={`mt-1 whitespace-pre-wrap break-words select-text font-mono ${
                      entry.label === '[ERROR]'
                        ? 'text-rose-400'
                        : entry.label === '[GATE]'
                          ? 'text-amber-300/90'
                          : 'text-slate-300'
                    }`}
                  >
                    {entry.detail}
                  </pre>
                )}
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
    </section>
  );
}
