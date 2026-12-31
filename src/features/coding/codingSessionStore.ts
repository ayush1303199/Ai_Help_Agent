import { runtimeConfig } from '../../config/runtimeConfig.ts';
import { writeAppState } from '../../config/appStateStorage.ts';

export interface CodingImageAttachment {
  id: string;
  name: string;
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp';
  dataBase64: string;
  sizeBytes?: number;
}

export interface CodingHistoryMessage {
  role: 'user' | 'assistant';
  content: string;
  createdAt?: string;
  feedback?: 'up' | 'down' | null;
  changedFiles?: Array<{ path: string; additions: number; deletions: number; diffPreview?: string }>;
  attachments?: CodingImageAttachment[];
}

export interface CodingPatchRecord {
  proposalId?: string;
  files: string[];
  state: string;
  appliedAt?: string;
  verification?: string;
}

export type CodingTaskLifecycleStatus = 'running' | 'needs_approval' | 'ready_for_review' | 'completed' | 'failed';

export interface CodingConversationState {
  id: string;
  title?: string;
  messages: CodingHistoryMessage[];
  updatedAt: string;
  projectRoot?: string | null;
  executionMode?: 'local' | 'worktree';
  worktreePath?: string;
  worktreeBranch?: string;
  lifecycleStatus?: CodingTaskLifecycleStatus;
  latestActivityLabel?: string;
  diffTotals?: { additions: number; deletions: number };
  pendingPlan?: Record<string, unknown> | null;
  appliedPatchLog?: CodingPatchRecord[];
  providerNeutralSummary?: string;
  lastUsedProvider?: { id?: string; label?: string; model?: string; changedAt?: string } | null;
}

export type CodingPreferenceCategory = 'naming' | 'indentation' | 'comments' | 'error-handling' | 'testing' | 'other';

export interface CodingPreference {
  id: string;
  category: CodingPreferenceCategory;
  text: string;
  enabled: boolean;
  source: 'user_correction';
  createdAt: string;
  updatedAt: string;
}

const SESSION_KEY = 'coding-session-state';
const PREFERENCES_KEY = 'coding-preferences-v1';
const MAX_SESSIONS = runtimeConfig.codingSession.maxSessions;
const MAX_PREFERENCES = runtimeConfig.codingSession.maxPreferences;

function isMessage(value: unknown): value is CodingHistoryMessage {
  if (!value || typeof value !== 'object') return false;
  const item = value as Partial<CodingHistoryMessage>;
  return (item.role === 'user' || item.role === 'assistant') && typeof item.content === 'string';
}

function isConversation(value: unknown): value is CodingConversationState {
  if (!value || typeof value !== 'object') return false;
  const item = value as Partial<CodingConversationState>;
  return typeof item.id === 'string'
    && typeof item.updatedAt === 'string'
    && Array.isArray(item.messages)
    && item.messages.every(isMessage);
}

