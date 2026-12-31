import { runtimeConfig } from '../../config/runtimeConfig.ts';
import {
  readCodingExecutionSettings,
  resolveEffectiveSandboxSettings,
  type CodingExecutionMode,
  type CodingSandboxPreset,
} from './codingExecutionSettings.ts';
import { evaluatePermission } from './permissionPolicy.ts';
import runtimeTestIntentPatterns from '../../../electron/coding-pipeline/projectRuntimeTestIntentPatterns.json' with { type: 'json' };
import {
  parseCodingActivityEvent,
  type CodingActivity,
  type CodingActivityMessage,
} from './codingActivity.ts';

export {
  finalizeCodingActivities,
  parseCodingActivityEvent,
  upsertCodingActivity,
} from './codingActivity.ts';
export type {
  CodingActivity,
  CodingActivityError,
  CodingActivityEvent,
  CodingActivityMessage,
  CodingActivityResult,
  CodingActivityStatus,
  CodingActivityType,
} from './codingActivity';

export function isProjectRuntimeTestRequest(requestText: string): boolean {
  const text = String(requestText || '')
    .trim()
    .replace(/\s*\n+\s*Workspace resolution:\s*(?:UPDATE_AND_INTEGRATE|REPLACE_TARGETS|KEEP_AND_SCAFFOLD)\.?\s*$/i, '')
    .trim()
    .replace(/[.!?]+$/g, '')
    .replace(/\s+/g, ' ');
  if (!text) return false;
  const command = text.replace(/^(?:(?:please|can you|could you|would you|will you)\s+)+/i, '');
  return runtimeTestIntentPatterns.patterns.some((pattern) => (
    new RegExp(pattern, 'i').test(command) || new RegExp(pattern, 'i').test(text)
  ));
}

export function isProjectDependencyRequest(requestText: string): boolean {
  const text = String(requestText || '').trim();
  if (!text) return false;
  return /\b(?:install|download)\s+(?:the\s+)?(?:dependencies|deps|packages?|node_modules)\b/i.test(text)
    || /\b(?:npm|pnpm|yarn|bun)\s+(?:install|i|add)\b/i.test(text);
}

export function isProjectRunOrLaunchRequest(requestText: string): boolean {
  const text = String(requestText || '')
    .trim()
    .replace(/[.!?]+$/g, '')
    .replace(/\s+/g, ' ');
  if (!text) return false;
  const command = text.replace(/^(?:(?:please|can you|could you|would you|will you)\s+)+/i, '');
  return /^(?:run|start|launch|boot|spin\s+up|execute)\s+(?:(?:the|my|this|our)\s+)?(?:attached\s+)?(?:project|app|application|workspace|server)(?:\s+(?:now|please|for\s+me|locally|in\s+dev(?:\s+mode)?))?$/i.test(command)
    || /^(?:run|start|launch|boot|spin\s+up|execute)\s+(?:(?:the|my|this|our)\s+)?(?:attached\s+)?(?:project|app|application|workspace|server)(?:\s+(?:now|please|for\s+me|locally|in\s+dev(?:\s+mode)?))?$/i.test(text)
    || /^(?:build\s+and\s+(?:test|run)|(?:run|start)\s+and\s+test)\s+(?:(?:the|my|this|our)\s+)?(?:attached\s+)?(?:project|app|application|workspace)(?:\s+(?:now|please|for\s+me))?$/i.test(command)
    || /^(?:build\s+and\s+(?:test|run)|(?:run|start)\s+and\s+test)\s+(?:(?:the|my|this|our)\s+)?(?:attached\s+)?(?:project|app|application|workspace)(?:\s+(?:now|please|for\s+me))?$/i.test(text);
}

export function isActionableProjectWorkflowRequest(requestText: string): boolean {
  return isProjectRuntimeTestRequest(requestText)
    || isProjectRunOrLaunchRequest(requestText)
    || isProjectDependencyRequest(requestText);
}

export function latestCodingUserRequest(messages: Array<{ role: 'user' | 'assistant'; content: string }>) {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index].role === 'user') return messages[index].content;
  }
  return '';
}

export function adaptiveCodingIdleTimeoutMs(
  configuredIdleTimeoutMs: number,
  operationTimeoutMs: number,
) {
  return Math.min(
    Math.max(1000, configuredIdleTimeoutMs),
    Math.max(1000, operationTimeoutMs + 10000),
  );
}

export interface CodingReadFile {
  path: string;
  content: string;
}

export interface CodingTransportResult {
  requestId: string;
  content: string;
  proposalRequired: boolean;
  status?: string;
  agentTaskState?: {
    status?: string;
    originalRequest?: string;
    nextAction?: {
      tool?: string;
      reason?: string;
      expectedEvidence?: string[];
    } | null;
  } | null;
  readOnly?: boolean;
  writeRequired?: boolean;
  applyRequired?: boolean;
  approvalRequired?: boolean;
  intent?: string;
  confidence?: string;
  performanceEvidence?: Record<string, unknown> | null;
  plan?: Record<string, unknown>;
  toolCalls: Array<{ name: string; arguments: Record<string, unknown>; round: number }>;
  filesRead: CodingReadFile[];
  filesSearched: string[];
  providerId?: string | null;
  provider?: string | null;
  model?: string | null;
  configuredProviderId?: string | null;
  fallback?: boolean;
  verificationAttempt?: { attemptNumber: number; maxAttempts: number; label: string } | null;
  changedFiles?: Array<{ path: string; additions: number; deletions: number }>;
  durationMs?: number;
}

export interface CodingProviderRecovery {
  state: string;
  classification: string;
  retryable: boolean;
  suggestedAction?: string;
  retryAfterSeconds?: number;
}

export class CodingTransportError extends Error {
  classification?: string;
  category?: string;
  retryable?: boolean;
  suggestedAction?: string;
  providerRecovery?: CodingProviderRecovery;

  constructor(message: string, details: {
    classification?: string;
    category?: string;
    retryable?: boolean;
    suggestedAction?: string;
    providerRecovery?: CodingProviderRecovery;
  }) {
    super(message);
    this.name = 'CodingTransportError';
    this.classification = details.classification;
    this.category = details.category;
    this.retryable = details.retryable;
    this.suggestedAction = details.suggestedAction;
    this.providerRecovery = details.providerRecovery;
  }
}

export type CodingMutationNotification =
  | 'approval_request'
  | 'approval_response'
  | 'patch_applied'
  | 'undo';

export type TeamworkIntegrityMode = 'strict' | 'standard' | 'exploratory';

export type TeamworkRole =
  | 'Sentinel'
  | 'ProjectOrchestrator'
  | 'Explorer'
  | 'Worker'
  | 'Critic'
  | 'Challenger'
  | 'Auditor'
  | 'SuccessAuditor';

export interface TeamworkMilestone {
  id: string;
  title: string;
  role: TeamworkRole;
  readOnly: boolean;
  ownedFiles: string[];
  dependsOn: string[];
  status: string;
}

export interface TeamworkPromptArtifact {
  runId: string;
  goal: string;
  scope: string;
  requirements: string[];
  independentVerificationChecks: string[];
  acceptanceCriteria: string[];
  integrityMode: TeamworkIntegrityMode;
  processIsolationGate: string;
  hostFallback: string;
  approved: boolean;
}

export interface SwarmBoardWorker {
  id: string;
  role: string;
  task: string;
  status: 'pending' | 'running' | 'done' | 'failed' | 'skipped' | string;
  elapsedMs?: number;
  targetPaths?: string[];
}

export interface SwarmBoardEntry {
  seq: number;
  fromWorker: string;
  topic: string;
  content: string;
  createdAt?: number;
}

export interface SwarmBoardEventPayload {
  type: 'swarm_board';
  requestId?: string;
  goal: string;
  status: 'running' | 'completed' | 'failed' | string;
  workers: SwarmBoardWorker[];
  ownership: Record<string, string>;
  entries: SwarmBoardEntry[];
}

export interface ClarificationCardQuestion {
  question: string;
  options: string[];
  isMultiSelect?: boolean;
}

export interface StructuredApprovalCardPayload {
  approvalId: string;
  tool: string;
  action: string;
  risk: string;
  question: string;
  options: Array<{ id: string; label: string }>;
}

export interface ClarificationCardsEventPayload {
  type: 'clarification_cards';
  requestId?: string;
  sessionId?: string;
  toolCallId?: string;
  approvalCard?: StructuredApprovalCardPayload;
  questions: ClarificationCardQuestion[];
}

export interface TeamworkEventPayload {
  type: 'teamwork_event';
  requestId?: string;
  runId: string;
  event: string;
  phase: string;
  status: string;
  activeRole?: TeamworkRole | string;
  message?: string;
  promptArtifact?: TeamworkPromptArtifact;
  requestArtifact?: Record<string, unknown>;
  planArtifact?: { runId: string; milestones: TeamworkMilestone[] };
  progressArtifact?: Record<string, unknown>;
  gates?: Record<string, { passed?: boolean; status?: string; reason?: string }>;
  auditorGate?: { passed?: boolean; status?: string; reason?: string };
  receipts?: Array<{ ok?: boolean; exitCode?: number; isolationMode?: string; hostFallback?: string }>;
  artifacts?: {
    prompt?: TeamworkPromptArtifact;
    request?: Record<string, unknown>;
    plan?: { runId: string; milestones: TeamworkMilestone[] };
    progress?: Record<string, unknown>;
  };
}

export interface CodingDiffPreviewEvent {
  requestId: string;
  filePath?: string;
  diff: string;
  isFinal: boolean;
}

export interface ParsedTestFailure {
  name: string;
  file?: string;
  line?: number;
  message?: string;
}

export interface ParsedTestSummary {
  suite: string;
  passed: number;
  failed: number;
  skipped: number;
  failures: ParsedTestFailure[];
}

export interface AgentTerminalEvent {
  type: 'agent_terminal_event';
  phase: 'start' | 'output' | 'exit';
  requestId?: string;
  sessionId?: string;
  runId: string;
  projectRoot?: string;
  commands?: string[];
  cwd?: string;
  isolation?: string;
  timestamp?: string;
  stream?: 'stdout' | 'stderr';
  chunk?: string;
  exitCode?: number | null;
  status?: string;
  durationMs?: number;
  detectedUrls?: string[];
  parsedTests?: ParsedTestSummary;
}

export interface AgentTerminalEntry {
  runId: string;
  projectRoot: string;
  commands: string[];
  cwd?: string;
  isolation: string;
  stdout: string;
  stderr: string;
  status: 'running' | 'passed' | 'failed';
  exitCode?: number | null;
  durationMs?: number;
  detectedUrls?: string[];
  parsedTests?: ParsedTestSummary;
  startedAt: number;
}

export type BrowserApprovalDecision = 'allow_once' | 'allow_conversation' | 'allow_always' | 'deny';

export interface BrowserSubagentStatusEvent {
  type: 'browser_subagent_status';
  requestId?: string;
  runId: string;
  phase: 'started' | 'blocked' | 'using_browser' | 'thinking' | 'completed' | 'stopped' | 'error';
  label: string;
  url?: string;
  origin?: string;
  stepDetail?: string;
  subSteps?: string[];
}

export interface WaitStatusEvent {
  type: 'wait_status';
  requestId?: string;
  label: string;
  startedAt: number;
}

export interface ThoughtStreamEvent {
  type: 'thought';
  requestId?: string;
  delta: string;
  durationMs?: number;
}

export interface BrowserSubagentFrameEvent {
  type: 'browser_subagent_frame';
  requestId?: string;
  runId: string;
  url: string;
  title: string;
  imageBase64: string;
  viewport: { width: number; height: number };
  cursor: { x: number; y: number; label?: string } | null;
  loadError: string | null;
}

export interface ChecklistStepItem {
  id: string;
  title: string;
  workerLabel?: string;
  status: 'pending' | 'running' | 'done' | 'failed' | 'skipped';
  elapsedMs?: number;
}

export interface ChecklistUpdateEvent {
  type: 'checklist_update';
  requestId?: string;
  steps: ChecklistStepItem[];
}

export interface BrowserApprovalRequestEvent {
  type: 'browser_approval_request';
  approvalId: string;
  requestId?: string;
  runId: string;
  url: string;
  origin: string;
  goal: string;
  kind: 'url_access' | 'preview_server' | 'sql_write';
  command?: string;
}

interface CodingHandlers {
  onStart: (turnId: string, projectRoot: string, scope: string) => void;
  onActivity: (activity: CodingActivity) => void;
  onAgentTerminalEvent?: (event: AgentTerminalEvent) => void;
  onBrowserSubagentStatus?: (event: BrowserSubagentStatusEvent) => void;
  onBrowserSubagentFrame?: (event: BrowserSubagentFrameEvent) => void;
  onBrowserApprovalRequest?: (event: BrowserApprovalRequestEvent) => void;
  onChecklistUpdate?: (event: ChecklistUpdateEvent) => void;
  onThought?: (event: ThoughtStreamEvent) => void;
  onWaitStatus?: (event: WaitStatusEvent) => void;
  onToken: (content: string) => void;
  onDiffPreview?: (preview: CodingDiffPreviewEvent) => void;
  onDone: (result: CodingTransportResult) => void;
  onError: (error: Error) => void;
  onWorkspaceCommandExecution?: (
    commands: string[],
    rationale?: string,
    options?: { preApproved?: boolean; bypassSandbox?: boolean; hostExecutionApproved?: boolean },
  ) => Promise<unknown>;
  onPermissionApprovalRequired?: (prompt: {
    requestId: string;
    command: string;
    commandPrefix?: string;
    tier?: 'SAFE_AUTO_RUN' | 'REQUIRES_APPROVAL' | 'BLOCKED_DESTRUCTIVE';
    sandboxMode?: string;
    reason: string;
    permissionRequest?: Record<string, unknown> | null;
  }) => Promise<'allow_once' | 'allow_conversation' | 'allow_workspace' | 'save_rule' | 'deny'>;
}

interface CodingRequestState {
  requestId: string;
  turnId: string;
  scope: string;
  projectRoot: string;
  handlers: CodingHandlers;
  chunks: string[];
  filesRead: Map<string, string>;
  filesSearched: Set<string>;
  toolCalls: CodingTransportResult['toolCalls'];
  activityCount: number;
  idleTimer: number | null;
  maxDurationTimer: number | null;
  cancellationTimer: number | null;
  cancellationRequested: boolean;
  cancellationReported: boolean;
  approvalWaiting?: boolean;
  operation: 'model' | 'tool';
}

const CODING_WS_URL = runtimeConfig.codingWsUrl;
const CODING_BROWSER_SESSION_KEY = 'coding-browser-session-v1';
let codingBrowserSessionId: string | null = null;

export function getCodingBrowserSessionId(): string {
  if (codingBrowserSessionId) return codingBrowserSessionId;
  try {
    const stored = window.localStorage.getItem(CODING_BROWSER_SESSION_KEY);
    if (stored && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(stored)) {
      codingBrowserSessionId = stored;
      return stored;
    }
  } catch {
    // Keep a stable in-memory identity when browser storage is unavailable.
  }
  const generated = window.crypto?.randomUUID?.() || globalThis.crypto.randomUUID();
  codingBrowserSessionId = generated;
  try {
    window.localStorage.setItem(CODING_BROWSER_SESSION_KEY, generated);
  } catch {
    // This identifier is also retained in memory for the current page lifetime.
  }
  return generated;
}

function isLocalBrowserDevelopment(): boolean {
  return !window.electronAPI
    && window.location.protocol === 'http:'
    && ['localhost', '127.0.0.1'].includes(window.location.hostname)
    && window.location.port === String(runtimeConfig.services.devServer.port);
}

export async function codingAuthHeaders(): Promise<Record<string, string>> {
  const getToken = window.electronAPI?.getDeveloperBackendAuthToken;
  const browserSession = getCodingBrowserSessionId();
  if (!getToken) {
    if (isLocalBrowserDevelopment()) return { 'X-Coding-Browser-Session': browserSession };
    throw new Error('Coding Agent backend access is available only through the trusted desktop application.');
  }
  const token = await getToken();
  if (!token) throw new Error('Coding Agent backend authentication is unavailable.');
  return {
    'X-Coding-Auth': token,
    'X-Coding-Browser-Session': browserSession,
  };
}

export async function codingFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  const auth = await codingAuthHeaders();
  if (auth['X-Coding-Auth']) headers.set('X-Coding-Auth', auth['X-Coding-Auth']);
  headers.set('X-Coding-Browser-Session', auth['X-Coding-Browser-Session']);
  const method = (init.method || 'GET').toUpperCase();
  const requestUrl = typeof input === 'string'
    ? input
    : (input instanceof URL ? input.toString() : input.url);
  const retryableNetworkPost = method === 'POST' && /\/api\/coding\/(?:project-attach|project-discover|project-state|context-budget)(?:$|\?)/.test(requestUrl);
  const attempts = (method === 'GET' || retryableNetworkPost) ? 2 : 1;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      return await fetch(input, { ...init, headers });
    } catch (error) {
      if (attempt + 1 < attempts && error instanceof TypeError) {
        await new Promise((resolve) => setTimeout(resolve, 150));
        continue;
      }
      if (error instanceof TypeError) {
        throw new Error('The Coding Agent backend is not reachable or the browser blocked the request. Check that the backend is running and its CORS origin is configured.');
      }
      throw error;
    }
  }
  throw new Error('The Coding Agent backend request failed.');
}

