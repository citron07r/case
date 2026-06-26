import { describe, it, expect } from 'bun:test';
import { CodexAdapter } from '../agent/adapters/codex-adapter.js';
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

describe('CodexAdapter', () => {
  const adapter = new CodexAdapter();

  describe('getCommand', () => {
    it('returns "codex"', () => {
      expect(adapter.getCommand()).toBe('codex');
    });
  });

  describe('buildArgs', () => {
    it('starts with the exec subcommand', () => {
      const args = adapter.buildArgs('do stuff', 'system prompt', makeOptions(), 'read-only');
      expect(args[0]).toBe('exec');
    });

    it('includes -C with the working directory from options', () => {
      const opts = makeOptions({ cwd: '/home/user/project' });
      const args = adapter.buildArgs('do stuff', 'sys', opts, 'read-only');
      const idx = args.indexOf('-C');
      expect(idx).toBeGreaterThanOrEqual(0);
      expect(args[idx + 1]).toBe('/home/user/project');
    });

    it('includes the prompt as the last positional argument', () => {
      const args = adapter.buildArgs('implement the feature', 'sys', makeOptions(), 'mutable');
      expect(args[args.length - 1]).toBe('implement the feature');
    });

    describe('permission mapping', () => {
      it('adds --sandbox workspace-write for mutable (implementer) policy', () => {
        const args = adapter.buildArgs('do stuff', 'sys', makeOptions({ agentName: 'implementer' }), 'mutable');
        const idx = args.indexOf('--sandbox');
        expect(idx).toBeGreaterThanOrEqual(0);
        expect(args[idx + 1]).toBe('workspace-write');
      });

      it('adds --sandbox workspace-write for mutable (retrospective) policy', () => {
        const args = adapter.buildArgs('do stuff', 'sys', makeOptions({ agentName: 'retrospective' }), 'mutable');
        const idx = args.indexOf('--sandbox');
        expect(idx).toBeGreaterThanOrEqual(0);
        expect(args[idx + 1]).toBe('workspace-write');
      });

      it('adds --sandbox read-only for read-only (scout) policy', () => {
        const args = adapter.buildArgs('do stuff', 'sys', makeOptions({ agentName: 'scout' }), 'read-only');
        const idx = args.indexOf('--sandbox');
        expect(idx).toBeGreaterThanOrEqual(0);
        expect(args[idx + 1]).toBe('read-only');
      });

      it('adds --sandbox read-only for read-only (verifier) policy', () => {
        const args = adapter.buildArgs('do stuff', 'sys', makeOptions({ agentName: 'verifier' }), 'read-only');
        const idx = args.indexOf('--sandbox');
        expect(idx).toBeGreaterThanOrEqual(0);
        expect(args[idx + 1]).toBe('read-only');
      });

      it('adds --sandbox read-only for read-only (reviewer) policy', () => {
        const args = adapter.buildArgs('do stuff', 'sys', makeOptions({ agentName: 'reviewer' }), 'read-only');
        const idx = args.indexOf('--sandbox');
        expect(idx).toBeGreaterThanOrEqual(0);
        expect(args[idx + 1]).toBe('read-only');
      });

      it('adds --sandbox read-only for read-only (closer) policy', () => {
        const args = adapter.buildArgs('do stuff', 'sys', makeOptions({ agentName: 'closer' }), 'read-only');
        const idx = args.indexOf('--sandbox');
        expect(idx).toBeGreaterThanOrEqual(0);
        expect(args[idx + 1]).toBe('read-only');
      });
    });

    it('produces consistent arg order across calls', () => {
      const opts = makeOptions();
      const a = adapter.buildArgs('p', 's', opts, 'read-only');
      const b = adapter.buildArgs('p', 's', opts, 'read-only');
      expect(a).toEqual(b);
    });

    it('read-only args have the expected shape', () => {
      const args = adapter.buildArgs('analyze code', 'sys', makeOptions(), 'read-only');
      expect(args).toEqual(['exec', '--sandbox', 'read-only', '-C', '/tmp/repo', 'analyze code']);
    });

    it('mutable args have the expected shape', () => {
      const args = adapter.buildArgs('fix tests', 'sys', makeOptions(), 'mutable');
      expect(args).toEqual(['exec', '--sandbox', 'workspace-write', '-C', '/tmp/repo', 'fix tests']);
    });
  });

  describe('createTools', () => {
    it('returns empty array — Codex owns its tooling', () => {
      expect(adapter.createTools('scout', '/tmp/repo')).toEqual([]);
    });
  });

  describe('binary detection (spawn integration)', () => {
    it('returns failed result with descriptive error when CLI binary is missing', async () => {
      // Use a subclass with a guaranteed-missing binary to test the
      // inherited binary detection flow without depending on host state.
      class MissingCodexAdapter extends CodexAdapter {
        getCommand(): string {
          return 'codex-nonexistent-binary-xyz';
        }
      }

      const { mkdir, writeFile, rm } = await import('node:fs/promises');
      const { join } = await import('node:path');
      const tmpDir = join(process.env.TMPDIR ?? '/tmp', `case-codex-test-${Date.now()}`);
      const pkgDir = join(tmpDir, 'pkg', 'agents');
      const repoDir = join(tmpDir, 'repo');
      await mkdir(pkgDir, { recursive: true });
      await mkdir(repoDir, { recursive: true });
      await writeFile(join(pkgDir, 'scout.md'), '---\nname: scout\n---\n# Scout');

      try {
        const missing = new MissingCodexAdapter();
        const result = await missing.spawn({
          prompt: 'test',
          cwd: repoDir,
          agentName: 'scout',
          packageRoot: join(tmpDir, 'pkg'),
          dataDir: join(repoDir, '.case'),
          timeout: 5_000,
        });

        expect(result.result.status).toBe('failed');
        expect(result.result.error).toContain('codex-nonexistent-binary-xyz');
        expect(result.result.error).toContain('not installed or not on PATH');
      } finally {
        await rm(tmpDir, { recursive: true, force: true });
      }
    });
  });
});