function sanitizePreferenceText(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const text = value.replace(/\s+/g, ' ').trim().slice(0, runtimeConfig.codingSession.maxPreferenceChars);
  if (!text || /(?:sk-[A-Za-z0-9_-]{12,}|bearer\s+|api[_-]?key|password|secret|token|credential|\.env|\/(?:users|home)\/|[A-Za-z]:\\)/i.test(text)) return null;
  if (/[{};]|```|<script|function\s*\(|=>/i.test(text)) return null;
  return text;
}

const TASK_TITLE_STOP_WORDS = new Set([
  'a', 'an', 'the', 'to', 'of', 'in', 'on', 'at', 'for', 'my', 'this', 'that', 'with', 'from', 'and',
]);

export function formatAntigravityTaskTitle(rawPrompt: string): string {
  let cleaned = String(rawPrompt || '').replace(/\s+/g, ' ').trim();
  if (!cleaned) return 'New Coding Task';
  // Strip leading /slash command & @file/path mentions
  cleaned = cleaned
    .replace(/^\/[a-z0-9_-]+\s*/i, '')
    .replace(/@[A-Za-z0-9_./\\:-]+/g, ' ')
    .replace(/\b(?:please|can you|could you|would you|hey|hi)\b/gi, ' ')
    .replace(/\bat the top of\s+[A-Za-z0-9_./\\-]+/gi, ' ')
    .replace(/\bin\s+[A-Za-z0-9_./\\-]+\.(?:js|jsx|ts|tsx|py|json|md|css|html)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) return 'File Update Task';
  if (/^(?:describe|explain|summarize|overview|what is)\b.*\bproject\b/i.test(cleaned)) {
    return 'Project Overview';
  }

  const rawWords = cleaned.replace(/[?!.,;:]+$/g, '').split(/\s+/).filter(Boolean);
  const selected = rawWords.slice(0, 5);
  const titleCased = selected
    .map((word, index) => {
      const lower = word.toLowerCase();
      if (index > 0 && TASK_TITLE_STOP_WORDS.has(lower)) return lower;
      return lower.charAt(0).toUpperCase() + lower.slice(1);
    })
    .join(' ');

  if (titleCased.length <= 36) return titleCased || 'New Coding Task';
  const truncated = titleCased.slice(0, 36).replace(/\s+\S*$/, '').trim();
  return truncated || titleCased.slice(0, 36);
}

function normalizeConversationState(item: CodingConversationState): CodingConversationState {
  const rawTitle = typeof item.title === 'string' ? item.title.trim() : '';
  const needsNormalize = !rawTitle || rawTitle.startsWith('@') || rawTitle.startsWith('/');
  if (!needsNormalize) return item;
  const firstUser = item.messages.find((m) => m.role === 'user')?.content || rawTitle || '';
  return {
    ...item,
    title: firstUser ? formatAntigravityTaskTitle(firstUser) : 'New Coding Task',
  };
}

export function readCodingConversationStates(): CodingConversationState[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(SESSION_KEY) || '[]');
    return Array.isArray(parsed)
      ? parsed.filter(isConversation).slice(0, MAX_SESSIONS).map(normalizeConversationState)
      : [];
  } catch {
    return [];
  }
}

export function writeCodingConversationStates(states: CodingConversationState[]): boolean {
  try {
    writeAppState(SESSION_KEY, JSON.stringify(states.slice(0, MAX_SESSIONS)));
    return true;
  } catch {
    return false;
  }
}

function parseConversationTimeMs(value: string | undefined): number {
  if (!value) return 0;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function mergeCodingConversationStates(
  local: CodingConversationState[],
  remote: CodingConversationState[],
  deletedIds?: Iterable<string>,
): CodingConversationState[] {
  const removed = new Set(deletedIds ? Array.from(deletedIds, (id) => id.trim()).filter(Boolean) : []);
  const byId = new Map<string, CodingConversationState>();
  for (const candidate of [...local, ...remote]) {
    if (!isConversation(candidate)) continue;
    const id = candidate.id.trim();
    if (!id || removed.has(id)) continue;
    const normalized = normalizeConversationState(candidate);
    const current = byId.get(id);
    if (!current) {
      byId.set(id, normalized);
      continue;
    }
    const candTime = parseConversationTimeMs(normalized.updatedAt);
    const currTime = parseConversationTimeMs(current.updatedAt);
    const preservedRoot = normalized.projectRoot || current.projectRoot || null;
    if (candTime > currTime) {
      byId.set(id, { ...normalized, projectRoot: preservedRoot });
    } else if (candTime === currTime && normalized.messages.length >= current.messages.length) {
      byId.set(id, { ...normalized, projectRoot: preservedRoot });
    } else if (!current.projectRoot && preservedRoot) {
      byId.set(id, { ...current, projectRoot: preservedRoot });
    }
  }
  return Array.from(byId.values())
    .sort((a, b) => parseConversationTimeMs(b.updatedAt) - parseConversationTimeMs(a.updatedAt))
    .slice(0, MAX_SESSIONS);
}

export async function fetchSharedCodingConversations(
  baseUrl: string,
  fetchImpl: typeof fetch = fetch,
): Promise<CodingConversationState[] | null> {
  try {
    const response = await fetchImpl(`${baseUrl.replace(/\/+$/, '')}/api/coding/conversations`);
    if (!response.ok) return null;
    const data: unknown = await response.json();
    if (!data || typeof data !== 'object') return null;
    const rawList = (data as { conversations?: unknown }).conversations;
    if (!Array.isArray(rawList)) return null;
    return rawList.filter(isConversation).slice(0, MAX_SESSIONS).map(normalizeConversationState);
  } catch {
    return null;
  }
}

export interface CodingConversationSummary {
  id: string;
  title: string;
  projectRoot: string | null;
  updatedAt: string;
  messageCount: number;
  snippet?: string;
}

export async function fetchSharedConversationSummaries(
  baseUrl: string,
  fetchImpl: typeof fetch = fetch,
): Promise<CodingConversationSummary[] | null> {
  try {
    const response = await fetchImpl(`${baseUrl.replace(/\/+$/, '')}/api/coding/conversations?summary=1`);
    if (!response.ok) return null;
    const data: unknown = await response.json();
    if (!data || typeof data !== 'object') return null;
    const rawList = (data as { conversations?: unknown }).conversations;
    if (!Array.isArray(rawList)) return null;
    return rawList.filter((item): item is CodingConversationSummary => (
      Boolean(item) && typeof item === 'object'
      && typeof (item as CodingConversationSummary).id === 'string'
      && typeof (item as CodingConversationSummary).updatedAt === 'string'
    ));
  } catch {
    return null;
  }
}

export async function searchSharedConversations(
  baseUrl: string,
  query: string,
  fetchImpl: typeof fetch = fetch,
  limit = 25,
): Promise<CodingConversationSummary[] | null> {
  const trimmed = query.trim();
  if (!trimmed) return [];
  try {
    const params = new URLSearchParams({ q: trimmed, limit: String(limit) });
    const response = await fetchImpl(`${baseUrl.replace(/\/+$/, '')}/api/coding/conversations/search?${params.toString()}`);
    if (!response.ok) return null;
    const data: unknown = await response.json();
    if (!data || typeof data !== 'object') return null;
    const rawList = (data as { results?: unknown }).results;
    if (!Array.isArray(rawList)) return null;
    return rawList.filter((item): item is CodingConversationSummary => (
      Boolean(item) && typeof item === 'object'
      && typeof (item as CodingConversationSummary).id === 'string'
      && typeof (item as CodingConversationSummary).updatedAt === 'string'
    ));
  } catch {
    return null;
  }
}

export async function fetchSharedConversationById(
  baseUrl: string,
  id: string,
  fetchImpl: typeof fetch = fetch,
): Promise<CodingConversationState | null> {
  const trimmed = id.trim();
  if (!trimmed) return null;
  try {
    const response = await fetchImpl(`${baseUrl.replace(/\/+$/, '')}/api/coding/conversations/${encodeURIComponent(trimmed)}`);
    if (!response.ok) return null;
    const data: unknown = await response.json();
    if (!data || typeof data !== 'object') return null;
    const raw = (data as { conversation?: unknown }).conversation;
    return isConversation(raw) ? normalizeConversationState(raw) : null;
  } catch {
    return null;
  }
}

export async function syncSharedCodingConversations(
  baseUrl: string,
  states: CodingConversationState[],
  options?: { deletedIds?: string[]; fetchImpl?: typeof fetch; keepalive?: boolean; returnFull?: boolean; sourceClientId?: string },
): Promise<CodingConversationState[] | null> {
  const fetchImpl = options?.fetchImpl || fetch;
  const returnFull = options?.returnFull === true;
  try {
    const query = returnFull ? '' : '?summary=1';
    const response = await fetchImpl(`${baseUrl.replace(/\/+$/, '')}/api/coding/conversations${query}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      keepalive: Boolean(options?.keepalive),
      body: JSON.stringify({
        conversations: states.slice(0, MAX_SESSIONS),
        deletedIds: options?.deletedIds || [],
        returnFull,
        ...(options?.sourceClientId ? { sourceClientId: options.sourceClientId } : {}),
      }),
    });
    if (!response.ok) return null;
    const data: unknown = await response.json();
    if (!data || typeof data !== 'object') return null;
    const rawList = (data as { conversations?: unknown }).conversations;
    if (Array.isArray(rawList)) {
      return rawList.filter(isConversation).slice(0, MAX_SESSIONS).map(normalizeConversationState);
    }
    return (data as { ok?: unknown }).ok === true ? [] : null;
  } catch {
    return null;
  }
}

