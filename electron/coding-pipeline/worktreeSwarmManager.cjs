'use strict';

/**
 * Isolated Git Worktree Swarm Manager (Upgrade 6).
 * Creates and cleans up per-worker detached git worktrees under
 * `.ai-help-agent/worktrees/` so concurrent specialist agents can
 * stage edits and run verification without workspace contention.
 */

const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');

function runGitCommand(cwd, args, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    execFile('git', args, { cwd, windowsHide: true, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        reject(new Error(String(stderr || err.message || 'Git command failed.').trim()));
        return;
      }
      resolve({ stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}

function runGitWithStdin(cwd, args, stdinText, timeoutMs = 15000) {
  return new Promise((resolve) => {
    const child = execFile(
      'git',
      args,
      { cwd, windowsHide: true, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 },
      (err, stdout, stderr) => {
        resolve({
          ok: !err,
          stdout: String(stdout || ''),
          stderr: String(stderr || (err ? err.message : '') || ''),
        });
      },
    );
    if (child.stdin) {
      child.stdin.write(String(stdinText || ''));
      child.stdin.end();
    }
  });
}

function getWorktreesRoot(resolvedRoot) {
  return path.join(resolvedRoot, '.ai-help-agent', 'worktrees');
}

function isInsideWorktreesRoot(resolvedRoot, candidatePath) {
  if (!candidatePath) return false;
  const wtRoot = path.resolve(getWorktreesRoot(resolvedRoot));
  const resolvedCandidate = path.resolve(String(candidatePath));
  const rel = path.relative(wtRoot, resolvedCandidate);
  return Boolean(rel && !rel.startsWith('..') && !path.isAbsolute(rel));
}

function sanitizeWorkerSlug(workerId) {
  const clean = String(workerId || '').replace(/[^a-zA-Z0-9_-]/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  return `${clean || 'worker'}-${crypto.randomBytes(3).toString('hex')}`;
}

async function isGitRepository(projectRoot) {
  try {
    const res = await runGitCommand(projectRoot, ['rev-parse', '--is-inside-work-tree'], 4000);
    return res.stdout.trim() === 'true';
  } catch {
    return false;
  }
}

async function createSwarmWorktree(projectRoot, workerId = 'swarm') {
  const resolvedRoot = await fs.realpath(projectRoot);
  if (!(await isGitRepository(resolvedRoot))) {
    return {
      ok: false,
      isolated: false,
      reason: 'Attached project is not a git repository; falling back to shared read/staged mode.',
      worktreePath: null,
    };
  }
  const headRes = await runGitCommand(resolvedRoot, ['rev-parse', 'HEAD'], 5000).catch(() => null);
  if (!headRes || !headRes.stdout.trim()) {
    return {
      ok: false,
      isolated: false,
      reason: 'Repository has no HEAD commit yet for git worktree isolation.',
      worktreePath: null,
    };
  }

  const worktreesDir = path.join(resolvedRoot, '.ai-help-agent', 'worktrees');
  await fs.mkdir(worktreesDir, { recursive: true });
  const slug = sanitizeWorkerSlug(workerId);
  const worktreePath = path.join(worktreesDir, slug);

  await runGitCommand(resolvedRoot, ['worktree', 'add', '--detach', worktreePath, 'HEAD'], 20000);
  return {
    ok: true,
    isolated: true,
    slug,
    baseHead: headRes.stdout.trim(),
    projectRoot: resolvedRoot,
    worktreePath,
  };
}

async function captureWorktreeDiff(worktreePath) {
  if (!worktreePath) return { diff: '', statusLines: [] };
  const statusRes = await runGitCommand(worktreePath, ['status', '--short'], 6000).catch(() => ({ stdout: '' }));
  const diffRes = await runGitCommand(worktreePath, ['diff', 'HEAD'], 8000).catch(() => ({ stdout: '' }));
  const statusLines = statusRes.stdout.split(/\r?\n/).map((l) => l.trimEnd()).filter(Boolean);
  return {
    statusLines,
    diff: diffRes.stdout.slice(0, 64000),
  };
}

async function removeSwarmWorktree(projectRoot, worktreePath) {
  if (!projectRoot || !worktreePath) return false;
  const resolvedRoot = await fs.realpath(projectRoot).catch(() => path.resolve(projectRoot));
  if (!isInsideWorktreesRoot(resolvedRoot, worktreePath)) {
    throw new Error('Refusing to remove worktree outside .ai-help-agent/worktrees.');
  }
  try {
    await runGitCommand(resolvedRoot, ['worktree', 'remove', '--force', worktreePath], 12000);
    await runGitCommand(resolvedRoot, ['worktree', 'prune'], 6000).catch(() => {});
    return true;
  } catch {
    await fs.rm(worktreePath, { recursive: true, force: true }).catch(() => {});
    await runGitCommand(resolvedRoot, ['worktree', 'prune'], 6000).catch(() => {});
    return false;
  }
}

async function listPersistentWorktrees(projectRoot) {
  const resolvedRoot = await fs.realpath(projectRoot).catch(() => path.resolve(projectRoot));
  if (!(await isGitRepository(resolvedRoot))) {
    return { ok: false, isGit: false, worktrees: [] };
  }
  const wtRoot = getWorktreesRoot(resolvedRoot);
  const porcelain = await runGitCommand(resolvedRoot, ['worktree', 'list', '--porcelain'], 8000).catch(() => ({ stdout: '' }));
  const parsed = [];
  let current = null;
  for (const rawLine of porcelain.stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) {
      if (current) parsed.push(current);
      current = null;
      continue;
    }
    if (line.startsWith('worktree ')) {
      if (current) parsed.push(current);
      current = { worktreePath: line.slice(9).trim(), head: '', branch: '', detached: false };
    } else if (current) {
      if (line.startsWith('HEAD ')) current.head = line.slice(5).trim();
      else if (line.startsWith('branch ')) current.branch = line.slice(7).trim();
      else if (line === 'detached') current.detached = true;
    }
  }
  if (current) parsed.push(current);

  const swarmEntries = parsed.filter((entry) => isInsideWorktreesRoot(resolvedRoot, entry.worktreePath));
  const worktrees = [];
  for (const entry of swarmEntries) {
    const { statusLines } = await captureWorktreeDiff(entry.worktreePath);
    worktrees.push({
      slug: path.basename(entry.worktreePath),
      worktreePath: entry.worktreePath,
      relativePath: path.relative(resolvedRoot, entry.worktreePath).replace(/\\/g, '/'),
      head: entry.head,
      branch: entry.branch || 'detached',
      changedCount: statusLines.length,
      statusLines: statusLines.slice(0, 30),
      worktreesRoot: wtRoot,
    });
  }
  return { ok: true, isGit: true, worktrees };
}

async function checkWorktreeConflicts(projectRoot, worktreePath) {
  const resolvedRoot = await fs.realpath(projectRoot).catch(() => path.resolve(projectRoot));
  if (!isInsideWorktreesRoot(resolvedRoot, worktreePath)) {
    throw new Error('Worktree conflict check path must live under .ai-help-agent/worktrees.');
  }
  const { statusLines, diff } = await captureWorktreeDiff(worktreePath);
  const untracked = statusLines.filter((line) => line.startsWith('?? ')).map((line) => line.slice(3).trim());
  const conflictedFiles = new Set();

  // Check if untracked worktree files collide with existing workspace files
  for (const rel of untracked) {
    const target = path.join(resolvedRoot, rel);
    try {
      await fs.access(target);
      conflictedFiles.add(rel);
    } catch {
      // safe new file
    }
  }

  let applyOk = true;
  let applyStderr = '';
  if (diff && diff.trim()) {
    const applyCheck = await runGitWithStdin(resolvedRoot, ['apply', '--check', '-'], `${diff}\n`, 12000);
    applyOk = applyCheck.ok;
    applyStderr = applyCheck.stderr.trim();
    if (!applyOk) {
      for (const line of applyStderr.split(/\r?\n/)) {
        const m = line.match(/error:\s+patch failed:\s+(.+?):\d+/i) || line.match(/error:\s+(.+?):\s+does not match index/i);
        if (m && m[1]) conflictedFiles.add(m[1].trim());
      }
    }
  }

  // Also check 3-way commit merge-tree if worktree HEAD diverged from workspace HEAD
  let mergeTreeClean = true;
  let mergeTreeMessage = '';
  try {
    const wtHeadRes = await runGitCommand(worktreePath, ['rev-parse', 'HEAD'], 5000);
    const rootHeadRes = await runGitCommand(resolvedRoot, ['rev-parse', 'HEAD'], 5000);
    const wtHead = wtHeadRes.stdout.trim();
    const rootHead = rootHeadRes.stdout.trim();
    if (wtHead && rootHead && wtHead !== rootHead) {
      const mt = await new Promise((resolve) => {
        execFile('git', ['merge-tree', '--write-tree', rootHead, wtHead], { cwd: resolvedRoot, windowsHide: true, timeout: 10000 }, (err, stdout, stderr) => {
          resolve({ ok: !err, stdout: String(stdout || ''), stderr: String(stderr || '') });
        });
      });
      if (!mt.ok && !/unknown option/i.test(mt.stderr)) {
        mergeTreeClean = false;
        mergeTreeMessage = `${mt.stdout}\n${mt.stderr}`.trim();
        for (const line of mergeTreeMessage.split(/\r?\n/)) {
          const m = line.match(/CONFLICT\s*\([^)]*\):\s+Merge conflict in\s+(.+)$/i);
          if (m && m[1]) conflictedFiles.add(m[1].trim());
        }
      }
    }
  } catch {
    // non-fatal
  }

  const clean = applyOk && mergeTreeClean && conflictedFiles.size === 0;
  return {
    ok: true,
    clean,
    hasChanges: statusLines.length > 0,
    conflictedFiles: Array.from(conflictedFiles),
    statusLines,
    diff,
    message: clean
      ? (statusLines.length > 0 ? 'Clean 3-way patch check — ready to stage for approval.' : 'Worktree has no uncommitted changes.')
      : (applyStderr || mergeTreeMessage || 'Merge or patch conflict detected against current workspace.'),
  };
}

module.exports = {
  isGitRepository,
  createSwarmWorktree,
  captureWorktreeDiff,
  removeSwarmWorktree,
  listPersistentWorktrees,
  checkWorktreeConflicts,
};
