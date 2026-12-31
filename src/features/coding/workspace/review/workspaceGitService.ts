/**
 * Workspace Git Service & Inspection Module
 * 
 * Independent service for inspecting git status, diffs, branches, and commit status.
 * Handles graceful fallbacks when git inspection is unavailable (e.g. Windows process
 * isolation or greenfield projects without git init).
 */

import type { DeveloperDiffFile } from '../../codingDiff';
import { parseUnifiedDiff } from '../../codingDiff';
import { runtimeConfig } from '../../../../config/runtimeConfig';
import { codingFetch } from '../../codingTransport';

export interface GitInspectionResult {
  source: 'git' | 'proposal' | 'empty' | 'blocked';
  rawDiff: string;
  files: DeveloperDiffFile[];
  summary: {
    totalAdditions: number;
    totalDeletions: number;
    filesCount: number;
  };
  isGitRepo?: boolean;
  error?: string | null;
  statusMessage?: string;
  projectRoot?: string | null;
  requestId?: number;
}

export interface GitServiceOptions {
  scope?: 'uncommitted' | 'staged';
  projectRoot?: string | null;
  worktreePath?: string | null;
  proposal?: {
    files?: DeveloperDiffFile[];
    raw?: string;
    envelope?: {
      diffPreview?: string;
    };
  } | null;
}

/**
 * Calculates line addition and deletion counts from diff lines.
 */
export function calculateDiffStats(lines: string[]): { additions: number; deletions: number } {
  let additions = 0;
  let deletions = 0;

  for (const line of lines) {
    if (line.startsWith('+') && !line.startsWith('+++')) {
      additions += 1;
    } else if (line.startsWith('-') && !line.startsWith('---')) {
      deletions += 1;
    }
  }

  return { additions, deletions };
}

const inFlightGitDiffByKey = new Map<string, Promise<Response>>();

function fetchGitDiffDeduped(url: string): Promise<Response> {
  const existing = inFlightGitDiffByKey.get(url);
  if (existing) return existing.then((res) => res.clone());
  const req = codingFetch(url).finally(() => {
    inFlightGitDiffByKey.delete(url);
  });
  inFlightGitDiffByKey.set(url, req);
  return req.then((res) => res.clone());
}

/**
 * Inspects project working tree changes:
 * 1. Queries window.electronAPI.inspectDeveloperGit('diff')
 * 2. If blocked or unavailable, falls back to active proposal diff
 * 3. Parses unified diff into structured file objects with stats
 */
