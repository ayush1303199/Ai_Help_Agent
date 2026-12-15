export type PermissionDecision = 'DENY' | 'ASK' | 'ALLOW';
export type ExecutionMode = 'REQUEST_REVIEW' | 'DEFAULT' | 'AUTO';
export type CommandSafetyTier = 'SAFE_AUTO_RUN' | 'REQUIRES_APPROVAL' | 'BLOCKED_DESTRUCTIVE';

export interface CommandSafetyClassification {
  tier: CommandSafetyTier;
  safeToAutoRun: boolean;
  commandPrefix: string;
  reason: string;
}

export interface SandboxPolicyInput {
  workspaceRoot?: string;
  readOnlyPaths?: string[];
  writablePaths?: string[];
  allowedNetworkDestinations?: string[];
}

export interface PermissionEvaluationInput {
  command?: string;
  requestedReadPaths?: string[];
  requestedWritePaths?: string[];
  requestedNetworkDestinations?: string[];
  executionMode?: ExecutionMode;
  policy?: SandboxPolicyInput;
  denyRules?: string[];
  allowRules?: string[];
  askRules?: string[];
  enforceSafeAutoRun?: boolean;
}

export interface PermissionEvaluationResult {
  decision: PermissionDecision;
  reason: string;
  tier: CommandSafetyTier;
  safeToAutoRun: boolean;
  commandPrefix: string;
  sandboxRequired: boolean;
  hostFallback: 'ZERO';
  permissionRequest?: {
    type: 'FILESYSTEM_WRITE' | 'FILESYSTEM_READ' | 'NETWORK_ACCESS' | 'COMMAND_APPROVAL';
    target?: string;
    destination?: string;
    command?: string;
    commandPrefix?: string;
    tier?: CommandSafetyTier;
    sandboxMode?: 'APPCONTAINER_JOB_CONTAINED';
  };
}

const SENSITIVE_SEGMENTS = [
  '.ssh', '.gnupg', '.aws', '.azure', '.kube', '.npmrc', '.pypirc', '.netrc', '.env',
  'credentials', 'secrets', 'id_rsa', 'id_ed25519',
];

const SAFE_AUTO_RUN_SEGMENT_PATTERNS = [
  /^(?:ls|dir|pwd)(?:\s+[^;&|`$<>]+)?$/i,
  /^git\s+(?:status|diff|log|show)(?:\s+[^;&|`$<>]+)?$/i,
  /^git\s+branch(?:\s+(?:--list|--show-current|-[arv]+))?$/i,
  /^npm\s+(?:test|run\s+(?:lint|typecheck)|--version)(?:\s+[^;&|`$<>]+)?$/i,
  /^(?:pytest|python\s+-m\s+(?:pytest|py_compile))(?:\s+[^;&|`$<>]+)?$/i,
  /^node\s+(?:-v|--version)$/i,
];