export function upsertCodingConversationState(
  states: CodingConversationState[],
  state: CodingConversationState,
): CodingConversationState[] {
  const existing = states.find((item) => item.id === state.id);
  const resolvedTitle = state.title?.trim()
    || existing?.title?.trim()
    || formatAntigravityTaskTitle(state.messages.find((m) => m.role === 'user')?.content || '');
  const resolvedProjectRoot = state.projectRoot || existing?.projectRoot || null;
  const normalizedState: CodingConversationState = {
    ...state,
    title: resolvedTitle,
    projectRoot: resolvedProjectRoot,
  };
  return [normalizedState, ...states.filter((item) => item.id !== state.id)].slice(0, MAX_SESSIONS);
}

export function readCodingPreferences(): CodingPreference[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(PREFERENCES_KEY) || '[]');
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((value): value is CodingPreference => {
      if (!value || typeof value !== 'object') return false;
      const item = value as Partial<CodingPreference>;
      return typeof item.id === 'string'
        && typeof item.text === 'string'
        && ['naming', 'indentation', 'comments', 'error-handling', 'testing', 'other'].includes(item.category || '')
        && typeof item.enabled === 'boolean'
        && item.source === 'user_correction'
        && typeof item.createdAt === 'string'
        && typeof item.updatedAt === 'string';
    }).slice(0, MAX_PREFERENCES);
  } catch {
    return [];
  }
}

