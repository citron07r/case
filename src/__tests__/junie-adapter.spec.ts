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
    it('uses headless JSON output mode with the prompt as a positional', () => {
      const args = adapter.buildArgs('do stuff', 'system prompt', makeOptions(), 'read-only');
      const idx = args.indexOf('--output-format');
      expect(idx).toBeGreaterThanOrEqual(0);
      expect(args[idx + 1]).toBe('json');
      expect(args[args.length - 1]).toBe('do stuff');
      // Positional prompt, not --prompt flag (which is interactive-oriented)
      expect(args).not.toContain('--prompt');
    });

    describe('permission mapping', () => {
      // Junie headless mode is inherently autonomous — there is no CLI flag
      // to toggle autonomy level. Both mutable and read-only agents produce the
      // same invocation; read-only is a soft constraint via the AGENTS.md file.
      it('uses the same headless invocation regardless of policy', () => {
        const ro = adapter.buildArgs('do stuff', 'sys', makeOptions({ agentName: 'scout' }), 'read-only');
        const mut = adapter.buildArgs('do stuff', 'sys', makeOptions({ agentName: 'implementer' }), 'mutable');
        expect(ro).toEqual(mut);
      });
    });

    describe('model passthrough', () => {
      it('adds --model when options.model is set', () => {
        const args = adapter.buildArgs('do stuff', 'sys', makeOptions({ model: 'gpt-5' }), 'read-only');
        const idx = args.indexOf('--model');
        expect(idx).toBeGreaterThanOrEqual(0);
        expect(args[idx + 1]).toBe('gpt-5');
      });

      it('does not add --model when options.model is not set', () => {
        const args = adapter.buildArgs('do stuff', 'sys', makeOptions(), 'read-only');
        expect(args).not.toContain('--model');
      });
    });

    describe('session resume', () => {
      it('adds --session-id when options.sessionId is set', () => {
        const args = adapter.buildArgs('continue', 'sys', makeOptions({ sessionId: 'session-abc' }), 'read-only');
        const idx = args.indexOf('--session-id');
        expect(idx).toBeGreaterThanOrEqual(0);
        expect(args[idx + 1]).toBe('session-abc');
      });

      it('does not add --session-id when no sessionId is set', () => {
        const args = adapter.buildArgs('fresh', 'sys', makeOptions(), 'read-only');
        expect(args).not.toContain('--session-id');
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

    it('read-only args have the expected shape (no model/session)', () => {
      const args = adapter.buildArgs('analyze code', 'sys', makeOptions(), 'read-only');
      expect(args).toEqual(['--output-format', 'json', '--', 'analyze code']);
    });

    it('model + session args have the expected shape', () => {
      const opts = makeOptions({ model: 'gpt-5', sessionId: 'session-xyz' });
      const args = adapter.buildArgs('keep going', 'sys', opts, 'mutable');
      expect(args).toEqual([
        '--output-format',
        'json',
        '--model',
        'gpt-5',
        '--session-id',
        'session-xyz',
        '--',
        'keep going',
      ]);
    });
  });

  describe('unwrapOutput (camelCase sessionId + result)', () => {
    class TestableJunieAdapter extends JunieAdapter {
      public unwrap(stdout: string): { text: string; sessionId?: string } {
        return this.unwrapOutput(stdout);
      }
    }
    const testable = new TestableJunieAdapter();

    it('extracts sessionId and result from the JSON envelope', () => {
      const out = JSON.stringify({
        sessionId: 'session-123',
        taskName: 't',
        result: '<<<AGENT_RESULT ok AGENT_RESULT>>>',
      });
      const { text, sessionId } = testable.unwrap(out);
      expect(sessionId).toBe('session-123');
      expect(text).toContain('AGENT_RESULT');
    });

    it('falls back to raw stdout when not JSON', () => {
      const { text, sessionId } = testable.unwrap('plain output');
      expect(text).toBe('plain output');
      expect(sessionId).toBeUndefined();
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