const BLOCKED_DESTRUCTIVE_PATTERNS = [
  /^\s*format(?:\.com|\.exe)?(?:\s|$)/i,
  /\bformat(?:\.com|\.exe)?\s+[a-z]:/i,
  /\bformat-volume\b/i,
  /\bdiskpart\b/i,
  /\brm\s+-[a-z]*r[a-z]*f[a-z]*\s+(?:\/(?:\s|\*|$)|[a-z]:\\?(?:\s|$)|~(?:\/|\s|$))/i,
  /\brm\b.*--no-preserve-root/i,
  /\bremove-item\b(?=.*-recurse)(?=.*-force).*(?:[a-z]:\\(?:\s|$|['"])|\bC:\\Windows\b|\bC:\\Program\s+Files\b)/i,
  /\b(?:rd|rmdir)\s+\/s\s+\/q\s+[a-z]:\\(?:\s|$)/i,
  /\bdel\s+(?:\/[sfq]\s+)+[a-z]:\\(?:\s|$)/i,
];

const RISKY_COMMAND_PATTERNS = [
  /\b(?:rm|del|rmdir|erase|format|diskpart|taskkill|icacls|chmod|chown|reg)\b/i,
  /\bremove-item\b/i,
  /\bgit\s+(?:reset\s+--hard|clean\s+-f|push(?:\s+--force|\s+-f)?)\b/i,
  /\bnpm\s+publish\b/i,
];

export function extractCommandPrefix(cmdText: string): string {
  const trimmed = String(cmdText || '').trim();
  if (!trimmed) return '';
  const tokens = trimmed.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return '';
  if (tokens.length >= 2 && !tokens[1].startsWith('-')) {
    return `${tokens[0]} ${tokens[1]}`.toLowerCase();
  }
  return tokens[0].toLowerCase();
}

export function matchesAllowRule(cmdText: string, rule: string): boolean {
  const normCmd = String(cmdText || '').trim().toLowerCase();
  const normRule = String(rule || '').trim().toLowerCase();
  if (!normCmd || !normRule || /[;&|`$<>]/.test(normCmd)) return false;
  return normCmd === normRule || normCmd.startsWith(`${normRule} `);
}

function isCommandAllowedByRules(cmdText: string, allowRules: string[] = []): boolean {
  const trimmed = String(cmdText || '').trim();
  if (!trimmed || allowRules.length === 0) return false;
  if (/[;|`$<>]/.test(trimmed)) return false;
  const segments = trimmed.split(/\s*&&\s*/).map((s) => s.trim()).filter(Boolean);
  if (segments.length === 0) return false;
  return segments.every((seg) =>
    isSafeAutoRunSegment(seg) || allowRules.some((rule) => matchesAllowRule(seg, rule)),
  );
}

function isSafeAutoRunSegment(segment: string): boolean {
  const trimmed = String(segment || '').trim();
  if (!trimmed || /[;&|`$<>]/.test(trimmed)) return false;
  return SAFE_AUTO_RUN_SEGMENT_PATTERNS.some((pattern) => pattern.test(trimmed));
}

export function classifyCommandSafety(command: string): CommandSafetyClassification {
  const cmdText = String(command || '').trim();
  let commandPrefix = extractCommandPrefix(cmdText);
  if (!cmdText) {
    return {
      tier: 'REQUIRES_APPROVAL',
      safeToAutoRun: false,
      commandPrefix: '',
      reason: 'EMPTY_COMMAND',
    };
  }
  if (BLOCKED_DESTRUCTIVE_PATTERNS.some((pattern) => pattern.test(cmdText))) {
    return {
      tier: 'BLOCKED_DESTRUCTIVE',
      safeToAutoRun: false,
      commandPrefix,
      reason: 'BLOCKED_DESTRUCTIVE_COMMAND',
    };
  }
  if (!/[;|`$<>]/.test(cmdText)) {
    const segments = cmdText.split(/\s*&&\s*/).map((s) => s.trim()).filter(Boolean);
    if (segments.length > 0 && segments.every(isSafeAutoRunSegment)) {
      return {
        tier: 'SAFE_AUTO_RUN',
        safeToAutoRun: true,
        commandPrefix,
        reason: 'SAFE_AUTO_RUN_ALLOWLIST',
      };
    }
    const firstNonSafe = segments.find((seg) => !isSafeAutoRunSegment(seg));
    if (firstNonSafe) {
      commandPrefix = extractCommandPrefix(firstNonSafe);
    }
  }
  return {
    tier: 'REQUIRES_APPROVAL',
    safeToAutoRun: false,
    commandPrefix,
    reason: 'REQUIRES_USER_APPROVAL',
  };
}

function normalizePath(targetPath: string): string {
  return String(targetPath || '').trim().replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

function isSensitivePath(targetPath: string): boolean {
  const parts = normalizePath(targetPath).split('/').filter(Boolean);
  return parts.some((part) => SENSITIVE_SEGMENTS.some((seg) => part === seg || part.startsWith(`${seg}.`)));
}

function isWithinRoot(targetPath: string, rootPath: string): boolean {
  const normTarget = normalizePath(targetPath);
  const normRoot = normalizePath(rootPath);
  if (!normTarget || !normRoot) return false;
  return normTarget === normRoot || normTarget.startsWith(`${normRoot}/`);
}

export function evaluatePermission(input: PermissionEvaluationInput = {}): PermissionEvaluationResult {
  const policy = input.policy || {};
  const workspaceRoot = policy.workspaceRoot ? normalizePath(policy.workspaceRoot) : '';
  const readOnlyPaths = (policy.readOnlyPaths || []).map(normalizePath).filter(Boolean);
  const writablePaths = (policy.writablePaths || []).map(normalizePath).filter(Boolean);
  const allowedNetwork = (policy.allowedNetworkDestinations || []).map((d) => d.trim().toLowerCase()).filter(Boolean);
  const cmdText = String(input.command || '').trim();
  const cmdLower = cmdText.toLowerCase();
  const classification = classifyCommandSafety(cmdText);

  for (const p of [...(input.requestedReadPaths || []), ...(input.requestedWritePaths || [])]) {
    if (isSensitivePath(p)) {
      return {
        decision: 'DENY',
        reason: 'SENSITIVE_PATH_BLOCKED',
        tier: classification.tier,
        safeToAutoRun: false,
        commandPrefix: classification.commandPrefix,
        sandboxRequired: true,
        hostFallback: 'ZERO',
      };
    }
  }

  if (classification.tier === 'BLOCKED_DESTRUCTIVE') {
    return {
      decision: 'DENY',
      reason: 'BLOCKED_DESTRUCTIVE_COMMAND',
      tier: 'BLOCKED_DESTRUCTIVE',
      safeToAutoRun: false,
      commandPrefix: classification.commandPrefix,
      sandboxRequired: true,
      hostFallback: 'ZERO',
    };
  }

  if ((input.denyRules || []).some((r) => r && cmdLower.includes(r.toLowerCase()))) {
    return {
      decision: 'DENY',
      reason: 'EXPLICIT_DENY_RULE',
      tier: classification.tier,
      safeToAutoRun: false,
      commandPrefix: classification.commandPrefix,
      sandboxRequired: true,
      hostFallback: 'ZERO',
    };
  }

  for (const wp of input.requestedWritePaths || []) {
    const ok = (workspaceRoot && isWithinRoot(wp, workspaceRoot)) || writablePaths.some((r) => isWithinRoot(wp, r));
    if (!ok) {
      return {
        decision: 'ASK',
        reason: 'WRITE_OUTSIDE_AUTHORIZED_BOUNDARY',
        tier: classification.tier,
        safeToAutoRun: false,
        commandPrefix: classification.commandPrefix,
        sandboxRequired: false,
        permissionRequest: { type: 'FILESYSTEM_WRITE', target: wp },
        hostFallback: 'ZERO',
      };
    }
  }

  for (const rp of input.requestedReadPaths || []) {
    const ok =
      (workspaceRoot && isWithinRoot(rp, workspaceRoot))
      || readOnlyPaths.some((r) => isWithinRoot(rp, r))
      || writablePaths.some((r) => isWithinRoot(rp, r));
    if (!ok) {
      return {
        decision: 'ASK',
        reason: 'READ_OUTSIDE_AUTHORIZED_BOUNDARY',
        tier: classification.tier,
        safeToAutoRun: false,
        commandPrefix: classification.commandPrefix,
        sandboxRequired: false,
        permissionRequest: { type: 'FILESYSTEM_READ', target: rp },
        hostFallback: 'ZERO',
      };
    }
  }

  for (const dest of input.requestedNetworkDestinations || []) {
    const norm = dest.trim().toLowerCase();
    if (norm && !allowedNetwork.includes(norm)) {
      return {
        decision: 'ASK',
        reason: 'NETWORK_DESTINATION_NOT_ALLOWLISTED',
        tier: classification.tier,
        safeToAutoRun: false,
        commandPrefix: classification.commandPrefix,
        sandboxRequired: false,
        permissionRequest: { type: 'NETWORK_ACCESS', destination: norm },
        hostFallback: 'ZERO',
      };
    }
  }

  if ((input.askRules || []).some((r) => r && cmdLower.includes(r.toLowerCase()))) {
    return {
      decision: 'ASK',
      reason: 'EXPLICIT_ASK_RULE',
      tier: classification.tier,
      safeToAutoRun: false,
      commandPrefix: classification.commandPrefix,
      sandboxRequired: true,
      permissionRequest: {
        type: 'COMMAND_APPROVAL',
        command: cmdText,
        commandPrefix: classification.commandPrefix,
        tier: classification.tier,
        sandboxMode: 'APPCONTAINER_JOB_CONTAINED',
      },
      hostFallback: 'ZERO',
    };
  }

  if (input.executionMode === 'REQUEST_REVIEW') {
    return {
      decision: 'ASK',
      reason: 'REQUEST_REVIEW_MODE',
      tier: classification.tier,
      safeToAutoRun: classification.safeToAutoRun,
      commandPrefix: classification.commandPrefix,
      sandboxRequired: true,
      permissionRequest: {
        type: 'COMMAND_APPROVAL',
        command: cmdText,
        commandPrefix: classification.commandPrefix,
        tier: classification.tier,
        sandboxMode: 'APPCONTAINER_JOB_CONTAINED',
      },
      hostFallback: 'ZERO',
    };
  }

  const explicitlyAllowed = isCommandAllowedByRules(cmdText, input.allowRules || []);

  if (input.executionMode === 'AUTO' && !explicitlyAllowed && RISKY_COMMAND_PATTERNS.some((p) => p.test(cmdText))) {
    return {
      decision: 'ASK',
      reason: 'AUTO_RISKY_COMMAND_REVIEW',
      tier: classification.tier,
      safeToAutoRun: false,
      commandPrefix: classification.commandPrefix,
      sandboxRequired: true,
      permissionRequest: {
        type: 'COMMAND_APPROVAL',
        command: cmdText,
        commandPrefix: classification.commandPrefix,
        tier: classification.tier,
        sandboxMode: 'APPCONTAINER_JOB_CONTAINED',
      },
      hostFallback: 'ZERO',
    };
  }

  if (input.enforceSafeAutoRun && !explicitlyAllowed && classification.tier === 'REQUIRES_APPROVAL') {
    return {
      decision: 'ASK',
      reason: 'REQUIRES_APPROVAL_COMMAND',
      tier: 'REQUIRES_APPROVAL',
      safeToAutoRun: false,
      commandPrefix: classification.commandPrefix,
      sandboxRequired: true,
      permissionRequest: {
        type: 'COMMAND_APPROVAL',
        command: cmdText,
        commandPrefix: classification.commandPrefix,
        tier: 'REQUIRES_APPROVAL',
        sandboxMode: 'APPCONTAINER_JOB_CONTAINED',
      },
      hostFallback: 'ZERO',
    };
  }

  return {
    decision: 'ALLOW',
    reason: explicitlyAllowed
      ? 'EXPLICIT_ALLOW_RULE'
      : classification.safeToAutoRun
        ? 'SAFE_AUTO_RUN_ALLOW'
        : 'SANDBOXED_DEFAULT_ALLOW',
    tier: classification.tier,
    safeToAutoRun: classification.safeToAutoRun,
    commandPrefix: classification.commandPrefix,
    sandboxRequired: true,
    hostFallback: 'ZERO',
  };
}