export function writeCodingPreferences(preferences: CodingPreference[]): boolean {
  try {
    writeAppState(PREFERENCES_KEY, JSON.stringify(preferences.slice(0, MAX_PREFERENCES)));
    return true;
  } catch {
    return false;
  }
}

export function extractCodingPreference(input: string): Pick<CodingPreference, 'category' | 'text'> | null {
  const normalized = input.replace(/\s+/g, ' ').trim();
  if (!/(?:\balways\b|\bhamesha\b|\bfuture\s+(?:mein|me)\b|\bfrom now on\b|\bprefer\b|\bmujhe pasand\b|\bchahiye\b.*\baage\b|\bainda\b)/i.test(normalized)) return null;
  const text = sanitizePreferenceText(normalized);
  if (!text) return null;
  const lower = text.toLowerCase();
  const category: CodingPreferenceCategory = /camelcase|pascalcase|snake.?case|kebab.?case|naming|naam/i.test(lower) ? 'naming'
    : /indent|spaces?|tabs?/i.test(lower) ? 'indentation'
      : /comment|tippani/i.test(lower) ? 'comments'
        : /error.?handling|exception|try.?catch/i.test(lower) ? 'error-handling'
          : /test|testing|verify|validation/i.test(lower) ? 'testing' : 'other';
  return { category, text };
}

export function upsertCodingPreference(
  preferences: CodingPreference[],
  input: Pick<CodingPreference, 'category' | 'text'>,
): CodingPreference[] {
  const text = sanitizePreferenceText(input.text);
  if (!text) return preferences;
  const existing = preferences.find((item) => item.category === input.category && item.text.toLowerCase() === text.toLowerCase());
  const timestamp = new Date().toISOString();
  if (existing) return preferences.map((item) => item.id === existing.id ? { ...item, text, enabled: true, updatedAt: timestamp } : item);
  return [{
    id: `coding-preference-${Date.now()}`,
    category: input.category,
    text,
    enabled: true,
    source: 'user_correction' as const,
    createdAt: timestamp,
    updatedAt: timestamp,
  }, ...preferences].slice(0, MAX_PREFERENCES);
}

export function codingPreferenceContext(preferences: CodingPreference[]): string {
  return preferences.filter((preference) => preference.enabled)
    .map((preference) => `- [${preference.category}] ${preference.text}`).join('\n').slice(0, runtimeConfig.codingSession.maxPreferenceContextChars);
}

export function compactCodingMessageContent(content: string, maxChars: number) {
  if (content.length <= maxChars) return content;
  const marker = '\n[Middle content summarized for context] \n';
  const availableChars = Math.max(0, maxChars - marker.length);
  const headChars = Math.ceil(availableChars / 2);
  const tailChars = Math.floor(availableChars / 2);
  return `${content.slice(0, headChars)}${marker}${tailChars ? content.slice(-tailChars) : ''}`;
}

