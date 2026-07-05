/**
 * Git worktree isolation for CASE pipeline runs.
 *
 * Running each pipeline in its own git worktree lets multiple runs proceed
 * concurrently on the same repo without colliding on the working tree or
 * branch, and gives a clean teardown boundary. Ported from the IDD-Adw
 * `worktree_ops.py` pattern, adapted to CASE conventions:
 *
 *  - Worktrees live under `<repo>/.case/worktrees/<taskId>` (the `.case`
 *    directory is already git-ignored by `ca bootstrap`).
 *  - The base ref is configurable (default `HEAD`) rather than hardcoded to
 *    `origin/main`, so isolation works for any repo layout and is testable
 *    without a remote.
 *
 * Git is executed directly via `Bun.spawn` (not the shared `runCommand`) so
 * these real-git operations are unaffected by the test harness's run-command
 * mock — worktree creation must actually touch git to be meaningful.
 */
import { join } from 'node:path';
import { existsSync, realpathSync } from 'node:fs';
import { createLogger } from '../util/logger.js';

const log = createLogger();
const SAFE_TASK_ID_RE = /^[A-Za-z0-9._-]+$/;

interface GitResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

/** Run a `git` subprocess, capturing output. Never throws. */
async function runGit(args: string[], timeoutMs = 60_000): Promise<GitResult> {
  try {
    const proc = Bun.spawn(['git', ...args], { stdout: 'pipe', stderr: 'pipe' });
    const timer = setTimeout(() => proc.kill(), timeoutMs);
    const [stdout, stderr] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
    const exitCode = await proc.exited;
    clearTimeout(timer);
    return { stdout, stderr, exitCode };
  } catch (err) {
    return { stdout: '', stderr: err instanceof Error ? err.message : String(err), exitCode: 1 };
  }
}

/** Absolute path of the worktree CASE uses for a given task. */
export function getWorktreePath(repoPath: string, taskId: string): string {
  const error = taskIdValidationError(taskId);
  if (error) throw new Error(error);
  return join(repoPath, '.case', 'worktrees', taskId);
}

function taskIdValidationError(taskId: string): string | null {
  if (!taskId) return 'Invalid taskId for worktree path: empty';
  if (taskId === '.' || taskId === '..') return `Invalid taskId for worktree path: ${taskId}`;
  if (!SAFE_TASK_ID_RE.test(taskId)) {
    return `Invalid taskId for worktree path: ${taskId}`;
  }
  return null;
}

export interface WorktreeResult {
  worktreePath: string | null;
  error: string | null;
}

/**
 * Create an isolated git worktree for a task on `branch`, branched from
 * `baseRef`. If the worktree already exists it is reused. If the branch already
 * exists, the worktree is attached to it (no `-b`).
 */
export async function createWorktree(
  repoPath: string,
  taskId: string,
  branch: string,
  baseRef = 'HEAD',
): Promise<WorktreeResult> {
  const unsafeTaskId = taskIdValidationError(taskId);
  if (unsafeTaskId) return { worktreePath: null, error: unsafeTaskId };

  const worktreePath = getWorktreePath(repoPath, taskId);

  if (existsSync(worktreePath)) {
    log.info('worktree already exists', { worktreePath });
    return { worktreePath, error: null };
  }

  // Try to create the branch as part of the worktree (from baseRef).
  let result = await runGit(['-C', repoPath, 'worktree', 'add', '-b', branch, worktreePath, baseRef]);

  if (result.exitCode !== 0 && /already exists|already used by worktree/i.test(result.stderr)) {
    // Branch exists — attach a worktree to it instead of creating it.
    result = await runGit(['-C', repoPath, 'worktree', 'add', worktreePath, branch]);
  }

  if (result.exitCode !== 0) {
    const error = `Failed to create worktree: ${result.stderr.trim() || result.stdout.trim()}`;
    log.error('worktree create failed', { repoPath, branch, error });
    return { worktreePath: null, error };
  }

  log.info('worktree created', { worktreePath, branch, baseRef });
  return { worktreePath, error: null };
}

/** Resolve symlinks (e.g. macOS /var -> /private/var) so path comparisons hold. */
function canonical(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
}

/** True when the worktree exists on disk and is registered with git. */
export async function validateWorktree(repoPath: string, taskId: string): Promise<boolean> {
  if (taskIdValidationError(taskId)) return false;
  const worktreePath = getWorktreePath(repoPath, taskId);
  if (!existsSync(worktreePath)) return false;
  const target = canonical(worktreePath);
  const worktrees = await listWorktrees(repoPath);
  return worktrees.some((w) => canonical(w) === target);
}

/** Remove a task's worktree (force) and prune stale registrations. */
export async function removeWorktree(repoPath: string, taskId: string): Promise<WorktreeResult> {
  const unsafeTaskId = taskIdValidationError(taskId);
  if (unsafeTaskId) return { worktreePath: null, error: unsafeTaskId };

  const worktreePath = getWorktreePath(repoPath, taskId);

  if (!existsSync(worktreePath)) {
    return { worktreePath, error: null };
  }

  const result = await runGit(['-C', repoPath, 'worktree', 'remove', '--force', worktreePath]);

  // Best-effort prune regardless, to clear any stale admin entries.
  await runGit(['-C', repoPath, 'worktree', 'prune'], 30_000);

  if (result.exitCode !== 0) {
    const error = `Failed to remove worktree: ${result.stderr.trim() || result.stdout.trim()}`;
    log.error('worktree remove failed', { worktreePath, error });
    return { worktreePath: null, error };
  }

  log.info('worktree removed', { worktreePath });
  return { worktreePath, error: null };
}

/** List absolute paths of all worktrees registered for the repo. */
export async function listWorktrees(repoPath: string): Promise<string[]> {
  const result = await runGit(['-C', repoPath, 'worktree', 'list', '--porcelain'], 30_000);
  if (result.exitCode !== 0) return [];
  return result.stdout
    .split('\n')
    .filter((line) => line.startsWith('worktree '))
    .map((line) => line.slice('worktree '.length).trim());
}