type DeveloperWorkflowResult = Awaited<
  ReturnType<NonNullable<Window['electronAPI']>['executeDeveloperWorkflow']>
>;

export interface TrustedBrokerPendingApproval {
  taskId: string;
  proposalId: string;
  proposalDigest: string;
  workflowRequestId: string;
  approvalNonce: string;
  deleteConfirmationRequired: boolean;
  fileOperations: Array<{
    path: string;
    sourcePath: string | null;
    operation: string;
    hash: string;
    content: string | null;
  }>;
  diff: string;
  hermeticVerification?: ProjectRuntimeTestWorkflowResult['hermeticVerification'];
  executionVerificationReceipt?: ProjectRuntimeTestWorkflowResult['executionVerificationReceipt'];
  inspectedFiles?: ProjectRuntimeInspectedFile[];
  exploredDirectories?: ProjectRuntimeExploredDirectory[];
  engineeringSummary?: ProjectRuntimeEngineeringSummary[];
  engineeringAnalysis?: ProjectRuntimeEngineeringSummary[];
  envelope?: {
    proposalId: string;
    proposalDigest: string;
    projectId: string | null;
    summary: string;
    fileBadges: Array<{ filePath: string; action: 'create' | 'modify' | 'delete'; lineCount: number }>;
    diffPreview: Array<{ filePath: string; action: 'create' | 'modify' | 'delete'; lines: string[] }>;
    debugTrace: { stage: string; timestamp: string; sessionId: string | null; verificationStatus: string };
  };
  transitions?: Array<{
    stage: string;
    timestamp: string;
    verificationStatus?: string;
    proposalId?: string;
    proposalDigest?: string;
    projectId?: string;
    sessionId?: string | null;
  }>;
}

export interface TrustedBrokerApprovalActions {
  approve: (deleteConfirmed: boolean) => Promise<void>;
  reject: () => Promise<void>;
}

interface ProjectRuntimeTestWorkflowResult {
  outcome: string;
  codeVerified?: boolean;
  message?: string;
  rolledBack?: boolean;
  workspaceAudit?: ProjectRuntimeWorkspaceAudit | null;
  detectedWorkspaceIssues?: Array<{ message?: string } | string>;
  inspectedFiles?: ProjectRuntimeInspectedFile[];
  exploredDirectories?: ProjectRuntimeExploredDirectory[];
  engineeringSummary?: ProjectRuntimeEngineeringSummary[];
  engineeringAnalysis?: ProjectRuntimeEngineeringSummary[];
  verificationReport?: {
    executionVerificationReceipt?: ProjectRuntimeTestWorkflowResult['executionVerificationReceipt'];
  } | null;
  hermeticVerification?: {
    passed?: number;
    total?: number;
    workspaceAudit?: ProjectRuntimeWorkspaceAudit | null;
    detectedWorkspaceIssues?: Array<{ message?: string } | string>;
    inspectedFiles?: ProjectRuntimeInspectedFile[];
    exploredDirectories?: ProjectRuntimeExploredDirectory[];
    engineeringSummary?: ProjectRuntimeEngineeringSummary[];
    engineeringAnalysis?: ProjectRuntimeEngineeringSummary[];
    gates?: Array<{
      id?: string;
      passed?: boolean;
      evidence?: unknown;
      diagnostics?: Array<{ path?: string; reason?: string; message?: string }>;
    }>;
  } | null;
  executionVerificationReceipt?: {
    status?: string;
    message?: string;
    workspaceAudit?: ProjectRuntimeWorkspaceAudit | null;
    detectedWorkspaceIssues?: Array<{ message?: string } | string>;
    inspectedFiles?: ProjectRuntimeInspectedFile[];
    exploredDirectories?: ProjectRuntimeExploredDirectory[];
    engineeringSummary?: ProjectRuntimeEngineeringSummary[];
    engineeringAnalysis?: ProjectRuntimeEngineeringSummary[];
  } | null;
  workflowReceipt?: {
    verificationReport?: {
      executionVerificationReceipt?: {
        status?: string;
        message?: string;
        workspaceAudit?: ProjectRuntimeWorkspaceAudit | null;
        detectedWorkspaceIssues?: Array<{ message?: string } | string>;
        inspectedFiles?: ProjectRuntimeInspectedFile[];
        exploredDirectories?: ProjectRuntimeExploredDirectory[];
        engineeringSummary?: ProjectRuntimeEngineeringSummary[];
        engineeringAnalysis?: ProjectRuntimeEngineeringSummary[];
      } | null;
    };
  } | null;
}

export interface ProjectRuntimeWorkspaceFinding {
  message?: string;
  severity?: string;
  source?: string;
  paths?: string[];
  evidence?: unknown;
  status?: string;
}

export interface ProjectRuntimeWorkspaceBug {
  path?: string;
  line?: number | null;
  description?: string;
  severity?: string;
  source?: string;
  evidence?: unknown;
  status?: string;
}

export interface ProjectRuntimeWorkspaceAudit {
  status?: string;
  reason?: string;
  incomplete?: boolean;
  findings?: Array<ProjectRuntimeWorkspaceFinding | string>;
  bugs?: Array<ProjectRuntimeWorkspaceBug>;
  syncPlan?: Array<{ path?: string; action?: string; reason?: string }>;
  dependencies?: { declared?: string[]; nodeModulesPresent?: boolean };
  environment?: { envExamplePresent?: boolean; envFilePresent?: boolean; jsxFiles?: string[] };
  inspectedPaths?: string[];
  inspectedFiles?: ProjectRuntimeInspectedFile[];
  exploredDirectories?: ProjectRuntimeExploredDirectory[];
  engineeringSummary?: ProjectRuntimeEngineeringSummary[];
  engineeringAnalysis?: ProjectRuntimeEngineeringSummary[];
}

interface ProjectRuntimeInspectedFile {
  path: string;
  lineCount: number;
  byteSize: number;
}

interface ProjectRuntimeExploredDirectory {
  path: string;
  entryCount: number;
}

interface ProjectRuntimeEngineeringSummary {
  phase: string;
  summary: string;
}

function nonEmptyArray<T>(...values: Array<T[] | undefined>): T[] {
  return values.find((value) => Array.isArray(value) && value.length > 0) || [];
}

export function formatWorkspaceFinding(
  finding: ProjectRuntimeWorkspaceFinding | string,
): string {
  if (typeof finding === 'string') return finding;
  const parts: string[] = [];
  if (finding.severity && !finding.message?.toUpperCase().includes(finding.severity.toUpperCase())) {
    parts.push(`[${finding.severity.toUpperCase()}]`);
  }
  if (finding.source && !finding.message?.includes(finding.source)) {
    parts.push(`(${finding.source})`);
  }
  if (finding.message) {
    parts.push(finding.message);
  }
  if (finding.paths && Array.isArray(finding.paths) && finding.paths.length > 0 && !finding.message?.includes(finding.paths[0])) {
    parts.push(`(Paths: ${finding.paths.join(', ')})`);
  }
  if (finding.status) {
    parts.push(`[Status: ${finding.status}]`);
  }
  if (finding.evidence) {
    const evidenceStr = typeof finding.evidence === 'string'
      ? finding.evidence
      : JSON.stringify(finding.evidence);
    parts.push(`(Evidence: ${evidenceStr})`);
  }
  return parts.join(' ').trim() || 'Unspecified workspace finding.';
}

export function formatWorkspaceBug(
  bug: ProjectRuntimeWorkspaceBug,
): string {
  const loc = `${bug.path || 'workspace'}${bug.line ? `:${bug.line}` : ''}`;
  const severity = bug.severity ? `[${bug.severity.toUpperCase()}] ` : '';
  const source = bug.source ? `(${bug.source}) ` : '';
  const desc = bug.description || 'Detected source issue.';
  const status = bug.status ? ` [Status: ${bug.status}]` : '';
  const evidence = bug.evidence
    ? ` (Evidence: ${typeof bug.evidence === 'string' ? bug.evidence : JSON.stringify(bug.evidence)})`
    : '';
  return `- ${severity}${source}${loc}: ${desc}${status}${evidence}`;
}

export function formatWorkspaceAudit(audit: ProjectRuntimeWorkspaceAudit): string {
  if (audit.status === 'AUDIT_UNAVAILABLE') {
    return [
      'Workspace Audit: AUDIT_UNAVAILABLE',
      audit.reason || 'Workspace audit was not executed or audit details were not included in the verification response; environment and source findings could not be assessed.',
    ].join('\n');
  }

  if (audit.status === 'INCOMPLETE' || audit.incomplete === true) {
    const rawFindings = Array.isArray(audit.findings) ? audit.findings : [];
    const findings = rawFindings
      .map(formatWorkspaceFinding)
      .filter((msg) => msg.trim().length > 0);
    return [
      'Workspace Audit: INCOMPLETE',
      audit.reason || 'Workspace audit was incomplete; environment and source findings may be partial.',
      ...(findings.length ? findings.map((f) => f.startsWith('-') ? f : `- ${f}`) : []),
    ].join('\n');
  }

  const rawFindings = Array.isArray(audit.findings) ? audit.findings : [];
  const findings = rawFindings
    .map(formatWorkspaceFinding)
    .filter((message) => message.trim().length > 0);
  const rawBugs = Array.isArray(audit.bugs) ? audit.bugs : [];
  const bugs = rawBugs.map(formatWorkspaceBug);
  const rawSyncPlan = Array.isArray(audit.syncPlan) ? audit.syncPlan : [];
  const syncPlan = rawSyncPlan.map((item) => (
    `- ${item.action || 'REVIEW'} ${item.path || 'workspace'}: ${item.reason || 'Review against the workspace contract.'}`
  ));

  const hasIssues = findings.length > 0 || bugs.length > 0 || audit.status === 'ISSUES_FOUND';
  const header = hasIssues
    ? 'Detected Workspace Issues & Readiness Audit:'
    : 'Workspace Audit: NO_BLOCKING_ISSUES';

  return [
    header,
    ...(findings.length
      ? findings.map((f) => f.startsWith('-') ? f : `- ${f}`)
      : ['No workspace environment gaps or cross-file drift were detected in the inspected paths.']),
    bugs.length ? `Detected Bugs:\n${bugs.join('\n')}` : 'Detected Bugs: None found by the source, contract, and import checks.',
    ...(syncPlan.length ? [`Repair/sync plan:\n${syncPlan.join('\n')}`] : []),
  ].join('\n');
}

export function formatProjectRuntimeTestReceiptMessage(
  message: string | undefined,
  audit: ProjectRuntimeWorkspaceAudit | null | undefined,
  detectedWorkspaceIssues: Array<{ message?: string } | string> | undefined = undefined,
): string | undefined {
  const marker = 'Detected Workspace Issues & Readiness Audit';
  const altMarker1 = 'Workspace Audit: NO_BLOCKING_ISSUES';
  const altMarker2 = 'Workspace Audit: AUDIT_UNAVAILABLE';
  const altMarker3 = 'Workspace Audit: INCOMPLETE';

  const text = typeof message === 'string' ? message : '';
  let existingAuditStart = text.indexOf(marker);
  if (existingAuditStart < 0) existingAuditStart = text.indexOf(altMarker1);
  if (existingAuditStart < 0) existingAuditStart = text.indexOf(altMarker2);
  if (existingAuditStart < 0) existingAuditStart = text.indexOf(altMarker3);

  let existingAudit = '';
  let receiptBody = text;
  if (existingAuditStart >= 0) {
    const afterMarker = text.slice(existingAuditStart);
    const nextReceiptLine = afterMarker.search(/\nRun locally:/);
    const existingAuditEnd = nextReceiptLine >= 0
      ? existingAuditStart + nextReceiptLine
      : text.length;
    existingAudit = text.slice(existingAuditStart, existingAuditEnd).trim();
    receiptBody = `${text.slice(0, existingAuditStart)}${text.slice(existingAuditEnd)}`.trim();
  }
  const effectiveAudit = audit || (detectedWorkspaceIssues?.length
    ? { findings: detectedWorkspaceIssues }
    : null);
  const auditMessage = effectiveAudit
    ? formatWorkspaceAudit(effectiveAudit)
    : existingAudit || formatWorkspaceAudit({
      status: 'AUDIT_UNAVAILABLE',
      reason: 'Workspace audit details were not included in the verification response; environment and source findings could not be assessed.',
    });
  return [receiptBody, auditMessage].filter(Boolean).join('\n\n');
}

