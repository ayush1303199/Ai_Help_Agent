export interface DeveloperDiffFile {
  path: string;
  sourcePath?: string;
  operation: 'create' | 'modify' | 'delete' | 'rename' | 'delete_directory';
  lines: string[];
}

export function parseUnifiedDiff(content: string): DeveloperDiffFile[] {
  const lines = content
    .replace(/^\uFEFF/, '')
    .replace(/^```(?:diff|patch)?\s*/i, '')
    .replace(/\s*```$/, '')
    .split(/\r?\n/);
  const files: DeveloperDiffFile[] = [];
  type DiffBuilder = { oldPath: string | null; newPath: string | null; renameFrom: string | null; renameTo: string | null; directoryDelete: string | null; lines: string[] };
  let current: DiffBuilder | null = null;
  const decodePath = (value: string | null, prefix: 'a' | 'b') => {
    if (!value || value === '/dev/null') return null;
    return value.startsWith(`${prefix}/`) ? value.slice(2) : value;
  };
  const newFile = (): DiffBuilder => ({ oldPath: null, newPath: null, renameFrom: null, renameTo: null, directoryDelete: null, lines: [] });
  const activeFile = () => {
    if (!current) current = newFile();
    return current;
  };
  const emitCurrent = () => {
    if (!current) return;
    const oldPath = current.renameFrom || decodePath(current.oldPath, 'a');
    const newPath = current.renameTo || decodePath(current.newPath, 'b');
    if (!oldPath && newPath && isSafeRelativePath(newPath)) {
      files.push({ path: newPath.replace(/\\/g, '/'), operation: 'create', lines: current.lines });
    } else if (oldPath && !newPath && isSafeRelativePath(oldPath)) {
      files.push({ path: oldPath.replace(/\\/g, '/'), operation: 'delete', lines: current.lines });
    } else if (oldPath && newPath && isSafeRelativePath(oldPath) && isSafeRelativePath(newPath)) {
      const operation = oldPath === newPath ? 'modify' : 'rename';
      files.push({
        path: newPath.replace(/\\/g, '/'),
        sourcePath: operation === 'rename' ? oldPath.replace(/\\/g, '/') : undefined,
        operation,
        lines: current.lines,
      });
    }
    current = null;
  };

  for (const line of lines) {
    if (/^diff --git /.test(line)) {
      emitCurrent();
      current = newFile();
      continue;
    }
    const directoryDelete = line.match(/^\*\*\* Delete Directory: (.+)$/);
    if (directoryDelete) {
      emitCurrent();
      const file = newFile();
      file.directoryDelete = directoryDelete[1].trim();
      const relative = file.directoryDelete;
      if (isSafeRelativePath(relative)) files.push({ path: relative.replace(/\\/g, '/'), operation: 'delete_directory', lines: [] });
      current = null;
      continue;
    }
    const oldHeader = line.match(/^--- (.+?)(?:\t.*)?$/);
    if (oldHeader) {
      if (current && current.oldPath !== null) emitCurrent();
      activeFile().oldPath = oldHeader[1].trim().replace(/^["']|["']$/g, '');
      continue;
    }
    const newHeader = line.match(/^\+\+\+ (.+?)(?:\t.*)?$/);
    if (newHeader) {
      activeFile().newPath = newHeader[1].trim().replace(/^["']|["']$/g, '');
      continue;
    }
    const renameFrom = line.match(/^rename from (.+)$/);
    if (renameFrom) {
      activeFile().renameFrom = renameFrom[1].trim();
      continue;
    }
    const renameTo = line.match(/^rename to (.+)$/);
    if (renameTo) {
      activeFile().renameTo = renameTo[1].trim();
      continue;
    }
    if (current && (
      line.startsWith('@@')
      || line.startsWith('+')
      || line.startsWith('-')
      || line.startsWith(' ')
      || line === '\\ No newline at end of file'
    )) {
      current.lines.push(line);
    }
  }
  emitCurrent();
  return files;
}

function isSafeRelativePath(value: string) {
  const normalized = value.replace(/\\/g, '/');
  return Boolean(normalized)
    && !normalized.startsWith('/')
    && !/^[A-Za-z]:/.test(normalized)
    && !normalized.split('/').some((segment) => segment === '..' || segment === '.' || !segment || segment.includes(':') || /[. ]$/.test(segment));
}

export function validateUnifiedFile(lines: string[], original: string) {
  const source = original ? original.split(/\r?\n/) : [];
  let sourceIndex = 0;
  const hunkIndexes = lines.flatMap((line, index) => line.startsWith('@@') ? [index] : []);
  if (!hunkIndexes.length) return false;

  for (const hunkIndex of hunkIndexes) {
    const match = lines[hunkIndex].match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/);
    if (!match) return false;
    const oldStart = Number(match[1]);
    const oldCount = match[2] === undefined ? 1 : Number(match[2]);
    const newCount = match[4] === undefined ? 1 : Number(match[4]);
    const start = oldCount === 0 ? oldStart : oldStart - 1;
    if (start < sourceIndex || start > source.length) return false;
    sourceIndex = start;
    let consumed = 0;
    let produced = 0;

    for (const line of lines.slice(hunkIndex + 1)) {
      if (line.startsWith('@@')) break;
      if (line.startsWith(' ')) {
        if (source[sourceIndex] !== line.slice(1)) return false;
        sourceIndex += 1;
        consumed += 1;
        produced += 1;
      } else if (line.startsWith('-')) {
        if (source[sourceIndex] !== line.slice(1)) return false;
        sourceIndex += 1;
        consumed += 1;
      } else if (line.startsWith('+')) {
        produced += 1;
      }
    }
    const isPureNewFileHunk = source.length === 0 && oldStart === 0 && oldCount === 0 && consumed === 0 && produced > 0;
    if (oldCount !== consumed) return false;
    if (newCount !== produced && !isPureNewFileHunk) return false;
  }
  return true;
}

export function isUnifiedDiffResponse(content: string) {
  if (/^\s*NO_CHANGES\s*$/i.test(content)) return true;
  return parseUnifiedDiff(content).some((file) => file.operation === 'delete_directory'
    || (file.operation === 'rename' && file.lines.length === 0)
    || file.lines.some((line) => /^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/.test(line)));
}

export function createUnvalidatedSuggestion(content: string) {
  const suggestion = content.trim().slice(0, 4000);
  const body = suggestion
    ? (suggestion.includes('```')
        ? suggestion
        : `\`\`\`${/(?:^|\n)(?:---\s|@@\s)/.test(suggestion) ? 'diff' : ''}\n${suggestion}\n\`\`\``)
    : 'The model returned no usable text suggestion.';
  return [
    'No validated diff was generated, so no proposal was created or applied.',
    '',
    '**Unvalidated model suggestion (not a proposal):**',
    body,
  ].join('\n');
}

export interface NoChangesContext {
  filesRead: Array<{ path: string; content?: string }>;
  status?: string;
  agentTaskState?: {
    status?: string;
    originalRequest?: string;
    nextAction?: {
      tool?: string;
      reason?: string;
      expectedEvidence?: string[] | string;
    } | null;
  } | null;
}

export function formatNoChangesMessage(context: NoChangesContext): { message: string; turnState: 'completed' | 'blocked' } {
  const status = context.status || context.agentTaskState?.status || (context.filesRead.length > 0 ? 'NO_DEFECT_FOUND' : 'INSUFFICIENT_EVIDENCE');
  const filesList = context.filesRead.map((f) => f.path).filter(Boolean);
  const nextAction = context.agentTaskState?.nextAction;
  const expectedEvidence = Array.isArray(nextAction?.expectedEvidence)
    ? nextAction.expectedEvidence.join(', ')
    : (nextAction?.expectedEvidence || '');

  if (status === 'NO_DEFECT_FOUND') {
    const inspectedText = filesList.length > 0
      ? ` No defects were found in the inspected evidence (${filesList.join(', ')}).`
      : ' No defects were found in the inspected evidence.';
    return {
      message: `I inspected the relevant project context, but could not identify a safe change to propose.${inspectedText}`,
      turnState: 'completed',
    };
  }

  if (status === 'INSUFFICIENT_EVIDENCE') {
    const missingPart = expectedEvidence ? ` Missing evidence: ${expectedEvidence}.` : '';
    const nextStepPart = nextAction?.reason ? ` Next step: ${nextAction.reason}.` : '';
    return {
      message: `I inspected the relevant project context, but could not identify a safe change to propose. Evidence is insufficient to verify the requested outcome.${missingPart}${nextStepPart}`,
      turnState: 'blocked',
    };
  }

  if (status === 'INVESTIGATION_INCOMPLETE') {
    const nextStepPart = nextAction?.reason ? ` Next step: ${nextAction.reason}.` : '';
    const missingPart = expectedEvidence ? ` Expected evidence: ${expectedEvidence}.` : '';
    return {
      message: `I inspected the relevant project context, but could not identify a safe change to propose. Investigation remains incomplete.${nextStepPart}${missingPart}`,
      turnState: 'blocked',
    };
  }

  if (status === 'BLOCKED' || status === 'NEEDS_APPROVAL') {
    const reasonPart = nextAction?.reason ? ` Reason: ${nextAction.reason}.` : '';
    return {
      message: `I inspected the relevant project context, but could not identify a safe change to propose. Progress is blocked by execution gate or approval policy.${reasonPart}`,
      turnState: 'blocked',
    };
  }

  const fileDetails = filesList.length > 0 ? ` Inspected files: ${filesList.join(', ')}.` : '';
  return {
    message: `I inspected the relevant project context, but could not identify a safe change to propose.${fileDetails}`,
    turnState: 'blocked',
  };
}

export interface ParsedDiffHunk {
  id: string;
  filePath: string;
  sourcePath?: string;
  operation: DeveloperDiffFile['operation'];
  hunkIndex: number;
  header: string;
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  lines: string[];
  additions: number;
  deletions: number;
}

export interface SelectiveUnifiedDiffResult {
  rawDiff: string;
  acceptedFiles: number;
  acceptedHunks: number;
  totalHunks: number;
}

const HUNK_HEADER_RE = /^@@\s+-(\d+)(?:,(\d+))?\s+\+(\d+)(?:,(\d+))?\s+@@(.*)$/;

function buildHunkId(filePath: string, hunkIndex: number): string {
  return `${filePath}::hunk_${hunkIndex}`;
}

export function parseDiffHunks(files: DeveloperDiffFile[]): ParsedDiffHunk[] {
  const result: ParsedDiffHunk[] = [];
  for (const file of files) {
    if (!file || !file.path || file.operation === 'delete_directory') {
      continue;
    }

    const lines = Array.isArray(file.lines) ? file.lines : [];
    let currentHunk: ParsedDiffHunk | null = null;
    let hunkIndex = 0;

    const flushHunk = () => {
      if (!currentHunk) return;
      result.push(currentHunk);
      currentHunk = null;
    };

    for (const line of lines) {
      const match = line.match(HUNK_HEADER_RE);
      if (match) {
        flushHunk();
        const oldStart = Number.parseInt(match[1], 10);
        const oldCount = match[2] !== undefined ? Number.parseInt(match[2], 10) : 1;
        const newStart = Number.parseInt(match[3], 10);
        const newCount = match[4] !== undefined ? Number.parseInt(match[4], 10) : 1;
        currentHunk = {
          id: buildHunkId(file.path, hunkIndex),
          filePath: file.path,
          sourcePath: file.sourcePath,
          operation: file.operation,
          hunkIndex,
          header: line,
          oldStart,
          oldCount,
          newStart,
          newCount,
          lines: [],
          additions: 0,
          deletions: 0,
        };
        hunkIndex += 1;
        continue;
      }

      // Skip diff metadata headers preceding hunks
      if (
        !currentHunk &&
        (line.startsWith('diff --git ') ||
          line.startsWith('--- ') ||
          line.startsWith('+++ ') ||
          line.startsWith('index ') ||
          line.startsWith('new file mode ') ||
          line.startsWith('deleted file mode ') ||
          line.startsWith('rename from ') ||
          line.startsWith('rename to '))
      ) {
        continue;
      }

      if (!currentHunk) {
        // Synthesize a fallback hunk when diff lines lack explicit @@ headers
        currentHunk = {
          id: buildHunkId(file.path, hunkIndex),
          filePath: file.path,
          sourcePath: file.sourcePath,
          operation: file.operation,
          hunkIndex,
          header: file.operation === 'create' ? '@@ -0,0 +1,1 @@' : '@@ -1,1 +1,1 @@',
          oldStart: file.operation === 'create' ? 0 : 1,
          oldCount: 0,
          newStart: file.operation === 'delete' ? 0 : 1,
          newCount: 0,
          lines: [],
          additions: 0,
          deletions: 0,
        };
        hunkIndex += 1;
      }

      currentHunk.lines.push(line);
      if (line.startsWith('+') && !line.startsWith('+++')) {
        currentHunk.additions += 1;
      } else if (line.startsWith('-') && !line.startsWith('---')) {
        currentHunk.deletions += 1;
      }
    }

    flushHunk();
  }
  return result;
}

export function buildSelectiveUnifiedDiff(
  files: DeveloperDiffFile[],
  rejectedHunkIds: ReadonlySet<string>,
): SelectiveUnifiedDiffResult {
  const allHunks = parseDiffHunks(files);
  const chunks: string[] = [];
  let acceptedFiles = 0;
  let acceptedHunks = 0;

  for (const file of files) {
    if (!file || !file.path || file.operation === 'delete_directory') {
      continue;
    }
    const fileHunks = allHunks.filter((h) => h.filePath === file.path);
    const keptHunks = fileHunks.filter((h) => !rejectedHunkIds.has(h.id));
    if (keptHunks.length === 0) {
      continue;
    }

    acceptedFiles += 1;
    acceptedHunks += keptHunks.length;

    const srcPath = file.sourcePath || file.path;
    chunks.push(`diff --git a/${srcPath} b/${file.path}`);
    if (file.operation === 'create') {
      chunks.push('new file mode 100644');
      chunks.push('--- /dev/null');
      chunks.push(`+++ b/${file.path}`);
    } else if (file.operation === 'delete') {
      chunks.push('deleted file mode 100644');
      chunks.push(`--- a/${srcPath}`);
      chunks.push('+++ /dev/null');
    } else {
      if (file.operation === 'rename' && file.sourcePath) {
        chunks.push(`rename from ${file.sourcePath}`);
        chunks.push(`rename to ${file.path}`);
      }
      chunks.push(`--- a/${srcPath}`);
      chunks.push(`+++ b/${file.path}`);
    }

    let cumulativeDelta = 0;
    for (const hunk of keptHunks) {
      const match = hunk.header.match(HUNK_HEADER_RE);
      const suffix = match ? match[5] : '';
      let actualOldCount = 0;
      let actualNewCount = 0;
      for (const line of hunk.lines) {
        if (line.startsWith('\\')) continue;
        if (line.startsWith('+')) {
          actualNewCount += 1;
        } else if (line.startsWith('-')) {
          actualOldCount += 1;
        } else {
          actualOldCount += 1;
          actualNewCount += 1;
        }
      }
      const oldCount = hunk.lines.length > 0 ? actualOldCount : hunk.oldCount;
      const newCount = hunk.lines.length > 0 ? actualNewCount : hunk.newCount;
      const adjustedNewStart =
        file.operation === 'create'
          ? Math.max(1, hunk.newStart)
          : file.operation === 'delete'
            ? 0
            : Math.max(1, hunk.oldStart + cumulativeDelta);

      chunks.push(`@@ -${hunk.oldStart},${oldCount} +${adjustedNewStart},${newCount} @@${suffix}`);
      chunks.push(...hunk.lines);
      cumulativeDelta += newCount - oldCount;
    }
  }

  return {
    rawDiff: chunks.join('\n'),
    acceptedFiles,
    acceptedHunks,
    totalHunks: allHunks.length,
  };
}

/**
 * Generates a single-file unified diff between original and edited text with 3 lines of context.
 */
export function createUnifiedDiffFromStrings(
  filePath: string,
  originalText: string,
  updatedText: string,
): string {
  const cleanPath = String(filePath || '').replace(/\\/g, '/').replace(/^\.\//, '');
  if (!cleanPath || originalText === updatedText) return '';

  const oldLines = originalText.replace(/\r\n?/g, '\n').split('\n');
  const newLines = updatedText.replace(/\r\n?/g, '\n').split('\n');

  let prefix = 0;
  const minLen = Math.min(oldLines.length, newLines.length);
  while (prefix < minLen && oldLines[prefix] === newLines[prefix]) {
    prefix += 1;
  }

  let oldEnd = oldLines.length;
  let newEnd = newLines.length;
  while (oldEnd > prefix && newEnd > prefix && oldLines[oldEnd - 1] === newLines[newEnd - 1]) {
    oldEnd -= 1;
    newEnd -= 1;
  }

  if (prefix >= oldEnd && prefix >= newEnd) return '';

  const ctxBefore = Math.max(0, prefix - 3);
  const oldAfterEnd = Math.min(oldLines.length, oldEnd + 3);
  const newAfterEnd = Math.min(newLines.length, newEnd + 3);

  const oldStart = ctxBefore + 1;
  const newStart = ctxBefore + 1;
  const oldCount = oldAfterEnd - ctxBefore;
  const newCount = newAfterEnd - ctxBefore;

  const hunkLines: string[] = [
    `diff --git a/${cleanPath} b/${cleanPath}`,
    `--- a/${cleanPath}`,
    `+++ b/${cleanPath}`,
    `@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`,
  ];

  for (let i = ctxBefore; i < prefix; i += 1) {
    hunkLines.push(` ${oldLines[i]}`);
  }
  for (let i = prefix; i < oldEnd; i += 1) {
    hunkLines.push(`-${oldLines[i]}`);
  }
  for (let i = prefix; i < newEnd; i += 1) {
    hunkLines.push(`+${newLines[i]}`);
  }
  for (let i = oldEnd; i < oldAfterEnd; i += 1) {
    hunkLines.push(` ${oldLines[i]}`);
  }

  return `${hunkLines.join('\n')}\n`;
}

