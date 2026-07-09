/**
 * `ca run --isolated` orchestration: run a pipeline inside a dedicated git
 * worktree so concurrent runs never collide on the working tree, and a botched
 * run is contained to a throwaway checkout.
 *
 * Model (see worktree-ops.ts for the primitives):
 *  - Create a worktree on the task's branch under `<repo>/.case/worktrees/<id>`.
 *  - Copy the task's `.case/<id>` state into the worktree, then run the whole
 *    pipeline with `repoPath` AND `dataDir` pointed at the worktree — keeping
 *    agent cwd and CASE state consistent (agents write evidence into cwd/.case).
 *  - Copy the final `.case/<id>` state (incl. events) back to the original repo
 *    so the run is recorded centrally and survives worktree removal.
 *  - Remove the worktree only on success; keep it on failure for debugging.
 *
 * The caller must NOT check the branch out in the main repo when isolating
 * (git forbids one branch in two worktrees).
 */
import { join, relative, sep } from 'node:path';
import { cp, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createWorktree, removeWorktree } from './worktree-ops.js';
import { TaskStore } from '../state/task-store.js';
import { runPipeline } from '../pipeline.js';
import { createLogger } from '../util/logger.js';
import type { PipelineConfig } from '../types.js';
import type { Notifier } from '../notify.js';

const log = createLogger();

/** Task statuses that count as a successful run (worktree may be torn down). */
const SUCCESS_STATUSES = new Set(['pr-opened', 'merged']);

export interface PrepareResult {
  worktreePath: string | null;
  error: string | null;
}

/** Create the isolated worktree and seed it with the task's `.case` state. */
export async function prepareIsolation(opts: {
  repoPath: string;
  taskId: string;
  branch: string;
  baseRef?: string;
}): Promise<PrepareResult> {
  const { repoPath, taskId, branch, baseRef = 'HEAD' } = opts;
  const created = await createWorktree(repoPath, taskId, branch, baseRef);
  if (created.error || !created.worktreePath) {
    return { worktreePath: null, error: created.error ?? 'unknown error' };
  }
  await copyCaseState(repoPath, created.worktreePath, taskId);
  return { worktreePath: created.worktreePath, error: null };
}

/** Copy `.case/<taskId>` (+ the `active` marker) from one repo into another. */
async function copyCaseState(srcRepo: string, dstRepo: string, taskId: string): Promise<void> {
  const srcTaskDir = join(srcRepo, '.case', taskId);
  const dstTaskDir = join(dstRepo, '.case', taskId);
  // Only seed when the source exists and the worktree doesn't already have the
  // task (a resumed isolated run keeps its in-progress events).
  if (existsSync(srcTaskDir) && !existsSync(join(dstTaskDir, 'task.json'))) {
    await mkdir(dstTaskDir, { recursive: true });
    await cp(srcTaskDir, dstTaskDir, { recursive: true });
  }
  const srcActive = join(srcRepo, '.case', 'active');
  if (existsSync(srcActive)) {
    await mkdir(join(dstRepo, '.case'), { recursive: true });
    await cp(srcActive, join(dstRepo, '.case', 'active'), { force: true });
  }
}

/** Return a copy of `config` with repo/data/task paths rebased onto the worktree. */
export function rebaseConfigToWorktree(
  config: PipelineConfig,
  originalRepo: string,
  worktreePath: string,
): PipelineConfig {
  // Path-boundary check: bare startsWith would also match siblings like
  // `/repos/case-old` when originalRepo is `/repos/case`.
  const withinRepo = (p: string): boolean => p === originalRepo || p.startsWith(originalRepo + sep);
  const rebase = (p: string): string => (withinRepo(p) ? join(worktreePath, relative(originalRepo, p)) : p);
  return {
    ...config,
    repoPath: worktreePath,
    dataDir: worktreePath,
    taskJsonPath: rebase(config.taskJsonPath),
    taskMdPath: rebase(config.taskMdPath),
  };
}

/** Copy final state back to the original repo; remove the worktree on success. */
export async function finalizeIsolation(opts: {
  repoPath: string;
  worktreePath: string;
  taskId: string;
  remove: boolean;
}): Promise<void> {
  const { repoPath, worktreePath, taskId, remove } = opts;
  const srcTaskDir = join(worktreePath, '.case', taskId);
  const dstTaskDir = join(repoPath, '.case', taskId);
  if (existsSync(srcTaskDir)) {
    await mkdir(dstTaskDir, { recursive: true });
    await cp(srcTaskDir, dstTaskDir, { recursive: true, force: true });
  }
  if (remove) {
    await removeWorktree(repoPath, taskId);
  } else {
    log.info('isolated worktree retained for debugging', { worktreePath });
  }
}

/**
 * Run the pipeline inside an isolated git worktree end-to-end:
 * prepare -> run -> copy state back -> remove on success.
 */
export async function runPipelineIsolated(
  config: PipelineConfig,
  opts: { repoPath: string; notifier?: Notifier; renderer?: 'structured' | 'tui' },
): Promise<void> {
  const task = await new TaskStore(config.taskJsonPath, config.packageRoot).read();
  const branch = task.branch ?? `case/${task.id}`;

  const prep = await prepareIsolation({ repoPath: opts.repoPath, taskId: task.id, branch });
  if (prep.error || !prep.worktreePath) {
    throw new Error(`--isolated: failed to create worktree: ${prep.error}`);
  }
  const worktreePath = prep.worktreePath;
  log.info('running pipeline in isolated worktree', { worktreePath, taskId: task.id });

  const isoConfig = rebaseConfigToWorktree(config, opts.repoPath, worktreePath);

  let success = false;
  let pipelineFailed = false;
  try {
    await runPipeline({ ...isoConfig, notifier: opts.notifier, renderer: opts.renderer });
    try {
      const final = await new TaskStore(isoConfig.taskJsonPath, isoConfig.packageRoot).read();
      success = SUCCESS_STATUSES.has(final.status);
    } catch {
      success = false;
    }
  } catch (err) {
    pipelineFailed = true;
    throw err;
  } finally {
    try {
      await finalizeIsolation({ repoPath: opts.repoPath, worktreePath, taskId: task.id, remove: success });
    } catch (finalizeErr) {
      const msg = finalizeErr instanceof Error ? finalizeErr.message : String(finalizeErr);
      // Never let cleanup failure mask the pipeline's own error; when the
      // pipeline succeeded, state copy-back matters and the error must surface.
      if (pipelineFailed) {
        log.error('isolated worktree finalization failed after pipeline error', { worktreePath, error: msg });
      } else {
        throw finalizeErr;
      }
    }
  }
}
