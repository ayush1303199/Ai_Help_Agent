import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  TEAMWORK_INTEGRITY_MODES,
  createTeamworkFileOwnershipGuard,
  evaluateTeamworkAuditorGate,
} = require('../electron/coding-pipeline/teamworkContract.cjs');

assert.equal(TEAMWORK_INTEGRITY_MODES.has('strict'), true);
assert.equal(TEAMWORK_INTEGRITY_MODES.has('standard'), true);
assert.equal(TEAMWORK_INTEGRITY_MODES.has('exploratory'), true);

const guard = createTeamworkFileOwnershipGuard();
guard.claim('worker-1', ['src\\foo.ts', './src/bar.ts']);
assert.throws(
  () => guard.claim('worker-2', ['SRC/FOO.TS']),
  (err) => err?.code === 'TEAMWORK_FILE_OWNERSHIP_CONFLICT',
);
guard.release('worker-1');
guard.claim('worker-2', ['src/foo.ts']);

assert.equal(
  evaluateTeamworkAuditorGate({ integrityMode: 'strict', receipts: [] }).passed,
  false,
);
assert.equal(
  evaluateTeamworkAuditorGate({
    integrityMode: 'strict',
    receipts: [{ ok: true, exitCode: 0, hostFallback: 'ZERO' }],
  }).passed,
  true,
);
assert.equal(
  evaluateTeamworkAuditorGate({
    integrityMode: 'strict',
    receipts: [{ ok: true, exitCode: 0, hostFallback: 'HOST' }],
  }).passed,
  false,
);
assert.equal(
  evaluateTeamworkAuditorGate({ integrityMode: 'exploratory', receipts: [] }).passed,
  true,
);

console.log('PASS: teamwork-contract-test.mjs');
