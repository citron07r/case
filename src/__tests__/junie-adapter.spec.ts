import { describe, it, expect } from 'bun:test';
import { JunieAdapter } from '../agent/adapters/junie-adapter.js';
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

describe('JunieAdapter', () => {
  const adapter = new JunieAdapter();

  describe('getCommand', () => {
    it('returns "junie"', () => {
      expect(adapter.getCommand()).toBe('junie');
    });
  });

  describe('buildArgs', () => {
    it('passes the prompt as a positional argument for headless mode', () => {
      const args = adapter.buildArgs('do stuff', 'system prompt', makeOptions(), 'read-only');
      expect(args).toContain('do stuff');
      // Positional prompt, not --prompt flag (which is interactive-oriented)
      expect(args).not.toContain('--prompt');
    });

    describe('permission mapping', () => {
      // Junie headless mode is inherently autonomous — there is no CLI flag
      // to toggle autonomy level. `--brave` is an interactive-only feature
      // (slash command / Ctrl+B), not a CLI flag. Both mutable and read-only
      // agents produce the same CLI invocation; read-only is a soft constraint
      // enforced via the AGENTS.md instruction file.

      it('uses plain headless invocation for mutable (implementer) policy', () => {
        const args = adapter.buildArgs('do stuff', 'sys', makeOptions({ agentName: 'implementer' }), 'mutable');
        expect(args).toEqual(['do stuff']);
      });

      it('uses plain headless invocation for mutable (retrospective) policy', () => {
        const args = adapter.buildArgs('do stuff', 'sys', makeOptions({ agentName: 'retrospective' }), 'mutable');
        expect(args).toEqual(['do stuff']);
      });

      it('uses plain headless invocation for read-only (scout) policy', () => {
        const args = adapter.buildArgs('do stuff', 'sys', makeOptions({ agentName: 'scout' }), 'read-only');
        expect(args).toEqual(['do stuff']);
      });

      it('uses plain headless invocation for read-only (verifier) policy', () => {
        const args = adapter.buildArgs('do stuff', 'sys', makeOptions({ agentName: 'verifier' }), 'read-only');
        expect(args).toEqual(['do stuff']);
      });

      it('uses plain headless invocation for read-only (reviewer) policy', () => {
        const args = adapter.buildArgs('do stuff', 'sys', makeOptions({ agentName: 'reviewer' }), 'read-only');
        expect(args).toEqual(['do stuff']);
      });

      it('uses plain headless invocation for read-only (closer) policy', () => {
        const args = adapter.buildArgs('do stuff', 'sys', makeOptions({ agentName: 'closer' }), 'read-only');
        expect(args).toEqual(['do stuff']);
      });
    });

    it('produces consistent arg order across calls', () => {
      const opts = makeOptions();
      const a = adapter.buildArgs('p', 's', opts, 'mutable');
      const b = adapter.buildArgs('p', 's', opts, 'mutable');
      expect(a).toEqual(b);
    });

    it('prompt is always the last positional argument', () => {
      for (const policy of ['read-only', 'mutable'] as WorkspacePolicy[]) {
        const args = adapter.buildArgs('task', 'sys', makeOptions(), policy);
        expect(args[args.length - 1]).toBe('task');
      }
    });

    it('read-only args contain only the positional prompt (no flags)', () => {
      const args = adapter.buildArgs('analyze code', 'sys', makeOptions(), 'read-only');
      expect(args).toEqual(['analyze code']);
    });

    it('mutable args contain only the positional prompt (headless mode is autonomous)', () => {
      const args = adapter.buildArgs('fix tests', 'sys', makeOptions(), 'mutable');
      expect(args).toEqual(['fix tests']);
    });

    it('never passes --brave (interactive-only feature, not a CLI flag)', () => {
      for (const policy of ['read-only', 'mutable'] as WorkspacePolicy[]) {
        const args = adapter.buildArgs('task', 'sys', makeOptions(), policy);
        expect(args).not.toContain('--brave');
      }
    });
  });

  describe('createTools', () => {
    it('returns empty array — Junie owns its tooling', () => {
      expect(adapter.createTools('scout', '/tmp/repo')).toEqual([]);
    });
  });

  describe('binary detection (spawn integration)', () => {
    it('returns failed result with descriptive error when junie binary is missing', async () => {
      const { mkdir, writeFile, rm } = await import('node:fs/promises');
      const { join } = await import('node:path');
      const tmpDir = join(process.env.TMPDIR ?? '/tmp', `case-junie-test-${Date.now()}`);
      const pkgDir = join(tmpDir, 'pkg', 'agents');
      const repoDir = join(tmpDir, 'repo');
      await mkdir(pkgDir, { recursive: true });
      await mkdir(repoDir, { recursive: true });
      await writeFile(join(pkgDir, 'scout.md'), '---\nname: scout\n---\n# Scout');

      try {
        const result = await adapter.spawn({
          prompt: 'test',
          cwd: repoDir,
          agentName: 'scout',
          packageRoot: join(tmpDir, 'pkg'),
          dataDir: join(repoDir, '.case'),
          timeout: 5_000,
        });

        expect(result.result.status).toBe('failed');
        expect(result.result.error).toContain('junie');
        expect(result.result.error).toContain('not installed or not on PATH');
      } finally {
        await rm(tmpDir, { recursive: true, force: true });
      }
    });
  });
});
