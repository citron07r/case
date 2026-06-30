import { describe, it, expect, beforeEach, afterEach, mock } from 'bun:test';
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises';
import { existsSync, realpathSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  prepareIsolation,
  rebaseConfigToWorktree,
  finalizeIsolation,
} from '../worktree/isolation.js';
import { getWorktreePath } from '../worktree/worktree-ops.js';
import type { PipelineConfig } from '../types.js';

let repo: string;

async function git(args: string[], cwd: string): Promise<void> {
  const proc = Bun.spawn(['git', '-C', cwd, ...args], { stdout: 'pipe', stderr: 'pipe' });
  const stderr = await new Response(proc.stderr).text();
  if ((await proc.exited) !== 0) throw new Error(`git ${args.join(' ')} failed: ${stderr}`);
}

async function writeTask(repoPath: string, taskId: string, status = 'active'): Promise<void> {
  const dir = join(repoPath, '.case', taskId);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'task.json'), JSON.stringify({ id: taskId, status, branch: `case/${taskId}` }));
  await writeFile(join(dir, 'task.md'), '# task\n');
  await writeFile(join(repoPath, '.case', 'active'), taskId);
}

beforeEach(async () => {
  repo = realpathSync(await mkdtemp(join(tmpdir(), 'case-iso-')));
  await git(['init', '-q'], repo);
  await git(['config', 'user.email', 'test@example.com'], repo);
  await git(['config', 'user.name', 'Test'], repo);
  await writeFile(join(repo, 'README.md'), '# test\n');
  await git(['add', '.'], repo);
  await git(['commit', '-q', '-m', 'init'], repo);
});

afterEach(async () => {
  await rm(repo, { recursive: true, force: true });
});

describe('prepareIsolation', () => {
  it('creates a worktree and seeds it with the task .case state', async () => {
    await writeTask(repo, 'task-1');
    const { worktreePath, error } = await prepareIsolation({ repoPath: repo, taskId: 'task-1', branch: 'case/task-1' });
    expect(error).toBeNull();
    expect(worktreePath).toBe(getWorktreePath(repo, 'task-1'));
    expect(existsSync(join(worktreePath!, 'README.md'))).toBe(true);
    expect(existsSync(join(worktreePath!, '.case', 'task-1', 'task.json'))).toBe(true);
    expect(existsSync(join(worktreePath!, '.case', 'active'))).toBe(true);
  });
});

describe('rebaseConfigToWorktree', () => {
  it('rebases repo/data/task paths onto the worktree', () => {
    const config = {
      repoPath: '/repo',
      dataDir: '/repo',
      taskJsonPath: '/repo/.case/task-1/task.json',
      taskMdPath: '/repo/.case/task-1/task.md',
      packageRoot: '/pkg',
    } as unknown as PipelineConfig;
    const out = rebaseConfigToWorktree(config, '/repo', '/repo/.case/worktrees/task-1');
    expect(out.repoPath).toBe('/repo/.case/worktrees/task-1');
    expect(out.dataDir).toBe('/repo/.case/worktrees/task-1');
    expect(out.taskJsonPath).toBe('/repo/.case/worktrees/task-1/.case/task-1/task.json');
    expect(out.taskMdPath).toBe('/repo/.case/worktrees/task-1/.case/task-1/task.md');
    expect(out.packageRoot).toBe('/pkg'); // unrelated path untouched
  });
});

describe('finalizeIsolation', () => {
  it('copies state back to the original repo and removes the worktree on success', async () => {
    await writeTask(repo, 'task-1');
    const { worktreePath } = await prepareIsolation({ repoPath: repo, taskId: 'task-1', branch: 'case/task-1' });
    // Simulate the run writing a new event in the worktree.
    await mkdir(join(worktreePath!, '.case', 'task-1', 'events'), { recursive: true });
    await writeFile(join(worktreePath!, '.case', 'task-1', 'events', 'run.jsonl'), '{"event":"x"}\n');

    await finalizeIsolation({ repoPath: repo, worktreePath: worktreePath!, taskId: 'task-1', remove: true });

    // State copied back to original repo:
    expect(existsSync(join(repo, '.case', 'task-1', 'events', 'run.jsonl'))).toBe(true);
    // Worktree removed:
    expect(existsSync(worktreePath!)).toBe(false);
  });

  it('keeps the worktree when remove is false', async () => {
    await writeTask(repo, 'task-1');
    const { worktreePath } = await prepareIsolation({ repoPath: repo, taskId: 'task-1', branch: 'case/task-1' });
    await finalizeIsolation({ repoPath: repo, worktreePath: worktreePath!, taskId: 'task-1', remove: false });
    expect(existsSync(worktreePath!)).toBe(true);
  });
});

describe('runPipelineIsolated (runPipeline mocked)', () => {
  it('runs in the worktree and tears down when the task ends successfully', async () => {
    await writeTask(repo, 'task-1', 'pr-opened'); // success status -> teardown
    mock.module('../pipeline.js', () => ({ runPipeline: async () => {} }));
    const { runPipelineIsolated } = await import('../worktree/isolation.js?iso=' + Date.now());

    const config = {
      repoPath: repo,
      dataDir: repo,
      taskJsonPath: join(repo, '.case', 'task-1', 'task.json'),
      taskMdPath: join(repo, '.case', 'task-1', 'task.md'),
      packageRoot: repo,
    } as unknown as PipelineConfig;

    await runPipelineIsolated(config, { repoPath: repo });

    // Success -> worktree removed; state preserved in the original repo.
    expect(existsSync(getWorktreePath(repo, 'task-1'))).toBe(false);
    const task = JSON.parse(await readFile(join(repo, '.case', 'task-1', 'task.json'), 'utf-8'));
    expect(task.id).toBe('task-1');
  });
});