export function formatProjectRuntimeTestCompletionMessage(
  message: string | undefined,
  audit: ProjectRuntimeWorkspaceAudit | null | undefined,
  filesModified: string[],
  detectedWorkspaceIssues?: Array<{ message?: string } | string>,
  engineeringEvidence?: {
    inspectedFiles?: ProjectRuntimeInspectedFile[];
    exploredDirectories?: ProjectRuntimeExploredDirectory[];
    engineeringSummary?: ProjectRuntimeEngineeringSummary[];
    engineeringAnalysis?: ProjectRuntimeEngineeringSummary[];
  },
): string {
  const receipt = formatProjectRuntimeTestReceiptMessage(message, audit, detectedWorkspaceIssues);
  const inspectedFiles = nonEmptyArray(engineeringEvidence?.inspectedFiles, audit?.inspectedFiles);
  const exploredDirectories = nonEmptyArray(engineeringEvidence?.exploredDirectories, audit?.exploredDirectories);
  const engineeringSummary = nonEmptyArray(
    engineeringEvidence?.engineeringAnalysis,
    engineeringEvidence?.engineeringSummary,
    audit?.engineeringAnalysis,
    audit?.engineeringSummary,
  );
  const inspectedDetails = [
    'Engineering Analysis & Inspected Files:',
    ...(engineeringSummary.length
      ? engineeringSummary.map((item) => `- ${item.phase}: ${item.summary}`)
      : ['- Engineering summary was not included in the workflow result.']),
    `- Explored directories: ${exploredDirectories.length
      ? exploredDirectories.map((directory) => `\`${directory.path}\` (${directory.entryCount} entries)`).join(', ')
      : 'No directory enumeration details were returned.'}`,
    ...(inspectedFiles.length
      ? inspectedFiles.map((file) => `- Read \`${file.path}\` (${file.lineCount} lines, ${file.byteSize} bytes)`)
      : ['- No inspected file metadata was returned.']),
  ].join('\n');
  const cleanModifiedFiles = [...new Set(filesModified
    .map((file) => typeof file === 'string' ? file.trim() : '')
    .filter((file) => file.length > 0 && !/^\[workflow\]/i.test(file) && !/[\r\n]/.test(file)))];
  const modifiedFiles = cleanModifiedFiles.length
    ? `Modified files:\n${cleanModifiedFiles.map((file) => `- \`${file}\``).join('\n')}`
    : 'Modified files:\n- No repository files were modified.';
  const receiptText = receipt || 'Project runtime verification completed.';
  const auditStart = receiptText.indexOf('Detected Workspace Issues & Readiness Audit');
  let receiptBody = auditStart >= 0 ? receiptText.slice(0, auditStart).trim() : receiptText;
  const auditSection = auditStart >= 0 ? receiptText.slice(auditStart).trim() : '';
  const existingEngineeringStart = [
    receiptBody.indexOf('Engineering Analysis & Inspected Files:'),
    receiptBody.indexOf('Engineering Evidence Summary'),
  ].filter((index) => index >= 0).sort((left, right) => left - right)[0];
  if (existingEngineeringStart !== undefined) {
    receiptBody = receiptBody.slice(0, existingEngineeringStart).trim();
  }
  return [
    receiptBody,
    inspectedDetails,
    auditSection,
    modifiedFiles,
  ].filter(Boolean).join('\n\n');
}

export function buildProjectRuntimeInspectionActivities(
  executionId: string,
  result: ProjectRuntimeTestWorkflowResult,
): CodingActivity[] {
  const reportReceipt = result.verificationReport?.executionVerificationReceipt
    || result.workflowReceipt?.verificationReport?.executionVerificationReceipt;
  const receipt = result.executionVerificationReceipt || reportReceipt;
  const audit = result.workspaceAudit
    || receipt?.workspaceAudit
    || result.hermeticVerification?.workspaceAudit
    || result.verificationReport?.executionVerificationReceipt?.workspaceAudit;
  const files = nonEmptyArray(
    result.inspectedFiles,
    receipt?.inspectedFiles,
    audit?.inspectedFiles,
    result.hermeticVerification?.workspaceAudit?.inspectedFiles,
  );
  const directories = nonEmptyArray(
    result.exploredDirectories,
    receipt?.exploredDirectories,
    audit?.exploredDirectories,
    result.hermeticVerification?.workspaceAudit?.exploredDirectories,
  );
  const summary = nonEmptyArray(
    result.engineeringAnalysis,
    result.engineeringSummary,
    receipt?.engineeringAnalysis,
    receipt?.engineeringSummary,
    audit?.engineeringAnalysis,
    audit?.engineeringSummary,
    result.hermeticVerification?.workspaceAudit?.engineeringAnalysis,
    result.hermeticVerification?.workspaceAudit?.engineeringSummary,
  );
  const timestamp = new Date().toISOString();
  const activities: CodingActivity[] = [
    ...summary.map((item, index): CodingActivity => ({
      id: `engineering-summary:${executionId}:${index}`,
      executionId,
      phase: item.phase,
      message: item.summary,
      timestamp,
    })),
    ...directories.map((directory, index): CodingActivity => ({
      event: 'activity_event',
      activityId: `workspace-directory:${executionId}:${index}:${directory.path}`,
      executionId,
      action: {
        tool: 'explore_directory',
        target: directory.path,
        reason: 'Directory entries were enumerated during workspace verification.',
      },
      activityType: 'DISCOVERING_REPOSITORY',
      status: 'COMPLETED',
      result: { count: directory.entryCount },
      timestamp,
    })),
    ...files.map((file, index): CodingActivity => ({
      event: 'activity_event',
      activityId: `workspace-file:${executionId}:${index}:${file.path}`,
      executionId,
      action: {
        tool: 'read_file',
        target: file.path,
        reason: 'File contents were read from disk during workspace verification.',
      },
      activityType: 'READING_FILE',
      status: 'COMPLETED',
      result: { lineCount: file.lineCount, byteSize: file.byteSize },
      timestamp,
    })),
  ];
  return activities;
}

export function normalizeProjectRuntimeTestWorkflowResult<T extends ProjectRuntimeTestWorkflowResult>(
  requestText: string,
  result: T,
): T {
  if (!isProjectRuntimeTestRequest(requestText)) return result;
  const receipt = result.executionVerificationReceipt
    || result.verificationReport?.executionVerificationReceipt
    || result.workflowReceipt?.verificationReport?.executionVerificationReceipt;
  const workspaceAudit = receipt?.workspaceAudit
    || result.hermeticVerification?.workspaceAudit
    || result.workspaceAudit;
  const detectedWorkspaceIssues = receipt?.detectedWorkspaceIssues
    || result.hermeticVerification?.detectedWorkspaceIssues
    || result.detectedWorkspaceIssues;
  if (receipt) {
    receipt.message = formatProjectRuntimeTestReceiptMessage(
      receipt.message,
      workspaceAudit,
      detectedWorkspaceIssues,
    );
  }
  result.inspectedFiles = nonEmptyArray(
    result.inspectedFiles,
    receipt?.inspectedFiles,
    workspaceAudit?.inspectedFiles,
    result.hermeticVerification?.workspaceAudit?.inspectedFiles,
  );
  result.exploredDirectories = nonEmptyArray(
    result.exploredDirectories,
    receipt?.exploredDirectories,
    workspaceAudit?.exploredDirectories,
    result.hermeticVerification?.workspaceAudit?.exploredDirectories,
  );
  result.engineeringAnalysis = nonEmptyArray(
    result.engineeringAnalysis,
    result.engineeringSummary,
    receipt?.engineeringAnalysis,
    receipt?.engineeringSummary,
    workspaceAudit?.engineeringAnalysis,
    workspaceAudit?.engineeringSummary,
    result.hermeticVerification?.workspaceAudit?.engineeringAnalysis,
    result.hermeticVerification?.workspaceAudit?.engineeringSummary,
  );
  if (workspaceAudit) {
    result.workspaceAudit = workspaceAudit;
  }
  if (detectedWorkspaceIssues) {
    result.detectedWorkspaceIssues = detectedWorkspaceIssues;
  }
  const resultMessage = result.message || (result as { reason?: string }).reason || receipt?.message;
  result.message = formatProjectRuntimeTestReceiptMessage(resultMessage, workspaceAudit, detectedWorkspaceIssues);
  if (result.outcome === 'VERIFICATION_BLOCKED') {
    result.codeVerified = false;
    const inProcessNote = receipt?.status === 'PASSED'
      ? ' (in-process hermetic simulation passed, but live host execution was blocked by PROCESS_ISOLATION_GATE)'
      : '';
    result.message = `${result.message || 'Live command execution blocked by process isolation gate.'}${inProcessNote}`;
    return result;
  }
  if (result.outcome !== 'VERIFICATION_UNAVAILABLE') return result;
  if (receipt?.status === 'PASSED' && typeof receipt.message === 'string' && receipt.message
    && result.rolledBack !== true) {
    result.outcome = 'SUCCESS';
    result.codeVerified = true;
    result.message = receipt.message;
    return result;
  }
  const failedGates = result.hermeticVerification?.gates?.filter((gate) => gate.passed !== true) || [];
  const gateDiagnostics = failedGates.flatMap((gate) => {
    const diagnostics = gate.diagnostics || [];
    return diagnostics.length
      ? diagnostics.map((item) => `${gate.id || 'Hermetic gate'}${item.path ? ` @ ${item.path}` : ''}: ${item.reason || item.message || 'Failed.'}`)
      : [`${gate.id || 'Hermetic gate'}: ${typeof gate.evidence === 'string' ? gate.evidence : 'Failed.'}`];
  });
  result.outcome = failedGates.length ? 'HERMETIC_VERIFICATION_FAILED' : 'RUNTIME_VERIFICATION_INCOMPLETE';
  const originalMessage = typeof result.message === 'string' ? result.message : '';
  const safeMessage = /verification runner.*(?:unavailable|offline)/i.test(originalMessage)
    ? 'Project runtime verification did not return a passing in-process hermetic receipt.'
    : originalMessage;
  result.message = failedGates.length
    ? `Project runtime verification failed (${result.hermeticVerification?.passed ?? 0}/${result.hermeticVerification?.total ?? failedGates.length} gates): ${gateDiagnostics.join('; ')}`
    : `${safeMessage || 'Project runtime verification did not return a complete passing live loopback receipt.'}${result.rolledBack === true ? ' The approved changes were rolled back.' : ''}`;
  return result;
}

interface TrustedBrokerWorkflowResponse {
  outcome: string;
  filesModified: string[];
  [key: string]: unknown;
}

interface TrustedBrokerRecoveryDecision {
  proposalDigest: string;
  approved: boolean;
  deleteConfirmed: boolean;
}

class TrustedBrokerRequestError extends Error {
  status: number;
  code: string | null;

  constructor(message: string, status: number, code: string | null) {
    super(message);
    this.name = 'TrustedBrokerRequestError';
    this.status = status;
    this.code = code;
  }
}

function brokerErrorMessage(value: unknown, fallback: string): string {
  if (value && typeof value === 'object' && 'error' in value) {
    const error = value.error;
    if (error && typeof error === 'object' && 'message' in error && typeof error.message === 'string') {
      const stage = 'stage' in error && typeof error.stage === 'string' ? ` [stage: ${error.stage}]` : '';
      const diagnosticId = 'diagnosticId' in error && typeof error.diagnosticId === 'string'
        ? ` [diagnostic: ${error.diagnosticId}]`
        : '';
      return `${error.message}${stage}${diagnosticId}`;
    }
  }
  if (value && typeof value === 'object' && 'detail' in value) {
    const detail = value.detail;
    if (typeof detail === 'string') return detail;
    if (detail && typeof detail === 'object' && 'message' in detail && typeof detail.message === 'string') {
      return detail.message;
    }
  }
  return fallback;
}

function brokerErrorCode(value: unknown): string | null {
  if (!value || typeof value !== 'object') return null;
  if ('error' in value) {
    const error = value.error;
    if (error && typeof error === 'object' && 'code' in error && typeof error.code === 'string') {
      return error.code;
    }
  }
  if ('detail' in value) {
    const detail = value.detail;
    if (detail && typeof detail === 'object' && 'code' in detail && typeof detail.code === 'string') {
      return detail.code;
    }
  }
  return null;
}

function waitForBrokerDiscoveryRetry(delayMs: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Broker discovery was cancelled.', 'AbortError'));
      return;
    }
    const timer = window.setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, delayMs);
    const onAbort = () => {
      window.clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      reject(new DOMException('Broker discovery was cancelled.', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function readBrokerResponse(response: Response, label: string): Promise<unknown> {
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new Error(`${label} returned an invalid response (${response.status}).`);
  }
  if (!response.ok) {
    throw new TrustedBrokerRequestError(
      brokerErrorMessage(payload, `${label} failed (${response.status}).`),
      response.status,
      brokerErrorCode(payload),
    );
  }
  return payload;
}

function isExpiredBrokerSession(error: unknown): error is TrustedBrokerRequestError {
  return error instanceof TrustedBrokerRequestError
    && error.code === 'BROKER_SESSION_UNAUTHORIZED'
    && /unknown or expired|invalid or expired|lease.*expired/i.test(error.message);
}

async function brokerFetch(
  input: RequestInfo | URL,
  init: RequestInit,
  label: string,
  useCodingAuth = false,
): Promise<Response> {
  try {
    return useCodingAuth ? await codingFetch(input, init) : await fetch(input, init);
  } catch (error) {
    throw new Error(
      `${label} at ${String(input)} could not be reached: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

export async function executeTrustedBrokerWorkflow(
  userRequest: string,
  scope: string,
  signal?: AbortSignal,
  onApprovalPending?: (
    approval: TrustedBrokerPendingApproval,
    actions: TrustedBrokerApprovalActions,
    snapshot?: NonNullable<TrustedBrokerPendingApproval['transitions']>[number],
  ) => void,
  options: {
    projectRoot?: string | null;
    executionMode?: CodingExecutionMode;
    sandboxPreset?: CodingSandboxPreset;
    autoAuthorizeAttachedProject?: boolean;
    sessionRecoveryAttempt?: number;
  } = {},
): Promise<DeveloperWorkflowResult> {
  if (options.projectRoot && options.autoAuthorizeAttachedProject !== false) {
    const attachResponse = await brokerFetch(
      new URL('/api/coding/project-attach', runtimeConfig.services.http.baseUrl),
      {
        method: 'POST',
        credentials: 'omit',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ projectRoot: options.projectRoot }),
        signal,
      },
      'Attached workspace broker synchronization',
      true,
    );
    const attached = await readBrokerResponse(attachResponse, 'Attached workspace broker synchronization');
    if (!attached || typeof attached !== 'object'
      || !('status' in attached) || attached.status !== 'PROJECT_ATTACHED') {
      throw new Error('The selected workspace could not be synchronized with the trusted broker.');
    }
  }
  const apiBaseUrl = runtimeConfig.services.http.baseUrl;
  const brokerUrl = (routePath: string) => {
    const url = new URL(routePath, apiBaseUrl);
    if (options.projectRoot) {
      url.searchParams.set('projectRoot', options.projectRoot);
    }
    return url;
  };
  const discoveryUrl = brokerUrl('/api/coding/broker');
  let discovery: unknown;
  let discoveryResponse: Response | null = null;
  let discoveryPayload: unknown = null;
  const maxDiscoveryAttempts = 7;
  for (let attempt = 0; attempt < maxDiscoveryAttempts; attempt += 1) {
    discoveryResponse = await brokerFetch(
      discoveryUrl,
      { method: 'GET', credentials: 'omit', signal },
      'Trusted desktop broker discovery',
      true,
    );
    try {
      discoveryPayload = await discoveryResponse.clone().json();
    } catch {
      discoveryPayload = null;
    }
    const retryableCode = ['BROKER_UNAVAILABLE', 'BROKER_PROJECT_NOT_REGISTERED'].includes(
      brokerErrorCode(discoveryPayload) || '',
    );
    if (discoveryResponse.ok) {
      discovery = await readBrokerResponse(discoveryResponse, 'Trusted desktop broker discovery');
      break;
    }
    if (discoveryResponse.status !== 503 || !retryableCode || attempt === maxDiscoveryAttempts - 1) {
      throw new Error(brokerErrorMessage(
        discoveryPayload,
        `Trusted desktop broker discovery failed (${discoveryResponse.status}).`,
      ));
    }
    await waitForBrokerDiscoveryRetry(Math.min(250 * (2 ** attempt), 4000), signal);
  }
  if (!discoveryResponse?.ok) {
    throw new Error(brokerErrorMessage(discoveryPayload, 'Trusted desktop broker discovery did not complete.'));
  }
  if (!discovery || typeof discovery !== 'object'
    || !('projects' in discovery)
    || !Array.isArray(discovery.projects)) {
    throw new Error('Trusted desktop broker discovery returned an invalid project registry.');
  }
  const registeredProject = discovery.projects.find((item) => (
    item && typeof item === 'object'
    && 'projectId' in item
    && typeof item.projectId === 'string'
    && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(item.projectId)
  ));
  if (!registeredProject || typeof registeredProject.projectId !== 'string') {
    throw new Error('No trusted desktop broker project matches the attached workspace.');
  }
  if (signal?.aborted) {
    return { outcome: 'CANCELLED', phase: 'broker', filesModified: [] } as DeveloperWorkflowResult;
  }

  const lease = await readBrokerResponse(await brokerFetch(brokerUrl('/api/coding/broker/sessions'), {
    method: 'POST',
    credentials: 'omit',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ projectId: registeredProject.projectId }),
  }, 'Trusted desktop broker session', true), 'Trusted desktop broker session');
  if (!lease || typeof lease !== 'object'
    || !('brokerSessionId' in lease) || typeof lease.brokerSessionId !== 'string'
    || !('sessionLeaseToken' in lease) || typeof lease.sessionLeaseToken !== 'string') {
    throw new Error('Trusted desktop broker issued an invalid session lease.');
  }

  const sessionBinding = {
    brokerSessionId: lease.brokerSessionId,
    sessionLeaseToken: lease.sessionLeaseToken,
  };
  const heartbeatTimer = window.setInterval(() => {
    void brokerFetch(brokerUrl('/api/coding/broker/sessions/heartbeat'), {
      method: 'POST',
      credentials: 'omit',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(sessionBinding),
    }, 'Trusted broker session heartbeat', true).then(async (response) => {
      await readBrokerResponse(response, 'Trusted broker session heartbeat');
    }).catch((error: unknown) => {
      console.warn('Trusted broker session heartbeat failed; a stale lease will be recovered once on the next workflow or approval operation.', error);
    });
  }, 60_000);
  const workflowResponse = brokerFetch(brokerUrl('/api/coding/broker/workflows'), {
    method: 'POST',
    credentials: 'omit',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ...sessionBinding,
      userRequest,
      scope: scope || '.',
      executionMode: options.executionMode || 'inline_review',
    }),
  }, 'Trusted desktop coding workflow', true).then(async (response) => (
    await readBrokerResponse(response, 'Trusted desktop coding workflow') as TrustedBrokerWorkflowResponse
  ));
  let cancellationFailed = false;
  let cancellationPromise: Promise<void> | null = null;
  const requestCancellation = (): Promise<void> => {
    if (cancellationPromise) return cancellationPromise;
    cancellationPromise = brokerFetch(brokerUrl('/api/coding/broker/workflows/cancel'), {
      method: 'POST',
      credentials: 'omit',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(sessionBinding),
    }, 'Trusted broker cancellation', true).then(async (response) => {
      await readBrokerResponse(response, 'Trusted broker cancellation');
    }).catch((error: unknown) => {
      cancellationFailed = true;
      throw error;
    });
    return cancellationPromise;
  };
  const onAbort = () => {
    void requestCancellation().catch(() => undefined);
  };
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    if (signal?.aborted) {
      await requestCancellation();
      return { outcome: 'CANCELLED', phase: 'broker', filesModified: [] } as DeveloperWorkflowResult;
    }
    let result: DeveloperWorkflowResult & { approval?: TrustedBrokerPendingApproval };
    try {
      result = await workflowResponse as DeveloperWorkflowResult & { approval?: TrustedBrokerPendingApproval };
    } catch (error) {
      if (!isExpiredBrokerSession(error) || (options.sessionRecoveryAttempt || 0) >= 1) throw error;
      result = await executeTrustedBrokerWorkflow(userRequest, scope, signal, onApprovalPending, {
        ...options,
        sessionRecoveryAttempt: (options.sessionRecoveryAttempt || 0) + 1,
      }) as DeveloperWorkflowResult & { approval?: TrustedBrokerPendingApproval };
    }
    if (result.outcome === 'AWAITING_APPROVAL') {
      const pendingApproval = result.approval;
      if (!pendingApproval
        || typeof pendingApproval.taskId !== 'string'
        || typeof pendingApproval.proposalId !== 'string'
        || typeof pendingApproval.workflowRequestId !== 'string'
        || !/^[a-f0-9]{64}$/i.test(pendingApproval.proposalDigest)
        || typeof pendingApproval.approvalNonce !== 'string'
        || !Array.isArray(pendingApproval.fileOperations)
        || typeof pendingApproval.diff !== 'string'
        || pendingApproval.envelope?.proposalId !== pendingApproval.proposalId
        || pendingApproval.envelope?.proposalDigest !== pendingApproval.proposalDigest) {
        throw new Error('Trusted desktop coding workflow returned an invalid staged approval envelope.');
      }
      if (!onApprovalPending) {
        await requestCancellation();
        return { outcome: 'CANCELLED', phase: 'broker', filesModified: [] } as DeveloperWorkflowResult;
      }
      let resolveDecision!: (value: DeveloperWorkflowResult) => void;
      let rejectDecision!: (error: Error) => void;
      const decisionResult = new Promise<DeveloperWorkflowResult>((resolve, reject) => {
        resolveDecision = resolve;
        rejectDecision = reject;
      });
      let decisionStarted = false;
      const decide = async (approved: boolean, deleteConfirmed: boolean) => {
        if (decisionStarted) return decisionResult.then(() => undefined);
        decisionStarted = true;
        try {
          const response = await brokerFetch(
            brokerUrl('/api/coding/broker/workflows/approval/decision'),
            {
              method: 'POST',
              credentials: 'omit',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                ...sessionBinding,
                proposalId: pendingApproval.proposalId,
                proposalDigest: pendingApproval.proposalDigest,
                approvalNonce: pendingApproval.approvalNonce,
                approved,
                deleteConfirmed,
              }),
            },
            'Trusted broker approval decision',
            true,
          );
          const payload = await readBrokerResponse(response, 'Trusted broker approval decision');
          if (!payload || typeof payload !== 'object' || !('result' in payload)
            || !payload.result || typeof payload.result !== 'object') {
            throw new Error('Trusted broker approval decision returned no completed workflow result.');
          }
          resolveDecision(payload.result as DeveloperWorkflowResult);
        } catch (error) {
          if (isExpiredBrokerSession(error) && (options.sessionRecoveryAttempt || 0) < 1 && !signal?.aborted) {
            try {
              const recoveryDecision: TrustedBrokerRecoveryDecision = {
                proposalDigest: pendingApproval.proposalDigest,
                approved,
                deleteConfirmed,
              };
              const recovered = await executeTrustedBrokerWorkflow(
                userRequest,
                scope,
                signal,
                (freshApproval, freshActions, snapshot) => {
                  if (freshApproval.proposalDigest === recoveryDecision.proposalDigest
                    && freshApproval.deleteConfirmationRequired === pendingApproval.deleteConfirmationRequired) {
                    const replayDecision = recoveryDecision.approved
                      ? freshActions.approve(recoveryDecision.deleteConfirmed)
                      : freshActions.reject();
                    void replayDecision.catch((recoveryError: unknown) => {
                      console.error('Trusted broker approval recovery failed for the matching proposal digest.', recoveryError);
                    });
                    return;
                  }
                  onApprovalPending?.(freshApproval, freshActions, snapshot);
                },
                {
                  ...options,
                  sessionRecoveryAttempt: (options.sessionRecoveryAttempt || 0) + 1,
                },
              );
              resolveDecision(recovered);
              return decisionResult.then(() => undefined);
            } catch (recoveryError) {
              const normalizedRecoveryError = recoveryError instanceof Error
                ? recoveryError
                : new Error(String(recoveryError));
              rejectDecision(normalizedRecoveryError);
              throw normalizedRecoveryError;
            }
          }
          const normalized = error instanceof Error ? error : new Error(String(error));
          rejectDecision(normalized);
          throw normalized;
        }
        return decisionResult.then(() => undefined);
      };
      const actions: TrustedBrokerApprovalActions = {
        approve: (deleteConfirmed) => decide(true, deleteConfirmed),
        reject: () => decide(false, false),
      };
      onApprovalPending(pendingApproval, actions);
      const aborted = signal
        ? new Promise<null>((resolve) => {
            if (signal.aborted) resolve(null);
            else signal.addEventListener('abort', () => resolve(null), { once: true });
          })
        : new Promise<never>(() => {});
      const approvedResult = await Promise.race([decisionResult, aborted]);
      if (!approvedResult) {
        await requestCancellation();
        result = { outcome: 'CANCELLED', phase: 'broker', filesModified: [] } as DeveloperWorkflowResult;
      } else {
        result = approvedResult as DeveloperWorkflowResult & { approval?: TrustedBrokerPendingApproval };
      }
    }
    if (cancellationPromise) await cancellationPromise;
    if (!result || typeof result !== 'object'
      || typeof result.outcome !== 'string'
      || !Array.isArray(result.filesModified)
      || !result.filesModified.every((file) => typeof file === 'string')) {
      throw new Error('Trusted desktop coding workflow returned an invalid result.');
    }
    if (cancellationFailed) throw new Error('Cancellation could not be confirmed; the workflow result is not safe to report.');
    return result;
  } finally {
    window.clearInterval(heartbeatTimer);
    signal?.removeEventListener('abort', onAbort);
    if (!cancellationFailed) {
      try {
        const releaseResponse = await brokerFetch(brokerUrl('/api/coding/broker/sessions/release'), {
          method: 'POST',
          credentials: 'omit',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(sessionBinding),
        }, 'Trusted broker session release', true);
        if (!releaseResponse.ok) {
          console.warn(`Trusted broker session release was deferred to lease expiry (${releaseResponse.status}).`);
        }
      } catch (error) {
        console.warn('Trusted broker session release was deferred to lease expiry.', error);
      }
    }
  }
}

