import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { existsSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createWorktree,
  removeWorktree,
  validateWorktree,
  listWorktrees,
  getWorktreePath,
} from '../worktree/worktree-ops.js';

let repo: string;

// Real git via Bun.spawn — the shared runCommand is globally mocked by the test
// preload, and these tests need actual git execution against a temp repo.
async function git(args: string[], cwd: string): Promise<void> {
  const proc = Bun.spawn(['git', '-C', cwd, ...args], { stdout: 'pipe', stderr: 'pipe' });
  const stderr = await new Response(proc.stderr).text();
  const exitCode = await proc.exited;
  if (exitCode !== 0) throw new Error(`git ${args.join(' ')} failed: ${stderr}`);
}

beforeEach(async () => {
  // Canonicalize so paths match git's worktree-list output (macOS /var symlink).
  repo = realpathSync(await mkdtemp(join(tmpdir(), 'case-wt-')));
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

describe('worktree-ops', () => {
  it('getWorktreePath places worktrees under .case/worktrees/<taskId>', () => {
    expect(getWorktreePath(repo, 'task-1')).toBe(join(repo, '.case', 'worktrees', 'task-1'));
  });

  it('rejects task IDs that can escape the worktree directory', async () => {
    expect(() => getWorktreePath(repo, '../escape')).toThrow('Invalid taskId');
    const created = await createWorktree(repo, '../escape', 'case/escape', 'HEAD');
    expect(created.error).toContain('Invalid taskId');
    expect(created.worktreePath).toBeNull();
    expect(await validateWorktree(repo, '../escape')).toBe(false);
  });

  it('creates an isolated worktree on a new branch from HEAD', async () => {
    const { worktreePath, error } = await createWorktree(repo, 'task-1', 'case/task-1', 'HEAD');
    expect(error).toBeNull();
    expect(worktreePath).toBe(getWorktreePath(repo, 'task-1'));
    expect(existsSync(worktreePath!)).toBe(true);
    expect(existsSync(join(worktreePath!, 'README.md'))).toBe(true);
  });

  it('registers the worktree with git (validate + list)', async () => {
    await createWorktree(repo, 'task-1', 'case/task-1', 'HEAD');
    expect(await validateWorktree(repo, 'task-1')).toBe(true);
    const worktrees = await listWorktrees(repo);
    expect(worktrees).toContain(getWorktreePath(repo, 'task-1'));
  });

  it('is idempotent — creating an existing worktree reuses it', async () => {
    await createWorktree(repo, 'task-1', 'case/task-1', 'HEAD');
    const second = await createWorktree(repo, 'task-1', 'case/task-1', 'HEAD');
    expect(second.error).toBeNull();
    expect(second.worktreePath).toBe(getWorktreePath(repo, 'task-1'));
  });

  it('supports concurrent isolated worktrees for different tasks', async () => {
    await createWorktree(repo, 'task-1', 'case/task-1', 'HEAD');
    await createWorktree(repo, 'task-2', 'case/task-2', 'HEAD');
    const worktrees = await listWorktrees(repo);
    expect(worktrees).toContain(getWorktreePath(repo, 'task-1'));
    expect(worktrees).toContain(getWorktreePath(repo, 'task-2'));
  });

  it('removes a worktree and deregisters it', async () => {
    await createWorktree(repo, 'task-1', 'case/task-1', 'HEAD');
    const { error } = await removeWorktree(repo, 'task-1');
    expect(error).toBeNull();
    expect(existsSync(getWorktreePath(repo, 'task-1'))).toBe(false);
    expect(await validateWorktree(repo, 'task-1')).toBe(false);
  });

  it('removeWorktree is a no-op when the worktree does not exist', async () => {
    const { error } = await removeWorktree(repo, 'never-created');
    expect(error).toBeNull();
  });
});
