export type CodingExecutionMode = 'inline_review' | 'autonomous_auto_apply';
export type CodingSandboxPreset = 'DEFAULT' | 'AUTO' | 'REQUEST_REVIEW';

export interface CodingSandboxRules {
  allowRules: string[];
  denyRules: string[];
  askRules: string[];
  readOnlyPaths: string[];
  writablePaths: string[];
  allowedNetworkDestinations: string[];
}

export interface CodingSandboxProjectOverride {
  sandboxPreset?: CodingSandboxPreset;
  sandboxRules?: Partial<CodingSandboxRules>;
}

export interface CodingExecutionSettings {
  executionMode: CodingExecutionMode;
  autoAuthorizeAttachedProject: boolean;
  sandboxPreset: CodingSandboxPreset;
  sandboxRules: CodingSandboxRules;
  projectOverrides: Record<string, CodingSandboxProjectOverride>;
}

const SETTINGS_KEY = 'coding-execution-settings-v1';

export const DEFAULT_CODING_SANDBOX_RULES: CodingSandboxRules = {
  allowRules: [],
  denyRules: [],
  askRules: [],
  readOnlyPaths: [],
  writablePaths: [],
  allowedNetworkDestinations: [],
};

export const DEFAULT_CODING_EXECUTION_SETTINGS: CodingExecutionSettings = {
  executionMode: 'inline_review',
  autoAuthorizeAttachedProject: true,
  sandboxPreset: 'DEFAULT',
  sandboxRules: { ...DEFAULT_CODING_SANDBOX_RULES },
  projectOverrides: {},
};

function sanitizeRuleList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return Array.from(new Set(value.map((v) => String(v || '').trim()).filter(Boolean)));
}

function sanitizeSandboxRules(raw: unknown): CodingSandboxRules {
  const obj = raw && typeof raw === 'object' ? raw as Partial<CodingSandboxRules> : {};
  return {
    allowRules: sanitizeRuleList(obj.allowRules),
    denyRules: sanitizeRuleList(obj.denyRules),
    askRules: sanitizeRuleList(obj.askRules),
    readOnlyPaths: sanitizeRuleList(obj.readOnlyPaths),
    writablePaths: sanitizeRuleList(obj.writablePaths),
    allowedNetworkDestinations: sanitizeRuleList(obj.allowedNetworkDestinations),
  };
}

export function normalizeSandboxProjectKey(projectRoot?: string | null): string {
  return String(projectRoot || '').trim().replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

export function resolveEffectiveSandboxSettings(
  settings: CodingExecutionSettings,
  projectRoot?: string | null,
): { sandboxPreset: CodingSandboxPreset; sandboxRules: CodingSandboxRules } {
  const key = normalizeSandboxProjectKey(projectRoot);
  const override = key ? settings.projectOverrides?.[key] : undefined;
  const base = settings.sandboxRules || DEFAULT_CODING_SANDBOX_RULES;
  const ovRules = override?.sandboxRules;
  return {
    sandboxPreset: override?.sandboxPreset || settings.sandboxPreset || 'DEFAULT',
    sandboxRules: {
      allowRules: sanitizeRuleList([...(base.allowRules || []), ...(ovRules?.allowRules || [])]),
      denyRules: sanitizeRuleList([...(base.denyRules || []), ...(ovRules?.denyRules || [])]),
      askRules: sanitizeRuleList([...(base.askRules || []), ...(ovRules?.askRules || [])]),
      readOnlyPaths: sanitizeRuleList([...(base.readOnlyPaths || []), ...(ovRules?.readOnlyPaths || [])]),
      writablePaths: sanitizeRuleList([...(base.writablePaths || []), ...(ovRules?.writablePaths || [])]),
      allowedNetworkDestinations: sanitizeRuleList([
        ...(base.allowedNetworkDestinations || []),
        ...(ovRules?.allowedNetworkDestinations || []),
      ]),
    },
  };
}

export function readCodingExecutionSettings(): CodingExecutionSettings {
  try {
    const value = localStorage.getItem(SETTINGS_KEY);
    if (!value) return DEFAULT_CODING_EXECUTION_SETTINGS;
    const parsed = JSON.parse(value) as Partial<CodingExecutionSettings>;
    const sandboxPreset: CodingSandboxPreset = parsed.sandboxPreset === 'AUTO'
      || parsed.sandboxPreset === 'REQUEST_REVIEW'
      ? parsed.sandboxPreset
      : 'DEFAULT';
    const rawOverrides = parsed.projectOverrides && typeof parsed.projectOverrides === 'object'
      ? parsed.projectOverrides
      : {};
    const projectOverrides: Record<string, CodingSandboxProjectOverride> = {};
    for (const [rawKey, rawVal] of Object.entries(rawOverrides)) {
      const key = normalizeSandboxProjectKey(rawKey);
      if (!key || !rawVal || typeof rawVal !== 'object') continue;
      const entry = rawVal as CodingSandboxProjectOverride;
      projectOverrides[key] = {
        sandboxPreset: entry.sandboxPreset === 'AUTO'
          || entry.sandboxPreset === 'REQUEST_REVIEW'
          || entry.sandboxPreset === 'DEFAULT'
          ? entry.sandboxPreset
          : undefined,
        sandboxRules: entry.sandboxRules ? sanitizeSandboxRules(entry.sandboxRules) : undefined,
      };
    }
    return {
      executionMode: parsed.executionMode === 'autonomous_auto_apply'
        ? 'autonomous_auto_apply'
        : 'inline_review',
      autoAuthorizeAttachedProject: parsed.autoAuthorizeAttachedProject !== false,
      sandboxPreset,
      sandboxRules: sanitizeSandboxRules(parsed.sandboxRules),
      projectOverrides,
    };
  } catch {
    return DEFAULT_CODING_EXECUTION_SETTINGS;
  }
}

export function writeCodingExecutionSettings(settings: CodingExecutionSettings): boolean {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    return true;
  } catch {
    return false;
  }
}

