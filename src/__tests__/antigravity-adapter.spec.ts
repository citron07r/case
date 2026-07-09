import { describe, it, expect } from 'bun:test';
import { AntigravityAdapter } from '../agent/adapters/antigravity-adapter.js';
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

describe('AntigravityAdapter', () => {
  const adapter = new AntigravityAdapter();

  describe('getCommand', () => {
    it('returns "agy"', () => {
      expect(adapter.getCommand()).toBe('agy');
    });
  });

  describe('buildArgs', () => {
    it('passes the prompt via the --print= form (agy has no -- terminator)', () => {
      const args = adapter.buildArgs('---starts with frontmatter', 'sys', makeOptions(), 'read-only');
      expect(args[0]).toBe('--print=---starts with frontmatter');
    });

    it('always skips permission prompts (headless — no TTY to approve)', () => {
      for (const policy of ['read-only', 'mutable'] as const) {
        const args = adapter.buildArgs('do stuff', 'sys', makeOptions(), policy);
        expect(args).toContain('--dangerously-skip-permissions');
      }
    });

    it('adds --model when options.model is set', () => {
      const args = adapter.buildArgs('do stuff', 'sys', makeOptions({ model: 'Gemini 3.1 Pro (High)' }), 'read-only');
      const idx = args.indexOf('--model');
      expect(idx).toBeGreaterThanOrEqual(0);
      expect(args[idx + 1]).toBe('Gemini 3.1 Pro (High)');
    });

    it('adds --conversation for session resume', () => {
      const args = adapter.buildArgs('continue', 'sys', makeOptions({ sessionId: 'conv-123' }), 'read-only');
      const idx = args.indexOf('--conversation');
      expect(idx).toBeGreaterThanOrEqual(0);
      expect(args[idx + 1]).toBe('conv-123');
    });

    it('does not add --conversation when no sessionId is set', () => {
      const args = adapter.buildArgs('fresh', 'sys', makeOptions(), 'read-only');
      expect(args).not.toContain('--conversation');
    });

    it('read-only args have the expected shape', () => {
      const args = adapter.buildArgs('analyze code', 'sys', makeOptions(), 'read-only');
      expect(args).toEqual(['--print=analyze code', '--dangerously-skip-permissions']);
    });

    it('produces consistent arg order across calls', () => {
      const opts = makeOptions({ model: 'm', sessionId: 's' });
      expect(adapter.buildArgs('p', 'sys', opts, 'mutable')).toEqual(adapter.buildArgs('p', 'sys', opts, 'mutable'));
    });
  });

  describe('createTools', () => {
    it('returns an empty list (external CLI owns its tooling)', () => {
      expect(adapter.createTools('scout', '/tmp/repo')).toEqual([]);
    });
  });
});