export function stripHistoricalWorkspaceResolution(content: string) {
  return content
    .replace(/^[ \t]*Workspace resolution\s*:\s*(?:UPDATE_AND_INTEGRATE|REPLACE_TARGETS|KEEP_AND_SCAFFOLD)\.?[ \t]*$/gim, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function compactCodingConversation(
  session: Pick<CodingConversationState, 'messages' | 'projectRoot' | 'pendingPlan' | 'appliedPatchLog' | 'providerNeutralSummary'>,
  options: { maxTokens?: number; lastMessageCount?: number } = {},
) {
  const {
    minContextTokens, defaultContextTokens, maxContextTokens,
    minRecentMessages, defaultRecentMessages, maxRecentMessages,
    maxStoredContextChars, minContextBudgetTokens,
  } = runtimeConfig.codingSession;
  const maxTokens = Math.max(minContextTokens, Math.min(options.maxTokens || defaultContextTokens, maxContextTokens));
  const lastMessageCount = Math.max(minRecentMessages, Math.min(options.lastMessageCount || defaultRecentMessages, maxRecentMessages));
  const estimate = (value: string) => Math.ceil(value.length / 4);
  const latestUserIndex = session.messages.reduce(
    (latestIndex, message, index) => message.role === 'user' ? index : latestIndex,
    -1,
  );
  const rawMessages = session.messages.map((message, index) => ({
    role: message.role,
    content: index === latestUserIndex ? message.content : stripHistoricalWorkspaceResolution(message.content),
  }));
  const rawTokens = rawMessages.reduce((total, message) => total + estimate(message.content), 0);
  const recent = rawMessages.slice(-lastMessageCount);
  const summary = stripHistoricalWorkspaceResolution(String(session.providerNeutralSummary || rawMessages
    .slice(0, -lastMessageCount)
    .map((message) => `${message.role}: ${message.content}`)
    .join('\n').slice(0, maxStoredContextChars) || 'No earlier Coding Agent context.'));
  const durableContext = [
    `Project root: ${session.projectRoot || 'not selected'}`,
    `Pending plan: ${JSON.stringify(session.pendingPlan || null)}`,
    `Applied patch log: ${JSON.stringify(session.appliedPatchLog || [])}`,
    `Session summary: ${summary}`,
  ].join('\n');
  const contextBudget = Math.max(minContextBudgetTokens, maxTokens - recent.reduce((total, message) => total + estimate(message.content), 0));
  const contextMessage: CodingHistoryMessage = {
    role: 'assistant',
    content: `[CODING_SESSION_CONTEXT]\n${durableContext.slice(0, contextBudget * 4)}`,
  };
  const messages = [contextMessage, ...recent];
  let estimatedTokens = messages.reduce((total, message) => total + estimate(message.content), 0);
  while (estimatedTokens > maxTokens) {
    const latestUserIndex = messages.reduce(
      (latestIndex, message, index) => message.role === 'user' ? index : latestIndex,
      -1,
    );
    const compactableIndex = messages.findIndex((message, index) => (
      index > 0 && index !== latestUserIndex && message.content.length > 120
    ));
    if (compactableIndex >= 0) {
      const message = messages[compactableIndex];
      const targetChars = Math.max(120, message.content.length - (estimatedTokens - maxTokens) * 4);
      message.content = compactCodingMessageContent(message.content, targetChars);
    } else if (contextMessage.content.length > 120) {
      contextMessage.content = compactCodingMessageContent(
        contextMessage.content,
        Math.max(120, contextMessage.content.length - (estimatedTokens - maxTokens) * 4),
      );
    } else {
      break;
    }
    estimatedTokens = messages.reduce((total, message) => total + estimate(message.content), 0);
  }
  return {
    messages,
    summary,
    projectRoot: session.projectRoot || null,
    pendingPlan: session.pendingPlan || null,
    appliedPatchLog: session.appliedPatchLog || [],
    compacted: rawTokens > maxTokens,
    estimatedTokens,
  };
}

export interface SavedCodingProject {
  root: string;
  name: string;
  addedAt: string;
  lastUsedAt: string;
}

export interface GlobalProjectCacheEntry {
  canonicalRoot: string;
  attachInfo: Record<string, unknown> | null;
  workflows: unknown[] | null;
  acceptancePreflight: Record<string, unknown> | null;
  contextBudget: Record<string, unknown> | null;
  contextBudgetSignature: string | null;
  directory: CachedDirectoryEntry[] | null;
  warmedAt: number;
}

export interface CachedDirectoryEntry {
  name: string;
  type: 'file' | 'directory';
  [key: string]: unknown;
}

const PROJECTS_KEY = 'coding-saved-projects-v1';

export const UNASSIGNED_PROJECT_KEY = '__unassigned__';

export const globalProjectCacheByKey = new Map<string, GlobalProjectCacheEntry>();
export const inFlightWarmByKey = new Map<string, {
  promise: Promise<unknown>;
  prewarmOnly: boolean;
  controller: AbortController;
  generation: number;
}>();
export const inFlightMetaByKey = new Map<string, Promise<unknown>>();
const projectCacheGenerationByKey = new Map<string, number>();

const EMPTY_PROJECT_CACHE_ENTRY = (canonicalRoot: string): GlobalProjectCacheEntry => ({
  canonicalRoot,
  attachInfo: null,
  workflows: null,
  acceptancePreflight: null,
  contextBudget: null,
  contextBudgetSignature: null,
  directory: null,
  warmedAt: 0,
});

export function getProjectCacheKey(path: string): string {
  return path.trim().replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
}

export function projectRunKey(root: string | null | undefined): string {
  if (!root || !root.trim()) return UNASSIGNED_PROJECT_KEY;
  return getProjectCacheKey(root);
}

export interface CodingProjectRunStatus {
  projectRoot: string;
  conversationId: string;
  streaming: boolean;
  busy: boolean;
  activeRunId: string | null;
  needsApproval: boolean;
  attached: boolean;
  statusMessage: string;
  errorMessage: string;
}

export function normalizeProjectRoot(root: string): string {
  return getProjectCacheKey(root);
}

export function canonicalProjectRoot(root: string): string {
  const cleanRoot = root.trim();
  if (/^[A-Za-z]:[\\/]*$/.test(cleanRoot)) return `${cleanRoot.slice(0, 2)}\\`;
  return cleanRoot.replace(/[\\/]+$/, '');
}

export function getGlobalProjectCacheEntry(root: string): GlobalProjectCacheEntry | undefined {
  const key = getProjectCacheKey(root);
  return key ? globalProjectCacheByKey.get(key) : undefined;
}

export function updateGlobalProjectCacheEntry(
  root: string,
  updates: Partial<GlobalProjectCacheEntry>,
): GlobalProjectCacheEntry | undefined {
  const canonicalRoot = canonicalProjectRoot(updates.canonicalRoot || root);
  const key = getProjectCacheKey(canonicalRoot);
  if (!key) return undefined;
  const next = {
    ...(globalProjectCacheByKey.get(key) || EMPTY_PROJECT_CACHE_ENTRY(canonicalRoot)),
    ...updates,
    canonicalRoot,
  };
  globalProjectCacheByKey.set(key, next);
  return next;
}

export function isGlobalProjectCacheFresh(
  entry: GlobalProjectCacheEntry | undefined,
  now = Date.now(),
): boolean {
  return Boolean(entry?.attachInfo && entry.warmedAt > 0 && now - entry.warmedAt < 60_000);
}

export function isCachedDirectoryEntry(value: unknown): value is CachedDirectoryEntry {
  if (!value || typeof value !== 'object') return false;
  const entry = value as Partial<CachedDirectoryEntry>;
  return typeof entry.name === 'string' && (entry.type === 'file' || entry.type === 'directory');
}

export async function runProjectAttachSingleFlight<T>(
  root: string,
  request: (signal: AbortSignal) => Promise<T>,
  prewarmOnly: boolean,
): Promise<T> {
  const key = getProjectCacheKey(root);
  if (!key) throw new Error('A project root is required to attach a project.');
  const existing = inFlightWarmByKey.get(key);
  if (existing) {
    await existing.promise;
    if (existing.controller.signal.aborted) {
      const error = new Error('Project attachment was cancelled.');
      error.name = 'AbortError';
      throw error;
    }
    if (existing.prewarmOnly && !prewarmOnly) {
      return runProjectAttachSingleFlight(root, request, prewarmOnly);
    }
    return existing.promise as Promise<T>;
  }
  const controller = new AbortController();
  const generation = projectCacheGenerationByKey.get(key) || 0;
  const pending = {
    promise: request(controller.signal),
    prewarmOnly,
    controller,
    generation,
  };
  inFlightWarmByKey.set(key, pending);
  try {
    const result = await pending.promise as T;
    if (
      pending.controller.signal.aborted
      || (projectCacheGenerationByKey.get(key) || 0) !== pending.generation
    ) {
      const error = new Error('Project attachment was cancelled.');
      error.name = 'AbortError';
      throw error;
    }
    return result;
  } finally {
    if (inFlightWarmByKey.get(key) === pending) inFlightWarmByKey.delete(key);
  }
}

export function runProjectMetaSingleFlight<T>(
  root: string | null | undefined,
  endpoint: string,
  fetcher: () => Promise<T>,
): Promise<T> {
  const rootKey = root ? getProjectCacheKey(root) : UNASSIGNED_PROJECT_KEY;
  const metaKey = `${rootKey || UNASSIGNED_PROJECT_KEY}::${endpoint}`;
  const existing = inFlightMetaByKey.get(metaKey);
  if (existing) {
    return existing as Promise<T>;
  }
  const promise = fetcher().finally(() => {
    if (inFlightMetaByKey.get(metaKey) === promise) {
      inFlightMetaByKey.delete(metaKey);
    }
  });
  inFlightMetaByKey.set(metaKey, promise);
  return promise;
}

export function evictGlobalProjectCache(root: string): void {
  const key = getProjectCacheKey(root);
  if (!key) return;
  projectCacheGenerationByKey.set(key, (projectCacheGenerationByKey.get(key) || 0) + 1);
  const pending = inFlightWarmByKey.get(key);
  pending?.controller.abort();
  inFlightWarmByKey.delete(key);
  for (const metaKey of Array.from(inFlightMetaByKey.keys())) {
    if (metaKey.startsWith(`${key}::`)) {
      inFlightMetaByKey.delete(metaKey);
    }
  }
  globalProjectCacheByKey.delete(key);
}

export function getProjectCacheGeneration(root: string): number {
  return projectCacheGenerationByKey.get(getProjectCacheKey(root)) || 0;
}

export function dedupeSavedCodingProjects(projects: SavedCodingProject[]): SavedCodingProject[] {
  const byKey = new Map<string, SavedCodingProject>();
  for (const entry of projects) {
    if (!isSavedCodingProject(entry)) continue;
    const key = getProjectCacheKey(entry.root);
    if (!key) continue;
    const cleanRoot = canonicalProjectRoot(entry.root);
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, {
        ...entry,
        root: cleanRoot,
      });
    } else {
      const keepNewer = entry.lastUsedAt > existing.lastUsedAt;
      byKey.set(key, {
        root: canonicalProjectRoot(keepNewer ? entry.root : existing.root),
        name: (keepNewer ? entry.name : existing.name) || extractProjectName(entry.root),
        addedAt: existing.addedAt && entry.addedAt
          ? (existing.addedAt < entry.addedAt ? existing.addedAt : entry.addedAt)
          : (existing.addedAt || entry.addedAt),
        lastUsedAt: keepNewer ? entry.lastUsedAt : existing.lastUsedAt,
      });
    }
  }
  return Array.from(byKey.values());
}