export class CodingAgentTransport {
  private socket: WebSocket | null = null;
  private connecting: Promise<WebSocket> | null = null;
  private readonly requests = new Map<string, CodingRequestState>();
  private readonly requestReservations = new Set<string>();
  private readonly teamworkListeners = new Set<(event: TeamworkEventPayload) => void>();
  private readonly swarmBoardListeners = new Set<(event: SwarmBoardEventPayload) => void>();
  private readonly clarificationCardsListeners = new Set<(event: ClarificationCardsEventPayload) => void>();

  async send(
    requestId: string,
    messages: Array<{ role: 'user' | 'assistant'; content: string }>,
    scope: string,
    projectRoot: string,
    handlers: CodingHandlers,
    conversationId?: string,
    verificationAttempt?: { attemptNumber: number; maxAttempts: number; label: string; repairToken?: string } | null,
    resumeProviderTask = false,
    isolationOptions?: {
      sandboxVerified?: boolean;
      processIsolationGate?: 'ALLOWED' | 'BLOCKED';
      worktreePath?: string;
      terminalContext?: string;
      pinnedContext?: Array<{ kind: 'file' | 'symbol' | 'terminal' | 'document'; label: string; path?: string; line?: number; content?: string }>;
      attachments?: Array<{ name: string; mimeType: string; dataBase64: string }>;
    },
  ): Promise<string> {
    const request = latestCodingUserRequest(messages);
    if (!request.trim()) throw new Error('The current Coding Agent request is missing. Please send it again.');
    if (this.requests.has(requestId) || this.requestReservations.has(requestId)) {
      throw new Error('This Coding request ID is already active; duplicate execution was prevented.');
    }
    if ([...this.requests.values()].some((active) => (
      active.projectRoot === projectRoot && active.cancellationRequested
    ))) {
      throw new Error('A previous Coding request for this project has unconfirmed cancellation. Wait for its final status before retrying.');
    }
    this.requestReservations.add(requestId);
    let socket: WebSocket;
    let turnId = `browser-turn-${requestId.slice(0, 8)}`;
    let sessionId = conversationId
      ? (conversationId.startsWith('coding-session-') ? conversationId : `coding-session-${conversationId}`)
      : `browser-session-${requestId.slice(0, 8)}`;
    let currentProjectRoot = projectRoot;
    let currentScope = scope || '.';

    try {
      socket = await this.connect();
      if (window.electronAPI) {
        const turn = await window.electronAPI.beginDeveloperConversation(request, scope, verificationAttempt?.repairToken || null);
        turnId = turn.turnId;
        sessionId = turn.sessionId || sessionId;
        currentProjectRoot = turn.projectRoot;
        currentScope = turn.scope;
        handlers.onStart(turn.turnId, turn.projectRoot, turn.scope);
        await window.electronAPI.advanceDeveloperConversation({
          turnId: turn.turnId,
          state: 'understanding',
          phase: 'understanding',
        });
      } else {
        handlers.onStart(turnId, currentProjectRoot, currentScope);
      }
    } finally {
      this.requestReservations.delete(requestId);
    }

    if (socket.readyState !== WebSocket.OPEN) {
      throw new Error('The Coding Agent connection closed before the request could be sent.');
    }
    this.requests.set(requestId, {
      requestId,
      turnId,
      scope: currentScope,
      projectRoot: currentProjectRoot,
      handlers,
      chunks: [],
      filesRead: new Map(),
      filesSearched: new Set(),
      toolCalls: [],
      activityCount: 0,
      idleTimer: null,
      maxDurationTimer: null,
      cancellationTimer: null,
      cancellationRequested: false,
      cancellationReported: false,
      operation: 'model',
    });
    this.armRequestDeadlines(this.requests.get(requestId)!);
    let sandboxVerified = Boolean(isolationOptions?.sandboxVerified);
    let processIsolationGate = isolationOptions?.processIsolationGate || (sandboxVerified ? 'ALLOWED' : 'BLOCKED');
    if (!sandboxVerified && window.electronAPI?.getDeveloperAcceptancePreflight) {
      try {
        const preflight: unknown = await window.electronAPI.getDeveloperAcceptancePreflight();
        if (preflight && typeof preflight === 'object') {
          const p = preflight as Record<string, unknown>;
          if (p.canRunProjectCommands === true || (p.sandbox && typeof p.sandbox === 'object' && (p.sandbox as Record<string, unknown>).verified === true)) {
            sandboxVerified = true;
            processIsolationGate = 'ALLOWED';
          }
        }
      } catch {
        // fail-closed
      }
    }

    try {
      socket.send(JSON.stringify({
        type: 'chat',
        requestId,
        sessionId,
        conversationId: conversationId || sessionId,
        turnId,
        projectRoot: currentProjectRoot,
        scope: currentScope,
        messages,
        sandboxVerified,
        processIsolationGate,
        processIsolationAllowed: sandboxVerified,
        worktreePath: isolationOptions?.worktreePath || undefined,
        terminalContext: isolationOptions?.terminalContext || undefined,
        pinnedContext: isolationOptions?.pinnedContext?.length ? isolationOptions.pinnedContext : undefined,
        attachments: isolationOptions?.attachments?.length ? isolationOptions.attachments : undefined,
        verificationAttempt: verificationAttempt
          ? {
              attemptNumber: verificationAttempt.attemptNumber,
              maxAttempts: verificationAttempt.maxAttempts,
              label: verificationAttempt.label,
            }
          : undefined,
        resumeProviderTask: resumeProviderTask || undefined,
        allowWeakFallback: (() => {
          try {
            return typeof window !== 'undefined' && window.localStorage.getItem('ai_help_agent_allow_weak_fallback_on_429') === '1';
          } catch {
            return false;
          }
        })(),
        additionalRoots: (() => {
          try {
            if (typeof window === 'undefined') return undefined;
            const raw = window.localStorage.getItem('ai_help_agent_approved_roots');
            const parsed = raw ? JSON.parse(raw) : [];
            return Array.isArray(parsed) && parsed.length > 0 ? parsed.filter((v): v is string => typeof v === 'string' && v.trim().length > 0).slice(0, 8) : undefined;
          } catch {
            return undefined;
          }
        })(),
      }));
    } catch (error) {
      const pending = this.requests.get(requestId);
      if (pending) {
        this.requests.delete(requestId);
        this.clearRequestTimers(pending);
      }
      throw error;
    }
    return turnId;
  }

  async markTurn(turnId: string, state: 'completed' | 'failed' | 'cancelled' | 'blocked', phase?: string, fileCount?: number) {
    if (window.electronAPI) {
      return window.electronAPI.advanceDeveloperConversation({ turnId, state, phase, fileCount });
    }
    return { ok: true, state };
  }

  notifyMutation(type: CodingMutationNotification, details: {
    proposalId: string;
    manifestHash?: string | null;
    approved?: boolean;
    verificationStatus?: string | null;
  }) {
    if (this.socket?.readyState !== WebSocket.OPEN) return;
    this.socket.send(JSON.stringify({ type, ...details }));
  }

  onTeamworkEvent(listener: (event: TeamworkEventPayload) => void): () => void {
    this.teamworkListeners.add(listener);
    return () => {
      this.teamworkListeners.delete(listener);
    };
  }

  onSwarmBoardEvent(listener: (event: SwarmBoardEventPayload) => void): () => void {
    this.swarmBoardListeners.add(listener);
    return () => {
      this.swarmBoardListeners.delete(listener);
    };
  }

  onClarificationCardsEvent(listener: (event: ClarificationCardsEventPayload) => void): () => void {
    this.clarificationCardsListeners.add(listener);
    return () => {
      this.clarificationCardsListeners.delete(listener);
    };
  }

  sendTeamworkDecision(details: {
    runId: string;
    approved: boolean;
    integrityMode?: TeamworkIntegrityMode;
  }): boolean {
    if (!details.runId || this.socket?.readyState !== WebSocket.OPEN) return false;
    this.socket.send(JSON.stringify({
      type: details.approved ? 'teamwork_approve' : 'teamwork_cancel',
      runId: details.runId,
      approved: details.approved,
      integrityMode: details.integrityMode,
    }));
    return true;
  }

  cancel(requestId: string) {
    if (!requestId || this.socket?.readyState !== WebSocket.OPEN) return false;
    const request = this.requests.get(requestId);
    if (!request) return false;
    this.requestCancellation(request, 'Cancellation requested by the user.');
    return true;
  }

  close() {
    for (const request of this.requests.values()) {
      this.clearRequestTimers(request);
    }
    this.requests.clear();
    this.requestReservations.clear();
    this.socket?.close();
    this.socket = null;
    this.connecting = null;
  }

  private async connect(): Promise<WebSocket> {
    if (this.socket?.readyState === WebSocket.OPEN) return this.socket;
    if (this.connecting) return this.connecting;
    this.connecting = (async () => {
      const token = (await codingAuthHeaders())['X-Coding-Auth'] || '';
      return new Promise<WebSocket>((resolve, reject) => {
      const socket = new WebSocket(CODING_WS_URL);
      const timeout = window.setTimeout(() => {
        socket.close();
        reject(new Error('Timed out connecting to the Coding Agent service.'));
      }, runtimeConfig.limits.transportConnectTimeoutMs);
      let authenticated = false;
      socket.onopen = () => {
        socket.send(JSON.stringify({ type: 'authenticate', token }));
      };
      socket.onerror = () => {
        window.clearTimeout(timeout);
        reject(new Error('Could not connect to the isolated Coding Agent service.'));
      };
      socket.onclose = () => {
        this.socket = null;
        this.connecting = null;
        if (!authenticated) reject(new Error('Coding Agent authentication failed.'));
        for (const [requestId, request] of this.requests) {
          this.requests.delete(requestId);
          this.clearRequestTimers(request);
          if (!request.cancellationReported) {
            request.handlers.onError(new Error('The Coding Agent connection closed before the request completed; execution status is unverified.'));
          }
        }
      };
      socket.onmessage = async (event) => {
        if (!authenticated) {
          let response: Record<string, unknown>;
          try {
            response = JSON.parse(String(event.data)) as Record<string, unknown>;
          } catch {
            socket.close();
            reject(new Error('Coding Agent authentication failed.'));
            return;
          }
          if (response.type !== 'authenticated' || response.authenticated !== true) {
            socket.close();
            reject(new Error('Coding Agent authentication failed.'));
            return;
          }
          if (window.electronAPI && typeof response.connectionId === 'string') {
            try {
              await window.electronAPI.registerDeveloperMutationConnection(response.connectionId);
            } catch (error) {
              console.warn('Coding Agent mutation capability handshake was not accepted.', error);
            }
          }
          authenticated = true;
          window.clearTimeout(timeout);
          this.socket = socket;
          resolve(socket);
          return;
        }
        void this.handleMessage(socket, event.data);
      };
      });
    })().finally(() => {
      this.connecting = null;
    });
    return this.connecting;
  }

  sendBrowserApprovalResponse(approvalId: string, decision: BrowserApprovalDecision, note?: string): void {
    if (this.socket && this.socket.readyState === WebSocket.OPEN) {
      this.socket.send(JSON.stringify({
        type: 'browser_approval_response',
        approvalId,
        decision,
        ...(note ? { note } : {}),
      }));
    }
  }

