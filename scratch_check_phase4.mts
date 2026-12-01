import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { parseUnifiedDiff, parseDiffHunks, buildSelectiveUnifiedDiff, validateUnifiedFile } from '../src/features/coding/codingDiff.ts';

const require = createRequire(import.meta.url);
const codingDiffEngine = require('../electron/coding-pipeline/codingDiffEngine.cjs');

// 1. Verify CJS buildUnifiedDiffPreview produces parseable & valid unified diff
const original = [
  'const a = 1;',
  'const b = 2;',
  'const c = 3;',
  'const d = 4;',
  'const e = 5;',
  'const f = 6;',
  'const g = 7;',
  'const h = 8;',
  'const i = 9;',
  'const j = 10;',
].join('\n');

const preview = codingDiffEngine.buildUnifiedDiffPreview({
  filePath: 'src/sample.ts',
  originalContent: original,
  target: 'const b = 2;',
  replacement: 'const b = 200;',
});
assert.ok(preview, 'buildUnifiedDiffPreview must return diff text');
assert.ok(preview.includes('-const b = 2;'));
assert.ok(preview.includes('+const b = 200;'));

// 2. Verify multi-hunk parsing and selective diff reconstruction + offset adjustment
const multiHunkRaw = [
  'diff --git a/src/sample.ts b/src/sample.ts',
  '--- a/src/sample.ts',
  '+++ b/src/sample.ts',
  '@@ -1,3 +1,4 @@',
  ' const a = 1;',
  '-const b = 2;',
  '+const b = 20;',
  '+const b2 = 21;',
  ' const c = 3;',
  '@@ -7,3 +8,3 @@',
  ' const g = 7;',
  '-const h = 8;',
  '+const h = 80;',
  ' const i = 9;',
].join('\n');

const parsed = parseUnifiedDiff(multiHunkRaw);
assert.equal(parsed.files.length, 1);
const hunks = parseDiffHunks(parsed.files);
assert.equal(hunks.length, 2);
assert.equal(hunks[0].additions, 2);
assert.equal(hunks[0].deletions, 1);
assert.equal(hunks[1].additions, 1);
assert.equal(hunks[1].deletions, 1);

// Reject first hunk -> second hunk should adjust +newStart back from 8 to 7!
const selective = buildSelectiveUnifiedDiff(parsed.files, new Set([hunks[0].id]));
assert.equal(selective.acceptedFiles, 1);
assert.equal(selective.acceptedHunks, 1);
assert.equal(selective.totalHunks, 2);
assert.ok(selective.rawDiff.includes('@@ -7,3 +7,3 @@'), `Expected adjusted header @@ -7,3 +7,3 @@ in:\n${selective.rawDiff}`);
assert.ok(!selective.rawDiff.includes('const b = 20;'));
assert.ok(selective.rawDiff.includes('const h = 80;'));

// Ensure the reconstructed diff passes validateUnifiedFile and codingDiffEngine validation!
const selectiveParsed = parseUnifiedDiff(selective.rawDiff);
assert.equal(selectiveParsed.files.length, 1);
assert.equal(validateUnifiedFile(selectiveParsed.files[0].lines, original), true);
const engineValidation = codingDiffEngine.validateHunksAgainstOriginal(selectiveParsed.files[0].lines, original);
assert.equal(engineValidation.valid, true);

console.log('PHASE4_FAST_APPLY_CHECKS_OK');
