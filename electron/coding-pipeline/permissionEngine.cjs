'use strict';

const path = require('path');

const SENSITIVE_PATH_SEGMENTS = [
  '.ssh',
  '.gnupg',
  '.aws',
  '.azure',
  '.kube',
  '.npmrc',
  '.pypirc',
  '.netrc',
  '.env',
  'credentials',
  'secrets',
  'id_rsa',
  'id_ed25519',
];

const REVERSIBLE_READ_COMMAND_PATTERNS = [
  /^(?:git\s+(?:status|diff|log|show|branch)\b)/i,
  /^(?:ls|dir|pwd|cat|type|head|tail|findstr|rg|grep|where|which)\b/i,
  /^(?:node\s+-v|node\s+--version|npm\s+--version|npm\s+test|npm\s+run\s+(?:lint|typecheck|test\b)|pytest\b|python\s+-m\s+(?:py_compile|pytest)\b)/i,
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

function extractCommandPrefix(cmdText) {
  const trimmed = String(cmdText || '').trim();
  if (!trimmed) return '';
  const tokens = trimmed.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return '';
  if (tokens.length >= 2 && !tokens[1].startsWith('-')) {
    return `${tokens[0]} ${tokens[1]}`.toLowerCase();
  }
  return tokens[0].toLowerCase();
}

function matchesAllowRule(cmdText, rule) {
  const normCmd = String(cmdText || '').trim().toLowerCase();
  const normRule = String(rule || '').trim().toLowerCase();
  if (!normCmd || !normRule || /[;&|`$<>]/.test(normCmd)) return false;
  return normCmd === normRule || normCmd.startsWith(`${normRule} `);
}

function isCommandAllowedByRules(cmdText, allowRules) {
  const trimmed = String(cmdText || '').trim();
  if (!trimmed || !Array.isArray(allowRules) || allowRules.length === 0) return false;
  if (/[;|`$<>]/.test(trimmed)) return false;
  const segments = trimmed.split(/\s*&&\s*/).map((s) => s.trim()).filter(Boolean);
  if (segments.length === 0) return false;
  return segments.every((seg) =>
    isSafeAutoRunSegment(seg) || allowRules.some((rule) => matchesAllowRule(seg, rule)),
  );
}

function isSafeAutoRunSegment(segment) {
  const trimmed = String(segment || '').trim();
  if (!trimmed) return false;
  if (/[;&|`$<>]/.test(trimmed)) return false;
  return SAFE_AUTO_RUN_SEGMENT_PATTERNS.some((pattern) => pattern.test(trimmed));
}

function classifyCommandSafety(command) {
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

function isReversibleReadCommand(cmdText) {
  const trimmed = String(cmdText || '').trim();
  if (!trimmed) return false;
  return REVERSIBLE_READ_COMMAND_PATTERNS.some((pattern) => pattern.test(trimmed));
}

function isRiskyCommand(cmdText) {
  const trimmed = String(cmdText || '').trim();
  if (!trimmed) return false;
  return RISKY_COMMAND_PATTERNS.some((pattern) => pattern.test(trimmed));
}

function normalizePathForPolicy(targetPath) {
  if (!targetPath || typeof targetPath !== 'string') return '';
  return path.resolve(targetPath).replace(/\\/g, '/').toLowerCase();
}

function isSensitivePath(targetPath) {
  const norm = normalizePathForPolicy(targetPath);
  if (!norm) return false;
  const parts = norm.split('/').filter(Boolean);
  return parts.some((part) =>
    SENSITIVE_PATH_SEGMENTS.some((seg) => part === seg || part.startsWith(`${seg}.`))
  );
}

function isWithinRoot(targetPath, rootPath) {
  const normTarget = normalizePathForPolicy(targetPath);
  const normRoot = normalizePathForPolicy(rootPath);
  if (!normTarget || !normRoot) return false;
  return normTarget === normRoot || normTarget.startsWith(`${normRoot}/`);
}

function resolveSandboxPolicy({
  workspaceRoot = '',
  readOnlyPaths = [],
  writablePaths = [],
  allowedNetworkDestinations = [],
} = {}) {
  return {
    workspaceRoot: workspaceRoot ? normalizePathForPolicy(workspaceRoot) : '',
    readOnlyPaths: (Array.isArray(readOnlyPaths) ? readOnlyPaths : []).map(normalizePathForPolicy).filter(Boolean),
    writablePaths: (Array.isArray(writablePaths) ? writablePaths : []).map(normalizePathForPolicy).filter(Boolean),
    allowedNetworkDestinations: (Array.isArray(allowedNetworkDestinations) ? allowedNetworkDestinations : [])
      .map((d) => String(d || '').trim().toLowerCase())
      .filter(Boolean),
    networkDefault: 'DENY',
    sensitivePathsBlocked: true,
    hostFallback: 'ZERO',
  };
}

/**
 * Evaluate command, filesystem, and network permissions with Deny > Ask > Allow precedence.
 */
function evaluatePermission({
  command = '',
  requestedReadPaths = [],
  requestedWritePaths = [],
  requestedNetworkDestinations = [],
  executionMode = 'DEFAULT',
  policy = {},
  denyRules = [],
  allowRules = [],
  askRules = [],
  enforceSafeAutoRun = false,
} = {}) {
  const resolved = resolveSandboxPolicy(policy);
  const cmdText = String(command || '').trim();
  const cmdLower = cmdText.toLowerCase();
  const classification = classifyCommandSafety(cmdText);

  // 1. Sensitive paths are blocked by default (Deny).
  const allRequestedPaths = [
    ...(Array.isArray(requestedReadPaths) ? requestedReadPaths : []),
    ...(Array.isArray(requestedWritePaths) ? requestedWritePaths : []),
  ];
  for (const p of allRequestedPaths) {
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

  // 2. Explicit Deny rules and hard-blocked destructive patterns have highest precedence.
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

  if (Array.isArray(denyRules) && denyRules.some((rule) => rule && cmdLower.includes(String(rule).toLowerCase()))) {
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

  const mode = String(executionMode || 'DEFAULT').toUpperCase();
  const explicitlyAllowed = isCommandAllowedByRules(cmdText, allowRules);

  // 3. Filesystem boundary check.
  for (const wp of Array.isArray(requestedWritePaths) ? requestedWritePaths : []) {
    const inWorkspace = resolved.workspaceRoot && isWithinRoot(wp, resolved.workspaceRoot);
    const inExplicitWrite = resolved.writablePaths.some((root) => isWithinRoot(wp, root));
    if (!inWorkspace && !inExplicitWrite) {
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

  for (const rp of Array.isArray(requestedReadPaths) ? requestedReadPaths : []) {
    const inWorkspace = resolved.workspaceRoot && isWithinRoot(rp, resolved.workspaceRoot);
    const inExplicitRead = resolved.readOnlyPaths.some((root) => isWithinRoot(rp, root));
    const inExplicitWrite = resolved.writablePaths.some((root) => isWithinRoot(rp, root));
    if (!inWorkspace && !inExplicitRead && !inExplicitWrite) {
      if (mode === 'AUTO' && isReversibleReadCommand(cmdText) && !isRiskyCommand(cmdText)) {
        continue;
      }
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

  // 4. Network boundary check (default-deny).
  for (const dest of Array.isArray(requestedNetworkDestinations) ? requestedNetworkDestinations : []) {
    const normDest = String(dest || '').trim().toLowerCase();
    if (normDest && !resolved.allowedNetworkDestinations.includes(normDest)) {
      return {
        decision: 'ASK',
        reason: 'NETWORK_DESTINATION_NOT_ALLOWLISTED',
        tier: classification.tier,
        safeToAutoRun: false,
        commandPrefix: classification.commandPrefix,
        sandboxRequired: false,
        permissionRequest: { type: 'NETWORK_ACCESS', destination: normDest },
        hostFallback: 'ZERO',
      };
    }
  }

  // 5. Explicit Ask rules.
  if (Array.isArray(askRules) && askRules.some((rule) => rule && cmdLower.includes(String(rule).toLowerCase()))) {
    return {
      decision: 'ASK',
      reason: 'EXPLICIT_ASK_RULE',
      tier: classification.tier,
      safeToAutoRun: false,
      commandPrefix: classification.commandPrefix,
      sandboxRequired: true,
      permissionRequest: { type: 'COMMAND_APPROVAL', command: cmdText, commandPrefix: classification.commandPrefix, tier: classification.tier },
      hostFallback: 'ZERO',
    };
  }

  // 6. Execution mode evaluation.
  if (mode === 'REQUEST_REVIEW') {
    return {
      decision: 'ASK',
      reason: 'REQUEST_REVIEW_MODE',
      tier: classification.tier,
      safeToAutoRun: classification.safeToAutoRun,
      commandPrefix: classification.commandPrefix,
      sandboxRequired: true,
      permissionRequest: { type: 'COMMAND_APPROVAL', command: cmdText, commandPrefix: classification.commandPrefix, tier: classification.tier },
      hostFallback: 'ZERO',
    };
  }

  if (mode === 'AUTO' && !explicitlyAllowed && isRiskyCommand(cmdText)) {
    return {
      decision: 'ASK',
      reason: 'AUTO_RISKY_COMMAND_REVIEW',
      tier: classification.tier,
      safeToAutoRun: false,
      commandPrefix: classification.commandPrefix,
      sandboxRequired: true,
      permissionRequest: { type: 'COMMAND_APPROVAL', command: cmdText, commandPrefix: classification.commandPrefix, tier: classification.tier },
      hostFallback: 'ZERO',
    };
  }

  if (enforceSafeAutoRun && !explicitlyAllowed && classification.tier === 'REQUIRES_APPROVAL') {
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
      },
      hostFallback: 'ZERO',
    };
  }

  return {
    decision: 'ALLOW',
    reason: explicitlyAllowed
      ? 'EXPLICIT_ALLOW_RULE'
      : mode === 'AUTO'
        ? 'AUTO_REVERSIBLE_ALLOW'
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

module.exports = {
  isSensitivePath,
  resolveSandboxPolicy,
  extractCommandPrefix,
  classifyCommandSafety,
  evaluatePermission,
};
