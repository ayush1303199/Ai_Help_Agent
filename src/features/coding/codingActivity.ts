export type CodingActivityType =
  | 'SEARCHING'
  | 'READING_FILE'
  | 'DISCOVERING_REPOSITORY'
  | 'INSPECTING_SYMBOL'
  | 'TRACING_CALLER'
  | 'VERIFYING'
  | 'INSPECTING_DATABASE'
  | 'TOOL'
  | 'PROPOSAL';

export type CodingActivityStatus =
  | 'STARTED'
  | 'PROGRESS'
  | 'COMPLETED'
  | 'PASSED'
  | 'FAILED'
  | 'SKIPPED'
  | 'UNVERIFIED'
  | 'CANCELLED'
  | 'BLOCKED'
  | 'UNCERTAIN'
  | 'NOT_ESTABLISHED';

export interface CodingSearchMatchPreview {
  file: string;
  line?: number;
  snippet?: string;
}

export interface CodingActivityResult {
  count?: number;
  matchCount?: number;
  fileCount?: number;
  isRegex?: boolean;
  caseSensitive?: boolean;
  includes?: string[];
  matchPreviews?: CodingSearchMatchPreview[];
  durationMs?: number;
  rowCount?: number;
  lineCount?: number;
  byteSize?: number;
  sourceContextTruncated?: boolean;
  paths?: string[];
  databaseType?: string;
  executionStatus?: string;
  evidenceState?: 'BLOCKED' | 'UNCERTAIN' | 'NOT_ESTABLISHED';
  evidenceIds?: string[];
  exitCode?: number | null;
  command?: string;
  stdout?: string;
  stderr?: string;
  outputPreview?: string;
  detectedUrls?: string[];
  executed?: boolean;
  startLine?: number;
  endLine?: number;
  additions?: number;
  deletions?: number;
  subSteps?: string[];
  checkpointScreenshots?: Array<{ label: string; dataUrl: string }>;
  visualIssues?: Array<{ severity: string; type: string; description: string }>;
}

export interface CodingActivityError {
  code?: string;
  message?: string;
}

export interface CodingActivityEvent {
  event: 'activity_event';
  activityId: string;
  executionId: string;
  taskId?: string;
  sessionId?: string;
  proposalId?: string;
  repairAttempt?: number;
  operationSequence?: number;
  action: {
    tool: string;
    target?: string;
    reason?: string;
    expectedEvidence?: string[];
    startLine?: number;
    endLine?: number;
    command?: string;
  };
  activityType: CodingActivityType;
  status: CodingActivityStatus;
  result?: CodingActivityResult;
  error?: CodingActivityError;
  timestamp: string;
  terminalizedLocally?: boolean;
}

export interface CodingActivityMessage {
  id: string;
  executionId: string;
  phase: string;
  message: string;
  timestamp?: string;
  plan?: Record<string, unknown>;
}

export type CodingActivity = CodingActivityEvent | CodingActivityMessage;

const activityTypes = new Set<CodingActivityType>([
  'SEARCHING',
  'READING_FILE',
  'DISCOVERING_REPOSITORY',
  'INSPECTING_SYMBOL',
  'TRACING_CALLER',
  'VERIFYING',
  'INSPECTING_DATABASE',
  'TOOL',
  'PROPOSAL',
]);