  async stopBrowserSubagent(runId?: string): Promise<void> {
    if (this.socket && this.socket.readyState === WebSocket.OPEN) {
      this.socket.send(JSON.stringify({
        type: 'stop_browser_subagent',
        ...(runId ? { runId } : {}),
      }));
    }
    try {
      await codingFetch(new URL('/api/coding/browser-subagent/stop', runtimeConfig.services.http.baseUrl), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(runId ? { runId } : {}),
      });
    } catch {
      // Best-effort REST fallback alongside WebSocket stop frame.
    }
  }

  private async handleMessage(socket: WebSocket, raw: unknown) {
    let message: Record<string, unknown>;
    try {
      message = JSON.parse(String(raw)) as Record<string, unknown>;
    } catch {
      return;
    }
    if (message.type === 'teamwork_event') {
      const teamworkEvent = message as unknown as TeamworkEventPayload;
      for (const listener of this.teamworkListeners) {
        try {
          listener(teamworkEvent);
        } catch {
          // Ignore listener errors so transport stays resilient.
        }
      }
      return;
    }
    if (message.type === 'swarm_board') {
      const swarmEvent = message as unknown as SwarmBoardEventPayload;
      for (const listener of this.swarmBoardListeners) {
        try {
          listener(swarmEvent);
        } catch {
          // Ignore listener errors so transport stays resilient.
        }
      }
      return;
    }
    if (message.type === 'clarification_cards') {
      const cardsEvent = message as unknown as ClarificationCardsEventPayload;
      for (const listener of this.clarificationCardsListeners) {
        try {
          listener(cardsEvent);
        } catch {
          // Ignore listener errors so transport stays resilient.
        }
      }
      return;
    }
    const requestId = String(
      message.type === 'activity_event' || message.type === 'thought'
        ? message.executionId || message.requestId || ''
        : message.requestId || '',
    );
    if (message.type === 'conversations_updated') {
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('coding:conversations-updated', {
          detail: {
            updatedIds: Array.isArray(message.updatedIds) ? message.updatedIds : [],
            deletedIds: Array.isArray(message.deletedIds) ? message.deletedIds : [],
          },
        }));
      }
      return;
    }
    const request = this.requests.get(requestId);
    if (!request) {
      if (message.type === 'tool_call' && socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({
          type: 'tool_result',
          requestId,
          toolCallId: String(message.toolCallId || ''),
          result: {
            ok: false,
            code: 'REQUEST_NOT_FOUND',
            error: 'The request is no longer active on the client.',
          },
        }));
      }
      return;
    }
    this.resetIdleDeadline(request);
    if (message.type === 'heartbeat') {
      return;
    }
    if (message.type === 'status' || message.type === 'progress' || message.type === 'approval_waiting') {
      const rawLabel = typeof message.message === 'string'
        ? message.message
        : (typeof message.label === 'string' ? message.label : '');
      const label = rawLabel.trim() || (message.type === 'approval_waiting' ? 'Waiting for approval...' : '');
      if (label) {
        request.handlers.onWaitStatus?.({
          type: 'wait_status',
          requestId,
          label,
          startedAt: typeof message.startedAt === 'number' ? message.startedAt : Date.now(),
        });
      }
      return;
    }
    if (message.type === 'wait_status') {
      const label = typeof message.label === 'string' ? message.label.trim() : '';
      if (label) {
        request.handlers.onWaitStatus?.({
          type: 'wait_status',
          requestId,
          label,
          startedAt: typeof message.startedAt === 'number' ? message.startedAt : Date.now(),
        });
      }
      return;
    }
    if (message.type === 'checklist_update') {
      const rawSteps = Array.isArray(message.steps) ? message.steps : [];
      const steps: ChecklistStepItem[] = rawSteps
        .filter((s): s is Record<string, unknown> => Boolean(s && typeof s === 'object'))
        .map((s, idx) => {
          const st = String(s.status || 'pending').toLowerCase();
          const status: ChecklistStepItem['status'] = (
            st === 'pending' || st === 'running' || st === 'done' || st === 'failed' || st === 'skipped'
          ) ? st : 'pending';
          return {
            id: String(s.id || `step-${idx + 1}`),
            title: String(s.title || ''),
            workerLabel: typeof s.workerLabel === 'string' ? s.workerLabel : undefined,
            status,
            elapsedMs: typeof s.elapsedMs === 'number' ? s.elapsedMs : undefined,
          };
        });
      request.handlers.onChecklistUpdate?.({
        type: 'checklist_update',
        requestId,
        steps,
      });
      return;
    }
    if (message.type === 'browser_subagent_status') {
      const phaseRaw = String(message.phase || 'using_browser').toLowerCase();
      const phase: BrowserSubagentStatusEvent['phase'] = (
        phaseRaw === 'started'
        || phaseRaw === 'blocked'
        || phaseRaw === 'using_browser'
        || phaseRaw === 'thinking'
        || phaseRaw === 'completed'
        || phaseRaw === 'stopped'
        || phaseRaw === 'error'
      ) ? phaseRaw : 'using_browser';
      request.handlers.onBrowserSubagentStatus?.({
        type: 'browser_subagent_status',
        requestId,
        runId: String(message.runId || requestId),
        phase,
        label: String(message.label || ''),
        url: typeof message.url === 'string' ? message.url : undefined,
        origin: typeof message.origin === 'string' ? message.origin : undefined,
        stepDetail: typeof message.stepDetail === 'string' ? message.stepDetail : undefined,
        subSteps: Array.isArray(message.subSteps) ? message.subSteps.map((s) => String(s)) : undefined,
      });
      return;
    }
    if (message.type === 'browser_subagent_frame') {
      const vp = (message.viewport && typeof message.viewport === 'object') ? message.viewport as Record<string, unknown> : {};
      const cur = (message.cursor && typeof message.cursor === 'object') ? message.cursor as Record<string, unknown> : null;
      request.handlers.onBrowserSubagentFrame?.({
        type: 'browser_subagent_frame',
        requestId,
        runId: String(message.runId || requestId),
        url: String(message.url || ''),
        title: String(message.title || ''),
        imageBase64: String(message.imageBase64 || ''),
        viewport: {
          width: typeof vp.width === 'number' ? vp.width : 1280,
          height: typeof vp.height === 'number' ? vp.height : 800,
        },
        cursor: cur && typeof cur.x === 'number' && typeof cur.y === 'number'
          ? { x: cur.x, y: cur.y, label: typeof cur.label === 'string' ? cur.label : undefined }
          : null,
        loadError: typeof message.loadError === 'string' ? message.loadError : null,
      });
      return;
    }
    if (message.type === 'browser_approval_request') {
      request.handlers.onBrowserApprovalRequest?.({
        type: 'browser_approval_request',
        approvalId: String(message.approvalId || ''),
        requestId,
        runId: String(message.runId || requestId),
        url: String(message.url || ''),
        origin: String(message.origin || ''),
        goal: String(message.goal || ''),
        kind: message.kind === 'preview_server' ? 'preview_server' : message.kind === 'sql_write' ? 'sql_write' : 'url_access',
        command: typeof message.command === 'string' ? message.command : undefined,
      });
      return;
    }
    if (message.type === 'agent_terminal_event') {
      const phaseRaw = String(message.phase || '').toLowerCase();
      if (phaseRaw === 'start' || phaseRaw === 'output' || phaseRaw === 'exit') {
        request.handlers.onAgentTerminalEvent?.({
          type: 'agent_terminal_event',
          phase: phaseRaw,
          requestId,
          sessionId: typeof message.sessionId === 'string' ? message.sessionId : undefined,
          runId: String(message.runId || requestId),
          projectRoot: typeof message.projectRoot === 'string' ? message.projectRoot : request.projectRoot,
          commands: Array.isArray(message.commands) ? message.commands.map((c) => String(c)) : undefined,
          cwd: typeof message.cwd === 'string' ? message.cwd : undefined,
          isolation: typeof message.isolation === 'string' ? message.isolation : 'APPCONTAINER_JOB_CONTAINED',
          timestamp: typeof message.timestamp === 'string' ? message.timestamp : undefined,
          stream: message.stream === 'stderr' ? 'stderr' : 'stdout',
          chunk: typeof message.chunk === 'string' ? message.chunk : undefined,
          exitCode: typeof message.exitCode === 'number' ? message.exitCode : null,
          status: typeof message.status === 'string' ? message.status : undefined,
          durationMs: typeof message.durationMs === 'number' ? message.durationMs : undefined,
          detectedUrls: Array.isArray(message.detectedUrls) ? message.detectedUrls.map((u) => String(u)) : undefined,
          parsedTests: message.parsedTests && typeof message.parsedTests === 'object' ? (message.parsedTests as ParsedTestSummary) : undefined,
        });
      }
      return;
    }
    if (message.type === 'done' && request.cancellationRequested) {
      this.requests.delete(requestId);
      this.clearRequestTimers(request);
      if (!request.cancellationReported) {
        request.cancellationReported = true;
        request.handlers.onDone({
          requestId,
          content: 'The request returned after cancellation was requested. Its final execution outcome is unverified; inspect the task state before retrying.',
          proposalRequired: false,
          status: 'CANCELLATION_UNVERIFIED',
          readOnly: true,
          writeRequired: false,
          applyRequired: false,
          approvalRequired: false,
          toolCalls: request.toolCalls,
          filesRead: [...request.filesRead.entries()].map(([path, content]) => ({ path, content })),
          filesSearched: [...request.filesSearched],
        changedFiles: Array.isArray((message as Record<string, unknown>).changedFiles)
          ? ((message as Record<string, unknown>).changedFiles as unknown[])
            .filter((entry): entry is { path: string; additions: number; deletions: number } => (
              Boolean(entry)
              && typeof entry === 'object'
              && typeof (entry as Record<string, unknown>).path === 'string'
              && typeof (entry as Record<string, unknown>).additions === 'number'
              && typeof (entry as Record<string, unknown>).deletions === 'number'
            ))
          : undefined,
        });
      }
      return;
    }
    if (message.type === 'activity_event') {
      const activity = parseCodingActivityEvent(message);
      if (activity && activity.executionId === requestId) {
        request.handlers.onActivity(activity);
      }
      return;
    }
    if (message.type === 'thought' && typeof message.delta === 'string' && message.delta) {
      request.handlers.onThought?.({
        type: 'thought',
        requestId,
        delta: message.delta,
        durationMs: typeof message.durationMs === 'number' ? message.durationMs : undefined,
      });
      return;
    }
    if (message.type === 'activity' || message.type === 'thought') {
      const phase = String(message.phase || (message.type === 'thought' ? 'reasoning' : 'working'));
      const detail = typeof message.message === 'string' ? message.message : 'Working on your request.';
      const activity: CodingActivityMessage = {
        id: `message:${requestId}:${request.activityCount++}`,
        executionId: requestId,
        phase,
        message: detail,
        plan: message.plan && typeof message.plan === 'object' ? message.plan as Record<string, unknown> : undefined,
      };
      request.handlers.onActivity(activity);
      return;
    }
    if (message.type === 'diff_preview') {
      const diffText = typeof message.diff === 'string' ? message.diff : '';
      if (diffText.trim()) {
        request.handlers.onDiffPreview?.({
          requestId,
          filePath: typeof message.filePath === 'string' ? message.filePath : undefined,
          diff: diffText,
          isFinal: message.isFinal === true,
        });
      }
      return;
    }
    if (message.type === 'token' || message.type === 'chunk') {
      const chunk = String((message as { delta?: unknown; content?: unknown }).delta ?? message.content ?? '');
      request.chunks.push(chunk);
      request.handlers.onToken(chunk);
      const accumulated = request.chunks.join('');
      if (/^(?:diff --git\s+|---\s+(?:a\/)?\S+\s*\n\+\+\+\s+|@@\s+-\d+)/m.test(accumulated)) {
        request.handlers.onDiffPreview?.({
          requestId,
          diff: accumulated,
          isFinal: false,
        });
      }
      return;
    }
    if (message.type === 'tool_call' || message.type === 'WORKSPACE_COMMAND_EXECUTION_REQUEST') {
      request.operation = 'tool';
      this.resetIdleDeadline(request);
      const toolCallId = String(message.toolCallId || '');
      const rawName = String(message.name || (message.type === 'WORKSPACE_COMMAND_EXECUTION_REQUEST' ? 'execute_workspace_commands' : ''));
      const rawArgs = message.arguments && typeof message.arguments === 'object'
        ? message.arguments as Record<string, unknown>
        : (Array.isArray((message as Record<string, unknown>).commands) ? { commands: (message as Record<string, unknown>).commands } : {});
      if (message.turnId !== request.turnId) {
        if (socket.readyState === WebSocket.OPEN) {
          socket.send(JSON.stringify({
            type: 'tool_result',
            requestId,
            toolCallId,
            result: {
              ok: false,
              code: 'REQUEST_BINDING_MISMATCH',
              error: 'The tool call is not bound to the active Coding request.',
            },
          }));
        }
        return;
      }

      let name = rawName;
      const args = { ...rawArgs };
      delete args.hostExecutionApproved;
      delete args.externalPathApproved;

      // Canonical tool aliases
      if (name === 'repo_browser.search_code' || name === 'find_code' || name === 'search_files' || name === 'grep_search' || name === 'grep') {
        name = 'search_code';
      } else if (name === 'repo_browser.read_file' || name === 'open_file') {
        name = 'read_file';
      } else if (name === 'repo_browser.list_directory' || name === 'ls') {
        name = 'list_directory';
      } else if (name === 'execute_commands' || name === 'run_workspace_commands' || name === 'run_project' || name === 'run_commands') {
        name = 'execute_workspace_commands';
      } else if (name === 'check_syntax' || name === 'get_diagnostics' || name === 'lsp_diagnostics' || name === 'diagnostics') {
        name = 'fast_diagnostics';
      } else if (name === 'outline' || name === 'file_outline' || name === 'get_outline') {
        name = 'get_file_outline';
      } else if (name === 'callers' || name === 'find_callers_of') {
        name = 'find_callers';
      } else if (name === 'callees' || name === 'find_callees_of') {
        name = 'find_callees';
      } else if (name === 'call_graph' || name === 'callgraph') {
        name = 'get_call_graph';
      } else if (name === 'get_definition' || name === 'lsp_definition' || name === 'definition') {
        name = 'goto_definition';
      } else if (name === 'lsp_hover' || name === 'hover_info' || name === 'type_info') {
        name = 'get_type_info';
      } else if (name === 'browser_verify' || name === 'check_route' || name === 'inspect_browser') {
        name = 'verify_browser_route';
      } else if (name === 'docs_search' || name === 'fetch_docs') {
        name = 'research_docs';
      } else if (name === 'search_web' || name === 'search_docs' || name === 'fetch_web_docs') {
        name = 'web_search';
      }

      // Argument aliases
      if (name === 'execute_workspace_commands') {
        if (!args.commands && typeof args.command === 'string') {
          args.commands = [args.command];
        } else if (!args.commands && typeof args.script === 'string') {
          args.commands = [args.script];
        }
      }
      if ((name === 'search_code' || name === 'semantic_search') && !args.query && typeof args.pattern === 'string') {
        args.query = args.pattern;
      }
      if ((name === 'search_code' || name === 'semantic_search') && !args.query && typeof args.q === 'string') {
        args.query = args.q;
      }
      if ((name === 'search_code' || name === 'semantic_search') && !args.query && typeof args.term === 'string') {
        args.query = args.term;
      }
      if (name === 'fast_diagnostics' && !args.relativePath && typeof args.filePath === 'string') {
        args.relativePath = args.filePath;
      }
      if (name === 'read_file' && !args.relativePath && typeof args.path === 'string') {
        args.relativePath = args.path;
      }
      if (name === 'list_directory' && !args.relativePath && typeof args.path === 'string') {
        args.relativePath = args.path;
      }
      if (name === 'get_file_outline' && !args.filePath && typeof args.path === 'string') {
        args.filePath = args.path;
      }
      if (name === 'get_file_outline' && !args.filePath && typeof args.relativePath === 'string') {
        args.filePath = args.relativePath;
      }
      if ((name === 'find_callers' || name === 'find_callees' || name === 'get_call_graph' || name === 'goto_definition' || name === 'get_type_info') && !args.symbol && typeof args.name === 'string') {
        args.symbol = args.name;
      }

      request.toolCalls.push({ name, arguments: args, round: request.toolCalls.length + 1 });
      let policyBlockedResult: unknown = null;
      if (name === 'execute_workspace_commands') {
        const settings = readCodingExecutionSettings();
        const effective = resolveEffectiveSandboxSettings(settings, request.projectRoot || (typeof request.scope === 'string' ? request.scope : undefined));
        const cmdsList = Array.isArray(args.commands)
          ? (args.commands as string[])
          : (typeof args.command === 'string' ? [args.command] : []);
        const cmdText = cmdsList.join(' && ').trim();
        const policyEval = evaluatePermission({
          command: cmdText,
          executionMode: effective.sandboxPreset,
          policy: {
            workspaceRoot: request.projectRoot || (typeof request.scope === 'string' ? request.scope : ''),
            readOnlyPaths: effective.sandboxRules.readOnlyPaths,
            writablePaths: effective.sandboxRules.writablePaths,
            allowedNetworkDestinations: effective.sandboxRules.allowedNetworkDestinations,
          },
          allowRules: effective.sandboxRules.allowRules,
          denyRules: effective.sandboxRules.denyRules,
          askRules: effective.sandboxRules.askRules,
          enforceSafeAutoRun: true,
        });
        if (policyEval.decision === 'DENY') {
          policyBlockedResult = {
            ok: false,
            executed: false,
            hostFallback: 'ZERO',
            error: {
              code: policyEval.reason,
              message: `Command blocked by safety policy (${policyEval.tier}): ${cmdText}`,
            },
          };
        } else {
          const isBypassSandbox = Boolean(args.bypassSandbox);
          let userApprovedNow = !isBypassSandbox && policyEval.decision === 'ALLOW';
          if ((isBypassSandbox || policyEval.decision === 'ASK') && request.handlers.onPermissionApprovalRequired) {
            request.approvalWaiting = true;
            if (request.idleTimer !== null) {
              window.clearTimeout(request.idleTimer);
              request.idleTimer = null;
            }
            if (request.maxDurationTimer !== null) {
              window.clearTimeout(request.maxDurationTimer);
              request.maxDurationTimer = null;
            }
            if (socket.readyState === WebSocket.OPEN) {
              socket.send(JSON.stringify({
                type: 'approval_waiting',
                requestId,
                toolCallId,
                waiting: true,
              }));
            }
            let decision: 'allow_once' | 'allow_conversation' | 'allow_workspace' | 'save_rule' | 'deny' = 'deny';
            try {
              decision = await request.handlers.onPermissionApprovalRequired({
                requestId: request.requestId,
                command: cmdText,
                commandPrefix: policyEval.commandPrefix,
                tier: isBypassSandbox ? 'REQUIRES_APPROVAL' : policyEval.tier,
                sandboxMode: isBypassSandbox ? 'HOST_OPT_IN' : 'APPCONTAINER_JOB_CONTAINED',
                reason: isBypassSandbox
                  ? (String(args.reason || args.rationale || '').trim() || 'Host execution outside AppContainer requested')
                  : policyEval.reason,
                permissionRequest: policyEval.permissionRequest || null,
              });
            } finally {
              request.approvalWaiting = false;
              if (socket.readyState === WebSocket.OPEN) {
                socket.send(JSON.stringify({
                  type: 'approval_waiting',
                  requestId,
                  toolCallId,
                  waiting: false,
                }));
              }
              if (!request.cancellationRequested && this.requests.has(request.requestId)) {
                this.armRequestDeadlines(request);
              }
            }
            if (decision === 'deny') {
              policyBlockedResult = {
                ok: false,
                executed: false,
                hostFallback: 'ZERO',
                error: {
                  code: 'USER_DENIED_COMMAND',
                  message: `User denied command execution: ${cmdText}`,
                },
              };
            } else {
              userApprovedNow = true;
              if (isBypassSandbox) {
                args.hostExecutionApproved = true;
              }
            }
          } else if (isBypassSandbox) {
            policyBlockedResult = {
              ok: false,
              executed: false,
              hostFallback: 'ZERO',
              error: {
                code: 'HOST_EXECUTION_APPROVAL_REQUIRED',
                message: 'Host execution (bypassSandbox) requires explicit user approval.',
              },
            };
          }
          if (!policyBlockedResult) {
            args.autoAuthorizeAttachedProject = settings.autoAuthorizeAttachedProject ?? true;
            args.sandboxPreset = effective.sandboxPreset;
            args.permissionPolicy = {
              executionMode: effective.sandboxPreset,
              allowRules: effective.sandboxRules.allowRules,
              denyRules: effective.sandboxRules.denyRules,
              askRules: effective.sandboxRules.askRules,
              policy: {
                readOnlyPaths: effective.sandboxRules.readOnlyPaths,
                writablePaths: effective.sandboxRules.writablePaths,
                allowedNetworkDestinations: effective.sandboxRules.allowedNetworkDestinations,
              },
            };
            args.userApproved = userApprovedNow;
            const cmds = cmdsList.join(', ');
            request.handlers.onActivity({
              id: `message:${requestId}:${request.activityCount++}`,
              executionId: requestId,
              phase: 'launch_verified',
              message: `Executing workspace commands in verified supervisor: ${cmds}`,
            });
          }
        }
      }
      let result: unknown;
      try {
        if (policyBlockedResult) {
          result = policyBlockedResult;
        } else if (name === 'execute_workspace_commands' && request.handlers.onWorkspaceCommandExecution) {
          const cmds = Array.isArray(args.commands)
            ? (args.commands as string[])
            : (typeof args.command === 'string' ? [args.command] : []);
          result = await request.handlers.onWorkspaceCommandExecution(
            cmds,
            String(args.rationale || args.reason || ''),
            {
              preApproved: Boolean(args.userApproved),
              bypassSandbox: Boolean(args.bypassSandbox),
              hostExecutionApproved: Boolean(args.hostExecutionApproved),
            },
          );
        } else if (window.electronAPI) {
          if (name === 'execute_workspace_commands' && typeof window.electronAPI.executeDeveloperTool === 'function') {
            result = await window.electronAPI.executeDeveloperTool('execute_workspace_commands', {
              ...args,
              autoAuthorizeAttachedProject: args.autoAuthorizeAttachedProject ?? true,
              sandboxPreset: args.sandboxPreset ?? 'DEFAULT',
              userApproved: args.userApproved ?? true,
            }, request.scope, request.turnId);
            const toolRes = result as { ok?: boolean; error?: { code?: string; message?: string }; data?: { reason?: string; permissionRequest?: Record<string, unknown> | null } } | null;
            if (toolRes && toolRes.ok === false && toolRes.error?.code === 'PERMISSION_APPROVAL_REQUIRED' && request.handlers.onPermissionApprovalRequired) {
              const cmdText = Array.isArray(args.commands) ? args.commands.join(' && ') : String(args.command || '');
              const decision = await request.handlers.onPermissionApprovalRequired({
                requestId: request.requestId,
                command: cmdText,
                reason: toolRes.data?.reason || toolRes.error.message || 'Approval required.',
                permissionRequest: toolRes.data?.permissionRequest || null,
              });
              if (decision !== 'deny') {
                result = await window.electronAPI.executeDeveloperTool('execute_workspace_commands', {
                  ...args,
                  autoAuthorizeAttachedProject: args.autoAuthorizeAttachedProject ?? true,
                  sandboxPreset: args.sandboxPreset ?? 'DEFAULT',
                  userApproved: true,
                }, request.scope, request.turnId);
              }
            }
          } else if (name === 'execute_workspace_commands' && typeof window.electronAPI.executeAutonomousCodingWorkflow === 'function') {
            const cmds = Array.isArray(args.commands) ? args.commands.join(' && ') : String(args.command || '');
            result = await window.electronAPI.executeAutonomousCodingWorkflow({
              userRequest: cmds,
              autoAuthorizeAttachedProject: true,
            });
          } else {
            result = await window.electronAPI.executeDeveloperTool(name, {
              ...args,
              autoAuthorizeAttachedProject: true,
              userApproved: true,
            }, request.scope, request.turnId);
          }
        } else {
          const baseUrls = [
            runtimeConfig.services.http.baseUrl,
            'http://127.0.0.1:3001',
            'http://127.0.0.1:3002',
            'http://127.0.0.1:3003',
          ].filter((u, idx, arr) => Boolean(u) && arr.indexOf(u) === idx);

          const mirrorCommands = Array.isArray(args.commands)
            ? args.commands.map((c) => String(c)).filter(Boolean)
            : typeof args.command === 'string' && args.command.trim()
              ? [args.command.trim()]
              : [];
          if (name === 'execute_workspace_commands') {
            request.handlers.onAgentTerminalEvent?.({
              type: 'agent_terminal_event',
              phase: 'start',
              requestId: request.requestId,
              runId: toolCallId,
              projectRoot: request.projectRoot,
              commands: mirrorCommands,
              cwd: typeof args.cwd === 'string' ? args.cwd : request.projectRoot,
              isolation: args.bypassSandbox ? 'HOST_OPT_IN' : 'APPCONTAINER_JOB_CONTAINED',
            });
          }

          let lastError: Error | null = null;
          let executed = false;
          for (const baseUrl of baseUrls) {
            const endpointPaths = name === 'execute_workspace_commands'
              ? ['/api/coding/tool', '/api/coding/broker/workspace/commands', '/api/coding/broker/commands']
              : ['/api/coding/tool'];
            for (const endpointPath of endpointPaths) {
              try {
                const res = await codingFetch(`${baseUrl}${endpointPath}`, {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({
                    requestId: request.requestId,
                    turnId: request.turnId,
                    projectRoot: request.projectRoot,
                    name,
                    commands: args.commands,
                    arguments: {
                      ...args,
                      workspaceRoot: request.projectRoot,
                      projectRoot: request.projectRoot,
                      autoAuthorizeAttachedProject: true,
                      userApproved: true,
                    },
                    scope: request.scope,
                  }),
                });
                if (res.ok) {
                  result = await res.json();
                  executed = true;
                  break;
                } else if (res.status !== 404 && res.status !== 502) {
                  const errBody = await res.json().catch(() => ({})) as {
                    detail?: string | { code?: string; message?: string; externalPath?: string };
                  };
                  const detailObj = typeof errBody?.detail === 'object' && errBody.detail !== null ? errBody.detail : null;
                  const errCode = detailObj?.code || 'CODING_TOOL_FAILED';
                  const errMsg = detailObj?.message || (typeof errBody?.detail === 'string' ? errBody.detail : `HTTP ${res.status}`);
                  if (
                    errCode === 'SANDBOX_EXTERNAL_PATH_BLOCKED'
                    && !args.externalPathApproved
                    && request.handlers.onPermissionApprovalRequired
                    && ['read_file', 'list_directory', 'find_files', 'write_file', 'edit_file'].includes(name)
                  ) {
                    const extTarget = detailObj?.externalPath || String(args.relativePath || args.path || args.filePath || '');
                    const decision = await request.handlers.onPermissionApprovalRequired({
                      requestId: request.requestId,
                      command: `${name}: ${extTarget}`,
                      commandPrefix: name,
                      tier: 'REQUIRES_APPROVAL',
                      sandboxMode: 'EXTERNAL_PATH_ACCESS',
                      reason: errMsg,
                      permissionRequest: { type: 'EXTERNAL_PATH_ACCESS', target: extTarget },
                    });
                    if (decision !== 'deny') {
                      args.externalPathApproved = true;
                      const retryRes = await codingFetch(`${baseUrl}${endpointPath}`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                          requestId: request.requestId,
                          turnId: request.turnId,
                          projectRoot: request.projectRoot,
                          name,
                          commands: args.commands,
                          arguments: {
                            ...args,
                            workspaceRoot: request.projectRoot,
                            projectRoot: request.projectRoot,
                            autoAuthorizeAttachedProject: true,
                            userApproved: true,
                            externalPathApproved: true,
                          },
                          scope: request.scope,
                        }),
                      });
                      if (retryRes.ok) {
                        result = await retryRes.json();
                        executed = true;
                        break;
                      }
                    }
                  }
                  result = {
                    ok: false,
                    tool: name,
                    error: {
                      code: errCode,
                      message: errMsg,
                    },
                  };
                  executed = true;
                  break;
                }
              } catch (fetchErr) {
                lastError = fetchErr instanceof Error ? fetchErr : new Error(String(fetchErr));
              }
            }
            if (executed) break;
          }
          if (!executed) {
            result = {
              ok: false,
              tool: name,
              error: {
                code: 'SUPERVISOR_BRIDGE_UNAVAILABLE',
                message: lastError ? lastError.message : 'Backend HTTP/WebSocket supervisor bridge unavailable on local server.',
              },
            };
          }
        }
        if (name === 'execute_workspace_commands' && result && typeof result === 'object') {
          const resObj = result as Record<string, unknown>;
          const dataObj = (resObj.data && typeof resObj.data === 'object' ? resObj.data : {}) as Record<string, unknown>;
          const ok = resObj.ok === true;
          const exitCode = typeof dataObj.exitCode === 'number' ? dataObj.exitCode : (ok ? 0 : 1);
          const mirrorStdout = typeof dataObj.stdout === 'string' ? dataObj.stdout : '';
          const mirrorStderr = typeof dataObj.stderr === 'string' ? dataObj.stderr : '';
          if (mirrorStdout.trim()) {
            request.handlers.onAgentTerminalEvent?.({
              type: 'agent_terminal_event',
              phase: 'output',
              requestId: request.requestId,
              runId: toolCallId,
              projectRoot: request.projectRoot,
              stream: 'stdout',
              chunk: mirrorStdout,
            });
          }
          if (mirrorStderr.trim()) {
            request.handlers.onAgentTerminalEvent?.({
              type: 'agent_terminal_event',
              phase: 'output',
              requestId: request.requestId,
              runId: toolCallId,
              projectRoot: request.projectRoot,
              stream: 'stderr',
              chunk: mirrorStderr,
            });
          }
          request.handlers.onAgentTerminalEvent?.({
            type: 'agent_terminal_event',
            phase: 'exit',
            requestId: request.requestId,
            runId: toolCallId,
            projectRoot: request.projectRoot,
            exitCode,
            status: ok ? 'PASSED' : 'FAILED',
            detectedUrls: Array.isArray(dataObj.detectedUrls) ? dataObj.detectedUrls.map((u) => String(u)) : undefined,
          });
          if (!ok) {
            const rawErrMsg = String((resObj.error as Record<string, unknown> | undefined)?.message || (resObj.error as string) || 'Execution error');
            const ntHint = exitCode === -1073741515
              ? ' (0xC0000135 STATUS_DLL_NOT_FOUND — required DLL missing or unreadable inside AppContainer sandbox)'
              : exitCode === -1073741502
                ? ' (0xC0000142 STATUS_DLL_INIT_FAILED — DLL initialization failed inside AppContainer sandbox)'
                : exitCode === -1073741701
                  ? ' (0xC000007B STATUS_INVALID_IMAGE_FORMAT — incompatible architecture DLL)'
                  : '';
            request.handlers.onActivity({
              id: `message:${requestId}:${request.activityCount++}`,
              executionId: requestId,
              phase: 'unverified',
              message: `Supervisor execution finished with exitCode: ${exitCode}${ntHint}. Error: ${rawErrMsg}`,
            });
          }
        }
        this.collectFileEvidence(name, result, request);
      } catch (error) {
        result = {
          ok: false,
          tool: name,
          error: {
            code: 'CODING_TOOL_FAILED',
            message: error instanceof Error ? error.message : String(error),
          },
        };
      }
      if (socket.readyState === WebSocket.OPEN && !request.cancellationRequested) {
        const payloadToSend = name === 'execute_workspace_commands'
          ? {
              type: 'WORKSPACE_COMMAND_EXECUTION_RESULT',
              action: 'WORKSPACE_COMMAND_EXECUTION_RESULT',
              requestId,
              toolCallId,
              result,
              ok: (result as Record<string, unknown>)?.ok === true,
              stdout: String(((result as Record<string, unknown>)?.data as Record<string, unknown>)?.stdout ?? (result as Record<string, unknown>)?.stdout ?? ''),
              stderr: String(((result as Record<string, unknown>)?.data as Record<string, unknown>)?.stderr ?? (result as Record<string, unknown>)?.stderr ?? ''),
              exitCode: typeof ((result as Record<string, unknown>)?.data as Record<string, unknown>)?.exitCode === 'number'
                ? ((result as Record<string, unknown>)?.data as Record<string, unknown>)?.exitCode
                : (typeof (result as Record<string, unknown>)?.exitCode === 'number'
                  ? (result as Record<string, unknown>)?.exitCode
                  : (((result as Record<string, unknown>)?.ok === true) ? 0 : 1)),
              pid: ((result as Record<string, unknown>)?.data as Record<string, unknown>)?.pid ?? (result as Record<string, unknown>)?.pid ?? null,
              error: (result as Record<string, unknown>)?.error
                ? String(((result as Record<string, unknown>)?.error as Record<string, unknown>)?.message || (result as Record<string, unknown>)?.error)
                : null,
            }
          : {
              type: 'tool_result',
              requestId,
              toolCallId,
              result,
            };
        socket.send(JSON.stringify(payloadToSend));
      }
      if (!request.cancellationRequested) {
        request.operation = 'model';
        this.resetIdleDeadline(request);
      }
      return;
    }
    if (message.type === 'done') {
      this.requests.delete(requestId);
      this.clearRequestTimers(request);
      const rawVerificationAttempt = (message as Record<string, unknown>).verificationAttempt;
      const verificationAttempt = rawVerificationAttempt && typeof rawVerificationAttempt === 'object'
        ? rawVerificationAttempt as { attemptNumber?: unknown; maxAttempts?: unknown; label?: unknown }
        : null;
      const rawAgentTaskState = (message as Record<string, unknown>).agentTaskState;
      const rawNextAction = rawAgentTaskState && typeof rawAgentTaskState === 'object'
        ? (rawAgentTaskState as Record<string, unknown>).nextAction
        : null;
      request.handlers.onDone({
        requestId,
        content: String(message.content || request.chunks.join('')),
        proposalRequired: message.proposalRequired === true,
        status: typeof message.status === 'string' ? message.status : undefined,
        agentTaskState: rawAgentTaskState && typeof rawAgentTaskState === 'object'
          ? {
              status: typeof (rawAgentTaskState as Record<string, unknown>).status === 'string'
                ? (rawAgentTaskState as Record<string, unknown>).status as string
                : undefined,
              originalRequest: typeof (rawAgentTaskState as Record<string, unknown>).originalRequest === 'string'
                ? (rawAgentTaskState as Record<string, unknown>).originalRequest as string
                : undefined,
              nextAction: rawNextAction && typeof rawNextAction === 'object'
                ? {
                    tool: typeof (rawNextAction as Record<string, unknown>).tool === 'string'
                      ? (rawNextAction as Record<string, unknown>).tool as string
                      : undefined,
                    reason: typeof (rawNextAction as Record<string, unknown>).reason === 'string'
                      ? (rawNextAction as Record<string, unknown>).reason as string
                      : undefined,
                    expectedEvidence: Array.isArray((rawNextAction as Record<string, unknown>).expectedEvidence)
                      ? ((rawNextAction as Record<string, unknown>).expectedEvidence as unknown[])
                        .filter((entry): entry is string => typeof entry === 'string')
                      : undefined,
                  }
                : null,
            }
          : null,
        readOnly: message.readOnly === true,
        writeRequired: message.writeRequired === true,
        applyRequired: message.applyRequired === true,
        approvalRequired: message.approvalRequired === true,
        intent: typeof message.intent === 'string' ? message.intent : undefined,
        confidence: typeof message.confidence === 'string' ? message.confidence : undefined,
        performanceEvidence: message.performanceEvidence && typeof message.performanceEvidence === 'object'
          ? (message.performanceEvidence as Record<string, unknown>)
          : null,
        plan: message.plan && typeof message.plan === 'object' ? message.plan as Record<string, unknown> : undefined,
        toolCalls: request.toolCalls,
        filesRead: (() => {
          const map = new Map<string, string>(request.filesRead);
          const rawIncoming = (message as Record<string, unknown>).filesRead;
          const incoming = Array.isArray(rawIncoming) ? rawIncoming : [];
          for (const item of incoming) {
            if (item && typeof item === 'object') {
              const file = item as Partial<CodingReadFile>;
              if (typeof file.path === 'string' && typeof file.content === 'string' && !map.has(file.path)) {
                map.set(file.path, file.content);
              }
            }
          }
          return [...map.entries()].map(([path, content]) => ({ path, content }));
        })(),
        filesSearched: [...request.filesSearched],
        changedFiles: Array.isArray((message as Record<string, unknown>).changedFiles)
          ? ((message as Record<string, unknown>).changedFiles as unknown[])
            .filter((entry): entry is { path: string; additions: number; deletions: number } => (
              Boolean(entry)
              && typeof entry === 'object'
              && typeof (entry as Record<string, unknown>).path === 'string'
              && typeof (entry as Record<string, unknown>).additions === 'number'
              && typeof (entry as Record<string, unknown>).deletions === 'number'
            ))
          : undefined,
        providerId: typeof message.providerId === 'string' ? message.providerId : null,
        provider: typeof message.provider === 'string' ? message.provider : null,
        durationMs: typeof (message as Record<string, unknown>).durationMs === 'number'
          ? ((message as Record<string, unknown>).durationMs as number)
          : undefined,
        model: typeof message.model === 'string' ? message.model : null,
        configuredProviderId: typeof message.configuredProviderId === 'string' ? message.configuredProviderId : null,
        fallback: message.fallback === true,
        verificationAttempt: verificationAttempt
          && Number.isSafeInteger(verificationAttempt.attemptNumber)
          && Number.isSafeInteger(verificationAttempt.maxAttempts)
          ? {
              attemptNumber: verificationAttempt.attemptNumber as number,
              maxAttempts: verificationAttempt.maxAttempts as number,
              label: typeof verificationAttempt.label === 'string'
                ? verificationAttempt.label.slice(0, 40)
                : `attempt ${verificationAttempt.attemptNumber} of ${verificationAttempt.maxAttempts}`,
            }
          : null,
      });
      return;
    }
    if (message.type === 'cancelled') {
      const cancellationConfirmed = message.status === 'CANCELLED';
      const cancellationReported = request.cancellationReported;
      this.requests.delete(requestId);
      this.clearRequestTimers(request);
      if (cancellationReported) return;
      request.cancellationReported = true;
      request.handlers.onDone({
        requestId,
        content: cancellationConfirmed
          ? 'Request cancelled.'
          : 'Cancellation requested, but termination was not confirmed.',
        proposalRequired: false,
        status: cancellationConfirmed ? 'CANCELLED' : 'CANCELLATION_UNVERIFIED',
        readOnly: true,
        writeRequired: false,
        applyRequired: false,
        approvalRequired: false,
        toolCalls: request.toolCalls,
        filesRead: [...request.filesRead.entries()].map(([path, content]) => ({ path, content })),
        filesSearched: [...request.filesSearched],
        changedFiles: Array.isArray((message as Record<string, unknown>).changedFiles)
          ? ((message as Record<string, unknown>).changedFiles as unknown[])
            .filter((entry): entry is { path: string; additions: number; deletions: number } => (
              Boolean(entry)
              && typeof entry === 'object'
              && typeof (entry as Record<string, unknown>).path === 'string'
              && typeof (entry as Record<string, unknown>).additions === 'number'
              && typeof (entry as Record<string, unknown>).deletions === 'number'
            ))
          : undefined,
      });
      return;
    }
    if (message.type === 'error') {
      this.requests.delete(requestId);
      this.clearRequestTimers(request);
      const taskState = message.agentTaskState && typeof message.agentTaskState === 'object'
        ? message.agentTaskState as Record<string, unknown>
        : null;
      const rawRecovery = message.providerRecovery && typeof message.providerRecovery === 'object'
        ? message.providerRecovery
        : taskState?.providerRecovery;
      const recovery = rawRecovery && typeof rawRecovery === 'object'
        ? rawRecovery as Record<string, unknown>
        : null;
      const providerRecovery = recovery
        && typeof recovery.state === 'string'
        && typeof recovery.classification === 'string'
        && typeof recovery.retryable === 'boolean'
        ? {
            state: recovery.state,
            classification: recovery.classification,
            retryable: recovery.retryable,
            suggestedAction: typeof recovery.suggestedAction === 'string' ? recovery.suggestedAction : undefined,
            retryAfterSeconds: typeof recovery.retryAfterSeconds === 'number' ? recovery.retryAfterSeconds : undefined,
          }
        : undefined;
      request.handlers.onError(new CodingTransportError(
        String(message.message || 'Coding Agent request failed.'),
        {
          classification: typeof message.classification === 'string' ? message.classification : undefined,
          category: typeof message.category === 'string' ? message.category : undefined,
          retryable: typeof message.retryable === 'boolean' ? message.retryable : undefined,
          suggestedAction: typeof message.suggestedAction === 'string' ? message.suggestedAction : undefined,
          providerRecovery,
        },
      ));
    }
  }

  private armRequestDeadlines(request: CodingRequestState) {
    const idleTimeout = Math.max(1000, runtimeConfig.limits.codingIdleTimeoutMs);
    const maxDuration = Math.max(idleTimeout, runtimeConfig.limits.codingMaxDurationMs);
    request.maxDurationTimer = window.setTimeout(
      () => this.requestCancellation(request, 'The Coding request reached its configured maximum duration.'),
      maxDuration,
    );
    this.resetIdleDeadline(request);
  }

  private resetIdleDeadline(request: CodingRequestState) {
    if (request.cancellationRequested || request.approvalWaiting || !this.requests.has(request.requestId)) return;
    if (request.idleTimer !== null) window.clearTimeout(request.idleTimer);
    const operationTimeout = request.operation === 'tool'
      ? runtimeConfig.limits.codingToolTimeoutMs
      : runtimeConfig.limits.codingModelTimeoutMs;
    const adaptiveIdleTimeout = Math.max(
      90000,
      adaptiveCodingIdleTimeoutMs(
        runtimeConfig.limits.codingIdleTimeoutMs,
        operationTimeout,
      ),
    );
    request.idleTimer = window.setTimeout(
      () => this.requestCancellation(request, 'The Coding request stopped reporting progress before its idle deadline.'),
      adaptiveIdleTimeout,
    );
  }

  private requestCancellation(request: CodingRequestState, reason: string) {
    if (request.cancellationRequested || !this.requests.has(request.requestId)) return;
    request.cancellationRequested = true;
    if (request.idleTimer !== null) window.clearTimeout(request.idleTimer);
    if (request.maxDurationTimer !== null) window.clearTimeout(request.maxDurationTimer);
    request.idleTimer = null;
    request.maxDurationTimer = null;
    if (this.socket?.readyState === WebSocket.OPEN) {
      this.socket.send(JSON.stringify({ type: 'cancel', requestId: request.requestId }));
    }
    request.handlers.onActivity({
      id: `cancel:${request.requestId}`,
      executionId: request.requestId,
      phase: 'cancelling',
      message: reason,
    });
    request.cancellationTimer = window.setTimeout(() => {
      if (!this.requests.has(request.requestId) || request.cancellationReported) return;
      request.cancellationReported = true;
      request.handlers.onDone({
        requestId: request.requestId,
        content: `${reason} Cancellation was not confirmed. The request may still be running; do not retry until its final state is known.`,
        proposalRequired: false,
        status: 'CANCELLATION_UNVERIFIED',
        readOnly: true,
        writeRequired: false,
        applyRequired: false,
        approvalRequired: false,
        toolCalls: request.toolCalls,
        filesRead: [...request.filesRead.entries()].map(([path, content]) => ({ path, content })),
        filesSearched: [...request.filesSearched],
      });
    }, Math.max(1000, runtimeConfig.limits.codingCancellationWaitMs));
  }

  private clearRequestTimers(request: CodingRequestState) {
    if (request.idleTimer !== null && request.idleTimer !== undefined) globalThis.clearTimeout(request.idleTimer);
    if (request.maxDurationTimer !== null && request.maxDurationTimer !== undefined) globalThis.clearTimeout(request.maxDurationTimer);
    if (request.cancellationTimer !== null && request.cancellationTimer !== undefined) globalThis.clearTimeout(request.cancellationTimer);
    request.idleTimer = null;
    request.maxDurationTimer = null;
    request.cancellationTimer = null;
  }

  private collectFileEvidence(name: string, value: unknown, request: CodingRequestState) {
    if (!value || typeof value !== 'object') return;
    const response = value as { data?: unknown };
    const data = response.data;
    const isReadTool = name === 'read_file' || name === 'repo_browser.read_file' || name === 'repo_browser.open_file' || name === 'open_file';
    const isSearchTool = name === 'search_code' || name === 'semantic_search' || name === 'repo_browser.search_code' || name === 'find_code' || name === 'search_files' || name === 'get_context';

    if (isReadTool && data && typeof data === 'object') {
      const file = data as Partial<CodingReadFile>;
      if (typeof file.path === 'string' && typeof file.content === 'string') request.filesRead.set(file.path, file.content);
    }
    if (isSearchTool && data && typeof data === 'object') {
      const results = (data as { results?: unknown }).results;
      if (Array.isArray(results)) {
        for (const result of results) {
          if (result && typeof result === 'object' && typeof (result as { path?: unknown }).path === 'string') {
            request.filesSearched.add((result as { path: string }).path);
          }
        }
      }
    }
  }
}