export function sameProjectRoot(left: string | null | undefined, right: string | null | undefined): boolean {
  if (!left || !right) return false;
  return normalizeProjectRoot(left) === normalizeProjectRoot(right);
}

export function extractProjectName(root: string): string {
  const clean = root.trim().replace(/[/\\]+$/, '');
  return clean.split(/[\\/]/).filter(Boolean).pop() || clean || root;
}

function isSavedCodingProject(value: unknown): value is SavedCodingProject {
  if (!value || typeof value !== 'object') return false;
  const item = value as Partial<SavedCodingProject>;
  return typeof item.root === 'string'
    && item.root.trim().length > 0
    && typeof item.name === 'string'
    && typeof item.addedAt === 'string'
    && typeof item.lastUsedAt === 'string';
}

export function readSavedCodingProjects(): SavedCodingProject[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(PROJECTS_KEY) || '[]');
    if (!Array.isArray(parsed)) return [];
    return dedupeSavedCodingProjects(parsed.filter(isSavedCodingProject));
  } catch {
    return [];
  }
}

export function writeSavedCodingProjects(projects: SavedCodingProject[]): boolean {
  try {
    const deduped = dedupeSavedCodingProjects(projects).slice(0, MAX_SESSIONS);
    writeAppState(PROJECTS_KEY, JSON.stringify(deduped));
    return true;
  } catch {
    return false;
  }
}

