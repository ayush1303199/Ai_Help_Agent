import { useEffect, useMemo, useRef, useState } from 'react';
import { runtimeConfig } from '../../config/runtimeConfig';
import { codingFetch, type CodingActivity } from './codingTransport';
import { loadWorkspaceFileTree, readWorkspaceFile } from './workspaceProjectApi';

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

function resolveNavPath(basePath: string, target: string, defaultRoot: string): string {
  const cleanTarget = target.trim().replace(/^["']|["']$/g, '');
  if (!cleanTarget || cleanTarget === '~') {
    return defaultRoot;
  }

  const normalizedBase = basePath.replace(/\\/g, '/');
  const normalizedTarget = cleanTarget.replace(/\\/g, '/');

  const isWindowsAbsolute = /^[a-zA-Z]:(?:\/|$)/.test(normalizedTarget);
  const isDriveRootRelative = normalizedTarget.startsWith('/') || normalizedTarget.startsWith('\\');

  let drivePrefix = '';
  let segments: string[] = [];

  if (isWindowsAbsolute) {
    drivePrefix = normalizedTarget.slice(0, 2).toUpperCase();
    segments = normalizedTarget.slice(2).split('/').filter(Boolean);
  } else if (isDriveRootRelative) {
    if (/^[a-zA-Z]:/.test(normalizedBase)) {
      drivePrefix = normalizedBase.slice(0, 2).toUpperCase();
    }
    segments = normalizedTarget.split('/').filter(Boolean);
  } else {
    // Relative path from basePath
    if (/^[a-zA-Z]:/.test(normalizedBase)) {
      drivePrefix = normalizedBase.slice(0, 2).toUpperCase();
      segments = normalizedBase.slice(2).split('/').filter(Boolean);
    } else {
      segments = normalizedBase.split('/').filter(Boolean);
    }

    const targetSegments = normalizedTarget.split('/').filter(Boolean);
    for (const seg of targetSegments) {
      if (seg === '.') continue;
      if (seg === '..') {
        if (segments.length > 0) {
          segments.pop();
        }
      } else {
        segments.push(seg);
      }
    }
  }

  // Handle '..' resolution if target was absolute
  if (isWindowsAbsolute || isDriveRootRelative) {
    const resolvedSegments: string[] = [];
    for (const seg of segments) {
      if (seg === '.') continue;
      if (seg === '..') {
        if (resolvedSegments.length > 0) resolvedSegments.pop();
      } else {
        resolvedSegments.push(seg);
      }
    }
    segments = resolvedSegments;
  }

  if (drivePrefix) {
    return segments.length ? `${drivePrefix}\\${segments.join('\\')}` : `${drivePrefix}\\`;
  }
  return segments.length ? segments.join('\\') : '\\';
}

export function useWorkspaceTerminal({
  activity,
  projectRoot,
  projectStatus,
  brokerStatus,
  onSynchronizeBroker,
  onPreviewReady,
}: UseWorkspaceTerminalOptions) {
  const [manualEntries, setManualEntries] = useState<WorkspaceTerminalEntry[]>([]);
  const [command, setCommand] = useState('');
  const [busy, setBusy] = useState(false);
  const [history, setHistory] = useState<string[]>([]);
  const [historyIndex, setHistoryIndex] = useState<number>(-1);
  const [virtualCwd, setVirtualCwd] = useState<string>('.');
  const [activeServiceId, setActiveServiceId] = useState<string | null>(null);

  // Monotonically increasing execution tickets and project identity tracking
  const executionSeqRef = useRef<number>(0);
  const activeExecutionIdRef = useRef<number | null>(null);
  const currentProjectRef = useRef<string | null>(projectRoot);
  const generationRef = useRef<number>(0);
  const activeStreamRef = useRef<{ cancel: () => void } | null>(null);

  // Reset project-specific terminal state when project identity changes
  useEffect(() => {
    if (currentProjectRef.current !== projectRoot) {
      if (activeStreamRef.current) {
        activeStreamRef.current.cancel();
        activeStreamRef.current = null;
      }
      currentProjectRef.current = projectRoot;
      generationRef.current += 1;
      activeExecutionIdRef.current = null;
      setVirtualCwd('.');
      setManualEntries([]);
      setCommand('');
      setBusy(false);
      setHistory([]);
      setHistoryIndex(-1);
      setActiveServiceId(null);
    }
  }, [projectRoot]);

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

  // Terminal displays ONLY user-submitted commands, outputs, errors, and gate notices.
  // Workflow activity is routed exclusively to the main chat UI.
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
    // 1. Duplicate submission guard: cannot start if a command is currently active
    if (activeExecutionIdRef.current !== null || busy) return;

    // 2. Empty input guard: empty/whitespace commands never acquire locks or enter history
    const trimmed = rawCommand.trim();
    if (!trimmed) {
      setCommand('');
      return;
    }

    // 3. Acquire ticket-based execution ownership
    const executionId = ++executionSeqRef.current;
    activeExecutionIdRef.current = executionId;
    setBusy(true);

    // Snapshot generation and project root at command invocation
    const runGeneration = generationRef.current;
    const runRoot = projectRoot;

    const isStale = () => (
      generationRef.current !== runGeneration
      || currentProjectRef.current !== runRoot
      || (activeExecutionIdRef.current !== null && activeExecutionIdRef.current !== executionId)
    );

    // Record into history
    setHistory((prev) => (prev[prev.length - 1] === trimmed ? prev : [...prev, trimmed].slice(-50)));
    setHistoryIndex(-1);

    const [rawName = '', ...arguments_] = trimmed.split(/\s+/);
    const argument = arguments_.join(' ');
    const name = rawName.toLowerCase();

    try {
      // Clear command handling (guaranteed lifecycle with or without project attachment)
      if (name === 'clear' || name === 'cls') {
        if (isStale()) return;
        setManualEntries([]);
        setCommand('');
        return;
      }

      // Directory navigation (cd / chdir / set-location)
      if (name === 'cd' || name === 'chdir' || name === 'set-location') {
        if (isStale()) return;
        const newCwd = resolveNavPath(displayCwd, argument, displayRoot);
        append('', '', trimmed);
        setVirtualCwd(newCwd);
        setCommand('');
        return;
      }

      // Built-in inspection commands
      if (name === 'pwd') {
        if (isStale()) return;
        append('[PATH]', displayCwd, trimmed);
        setCommand('');
        return;
      }

      if (name === 'echo') {
        if (isStale()) return;
        append('', argument, trimmed);
        setCommand('');
        return;
      }

      if (!projectRoot) {
        throw new Error('Attach a trusted workspace before using inspection commands.');
      }

      if (name === 'status') {
        if (isStale()) return;
        append('[STATUS]', `Project ${projectStatus || 'unknown'} · broker ${brokerStatus} · shell execution blocked unless isolation is verified.`, trimmed);
        setCommand('');
        return;
      }

      if (name === 'tree') {
        if (isStale()) return;
        const result = await loadWorkspaceFileTree();
        if (isStale()) return;
        const paths: string[] = [];
        const collectPaths = (nodes: Awaited<ReturnType<typeof loadWorkspaceFileTree>>['nodes']) => {
          for (const node of nodes) {
            paths.push(`${node.type === 'directory' ? '📁' : '📄'} ${node.path}`);
            if (node.children) collectPaths(node.children);
          }
        };
        collectPaths(result.nodes);
        const shown = paths.slice(0, 200);
        append('[TREE]', `${paths.length} authorized workspace entries${result.truncated ? ' (bounded preview)' : ''}:\n${shown.join('\n')}${paths.length > shown.length ? `\n… ${paths.length - shown.length} more entries omitted` : ''}`, trimmed);
        setCommand('');
        return;
      }

      if (name === 'cat') {
        if (isStale()) return;
        const targetPath = argument.trim();
        if (!targetPath) {
          throw new Error('Usage: cat <workspace-relative-file>');
        }
        const file = await readWorkspaceFile(targetPath);
        if (isStale()) return;
        append(`[CAT ${file.path}]`, file.content.slice(0, 16000) || '(empty file)', trimmed);
        setCommand('');
        return;
      }

      if (name === 'verify-routes') {
        if (isStale()) return;
        const latest = activity.slice().reverse().find((item) => (
          'event' in item && /verif|route|integration/i.test(`${item.activityType} ${item.action.tool}`)
        ));
        const result = latest && 'event' in latest ? latest.result : undefined;
        append('[VERIFY:STATIC_WIRING]', result?.executionStatus
          ? `Latest recorded result: ${result.executionStatus}${result.exitCode !== undefined ? ` (exit ${result.exitCode ?? 'not run'})` : ''}. No generated project code was run by this command.`
          : 'No route verification result is recorded. This read-only command does not execute project code or claim live reachability.', trimmed);
        setCommand('');
        return;
      }

      if (name === 'resync-broker') {
        if (isStale()) return;
        append('[BROKER]', 'Trusted broker synchronization requested.', trimmed);
        await onSynchronizeBroker();
        setCommand('');
        return;
      }

      if (trimmed === 'npm run' || trimmed === 'npm') {
        if (isStale()) return;
        let pkgContent = '';
        try {
          if (typeof window !== 'undefined' && window.electronAPI?.readDeveloperFile) {
            const res = await window.electronAPI.readDeveloperFile('package.json');
            pkgContent = typeof res === 'string' ? res : res?.content || '';
          } else {
            const res = await readWorkspaceFile('package.json');
            pkgContent = res?.content || '';
          }
        } catch (pkgErr: unknown) {
          if (isStale()) return;
          const err = pkgErr as Record<string, unknown> | null;
          if (err?.code === 'ENOENT' || String(err?.message || '').includes('not found')) {
            append('[NPM]', 'npm ERR! code ENOENT\nA package.json file was not found in the workspace root.', trimmed);
            setCommand('');
            return;
          }
          if (err?.code === 'EACCES') {
            append('[NPM]', 'npm ERR! code EACCES\nPermission denied reading package.json.', trimmed);
            setCommand('');
            return;
          }
          if (err?.status === 403 || err?.code === 'EAUTH') {
            append('[NPM]', 'npm ERR! code EAUTH\nAuthentication or authorization failure reading package.json.', trimmed);
            setCommand('');
            return;
          }
          append('[NPM]', `npm ERR! code EREAD\nFailed to read package.json: ${String(err?.message || pkgErr)}`, trimmed);
          setCommand('');
          return;
        }

        if (isStale()) return;

        let parsed: Record<string, unknown>;
        try {
          parsed = JSON.parse(pkgContent) as Record<string, unknown>;
        } catch (parseErr: unknown) {
          append('[NPM]', `npm ERR! code EJSONPARSE\nJSON.parse error: Invalid package.json: ${parseErr instanceof Error ? parseErr.message : String(parseErr)}`, trimmed);
          setCommand('');
          return;
        }

        const scripts = parsed?.scripts as Record<string, string> | undefined;
        if (!scripts || typeof scripts !== 'object' || Object.keys(scripts).length === 0) {
          append('[NPM]', 'no scripts configured in package.json', trimmed);
          setCommand('');
          return;
        }

        const scriptLines = Object.entries(scripts)
          .map(([scriptName, scriptCmd]) => `  ${scriptName}\n    ${scriptCmd}`)
          .join('\n');
        append('[NPM]', `Lifecycle scripts included in ${String(parsed?.name || 'project')}:\n${scriptLines}`, trimmed);
        setCommand('');
        return;
      }

      let result: unknown = null;
      if (typeof window !== 'undefined' && window.electronAPI?.executeDeveloperTool) {
        result = await window.electronAPI.executeDeveloperTool('execute_workspace_commands', {
          commands: [trimmed],
          workspaceRoot: projectRoot,
          projectRoot,
          cwd: virtualCwd,
          virtualCwd,
          autoAuthorizeAttachedProject: true,
          userApproved: true,
        });
      } else {
        // Web Browser transport: dispatch to backend HTTP endpoint
        const response = await codingFetch(`${runtimeConfig.services.http.baseUrl}/api/coding/broker/workspace/commands`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            commands: [trimmed],
            workspaceRoot: projectRoot,
            projectRoot,
            cwd: virtualCwd,
            virtualCwd,
          }),
        });
        if (!response.ok) {
          let errData: Record<string, unknown> | null = null;
          try {
            errData = (await response.json()) as Record<string, unknown>;
          } catch {
            // ignore non-json response body
          }
          const errorObj = (errData?.error || errData?.detail || {}) as Record<string, unknown>;
          const errorMsg = String(errorObj?.message || errData?.message || `Command request failed with HTTP ${response.status}.`);
          const errorCode = String(errorObj?.code || errData?.code || 'HTTP_ERROR');
          result = {
            ok: false,
            error: {
              code: errorCode,
              message: errorMsg,
            },
            data: {
              executed: false,
              processIsolationGate: 'BLOCKED',
              hostFallback: 'ZERO',
              reason: errorMsg,
            },
          };
        } else {
          result = await response.json();
        }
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
          const errorCode = String(error?.code || data.reasonCode || 'COMMAND_FAILED');
          const errorMsg = String(error?.message || data.reason || 'Command execution failed.');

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
      const isOwner = activeExecutionIdRef.current === executionId;
      if (isOwner) {
        activeExecutionIdRef.current = null;
      }
      const projectChanged = generationRef.current !== runGeneration || currentProjectRef.current !== runRoot;
      if (isOwner && !projectChanged) {
        setBusy(false);
        setCommand('');
      }
    }
  };

  return {
    entries,
    command,
    setCommand,
    busy,
    activeServiceId,
    runCommand,
    sendServiceInput,
    stopActiveService,
    displayRoot,
    displayCwd,
    virtualCwd,
    history,
    historyIndex,
    navigateHistory,
    copy: async () =>
      navigator.clipboard.writeText(
        entries.map((entry) => (entry.commandText ? `PS ${entry.cwd || displayCwd}> ${entry.commandText}\n${entry.detail}` : `${entry.timestamp} ${entry.label} ${entry.detail}`)).join('\n\n'),
      ),
  };
}