export function allowCommandForWorkspace(
  projectRoot: string | null | undefined,
  commandOrPrefix: string,
): CodingExecutionSettings {
  const latest = readCodingExecutionSettings();
  const cleanRule = String(commandOrPrefix || '').trim();
  if (!cleanRule) return latest;
  const projectKey = normalizeSandboxProjectKey(projectRoot);
  if (!projectKey) {
    const nextAllow = Array.from(new Set([...(latest.sandboxRules?.allowRules || []), cleanRule]));
    const updated: CodingExecutionSettings = {
      ...latest,
      sandboxRules: { ...latest.sandboxRules, allowRules: nextAllow },
    };
    writeCodingExecutionSettings(updated);
    return updated;
  }
  const prevOverride = latest.projectOverrides?.[projectKey] || {};
  const prevRules = sanitizeSandboxRules(prevOverride.sandboxRules);
  const nextAllow = Array.from(new Set([...prevRules.allowRules, cleanRule]));
  const updated: CodingExecutionSettings = {
    ...latest,
    projectOverrides: {
      ...latest.projectOverrides,
      [projectKey]: {
        ...prevOverride,
        sandboxRules: {
          ...prevRules,
          allowRules: nextAllow,
        },
      },
    },
  };
  writeCodingExecutionSettings(updated);
  return updated;
}

export function removeWorkspaceAllowedCommand(
  projectRoot: string | null | undefined,
  ruleToRemove: string,
): CodingExecutionSettings {
  const latest = readCodingExecutionSettings();
  const target = String(ruleToRemove || '').trim().toLowerCase();
  const projectKey = normalizeSandboxProjectKey(projectRoot);
  if (!projectKey) {
    const updated: CodingExecutionSettings = {
      ...latest,
      sandboxRules: {
        ...latest.sandboxRules,
        allowRules: (latest.sandboxRules?.allowRules || []).filter((r) => r.trim().toLowerCase() !== target),
      },
    };
    writeCodingExecutionSettings(updated);
    return updated;
  }
  const prevOverride = latest.projectOverrides?.[projectKey] || {};
  const prevRules = sanitizeSandboxRules(prevOverride.sandboxRules);
  const updated: CodingExecutionSettings = {
    ...latest,
    projectOverrides: {
      ...latest.projectOverrides,
      [projectKey]: {
        ...prevOverride,
        sandboxRules: {
          ...prevRules,
          allowRules: prevRules.allowRules.filter((r) => r.trim().toLowerCase() !== target),
        },
      },
    },
  };
  writeCodingExecutionSettings(updated);
  return updated;
}
