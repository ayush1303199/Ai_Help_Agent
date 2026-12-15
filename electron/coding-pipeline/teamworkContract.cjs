'use strict';

/**
 * Antigravity-style /teamwork contract helpers for Electron pipeline:
 * - Exclusive per-worker file ownership guard (prevents concurrent edits to the same file)
 * - Integrity mode gate verification (strict / standard / exploratory)
 */

const TEAMWORK_INTEGRITY_MODES = new Set(['strict', 'standard', 'exploratory']);

function normalizeOwnedPath(filePath) {
  return String(filePath || '').trim().replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase();
}

function createTeamworkFileOwnershipGuard() {
  const owners = new Map();
  return {
    claim(workerId, filePaths = []) {
      const normalized = (Array.isArray(filePaths) ? filePaths : [])
        .map(normalizeOwnedPath)
        .filter(Boolean);
      const conflicts = normalized.filter((fp) => owners.has(fp) && owners.get(fp) !== workerId);
      if (conflicts.length > 0) {
        const err = new Error(`Exclusive file ownership conflict for ${workerId}: ${conflicts.join(', ')}`);
        err.code = 'TEAMWORK_FILE_OWNERSHIP_CONFLICT';
        err.conflicts = conflicts;
        throw err;
      }
      for (const fp of normalized) {
        owners.set(fp, workerId);
      }
      return normalized;
    },
    release(workerId) {
      for (const [fp, owner] of owners.entries()) {
        if (owner === workerId) owners.delete(fp);
      }
    },
    snapshot() {
      return Object.fromEntries(owners.entries());
    },
  };
}

function evaluateTeamworkAuditorGate({ integrityMode = 'strict', receipts = [] } = {}) {
  const mode = TEAMWORK_INTEGRITY_MODES.has(integrityMode) ? integrityMode : 'strict';
  if (!Array.isArray(receipts) || receipts.length === 0) {
    if (mode === 'exploratory') {
      return { passed: true, status: 'PASSED_EXPLORATORY', reason: 'Exploratory mode sign-off.' };
    }
    return {
      passed: false,
      status: 'FAILED',
      reason: `Integrity mode '${mode}' requires real sandbox command execution receipts.`,
    };
  }
  for (const receipt of receipts) {
    if (receipt?.hostFallback && receipt.hostFallback !== 'ZERO') {
      return { passed: false, status: 'FAILED', reason: 'hostFallback must remain ZERO.' };
    }
    if (mode === 'strict' && receipt?.ok !== true) {
      return {
        passed: false,
        status: 'FAILED',
        reason: `Strict integrity mode rejected failed command receipt (exitCode=${receipt?.exitCode}).`,
      };
    }
  }
  return { passed: true, status: 'PASSED', reason: `Verified ${receipts.length} receipt(s) under '${mode}'.` };
}

module.exports = {
  TEAMWORK_INTEGRITY_MODES,
  createTeamworkFileOwnershipGuard,
  evaluateTeamworkAuditorGate,
};
