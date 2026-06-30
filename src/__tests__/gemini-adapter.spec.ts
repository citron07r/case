import { describe, it, expect } from 'bun:test';
import { GeminiAdapter } from '../agent/adapters/gemini-adapter.js';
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

describe('GeminiAdapter', () => {
  const adapter = new GeminiAdapter();

  describe('getCommand', () => {
    it('returns "gemini"', () => {
      expect(adapter.getCommand()).toBe('gemini');
    });
  });

  describe('buildArgs', () => {
    it('uses JSON output and non-interactive prompt', () => {
      const args = adapter.buildArgs('do stuff', 'sys', makeOptions(), 'read-only');
      const ofIdx = args.indexOf('--output-format');
      expect(ofIdx).toBeGreaterThanOrEqual(0);
      expect(args[ofIdx + 1]).toBe('json');
      const pIdx = args.indexOf('-p');
      expect(pIdx).toBeGreaterThanOrEqual(0);
      expect(args[pIdx + 1]).toBe('do stuff');
    });

    it('always passes --yolo so headless runs never block on approval', () => {
      for (const policy of ['read-only', 'mutable'] as const) {
        const args = adapter.buildArgs('task', 'sys', makeOptions(), policy);
        expect(args).toContain('--yolo');
      }
    });

    describe('model passthrough', () => {
      it('adds -m when options.model is set', () => {
        const args = adapter.buildArgs('do stuff', 'sys', makeOptions({ model: 'gemini-3-pro' }), 'read-only');
        const idx = args.indexOf('-m');
        expect(idx).toBeGreaterThanOrEqual(0);
        expect(args[idx + 1]).toBe('gemini-3-pro');
      });

      it('does not add -m when options.model is not set', () => {
        const args = adapter.buildArgs('do stuff', 'sys', makeOptions(), 'read-only');
        expect(args).not.toContain('-m');
      });
    });

    it('read-only args have the expected shape', () => {
      const args = adapter.buildArgs('analyze code', 'sys', makeOptions(), 'read-only');
      expect(args).toEqual(['--output-format', 'json', '--yolo', '-p', 'analyze code']);
    });

    it('with model has the expected shape', () => {
      const args = adapter.buildArgs('go', 'sys', makeOptions({ model: 'gemini-3-pro' }), 'mutable');
      expect(args).toEqual(['--output-format', 'json', '-m', 'gemini-3-pro', '--yolo', '-p', 'go']);
    });
  });

  describe('unwrapOutput', () => {
    class TestableGeminiAdapter extends GeminiAdapter {
      public unwrap(stdout: string): { text: string; sessionId?: string } {
        return this.unwrapOutput(stdout);
      }
    }
    const testable = new TestableGeminiAdapter();

    it('extracts the response field as the agent text', () => {
      const out = JSON.stringify({ response: '<<<AGENT_RESULT ok AGENT_RESULT>>>', stats: {} });
      const { text } = testable.unwrap(out);
      expect(text).toContain('AGENT_RESULT');
    });

    it('falls back to raw stdout when not JSON', () => {
      expect(testable.unwrap('plain text').text).toBe('plain text');
    });
  });

  describe('createTools', () => {
    it('returns empty array — Gemini owns its tooling', () => {
      expect(adapter.createTools('scout', '/tmp/repo')).toEqual([]);
    });
  });
});
