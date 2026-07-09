/**
 * `ca worktree` — manage isolated git worktrees for a repo.
 *
 * Worktrees let multiple agent runs proceed on the same repo concurrently
 * without colliding on the working tree. This command exposes the worktree-ops
 * primitives directly; the pipeline `--isolated` integration builds on the same
 * module.
 *
 *   ca worktree list <repo>
 *   ca worktree create <repo> <taskId> <branch> [--base <ref>]
 *   ca worktree remove <repo> <taskId>
 */
import { loadProjectsManifest, resolveRepoPath } from '../config.js';
import { resolvePackageRoot } from '../paths.js';
import { createWorktree, removeWorktree, listWorktrees, getWorktreePath } from '../worktree/worktree-ops.js';

export const description = 'Manage isolated git worktrees for a repo';

async function resolveRepo(repoName: string, caseRoot: string): Promise<string> {
  const manifest = await loadProjectsManifest(caseRoot);
  const repo = manifest.repos.find((p) => p.name === repoName);
  if (!repo) {
    const available = manifest.repos.map((p) => p.name).join(', ');
    throw new Error(`repo '${repoName}' not found in projects.json. Available: ${available}`);
  }
  return resolveRepoPath(manifest.repoBasePath, repo.path);
}

export async function handler(argv: string[]): Promise<number> {
  const sub = argv[0];
  if (!sub || sub === '--help' || sub === '-h') {
    printHelp();
    return sub ? 0 : 1;
  }

  const caseRoot = resolvePackageRoot();

  try {
    if (sub === 'list') {
      const repoName = argv[1];
      if (!repoName) return usageError('ca worktree list <repo>');
      const repoPath = await resolveRepo(repoName, caseRoot);
      const worktrees = await listWorktrees(repoPath);
      if (worktrees.length === 0) {
        process.stdout.write('No worktrees.\n');
      } else {
        for (const w of worktrees) process.stdout.write(`${w}\n`);
      }
      return 0;
    }

    if (sub === 'create') {
      const [, repoName, taskId, branch] = argv;
      if (!repoName || !taskId || !branch)
        return usageError('ca worktree create <repo> <taskId> <branch> [--base <ref>]');
      const baseIdx = argv.indexOf('--base');
      const baseRef = baseIdx >= 0 ? (argv[baseIdx + 1] ?? 'HEAD') : 'HEAD';
      const repoPath = await resolveRepo(repoName, caseRoot);
      const { worktreePath, error } = await createWorktree(repoPath, taskId, branch, baseRef);
      if (error) {
        process.stderr.write(`ca worktree: ${error}\n`);
        return 1;
      }
      process.stdout.write(`Created worktree: ${worktreePath}\n`);
      return 0;
    }

    if (sub === 'remove') {
      const [, repoName, taskId] = argv;
      if (!repoName || !taskId) return usageError('ca worktree remove <repo> <taskId>');
      const repoPath = await resolveRepo(repoName, caseRoot);
      const { error } = await removeWorktree(repoPath, taskId);
      if (error) {
        process.stderr.write(`ca worktree: ${error}\n`);
        return 1;
      }
      process.stdout.write(`Removed worktree: ${getWorktreePath(repoPath, taskId)}\n`);
      return 0;
    }

    process.stderr.write(`ca worktree: unknown subcommand '${sub}'\n`);
    printHelp();
    return 1;
  } catch (err) {
    process.stderr.write(`ca worktree: ${(err as Error).message}\n`);
    return 1;
  }
}

function usageError(usage: string): number {
  process.stderr.write(`Usage: ${usage}\n`);
  return 1;
}

function printHelp(): void {
  process.stdout.write(
    [
      'Usage: ca worktree <subcommand>',
      '',
      'Manage isolated git worktrees for a repo (concurrent, collision-free agent runs).',
      '',
      'Subcommands:',
      '  list <repo>                              List registered worktrees',
      '  create <repo> <taskId> <branch> [--base <ref>]   Create a worktree (default base: HEAD)',
      '  remove <repo> <taskId>                   Remove a worktree',
      '',
      'Worktrees live under <repo>/.case/worktrees/<taskId> (git-ignored).',
      '',
    ].join('\n'),
  );
}
