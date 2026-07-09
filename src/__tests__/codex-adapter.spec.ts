import { describe, it, expect } from 'bun:test';
import { CodexAdapter } from '../agent/adapters/codex-adapter.js';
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

    describe('model passthrough', () => {
      it('adds --model when options.model is set', () => {
        const opts = makeOptions({ model: 'o3' });
        const args = adapter.buildArgs('do stuff', 'sys', opts, 'read-only');
        const idx = args.indexOf('--model');
        expect(idx).toBeGreaterThanOrEqual(0);
        expect(args[idx + 1]).toBe('o3');
      });

      it('does not add --model when options.model is not set', () => {
        const args = adapter.buildArgs('do stuff', 'sys', makeOptions(), 'read-only');
        expect(args).not.toContain('--model');
      });

      it('places --model after exec subcommand', () => {
        const opts = makeOptions({ model: 'o3-mini' });
        const args = adapter.buildArgs('do stuff', 'sys', opts, 'read-only');
        const execIdx = args.indexOf('exec');
        const modelIdx = args.indexOf('--model');
        expect(modelIdx).toBeGreaterThan(execIdx);
      });
    });

    describe('reasoning effort passthrough', () => {
      it('adds a model_reasoning_effort config override when set', () => {
        const args = adapter.buildArgs('do', 'sys', makeOptions({ reasoningEffort: 'high' }), 'read-only');
        const idx = args.indexOf('-c');
        expect(idx).toBeGreaterThanOrEqual(0);
        expect(args[idx + 1]).toBe('model_reasoning_effort="high"');
      });

      it('works on the resume path too (-c is accepted by exec resume)', () => {
        const args = adapter.buildArgs(
          'do',
          'sys',
          makeOptions({ sessionId: 't-1', reasoningEffort: 'low' }),
          'mutable',
        );
        expect(args).toContain('model_reasoning_effort="low"');
      });
    });

    describe('permission mapping', () => {
      it('bypasses the sandbox for mutable (implementer) policy so commits work', () => {
        const args = adapter.buildArgs('do stuff', 'sys', makeOptions({ agentName: 'implementer' }), 'mutable');
        expect(args).toContain('--dangerously-bypass-approvals-and-sandbox');
        expect(args).not.toContain('--sandbox');
      });

      it('bypasses the sandbox for mutable (retrospective) policy so commits work', () => {
        const args = adapter.buildArgs('do stuff', 'sys', makeOptions({ agentName: 'retrospective' }), 'mutable');
        expect(args).toContain('--dangerously-bypass-approvals-and-sandbox');
        expect(args).not.toContain('--sandbox');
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

    it('always includes --json for the parseable event stream', () => {
      const args = adapter.buildArgs('do stuff', 'sys', makeOptions(), 'read-only');
      expect(args).toContain('--json');
    });

    it('read-only args have the expected shape (no model)', () => {
      const args = adapter.buildArgs('analyze code', 'sys', makeOptions(), 'read-only');
      expect(args).toEqual(['exec', '--json', '--sandbox', 'read-only', '-C', '/tmp/repo', '--', 'analyze code']);
    });

    it('mutable args have the expected shape (no model)', () => {
      const args = adapter.buildArgs('fix tests', 'sys', makeOptions(), 'mutable');
      expect(args).toEqual([
        'exec',
        '--json',
        '--dangerously-bypass-approvals-and-sandbox',
        '-C',
        '/tmp/repo',
        '--',
        'fix tests',
      ]);
    });

    it('read-only args have the expected shape (with model)', () => {
      const opts = makeOptions({ model: 'o3' });
      const args = adapter.buildArgs('analyze code', 'sys', opts, 'read-only');
      expect(args).toEqual([
        'exec',
        '--json',
        '--model',
        'o3',
        '--sandbox',
        'read-only',
        '-C',
        '/tmp/repo',
        '--',
        'analyze code',
      ]);
    });

    describe('session resume', () => {
      it('uses the `exec resume <id>` subcommand when sessionId is set', () => {
        const opts = makeOptions({ sessionId: 'thread-123' });
        const args = adapter.buildArgs('continue work', 'sys', opts, 'read-only');
        expect(args[0]).toBe('exec');
        expect(args[1]).toBe('resume');
        // session id precedes the prompt (the final positional)
        const idIdx = args.indexOf('thread-123');
        expect(idIdx).toBeGreaterThanOrEqual(0);
        expect(idIdx).toBeLessThan(args.length - 1);
        expect(args[args.length - 1]).toBe('continue work');
      });

      it('does not use resume when no sessionId is set', () => {
        const args = adapter.buildArgs('fresh start', 'sys', makeOptions(), 'read-only');
        expect(args).not.toContain('resume');
      });

      it('resume args have the expected shape (with model)', () => {
        const opts = makeOptions({ sessionId: 'thread-abc', model: 'o3' });
        const args = adapter.buildArgs('keep going', 'sys', opts, 'read-only');
        // `exec resume` rejects `--sandbox`/`-C`; sandbox is set via `-c`
        // config override and cwd comes from the subprocess.
        expect(args).toEqual([
          'exec',
          'resume',
          '--json',
          '--model',
          'o3',
          '-c',
          'sandbox_mode="read-only"',
          'thread-abc',
          '--',
          'keep going',
        ]);
      });
    });
  });

  describe('unwrapOutput (session id + agent text from JSONL)', () => {
    // Expose the protected method for testing.
    class TestableCodexAdapter extends CodexAdapter {
      public unwrap(stdout: string): { text: string; sessionId?: string } {
        return this.unwrapOutput(stdout);
      }
    }
    const testable = new TestableCodexAdapter();

    const sampleStream = [
      '{"type":"thread.started","thread_id":"019f14ff-e04a-7eb3-a79d-e1aa5f62abb5"}',
      '{"type":"turn.started"}',
      '{"type":"item.completed","item":{"id":"item_0","type":"agent_message","text":"<<<AGENT_RESULT\\nhi\\nAGENT_RESULT>>>"}}',
      '{"type":"turn.completed","usage":{"input_tokens":1}}',
    ].join('\n');

    it('extracts thread_id as the session id', () => {
      const { sessionId } = testable.unwrap(sampleStream);
      expect(sessionId).toBe('019f14ff-e04a-7eb3-a79d-e1aa5f62abb5');
    });

    it('extracts agent_message text', () => {
      const { text } = testable.unwrap(sampleStream);
      expect(text).toContain('<<<AGENT_RESULT');
      expect(text).toContain('hi');
    });

    it('concatenates multiple agent_message items', () => {
      const stream = [
        '{"type":"item.completed","item":{"type":"agent_message","text":"part one"}}',
        '{"type":"item.completed","item":{"type":"agent_message","text":"part two"}}',
      ].join('\n');
      expect(testable.unwrap(stream).text).toBe('part one\npart two');
    });

    it('falls back to raw stdout when no events parse', () => {
      const raw = 'not json at all';
      const { text, sessionId } = testable.unwrap(raw);
      expect(text).toBe(raw);
      expect(sessionId).toBeUndefined();
    });

    it('handles empty stdout', () => {
      expect(testable.unwrap('')).toEqual({ text: '' });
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