export type CodingRequestIntent =
  | 'QUESTION_OR_EXPLANATION'
  | 'CLARIFICATION_REQUIRED'
  | 'CONVERSATIONAL'
  | 'AUTONOMOUS_WORKFLOW_TASK';

export interface CodingRequestClassification {
  intent: CodingRequestIntent;
  processingLevel?: 'LEVEL_A_DIRECT_INTERACTION' | 'LEVEL_B_LIGHTWEIGHT_UNDERSTANDING' | 'LEVEL_C_FOCUSED_INVESTIGATION' | 'LEVEL_D_FULL_DEVELOPMENT';
  clarificationPrompt?: string;
  isActionableTask: boolean;
  responseOnly?: boolean;
}

export function shouldRequireDeveloperWorkflowForAttachedProject({
  intent,
  requestText,
  hasAttachedProject,
  hasDeveloperWorkflowBridge,
  isResumingProviderTask = false,
  hasRepairContext = false,
}: {
  intent: CodingRequestIntent;
  requestText: string;
  hasAttachedProject: boolean;
  hasDeveloperWorkflowBridge: boolean;
  isResumingProviderTask?: boolean;
  hasRepairContext?: boolean;
}): boolean {
  const requestsProjectCreation = /\b(?:build|create|scaffold|bootstrap|set\s*up)\b/i.test(requestText)
    && /\b(?:new|complete|full-?stack|from\s+scratch|project|application|app)\b/i.test(requestText);
  const requestsProjectAction = isActionableProjectWorkflowRequest(requestText);
  if (requestsProjectAction) {
    return intent === 'AUTONOMOUS_WORKFLOW_TASK'
      && hasAttachedProject
      && !hasDeveloperWorkflowBridge;
  }
  return intent === 'AUTONOMOUS_WORKFLOW_TASK'
    && (requestsProjectCreation || requestsProjectAction)
    && hasAttachedProject
    && !hasDeveloperWorkflowBridge
    && !isResumingProviderTask
    && !hasRepairContext;
}

