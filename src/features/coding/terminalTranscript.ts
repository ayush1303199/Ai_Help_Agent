import type { WorkspaceTerminalEntry } from './useWorkspaceTerminal';

export interface BuildTerminalTranscriptOptions {
  entries: WorkspaceTerminalEntry[];
  displayCwd?: string;
  displayRoot?: string;
  activeCommand?: string;
  unattachedPromptLabel?: string;
  bannerLines?: string[];
}

const DEFAULT_BANNER_LINES = [
  'Windows PowerShell 5.1',
  'Copyright (C) Microsoft Corporation. All rights reserved.',
];

function formatPromptPrefix(currentPath: string | undefined, unattachedLabel: string): string {
  const resolved = (currentPath || '').trim() || unattachedLabel;
  return `PS ${resolved}>`;
}

function formatValidTimestampPrefix(timestamp: string | undefined): string {
  if (!timestamp) return '';
  const parsedTime = new Date(timestamp);
  if (Number.isNaN(parsedTime.getTime())) return '';
  return `${parsedTime.toLocaleTimeString()} `;
}

export function buildTerminalTranscript(options: BuildTerminalTranscriptOptions): string {
  const bannerLines = options.bannerLines ?? DEFAULT_BANNER_LINES;
  const lines: string[] = bannerLines.length > 0 ? [...bannerLines, ''] : [];

  const unattachedLabel = options.unattachedPromptLabel?.trim() || 'no-project';
  const defaultPath = options.displayCwd || options.displayRoot || '';

  for (const entry of options.entries) {
    const normalizedDetail = typeof entry.detail === 'string'
      ? entry.detail.replace(/\r?\n$/, '')
      : '';

    if (entry.commandText !== undefined) {
      const promptPrefix = formatPromptPrefix(entry.cwd || defaultPath, unattachedLabel);
      lines.push(`${promptPrefix} ${entry.commandText}`);
      if (normalizedDetail) {
        lines.push(normalizedDetail);
      }
      lines.push('');
    } else {
      const timeStr = formatValidTimestampPrefix(entry.timestamp);
      const summary = [entry.label, normalizedDetail].filter(Boolean).join(' ');
      if (summary || timeStr) {
        lines.push(`${timeStr}${summary}`.trimEnd());
        lines.push('');
      }
    }
  }

  const activePromptPrefix = formatPromptPrefix(defaultPath, unattachedLabel);
  const activeCmd = options.activeCommand || '';
  lines.push(activeCmd ? `${activePromptPrefix} ${activeCmd}` : activePromptPrefix);

  return lines.join('\n');
}
