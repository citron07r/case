import { describe, it, expect } from 'bun:test';
import { ClaudeCodeAdapter } from '../agent/adapters/claude-code-adapter.js';
import type { SpawnAgentOptions } from '../types.js';
import type { WorkspacePolicy } from '../agent/runtime.js';

function makeOptions(overrides: Partial<SpawnAgentOptions> = {}): SpawnAgentOptions {
  return {
    prompt: 'test prompt',
    cwd: '/tmp/repo',
    agentName: 'scout',
    packageRoot: '/tmp/pkg',
    dataDir: '/tmp/repo/.case',
    timeout: 10_000,
    ...overrides,
  };
}

describe('ClaudeCodeAdapter', () => {
  const adapter = new ClaudeCodeAdapter();

  describe('getCommand', () => {
    it('returns "claude"', () => {
      expect(adapter.getCommand()).toBe('claude');
    });
  });

  describe('buildArgs', () => {
    it('includes --print and --output-format text for non-interactive output', () => {
      const args = adapter.buildArgs('do stuff', 'system prompt', makeOptions(), 'read-only');
      expect(args).toContain('--print');
      expect(args.indexOf('--output-format')).toBeGreaterThanOrEqual(0);
      expect(args[args.indexOf('--output-format') + 1]).toBe('text');
    });

    it('includes --system-prompt with the system prompt content', () => {
      const args = adapter.buildArgs('do stuff', 'You are the scout.', makeOptions(), 'read-only');
      const idx = args.indexOf('--system-prompt');
      expect(idx).toBeGreaterThanOrEqual(0);
      expect(args[idx + 1]).toBe('You are the scout.');
    });

    it('does not include --cwd (working directory is set via subprocess cwd)', () => {
      const opts = makeOptions({ cwd: '/home/user/project' });
      const args = adapter.buildArgs('do stuff', 'sys', opts, 'read-only');
      expect(args).not.toContain('--cwd');
    });

    it('includes the prompt as the last positional argument', () => {
      const args = adapter.buildArgs('implement the feature', 'sys', makeOptions(), 'mutable');
      expect(args[args.length - 1]).toBe('implement the feature');
    });

    describe('permission mapping', () => {
      it('adds --dangerously-skip-permissions for mutable (implementer) policy', () => {
        const args = adapter.buildArgs('do stuff', 'sys', makeOptions({ agentName: 'implementer' }), 'mutable');
        expect(args).toContain('--dangerously-skip-permissions');
        expect(args).not.toContain('--allowedTools');
      });

      it('adds --dangerously-skip-permissions for mutable (retrospective) policy', () => {
        const args = adapter.buildArgs('do stuff', 'sys', makeOptions({ agentName: 'retrospective' }), 'mutable');
        expect(args).toContain('--dangerously-skip-permissions');
        expect(args).not.toContain('--allowedTools');
      });

      it('adds --allowedTools Read,Bash for read-only (scout) policy', () => {
        const args = adapter.buildArgs('do stuff', 'sys', makeOptions({ agentName: 'scout' }), 'read-only');
        expect(args).not.toContain('--dangerously-skip-permissions');
        const idx = args.indexOf('--allowedTools');
        expect(idx).toBeGreaterThanOrEqual(0);
        expect(args[idx + 1]).toBe('Read,Bash');
      });

      it('adds --allowedTools Read,Bash for read-only (verifier) policy', () => {
        const args = adapter.buildArgs('do stuff', 'sys', makeOptions({ agentName: 'verifier' }), 'read-only');
        const idx = args.indexOf('--allowedTools');
        expect(idx).toBeGreaterThanOrEqual(0);
        expect(args[idx + 1]).toBe('Read,Bash');
      });

      it('adds --allowedTools Read,Bash for read-only (reviewer) policy', () => {
        const args = adapter.buildArgs('do stuff', 'sys', makeOptions({ agentName: 'reviewer' }), 'read-only');
        const idx = args.indexOf('--allowedTools');
        expect(idx).toBeGreaterThanOrEqual(0);
        expect(args[idx + 1]).toBe('Read,Bash');
      });

      it('adds --allowedTools Read,Bash for read-only (closer) policy', () => {
        const args = adapter.buildArgs('do stuff', 'sys', makeOptions({ agentName: 'closer' }), 'read-only');
        const idx = args.indexOf('--allowedTools');
        expect(idx).toBeGreaterThanOrEqual(0);
        expect(args[idx + 1]).toBe('Read,Bash');
      });
    });

    it('produces consistent arg order across calls', () => {
      const opts = makeOptions();
      const a = adapter.buildArgs('p', 's', opts, 'read-only');
      const b = adapter.buildArgs('p', 's', opts, 'read-only');
      expect(a).toEqual(b);
    });
  });

  describe('createTools', () => {
    it('returns empty array — Claude Code owns its tooling', () => {
      expect(adapter.createTools('scout', '/tmp/repo')).toEqual([]);
    });
  });

  describe('binary detection (spawn integration)', () => {
    it('returns failed result with descriptive error when CLI binary is missing', async () => {
      // Use a subclass with a guaranteed-missing binary to test the
      // inherited binary detection flow without depending on host state.
      const { ClaudeCodeAdapter: CC } = await import('../agent/adapters/claude-code-adapter.js');
      class MissingClaudeAdapter extends CC {
        getCommand(): string {
          return 'claude-nonexistent-binary-xyz';
        }
      }

      const { mkdir, writeFile, rm } = await import('node:fs/promises');
      const { join } = await import('node:path');
      const tmpDir = join(process.env.TMPDIR ?? '/tmp', `case-cc-test-${Date.now()}`);
      const pkgDir = join(tmpDir, 'pkg', 'agents');
      const repoDir = join(tmpDir, 'repo');
      await mkdir(pkgDir, { recursive: true });
      await mkdir(repoDir, { recursive: true });
      await writeFile(join(pkgDir, 'scout.md'), '---\nname: scout\n---\n# Scout');

      try {
        const missing = new MissingClaudeAdapter();
        const result = await missing.spawn({
          prompt: 'test',
          cwd: repoDir,
          agentName: 'scout',
          packageRoot: join(tmpDir, 'pkg'),
          dataDir: join(repoDir, '.case'),
          timeout: 5_000,
        });

        expect(result.result.status).toBe('failed');
        expect(result.result.error).toContain('claude-nonexistent-binary-xyz');
        expect(result.result.error).toContain('not installed or not on PATH');
      } finally {
        await rm(tmpDir, { recursive: true, force: true });
      }
    });
  });
});