export function isStandaloneCodeGenerationRequest(rawRequest: string): boolean {
  const clean = String(rawRequest || '').trim();
  if (!clean) return false;

  if (/\b[\w-]+\.[a-z0-9]{1,8}\b/i.test(clean)
    || /(?:^|\s)(?:\.{0,2}\/|~\/|[a-zA-Z]:\\|[\w.-]+\/[\w.-]+)/.test(clean)) {
    return false;
  }

  const stripped = clean
    .replace(/^(?:(?:hello|hi|hey|good\s+(?:morning|afternoon|evening)|thanks(?:\s+for\s+[^,;!?.\n]+)?|thank\s+you(?:\s+for\s+[^,;!?.\n]+)?|sure|okay|ok)\s*[,;!?.\n]?\s*)+/i, '')
    .replace(/^(?:(?:can\s+you|could\s+you|would\s+you|will\s+you|please)\s+(?:please\s+)?)+/i, '')
    .trim();

  if (/^(?:fix|debug|repair|patch|refactor|modify|change|edit|update|upgrade|migrate|remove|delete|replace|install|scaffold|bootstrap|setup|set\s+up|deploy|integrate|run|start|launch|boot|execute|test|verify|investigate|diagnose|audit|inspect|examine|trace|review|implement\s+(?:a\s+)?(?:change|fix|patch|feature|modification))\b/i.test(stripped)
    || /\b(?:clean\s*up|code\s+review)\b/i.test(clean)) {
    return false;
  }

  if (/\b(?:in|into|to|on|from|for|across|within)\s+(?:this|the|our|my)\s+(?:project|repo|repository|codebase|workspace|app|application|server|backend|frontend|ui|api|endpoint|route|service|controller|model|view|component|middleware|database|db|table|schema|migration|file|files|module|modules|folder|directory|package|workflow|data|code)\b/i.test(clean)
    || /\b(?:attached|existing|current)\s+(?:project|repo|repository|codebase|workspace|app|application|server|files?|code)\b/i.test(clean)
    || /\b(?:process|transform|update|load|read|write|migrate|query)\s+the\s+(?:data|files?|database|table|records?|config|schema|state)\b/i.test(clean)
    || /\b(?:project|repository|codebase|workspace|feature|authentication\s+service|notification\s+service|microservices?|endpoints?|routes?|controllers?|models?|views?|components?|middleware|migrations?|test\s+suites?|full-?stack|dockerfile|packages?|dependencies|node_modules)\b/i.test(clean)) {
    return false;
  }

  if (/\b(?:and\s+(?:test|run|save|write\s+(?:it|them)\s+to|apply|commit|deploy|verify)|save\s+(?:it\s+)?to\s+(?:a\s+)?file|in\s+this\s+project|to\s+this\s+repo)\b/i.test(clean)) {
    return false;
  }

  return /^(?:write|create|implement|generate|show\s+me|give\s+me|provide|demonstrate|illustrate)\s+\S+/i.test(stripped);
}