export async function inspectWorkspaceDiff(options: GitServiceOptions = {}): Promise<GitInspectionResult> {
  const { proposal, scope } = options;
  const hasProjectRoot = typeof options.projectRoot === 'string' && options.projectRoot.trim().length > 0;
  let rawDiff = '';
  let source: 'git' | 'proposal' | 'empty' | 'blocked' = 'empty';
  let error: string | null = null;
  let statusMessage = '';

  // If user requested staged changes, report honestly that staged diff is not available
  if (scope === 'staged') {
    return {
      source: 'blocked',
      rawDiff: '',
      files: [],
      summary: { totalAdditions: 0, totalDeletions: 0, filesCount: 0 },
      error: 'Staged diff (--cached) is unavailable under verified process isolation.',
      statusMessage: 'Staged changes inspection is not supported by the read-only security policy.',
    };
  }

  // 1. Attempt Git Inspection through Electron IPC or Backend HTTP (browser mode)
  let gitInspectionSucceeded = false;
  let detectedIsGitRepo: boolean | undefined = undefined;
  if (hasProjectRoot) {
    try {
      if (typeof window !== 'undefined' && window.electronAPI?.inspectDeveloperGit) {
        const res = await window.electronAPI.inspectDeveloperGit('diff');
        if (res && typeof res.stdout === 'string') {
          gitInspectionSucceeded = true;
          detectedIsGitRepo = true;
          if (res.stdout.trim().length > 0) {
            rawDiff = res.stdout;
            source = 'git';
            statusMessage = 'Actual Git working tree diff';
          } else {
            source = 'empty';
            statusMessage = 'Working tree clean (no uncommitted Git changes)';
          }
        }
      } else {
        const params = new URLSearchParams({ projectRoot: String(options.projectRoot) });
        if (options.worktreePath) params.set('worktreePath', options.worktreePath);
        const diffUrl = `${runtimeConfig.services.http.baseUrl}/api/coding/git-diff?${params.toString()}`;
        const res = await fetchGitDiffDeduped(diffUrl);
        if (res.ok) {
          const data = (await res.json()) as {
            ok?: boolean;
            isGitRepo?: boolean;
            rawDiff?: string;
          };
          if (data && data.ok) {
            gitInspectionSucceeded = true;
            detectedIsGitRepo = Boolean(data.isGitRepo);
            if (!data.isGitRepo) {
              source = 'empty';
              statusMessage = 'This workspace folder is not a Git repository.';
            } else if (typeof data.rawDiff === 'string' && data.rawDiff.trim().length > 0) {
              rawDiff = data.rawDiff;
              source = 'git';
              statusMessage = 'Actual Git working tree diff';
            } else {
              source = 'empty';
              statusMessage = 'Working tree clean (no uncommitted Git changes)';
            }
          }
        }
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return {
          source: 'empty',
          rawDiff: '',
          files: [],
          summary: { totalAdditions: 0, totalDeletions: 0, filesCount: 0 },
          error: null,
          statusMessage: 'Git diff refresh superseded.',
          isGitRepo: detectedIsGitRepo,
        };
      }
      error = err instanceof Error ? err.message : String(err);
      // Git inspection was blocked or failed
    }
  }

  // 2. Fallback to Proposal diff only when Git inspection could not run or was blocked
  if (!gitInspectionSucceeded) {
    const proposalDiff = proposal?.envelope?.diffPreview || proposal?.raw;
    if (proposalDiff && proposalDiff.trim().length > 0) {
      rawDiff = proposalDiff;
      source = 'proposal';
      statusMessage = hasProjectRoot
        ? 'Proposal diff preview (Git inspection unavailable on host)'
        : 'Proposal diff preview (workspace attachment is pending)';
    } else {
      source = hasProjectRoot ? 'blocked' : 'empty';
      statusMessage = hasProjectRoot
        ? error || 'Git inspection unavailable'
        : 'Attach a project before inspecting Git changes.';
    }
  }

  // 3. Parse files from diff or proposal.files
  let files: DeveloperDiffFile[] = [];
  if (rawDiff) {
    files = parseUnifiedDiff(rawDiff);
  } else if (!gitInspectionSucceeded && proposal?.files && proposal.files.length > 0) {
    files = proposal.files;
    source = 'proposal';
    statusMessage = 'Proposal diff preview (Git inspection unavailable on host)';
  }

  // 4. Compute aggregate stats
  let totalAdditions = 0;
  let totalDeletions = 0;

  for (const file of files) {
    const stats = calculateDiffStats(file.lines);
    totalAdditions += stats.additions;
    totalDeletions += stats.deletions;
  }

  return {
    source,
    rawDiff,
    files,
    summary: {
      totalAdditions,
      totalDeletions,
      filesCount: files.length,
    },
    isGitRepo: detectedIsGitRepo,
    error,
    statusMessage,
    projectRoot: options.projectRoot || null,
  };
}

/**
 * Inspects short status (status --short)
 */
export async function inspectWorkspaceGitStatus(projectRoot?: string | null): Promise<{ files: string[]; isGitRepo: boolean; error?: string | null }> {
  if (typeof projectRoot !== 'string' || projectRoot.trim().length === 0) {
    return { files: [], isGitRepo: false, error: 'Attach a project before inspecting Git status.' };
  }
  try {
    if (typeof window !== 'undefined' && window.electronAPI?.inspectDeveloperGit) {
      const res = await window.electronAPI.inspectDeveloperGit('status');
      if (res && typeof res.stdout === 'string') {
        const lines = res.stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
        return { files: lines, isGitRepo: true };
      }
    }
  } catch (err) {
    return { files: [], isGitRepo: false, error: err instanceof Error ? err.message : String(err) };
  }
  return { files: [], isGitRepo: false };
}
