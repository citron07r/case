import { describe, it, expect } from 'bun:test';
import { DroidAdapter } from '../agent/adapters/droid-adapter.js';
import type { SpawnAgentOptions } from '../types.js';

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

describe('DroidAdapter', () => {
  const adapter = new DroidAdapter();

  describe('getCommand', () => {
    it('returns "droid"', () => {
      expect(adapter.getCommand()).toBe('droid');
    });
  });

  describe('buildArgs', () => {
    it('starts with the exec subcommand', () => {
      const args = adapter.buildArgs('do stuff', 'system prompt', makeOptions(), 'read-only');
      expect(args[0]).toBe('exec');
    });

    it('includes -o json for parseable output (session id + final message)', () => {
      const args = adapter.buildArgs('do stuff', 'system prompt', makeOptions(), 'read-only');
      const idx = args.indexOf('-o');
      expect(idx).toBeGreaterThanOrEqual(0);
      expect(args[idx + 1]).toBe('json');
    });

    it('includes --append-system-prompt with the system prompt content', () => {
      const args = adapter.buildArgs('do stuff', 'You are the scout.', makeOptions(), 'read-only');
      const idx = args.indexOf('--append-system-prompt');
      expect(idx).toBeGreaterThanOrEqual(0);
      expect(args[idx + 1]).toBe('You are the scout.');
    });

    it('includes --cwd with the working directory from options', () => {
      const opts = makeOptions({ cwd: '/home/user/project' });
      const args = adapter.buildArgs('do stuff', 'sys', opts, 'read-only');
      const idx = args.indexOf('--cwd');
      expect(idx).toBeGreaterThanOrEqual(0);
      expect(args[idx + 1]).toBe('/home/user/project');
    });

    it('includes the prompt as the last positional argument', () => {
      const args = adapter.buildArgs('implement the feature', 'sys', makeOptions(), 'mutable');
      expect(args[args.length - 1]).toBe('implement the feature');
    });

    describe('reasoning effort passthrough', () => {
      it('adds -r when options.reasoningEffort is set', () => {
        const args = adapter.buildArgs('do', 'sys', makeOptions({ reasoningEffort: 'medium' }), 'read-only');
        const idx = args.indexOf('-r');
        expect(idx).toBeGreaterThanOrEqual(0);
        expect(args[idx + 1]).toBe('medium');
      });
    });

    describe('autonomy level mapping', () => {
      it('adds --auto high for mutable (implementer) policy', () => {
        const args = adapter.buildArgs('do stuff', 'sys', makeOptions({ agentName: 'implementer' }), 'mutable');
        const idx = args.indexOf('--auto');
        expect(idx).toBeGreaterThanOrEqual(0);
        expect(args[idx + 1]).toBe('high');
      });

      it('adds --auto high for mutable (retrospective) policy', () => {
        const args = adapter.buildArgs('do stuff', 'sys', makeOptions({ agentName: 'retrospective' }), 'mutable');
        const idx = args.indexOf('--auto');
        expect(idx).toBeGreaterThanOrEqual(0);
        expect(args[idx + 1]).toBe('high');
      });

      it('adds --auto medium for read-only (scout) policy so commands can run', () => {
        const args = adapter.buildArgs('do stuff', 'sys', makeOptions({ agentName: 'scout' }), 'read-only');
        const idx = args.indexOf('--auto');
        expect(idx).toBeGreaterThanOrEqual(0);
        expect(args[idx + 1]).toBe('medium');
      });

      it('adds --auto medium for read-only (verifier) policy so tests can run', () => {
        const args = adapter.buildArgs('do stuff', 'sys', makeOptions({ agentName: 'verifier' }), 'read-only');
        const idx = args.indexOf('--auto');
        expect(idx).toBeGreaterThanOrEqual(0);
        expect(args[idx + 1]).toBe('medium');
      });

      it('adds --auto medium for read-only (reviewer) policy', () => {
        const args = adapter.buildArgs('do stuff', 'sys', makeOptions({ agentName: 'reviewer' }), 'read-only');
        const idx = args.indexOf('--auto');
        expect(idx).toBeGreaterThanOrEqual(0);
        expect(args[idx + 1]).toBe('medium');
      });

      it('adds --auto medium for read-only (closer) policy', () => {
        const args = adapter.buildArgs('do stuff', 'sys', makeOptions({ agentName: 'closer' }), 'read-only');
        const idx = args.indexOf('--auto');
        expect(idx).toBeGreaterThanOrEqual(0);
        expect(args[idx + 1]).toBe('medium');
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
      expect(args).toEqual([
        'exec',
        '-o',
        'json',
        '--auto',
        'medium',
        '--append-system-prompt',
        'sys',
        '--cwd',
        '/tmp/repo',
        '--',
        'analyze code',
      ]);
    });

    it('mutable args have the expected shape', () => {
      const args = adapter.buildArgs('fix tests', 'sys', makeOptions(), 'mutable');
      expect(args).toEqual([
        'exec',
        '-o',
        'json',
        '--auto',
        'high',
        '--append-system-prompt',
        'sys',
        '--cwd',
        '/tmp/repo',
        '--',
        'fix tests',
      ]);
    });

    describe('model passthrough', () => {
      it('adds -m when options.model is set', () => {
        const args = adapter.buildArgs('do stuff', 'sys', makeOptions({ model: 'claude-opus-4-8' }), 'read-only');
        const idx = args.indexOf('-m');
        expect(idx).toBeGreaterThanOrEqual(0);
        expect(args[idx + 1]).toBe('claude-opus-4-8');
      });

      it('does not add -m when options.model is not set', () => {
        const args = adapter.buildArgs('do stuff', 'sys', makeOptions(), 'read-only');
        expect(args).not.toContain('-m');
      });
    });

    describe('session resume', () => {
      it('adds -s with the session id when options.sessionId is set', () => {
        const args = adapter.buildArgs('continue', 'sys', makeOptions({ sessionId: 'sess-123' }), 'read-only');
        const idx = args.indexOf('-s');
        expect(idx).toBeGreaterThanOrEqual(0);
        expect(args[idx + 1]).toBe('sess-123');
      });

      it('does not add -s when no sessionId is set', () => {
        const args = adapter.buildArgs('fresh', 'sys', makeOptions(), 'read-only');
        expect(args).not.toContain('-s');
      });

      it('resume + model args have the expected shape', () => {
        const opts = makeOptions({ sessionId: 'sess-abc', model: 'claude-opus-4-8' });
        const args = adapter.buildArgs('keep going', 'sys', opts, 'mutable');
        expect(args).toEqual([
          'exec',
          '-o',
          'json',
          '-m',
          'claude-opus-4-8',
          '--auto',
          'high',
          '-s',
          'sess-abc',
          '--append-system-prompt',
          'sys',
          '--cwd',
          '/tmp/repo',
          '--',
          'keep going',
        ]);
      });
    });
  });

  describe('createTools', () => {
    it('returns empty array — Droid owns its tooling', () => {
      expect(adapter.createTools('scout', '/tmp/repo')).toEqual([]);
    });
  });

  describe('binary detection (spawn integration)', () => {
    it('returns failed result with descriptive error when CLI binary is missing', async () => {
      // Use a subclass with a guaranteed-missing binary to test the
      // inherited binary detection flow without depending on host state.
      class MissingDroidAdapter extends DroidAdapter {
        getCommand(): string {
          return 'droid-nonexistent-binary-xyz';
        }
      }

      const { mkdir, writeFile, rm } = await import('node:fs/promises');
      const { join } = await import('node:path');
      const tmpDir = join(process.env.TMPDIR ?? '/tmp', `case-droid-test-${Date.now()}`);
      const pkgDir = join(tmpDir, 'pkg', 'agents');
      const repoDir = join(tmpDir, 'repo');
      await mkdir(pkgDir, { recursive: true });
      await mkdir(repoDir, { recursive: true });
      await writeFile(join(pkgDir, 'scout.md'), '---\nname: scout\n---\n# Scout');

      try {
        const missing = new MissingDroidAdapter();
        const result = await missing.spawn({
          prompt: 'test',
          cwd: repoDir,
          agentName: 'scout',
          packageRoot: join(tmpDir, 'pkg'),
          dataDir: join(repoDir, '.case'),
          timeout: 5_000,
        });

        expect(result.result.status).toBe('failed');
        expect(result.result.error).toContain('droid-nonexistent-binary-xyz');
        expect(result.result.error).toContain('not installed or not on PATH');
      } finally {
        await rm(tmpDir, { recursive: true, force: true });
      }
    });
  });
});