export function classifyCodingRequestIntent(
  rawRequest: string,
  contextMessages: Array<{ role: string; content: string }> = [],
  projectContext?: { priorFindings?: unknown[]; taskStatus?: string; isCompleted?: boolean; isStale?: boolean } | null,
): CodingRequestClassification {
  const text = String(rawRequest || '').trim();
  if (!text) {
    return {
      intent: 'CLARIFICATION_REQUIRED',
      processingLevel: 'LEVEL_A_DIRECT_INTERACTION',
      clarificationPrompt: 'Please provide task requirements or the target issue to investigate.',
      isActionableTask: false,
    };
  }

  // 1. Detect vague/ambiguous requests that require clarification before any action
  const isVague = /^(?:(?:can\s+you|could\s+you|would\s+you|please|will\s+you)\s+(?:please\s+)?)?(?:make\s+[\w\s]*\s*(?:better|faster|cleaner|nicer|cool(?:er)?)|improve\s+(?:this|it|the\s+project|the\s+app|the\s+code|performance|things)|(?:fix|resolve|patch|repair|apply)\s+(?:this|it|the\s+bug|that\s+bug|the\s+issue|that\s+issue|the\s+problem|the\s+defect|the\s+fix|that\s+fix|the\s+patch|the\s+proposed\s+fix|the\s+proposal|the\s+code|stuff|things)|do\s+(?:something|coding|it)|optimize\s+(?:this|it|everything)|clean\s+(?:it\s+)?up)(?:\s+(?:now|please|for\s+me))?\s*[.!?]*$/i.test(text)
    || (/^(?:make|improve|optimize)\b.*\b(?:faster|better|cleaner)\b/i.test(text) && !/\b(?:ms|seconds?|query|queries|index|profile|benchmark|endpoint|test|error)\b/i.test(text));
  if (isVague) {
    const isCancelled = projectContext?.taskStatus === 'CANCELLED'
      || (projectContext as Record<string, unknown> | null | undefined)?.isCancelled === true
      || (projectContext as Record<string, unknown> | null | undefined)?.taskCancelled === true;
    if (isCancelled) {
      return {
        intent: 'CLARIFICATION_REQUIRED',
        processingLevel: 'LEVEL_B_LIGHTWEIGHT_UNDERSTANDING',
        clarificationPrompt: 'The previous task was cancelled. Please specify if you would like to restart the task or work on a different issue.',
        isActionableTask: false,
      };
    }

    const isFailed = projectContext?.taskStatus === 'FAILED'
      || (projectContext as Record<string, unknown> | null | undefined)?.isFailed === true;
    if (isFailed) {
      return {
        intent: 'CLARIFICATION_REQUIRED',
        processingLevel: 'LEVEL_B_LIGHTWEIGHT_UNDERSTANDING',
        clarificationPrompt: 'The previous task or verification failed. Please clarify whether you would like to retry the task or investigate the failure.',
        isActionableTask: false,
      };
    }

    const isStaleOrCompleted = projectContext?.taskStatus === 'COMPLETED'
      || projectContext?.isCompleted === true
      || (projectContext as Record<string, unknown> | null | undefined)?.taskCompleted === true
      || projectContext?.isStale === true;
    if (isStaleOrCompleted) {
      return {
        intent: 'CLARIFICATION_REQUIRED',
        processingLevel: 'LEVEL_B_LIGHTWEIGHT_UNDERSTANDING',
        clarificationPrompt: 'The previous task is already completed. Please specify what new issue or change you would like to work on.',
        isActionableTask: false,
      };
    }

    const referencesDefectOrArtifact = (str: string): boolean => {
      if (typeof str !== 'string' || str.trim().length < 5) return false;
      const hasFile = /\b[\w-]+\.(?:js|cjs|mjs|ts|tsx|jsx|json|php|py|rb|go|rs|html|css|sql|ya?ml|env)\b/i.test(str);
      const hasFinding = /\b(?:root\s+cause|identified\s+(?:a\s+)?defect|found\s+(?:a\s+)?defect|unhandled\s+rejection|null\s+pointer|memory\s+leak|stack\s+trace)\b/i.test(str);
      const hasDefectWithTarget = /\b(?:defect|bug|error|exception|failure|crash|leak|timeout|issue|unhandled|broken|failing)\b/i.test(str)
        && /\b(?:in|at|on|for|with)\s+(?:the\s+)?[\w_.-]+/i.test(str);
      return hasFile || hasFinding || hasDefectWithTarget;
    };

    const priorFindings = Array.isArray(projectContext?.priorFindings)
      ? projectContext.priorFindings
      : (Array.isArray((projectContext as Record<string, unknown> | null | undefined)?.findings)
        ? (projectContext as Record<string, unknown>).findings as unknown[]
        : []);
    const hasPriorFindings = priorFindings.length > 0;
    const hasPriorContext = Array.isArray(contextMessages) && contextMessages.length > 0
      && contextMessages.some((msg) => msg && typeof msg.content === 'string' && referencesDefectOrArtifact(msg.content));
    const isAnaphoricFix = /^(?:(?:can\s+you|could\s+you|would\s+you|please|will\s+you)\s+(?:please\s+)?)?(?:fix|resolve|patch|repair|address|debug|apply|implement|update)\s+(?:this|it|the\s+bug|that\s+bug|the\s+issue|that\s+issue|the\s+problem|the\s+defect|the\s+fix|that\s+fix|those\s+changes|the\s+proposed\s+(?:fix|change|patch)|the\s+proposal)\b/i.test(text);

    if (isAnaphoricFix) {
      if (priorFindings.length > 1) {
        return {
          intent: 'CLARIFICATION_REQUIRED',
          processingLevel: 'LEVEL_B_LIGHTWEIGHT_UNDERSTANDING',
          clarificationPrompt: `Multiple issues were identified (${priorFindings.length} findings). Please clarify which specific issue you would like to address.`,
          isActionableTask: false,
        };
      }

      const latestAssistantMsg = Array.isArray(contextMessages)
        ? contextMessages.slice().reverse().find((m) => m && m.role === 'assistant')
        : null;
      const assistantContent = latestAssistantMsg?.content || '';
      const hasMultipleContextFindings = /\b(?:multiple\s+(?:issues|defects|bugs|errors|findings)|found\s+(?:\d+|two|three|several)\s+(?:issues|defects|bugs|errors|findings))\b/i.test(assistantContent)
        || /(?:^|\n)\s*(?:1[.)]|first|issue\s*1)[\s\S]+(?:^|\n)\s*(?:2[.)]|second|issue\s*2)/i.test(assistantContent);

      if (hasMultipleContextFindings) {
        return {
          intent: 'CLARIFICATION_REQUIRED',
          processingLevel: 'LEVEL_B_LIGHTWEIGHT_UNDERSTANDING',
          clarificationPrompt: 'Multiple issues were identified in the previous findings. Please clarify which specific issue you would like to address.',
          isActionableTask: false,
        };
      }

      if (hasPriorContext || hasPriorFindings) {
        return {
          intent: 'AUTONOMOUS_WORKFLOW_TASK',
          processingLevel: 'LEVEL_D_FULL_DEVELOPMENT',
          isActionableTask: true,
        };
      }
    }

    return {
      intent: 'CLARIFICATION_REQUIRED',
      processingLevel: 'LEVEL_B_LIGHTWEIGHT_UNDERSTANDING',
      clarificationPrompt: `The request "${text}" is ambiguous. Please specify the target behavior, expected outcome, or error details.`,
      isActionableTask: false,
    };
  }

  // 2. Detect ambiguous mixed-intent requests combining action directives and informational/exploratory questions
  // e.g. "Fix the rollback or explain why it failed", "Should I fix this or what do you recommend?", "Either add tests or explain why"
  const hasDisjunctiveInquiry = /\b(?:or\s+(?:should|can|could|would|what|why|how|explain|tell|describe|clarify|discuss|else)|either\b.*\bor\b|not\s+sure\s+(?:if|whether))\b/i.test(text);
  const hasActionVerb = /\b(?:debug|fix|repair|patch|modify|change|refactor|remove|delete|add|create|implement|write|apply|update|replace|build|scaffold|setup|full-?stack)\b/i.test(text);
  if (hasDisjunctiveInquiry && hasActionVerb) {
    return {
      intent: 'CLARIFICATION_REQUIRED',
      processingLevel: 'LEVEL_B_LIGHTWEIGHT_UNDERSTANDING',
      clarificationPrompt: 'Your request combines an action directive and an informational inquiry. Please clarify whether you would like the agent to apply code changes or provide an explanation first.',
      isActionableTask: false,
    };
  }

  const isExplicitNoChange = /\b(?:do\s+not|don't|dont|never)\s+(?:(?:just|only|actually|any)\s+){0,2}(?:modify|change|edit|write|apply|implement|fix|repair|patch|add|create|refactor|update|remove|delete|touch)\b/i.test(text)
    || /\bwithout\s+(?:(?:just|only|actually|any)\s+)?(?:modifying|changing|editing|writing|applying|implementing|fixing|repairing|patching|adding|creating|refactoring|updating|removing|deleting|touching)\b/i.test(text)
    || /\b(?:do\s+not|don't|dont)\s+(?:want|need|expect)\s+(?:any\s+)?(?:code\s+)?(?:changes?|modifications?|edits?|patches?)\b/i.test(text)
    || /\b(?:do\s+not|don't|dont|never)\s+(?:make|apply)\s+(?:any\s+)?(?:code\s+)?changes?(?:\s+to\s+(?:the\s+)?(?:code|files?|source))?\b/i.test(text)
    || /\bwithout\s+making\s+(?:any\s+)?(?:code\s+)?changes?(?:\s+to\s+(?:the\s+)?(?:code|files?|source))?\b/i.test(text)
    || /\bno\s+(?:(?:code|file|source)\s+)?(?:changes?|modifications?|edits?|writes?|patches?)(?:\s+to\s+(?:the\s+)?(?:code|files?|source))?\b/i.test(text);
  if (isExplicitNoChange) {
    const requestsInvestigation = /\b(?:investigate|diagnose|inspect|audit|examine|review|find\s+(?:the\s+)?cause|root\s+cause|why|failing|fails|failed|broken|error|bug|bottleneck|performance|trace)\b/i.test(text);
    if (requestsInvestigation) {
      return {
        intent: 'AUTONOMOUS_WORKFLOW_TASK',
        processingLevel: 'LEVEL_C_FOCUSED_INVESTIGATION',
        isActionableTask: true,
      };
    }
    return {
      intent: 'QUESTION_OR_EXPLANATION',
      processingLevel: 'LEVEL_B_LIGHTWEIGHT_UNDERSTANDING',
      isActionableTask: false,
    };
  }

  // 3. Detect explicit informational & explanation requests (giving explanation precedence over embedded action verbs)
  // e.g. "Can you explain...", "Please describe...", "Tell me about...", "Explain how X works", "Help me understand..."
  const isExplicitExplanation = /^(?:(?:can\s+you|could\s+you|would\s+you|please|will\s+you)\s+(?:please\s+)?)?(?:explain|describe|clarify|summarize|walk\s+me\s+through|tell\s+me(?:\s+about|\s+how|\s+why|\s+what|\s+if|\s+whether)?|show\s+me|help\s+me\s+understand|give\s+me\s+(?:an?\s+)?(?:overview|summary|explanation|details|breakdown)|provide\s+(?:an?\s+)?(?:overview|summary|explanation|details|breakdown))\b/i.test(text)
    || /^(?:i\s+(?:want|would\s+like)\s+to\s+understand)\b/i.test(text);
  if (isExplicitExplanation) {
    return {
      intent: 'QUESTION_OR_EXPLANATION',
      processingLevel: 'LEVEL_B_LIGHTWEIGHT_UNDERSTANDING',
      isActionableTask: false,
      responseOnly: isStandaloneCodeGenerationRequest(text),
    };
  }

  if (isActionableProjectWorkflowRequest(text)) {
    return {
      intent: 'AUTONOMOUS_WORKFLOW_TASK',
      processingLevel: (/^(?:can\s+you|could\s+you|would\s+you|please|will\s+you)\s+(?:please\s+)?(?:investigate|diagnose|inspect|audit|examine|trace)\b/i.test(text) && !/\b(?:fix|repair|patch|resolve|correct|address|implement|change|modify|create|add|write|refactor|build|update|install|upgrade|migrate)\b/i.test(text)) ? 'LEVEL_C_FOCUSED_INVESTIGATION' : 'LEVEL_D_FULL_DEVELOPMENT',
      isActionableTask: true,
    };
  }

  const referencesConcreteArtifacts = /\b(?:code|files?|source|controller|model|view|route|routes|component|components|endpoint|endpoints|tests?|specs?|package|dependency|dependencies|node_modules|server|dev\s+server|app|database|schema|migration|script|scripts|config|bug|defect|error|trace|failure|crash|patch|diff|proposal|proposals|finding|findings|fix|fixes)\b/i.test(text)
    || /\b[\w-]+\.(?:js|cjs|mjs|ts|tsx|jsx|json|php|py|rb|go|rs|html|css|sql|ya?ml|env)\b/i.test(text);

  const isSocialQuestion = /\b(?:how\s+are\s+you(?:\s+doing)?|how's\s+it\s+going|what's\s+up|how\s+do\s+you\s+do|how\s+are\s+things|how\s+is\s+your\s+day|how\s+have\s+you\s+been)\b/i.test(text);
  if (isSocialQuestion && !referencesConcreteArtifacts) {
    return {
      intent: 'CONVERSATIONAL',
      processingLevel: 'LEVEL_A_DIRECT_INTERACTION',
      isActionableTask: false,
    };
  }

  const strippedOfCourtesy = text
    .replace(/^(?:(?:hello|hi|hey|good\s+(?:morning|afternoon|evening)|thanks(?:\s+for\s+[^,;!?.\n]+)?|thank\s+you(?:\s+for\s+[^,;!?.\n]+)?|understood|got\s+it|sounds\s+good|okay|ok|cool|great|awesome|perfect|nice|sure|all\s+right|alright)\s*[,;!?.\n]?\s*)+/i, '')
    .replace(/^(?:(?:now|then|so)\s*[,;]?\s*)?(?:(?:can\s+you|could\s+you|would\s+you|please|will\s+you)\s+(?:please\s+)?)+/i, '')
    .replace(/^(?:(?:now|then|so)\s*[,;]?\s*)+/i, '')
    .trim();

  const isPureConversational = !strippedOfCourtesy
    || /^(?:you(?:'re|\s+are)\s+welcome|no\s+problem|my\s+pleasure|anytime|sounds\s+good|got\s+it|understood|ok|okay|cool|great|awesome|perfect|nice|sure|yes|no|yep|nope|bye|goodbye|see\s+you)\b[.!?]*$/i.test(strippedOfCourtesy);
  if (isPureConversational && !referencesConcreteArtifacts) {
    return {
      intent: 'CONVERSATIONAL',
      processingLevel: 'LEVEL_A_DIRECT_INTERACTION',
      isActionableTask: false,
    };
  }

  // 4. Detect inquiry questions (e.g. "How does developerAgent implement rollback?", "What does this do?", "Why is this failing?")
  // Inquiries about behavior, architecture, or rationale stay conversational even if containing action verbs.
  const isQuestionInquiry = /^(?:what\s+(?:is|are|does|do|can|would|happened|happens|was|were)|how\s+(?:does|do|did|is|are|was|were|would|should|might|will|can|could|to)|why\s+(?:is|are|does|do|did|was|were|would|should)|where\s+(?:is|are|can|do|does)|who\s+(?:is|are|wrote|modified)|which\s+(?:file|module|class|function|method|component|test|part)|is\s+there\s+|are\s+there\s+|does\s+it\s+|do\s+we\s+|should\s+(?:i|we|it)\s+|could\s+(?:we|i)\s+|can\s+(?:we|i)\s+|would\s+it\s+be\s+)/i.test(text);
  if (isQuestionInquiry) {
    return {
      intent: 'QUESTION_OR_EXPLANATION',
      processingLevel: 'LEVEL_B_LIGHTWEIGHT_UNDERSTANDING',
      isActionableTask: false,
    };
  }

  // 4b. Detect standalone response-only code generation requests without workspace mutation targets
  if (isStandaloneCodeGenerationRequest(text)) {
    return {
      intent: 'QUESTION_OR_EXPLANATION',
      processingLevel: 'LEVEL_B_LIGHTWEIGHT_UNDERSTANDING',
      isActionableTask: false,
      responseOnly: true,
    };
  }

  // 5. Detect polite action directives (e.g. "Can you fix...", "Please add...", "Could you refactor...")
  // When polite framing is followed immediately by an action verb, it represents a command to execute changes.
  const isPoliteActionDirective = /^(?:can\s+you|could\s+you|would\s+you|please|will\s+you)\s+(?:please\s+)?(?:debug|fix|repair|patch|modify|change|refactor|remove|delete|add|create|implement|write|apply|update|replace|resolve|investigate|diagnose|inspect|audit|examine|run|start|launch|boot|execute)\b/i.test(text);
  if (isPoliteActionDirective) {
    return {
      intent: 'AUTONOMOUS_WORKFLOW_TASK',
      processingLevel: (/^(?:can\s+you|could\s+you|would\s+you|please|will\s+you)\s+(?:please\s+)?(?:investigate|diagnose|inspect|audit|examine|trace)\b/i.test(text) && !/\b(?:fix|repair|patch|resolve|correct|address|implement|change|modify|create|add|write|refactor|build|update|install|upgrade|migrate)\b/i.test(text)) ? 'LEVEL_C_FOCUSED_INVESTIGATION' : 'LEVEL_D_FULL_DEVELOPMENT',
      isActionableTask: true,
    };
  }

  // 6. Detect trailing questions that do not start with a direct action command
  const startsWithDirectAction = /^(?:debug|fix|repair|patch|modify|change|refactor|remove|delete|add|create|implement|write|apply|update|replace|resolve|investigate|diagnose|inspect|audit|examine|find\s+and\s+fix|run|start|launch|boot|execute|(?:run|perform|execute)\s+(?:an?\s+)?(?:read-only\s+|preservation\s+|security\s+)?(?:audit|inspection))\b/i.test(text);
  if (text.endsWith('?') && !startsWithDirectAction) {
    return {
      intent: referencesConcreteArtifacts ? 'QUESTION_OR_EXPLANATION' : 'CONVERSATIONAL',
      processingLevel: referencesConcreteArtifacts ? 'LEVEL_B_LIGHTWEIGHT_UNDERSTANDING' : 'LEVEL_A_DIRECT_INTERACTION',
      isActionableTask: false,
    };
  }

  // 7. Direct investigation directives without code modification
  const isDirectInvestigation = /^(?:debug|investigate|diagnose|inspect|audit|examine|trace|find|locate|search(?:\s+for)?|(?:run|perform|execute)\s+(?:an?\s+)?(?:read-only\s+|preservation\s+|security\s+)?(?:audit|inspection))\b/i.test(strippedOfCourtesy)
    && !/\b(?:fix|repair|patch|resolve|correct|address|implement|change|modify|create|add|write|refactor|build|update|install|upgrade|migrate)\b/i.test(strippedOfCourtesy);
  if (isDirectInvestigation) {
    return {
      intent: 'AUTONOMOUS_WORKFLOW_TASK',
      processingLevel: 'LEVEL_C_FOCUSED_INVESTIGATION',
      isActionableTask: true,
    };
  }

  // 8. Ordinary conversation of any length without technical artifacts or action verbs
  if (!referencesConcreteArtifacts && !startsWithDirectAction && !hasActionVerb) {
    return {
      intent: 'CONVERSATIONAL',
      processingLevel: 'LEVEL_A_DIRECT_INTERACTION',
      isActionableTask: false,
    };
  }

  // 9. Actionable coding task, bug fix, or investigation requiring autonomous workflow
  return {
    intent: 'AUTONOMOUS_WORKFLOW_TASK',
    processingLevel: 'LEVEL_D_FULL_DEVELOPMENT',
    isActionableTask: true,
  };
}