export function upsertSavedCodingProject(
  projects: SavedCodingProject[],
  root: string,
  timestamp = new Date().toISOString(),
  authoritativeRoot = false,
): SavedCodingProject[] {
  const cleanRoot = canonicalProjectRoot(root);
  if (!cleanRoot) return projects;
  const key = getProjectCacheKey(cleanRoot);
  const dedupedProjects = dedupeSavedCodingProjects(projects);
  const existingIndex = dedupedProjects.findIndex((project) => getProjectCacheKey(project.root) === key);
  if (existingIndex >= 0) {
    const existing = dedupedProjects[existingIndex];
    const nextItem: SavedCodingProject = {
      root: authoritativeRoot ? cleanRoot : existing.root,
      name: authoritativeRoot ? extractProjectName(cleanRoot) : existing.name,
      addedAt: existing.addedAt || timestamp,
      lastUsedAt: timestamp,
    };
    const next = [...dedupedProjects];
    next[existingIndex] = nextItem;
    return next.slice(0, MAX_SESSIONS);
  }
  const nextItem: SavedCodingProject = {
    root: cleanRoot,
    name: extractProjectName(cleanRoot),
    addedAt: timestamp,
    lastUsedAt: timestamp,
  };
  return [...dedupedProjects, nextItem].slice(0, MAX_SESSIONS);
}