const activityStatuses = new Set<CodingActivityStatus>([
  'STARTED',
  'PROGRESS',
  'COMPLETED',
  'PASSED',
  'FAILED',
  'SKIPPED',
  'UNVERIFIED',
  'CANCELLED',
  'BLOCKED',
  'UNCERTAIN',
  'NOT_ESTABLISHED',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function boundedString(value: unknown, maxLength: number): string | undefined {
  return typeof value === 'string' ? value.slice(0, maxLength) : undefined;
}

function boundedStringArray(value: unknown, limit: number, maxLength: number): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value
    .filter((item): item is string => typeof item === 'string')
    .slice(0, limit)
    .map((item) => item.slice(0, maxLength));
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function nonnegativeInteger(value: unknown): number | undefined {
  const number = finiteNumber(value);
  return number !== undefined && Number.isInteger(number) && number >= 0 ? number : undefined;
}

export function parseCodingActivityEvent(value: unknown): CodingActivityEvent | null {
  if (!isRecord(value) || value.event !== 'activity_event') return null;
  if (
    typeof value.activityId !== 'string'
    || !value.activityId
    || typeof value.executionId !== 'string'
    || !value.executionId
    || !isRecord(value.action)
    || typeof value.action.tool !== 'string'
    || !value.action.tool
    || typeof value.status !== 'string'
    || !activityStatuses.has(value.status as CodingActivityStatus)
    || typeof value.timestamp !== 'string'
    || !value.timestamp
  ) return null;

  const rawType = value.activityType;
  const activityType = typeof rawType === 'string' && activityTypes.has(rawType as CodingActivityType)
    ? rawType as CodingActivityType
    : 'TOOL';
  const result: CodingActivityResult = {};
  const rawResult = isRecord(value.result) ? value.result : null;
  const verificationCompletionEstablished = rawResult?.executed === true
    && (
      rawResult.verified === true
      || rawResult.passed === true
      || (
        rawResult.exitCode === 0
        && !Object.prototype.hasOwnProperty.call(rawResult, 'evidenceState')
      )
    )
    && (rawResult.status === undefined || rawResult.status === 'PASS')
    && (rawResult.executionStatus === undefined || rawResult.executionStatus === 'PASS')
    && (rawResult.ok === undefined || rawResult.ok === true)
    && (rawResult.success === undefined || rawResult.success === true)
    && (rawResult.executionBlocked === undefined || rawResult.executionBlocked === false)
    && (rawResult.cancelled === undefined || rawResult.cancelled === false)
    && (rawResult.timedOut === undefined || rawResult.timedOut === false)
    && !rawResult.error
    && !rawResult.failure;
  const status = activityType === 'VERIFYING'
    && value.status === 'COMPLETED'
    && !verificationCompletionEstablished
    ? 'UNVERIFIED'
    : value.status as CodingActivityStatus;
  if (rawResult) {
    const count = nonnegativeInteger(rawResult.count);
    const rowCount = nonnegativeInteger(rawResult.rowCount);
    const lineCount = nonnegativeInteger(rawResult.lineCount);
    const byteSize = nonnegativeInteger(rawResult.byteSize);
    const exitCode = rawResult.exitCode === null
      ? null
      : (typeof rawResult.exitCode === 'number' && Number.isInteger(rawResult.exitCode)
        ? rawResult.exitCode
        : undefined);
    if (count !== undefined) result.count = count;
    if (rowCount !== undefined) result.rowCount = rowCount;
    if (lineCount !== undefined) result.lineCount = lineCount;
    if (byteSize !== undefined) result.byteSize = byteSize;
    if (rawResult.sourceContextTruncated === true) result.sourceContextTruncated = true;
    if (rawResult.exitCode === null || exitCode !== undefined) result.exitCode = exitCode ?? null;
    if (typeof rawResult.executed === 'boolean') result.executed = rawResult.executed;
    const paths = boundedStringArray(rawResult.paths, 40, 300);
    const evidenceIds = boundedStringArray(rawResult.evidenceIds, 20, 160);
    if (paths) result.paths = paths;
    if (evidenceIds) result.evidenceIds = evidenceIds;
    result.databaseType = boundedString(rawResult.databaseType, 80);
    result.executionStatus = boundedString(rawResult.executionStatus, 80);
    result.stdout = boundedString(rawResult.stdout, 4000);
    result.stderr = boundedString(rawResult.stderr, 4000);
    const outputPreview = boundedString(rawResult.outputPreview, 800);
    if (outputPreview) result.outputPreview = outputPreview;
    const detectedUrls = boundedStringArray(rawResult.detectedUrls, 8, 300)?.filter(
      (u) => /^https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?(?:\/.*)?$/i.test(u),
    );
    if (detectedUrls && detectedUrls.length > 0) result.detectedUrls = detectedUrls;
    if (['BLOCKED', 'UNCERTAIN', 'NOT_ESTABLISHED'].includes(String(rawResult.evidenceState))) {
      result.evidenceState = rawResult.evidenceState as CodingActivityResult['evidenceState'];
    }
    result.command = boundedString(rawResult.command, 300);
    const resultStartLine = nonnegativeInteger(rawResult.startLine) ?? nonnegativeInteger(rawResult.start_line);
    const resultEndLine = nonnegativeInteger(rawResult.endLine) ?? nonnegativeInteger(rawResult.end_line);
    if (resultStartLine !== undefined) result.startLine = resultStartLine;
    if (resultEndLine !== undefined) result.endLine = resultEndLine;
    const resultAdditions = nonnegativeInteger(rawResult.additions);
    const resultDeletions = nonnegativeInteger(rawResult.deletions);
    if (resultAdditions !== undefined) result.additions = resultAdditions;
    if (resultDeletions !== undefined) result.deletions = resultDeletions;
    const subSteps = boundedStringArray(rawResult.subSteps, 12, 180);
    if (subSteps && subSteps.length > 0) result.subSteps = subSteps;
    if (Array.isArray(rawResult.checkpointScreenshots)) {
      const shots = rawResult.checkpointScreenshots
        .filter((s): s is Record<string, unknown> => isRecord(s) && typeof s.dataUrl === 'string' && s.dataUrl.startsWith('data:image/'))
        .slice(0, 6)
        .map((s) => ({
          label: boundedString(s.label, 60) || 'Checkpoint',
          dataUrl: String(s.dataUrl),
        }));
      if (shots.length > 0) result.checkpointScreenshots = shots;
    }
    if (Array.isArray(rawResult.visualIssues)) {
      const issues = rawResult.visualIssues
        .filter((v): v is Record<string, unknown> => isRecord(v))
        .slice(0, 6)
        .map((v) => ({
          severity: boundedString(v.severity, 20) || 'medium',
          type: boundedString(v.type, 40) || 'layout',
          description: boundedString(v.description, 200) || '',
        }))
        .filter((v) => Boolean(v.description));
      if (issues.length > 0) result.visualIssues = issues;
    }
    const matchCount = nonnegativeInteger(rawResult.matchCount);
    const fileCount = nonnegativeInteger(rawResult.fileCount);
    if (matchCount !== undefined) result.matchCount = matchCount;
    if (fileCount !== undefined) result.fileCount = fileCount;
    if (rawResult.isRegex === true) result.isRegex = true;
    if (rawResult.caseSensitive === true) result.caseSensitive = true;
    const includesList = boundedStringArray(rawResult.includes, 4, 48);
    if (includesList && includesList.length > 0) result.includes = includesList;
    if (Array.isArray(rawResult.matchPreviews)) {
      const previews: CodingSearchMatchPreview[] = [];
      for (const entry of rawResult.matchPreviews) {
        if (!isRecord(entry)) continue;
        const file = boundedString(entry.file, 200);
        if (!file) continue;
        const line = nonnegativeInteger(entry.line);
        const snippet = boundedString(entry.snippet, 140);
        previews.push({
          file,
          ...(line !== undefined && line >= 1 ? { line } : {}),
          ...(snippet ? { snippet } : {}),
        });
        if (previews.length >= 5) break;
      }
      if (previews.length > 0) result.matchPreviews = previews;
    }
    const rawDurationMs = nonnegativeInteger(rawResult.durationMs);
    if (rawDurationMs !== undefined) result.durationMs = rawDurationMs;
  }

  const error = isRecord(value.error) ? {
    code: boundedString(value.error.code, 100),
    message: boundedString(value.error.message, 500),
  } : undefined;
  const expectedEvidence = boundedStringArray(value.action.expectedEvidence, 8, 240);
  const actionStartLine = nonnegativeInteger(value.action.startLine) ?? nonnegativeInteger(value.action.start_line);
  const actionEndLine = nonnegativeInteger(value.action.endLine) ?? nonnegativeInteger(value.action.end_line);
  const actionCommand = boundedString(value.action.command, 300);
  const action = {
    tool: value.action.tool.slice(0, 120),
    target: boundedString(value.action.target, 300),
    reason: boundedString(value.action.reason, 500),
    expectedEvidence,
    ...(actionStartLine !== undefined ? { startLine: actionStartLine } : {}),
    ...(actionEndLine !== undefined ? { endLine: actionEndLine } : {}),
    ...(actionCommand ? { command: actionCommand } : {}),
  };
  const timestamp = value.timestamp.slice(0, 40);
  return {
    event: 'activity_event',
    activityId: value.activityId.slice(0, 200),
    executionId: value.executionId.slice(0, 200),
    taskId: boundedString(value.taskId, 200),
    sessionId: boundedString(value.sessionId, 200),
    proposalId: boundedString(value.proposalId, 200),
    repairAttempt: nonnegativeInteger(value.repairAttempt),
    operationSequence: nonnegativeInteger(value.operationSequence),
    action,
    activityType,
    status,
    result: rawResult ? result : undefined,
    error,
    timestamp,
    terminalizedLocally: false,
  };
}

const terminalStatuses = new Set<CodingActivityStatus>([
  'COMPLETED',
  'PASSED',
  'FAILED',
  'SKIPPED',
  'UNVERIFIED',
  'CANCELLED',
  'BLOCKED',
  'UNCERTAIN',
  'NOT_ESTABLISHED',
]);

function lifecycleRank(status: CodingActivityStatus): number {
  if (status === 'STARTED') return 0;
  if (status === 'PROGRESS') return 1;
  return 2;
}

function isOlderActivity(existing: CodingActivityEvent, incoming: CodingActivityEvent): boolean {
  if (lifecycleRank(incoming.status) < lifecycleRank(existing.status)) return true;
  if (existing.operationSequence !== undefined && incoming.operationSequence !== undefined) {
    if (incoming.operationSequence !== existing.operationSequence) {
      return incoming.operationSequence < existing.operationSequence;
    }
  }
  const existingTime = Date.parse(existing.timestamp);
  const incomingTime = Date.parse(incoming.timestamp);
  if (Number.isFinite(existingTime) && Number.isFinite(incomingTime) && incomingTime !== existingTime) {
    return incomingTime < existingTime;
  }
  if (incoming.status === existing.status) return true;
  return lifecycleRank(incoming.status) <= lifecycleRank(existing.status);
}

export function upsertCodingActivity(
  current: CodingActivity[],
  activity: CodingActivity,
  currentExecutionId?: string,
): CodingActivity[] {

  if (currentExecutionId && activity.executionId && activity.executionId !== currentExecutionId) {
    return current;
  }
  if (!('event' in activity)) {
    const existingIndex = current.findIndex(
      (item) => !('event' in item) && item.id === activity.id,
    );
    if (existingIndex < 0) return [...current, activity].slice(-40);
    const updated = [...current];
    updated[existingIndex] = activity;
    return updated.slice(-40);
  }
  const existingIndex = current.findIndex(
    (item) => 'event' in item
      && item.executionId === activity.executionId
      && item.activityId === activity.activityId,
  );
  if (existingIndex < 0) return [...current, activity].slice(-40);
  const existing = current[existingIndex];
  if (!('event' in existing)) return [...current, activity].slice(-40);
  const existingTerminal = terminalStatuses.has(existing.status);
  const incomingTerminal = terminalStatuses.has(activity.status);
  if (existingTerminal) {
    if (!(existing.terminalizedLocally && incomingTerminal && !activity.terminalizedLocally)) {
      return current;
    }
  } else if (isOlderActivity(existing, activity)) {
    return current;
  }
  const updated = [...current];
  updated[existingIndex] = activity;
  return updated.slice(-40);
}

export function finalizeCodingActivities(
  current: CodingActivity[],
  executionId: string,
  status: 'UNVERIFIED',
): CodingActivity[] {

  return current.map((item) => (
    'event' in item
    && item.event === 'activity_event'
    && item.executionId === executionId
    && (item.status === 'STARTED' || item.status === 'PROGRESS')
      ? { ...item, status, terminalizedLocally: true }
      : item
  ));
}