export function reorderSavedCodingProjects(
  projects: SavedCodingProject[],
  fromIndex: number,
  toIndex: number,
): SavedCodingProject[] {
  if (
    !Number.isInteger(fromIndex)
    || !Number.isInteger(toIndex)
    || fromIndex < 0
    || toIndex < 0
    || fromIndex >= projects.length
    || toIndex >= projects.length
    || fromIndex === toIndex
  ) {
    return projects;
  }
  const next = [...projects];
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved);
  return next;
}

export function moveSavedCodingProject(
  projects: SavedCodingProject[],
  projectIdOrRoot: string,
  direction: 'up' | 'down',
): SavedCodingProject[] {
  const key = getProjectCacheKey(projectIdOrRoot);
  if (!key) return projects;
  const currentIndex = projects.findIndex((project) => getProjectCacheKey(project.root) === key);
  if (currentIndex < 0) return projects;
  const targetIndex = direction === 'up' ? currentIndex - 1 : currentIndex + 1;
  return reorderSavedCodingProjects(projects, currentIndex, targetIndex);
}

export function removeSavedCodingProject(
  projects: SavedCodingProject[],
  root: string,
): SavedCodingProject[] {
  const key = getProjectCacheKey(root);
  return projects.filter((project) => getProjectCacheKey(project.root) !== key);
}

export function seedSavedCodingProjectsFromConversations(
  projects: SavedCodingProject[],
  conversations: CodingConversationState[],
): SavedCodingProject[] {
  const next = dedupeSavedCodingProjects(projects);
  const seen = new Set(next.map((project) => getProjectCacheKey(project.root)));
  for (const conversation of conversations) {
    if (!conversation.projectRoot) continue;
    const cleanRoot = canonicalProjectRoot(conversation.projectRoot);
    if (!cleanRoot) continue;
    const key = getProjectCacheKey(cleanRoot);
    if (seen.has(key)) continue;
    seen.add(key);
    next.push({
      root: cleanRoot,
      name: extractProjectName(cleanRoot),
      addedAt: conversation.updatedAt,
      lastUsedAt: conversation.updatedAt,
    });
  }
  return next.slice(0, MAX_SESSIONS);
}
