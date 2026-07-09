import { describe, it, expect } from 'bun:test';
import { CursorAdapter } from '../agent/adapters/cursor-adapter.js';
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

describe('CursorAdapter', () => {
  const adapter = new CursorAdapter();

  describe('getCommand', () => {
    it('returns "cursor-agent"', () => {
      expect(adapter.getCommand()).toBe('cursor-agent');
    });
  });

  describe('buildArgs', () => {
    it('uses headless print mode with JSON output', () => {
      const args = adapter.buildArgs('do stuff', 'sys', makeOptions(), 'read-only');
      expect(args[0]).toBe('-p');
      const idx = args.indexOf('--output-format');
      expect(idx).toBeGreaterThanOrEqual(0);
      expect(args[idx + 1]).toBe('json');
    });

    it('includes the prompt as the last positional argument', () => {
      const args = adapter.buildArgs('implement the feature', 'sys', makeOptions(), 'mutable');
      expect(args[args.length - 1]).toBe('implement the feature');
    });

    it('adds --force for all agents (headless must never block on approval)', () => {
      // cursor-agent has no read-only sandbox; --force guarantees non-blocking
      // execution for both mutable and read-only agents.
      const mut = adapter.buildArgs('fix it', 'sys', makeOptions({ agentName: 'implementer' }), 'mutable');
      const ro = adapter.buildArgs('analyze', 'sys', makeOptions(), 'read-only');
      expect(mut).toContain('--force');
      expect(ro).toContain('--force');
    });

    describe('model passthrough', () => {
      it('adds -m when options.model is set', () => {
        const args = adapter.buildArgs('do stuff', 'sys', makeOptions({ model: 'gpt-5' }), 'read-only');
        const idx = args.indexOf('-m');
        expect(idx).toBeGreaterThanOrEqual(0);
        expect(args[idx + 1]).toBe('gpt-5');
      });

      it('does not add -m when options.model is not set', () => {
        const args = adapter.buildArgs('do stuff', 'sys', makeOptions(), 'read-only');
        expect(args).not.toContain('-m');
      });
    });

    describe('session resume', () => {
      it('adds --resume with the session id when set', () => {
        const args = adapter.buildArgs('continue', 'sys', makeOptions({ sessionId: 'chat-123' }), 'read-only');
        const idx = args.indexOf('--resume');
        expect(idx).toBeGreaterThanOrEqual(0);
        expect(args[idx + 1]).toBe('chat-123');
      });

      it('does not add --resume when no sessionId is set', () => {
        const args = adapter.buildArgs('fresh', 'sys', makeOptions(), 'read-only');
        expect(args).not.toContain('--resume');
      });
    });

    it('read-only args have the expected shape (always --force)', () => {
      const args = adapter.buildArgs('analyze code', 'sys', makeOptions(), 'read-only');
      expect(args).toEqual(['-p', '--output-format', 'json', '--force', '--', 'analyze code']);
    });

    it('mutable + model + resume args have the expected shape', () => {
      const opts = makeOptions({ model: 'gpt-5', sessionId: 'chat-xyz' });
      const args = adapter.buildArgs('keep going', 'sys', opts, 'mutable');
      expect(args).toEqual([
        '-p',
        '--output-format',
        'json',
        '-m',
        'gpt-5',
        '--resume',
        'chat-xyz',
        '--force',
        '--',
        'keep going',
      ]);
    });

    it('produces consistent arg order across calls', () => {
      const opts = makeOptions();
      const a = adapter.buildArgs('p', 's', opts, 'read-only');
      const b = adapter.buildArgs('p', 's', opts, 'read-only');
      expect(a).toEqual(b);
    });
  });

  describe('unwrapOutput', () => {
    class TestableCursorAdapter extends CursorAdapter {
      public unwrap(stdout: string): { text: string; sessionId?: string } {
        return this.unwrapOutput(stdout);
      }
    }
    const testable = new TestableCursorAdapter();

    it('extracts text + session_id from a result envelope', () => {
      const out = JSON.stringify({
        type: 'result',
        result: '<<<AGENT_RESULT done AGENT_RESULT>>>',
        session_id: 'cur-1',
      });
      const { text, sessionId } = testable.unwrap(out);
      expect(text).toContain('AGENT_RESULT');
      expect(sessionId).toBe('cur-1');
    });

    it('falls back to chat_id when session_id is absent', () => {
      const out = JSON.stringify({ type: 'result', result: 'hi', chat_id: 'cur-chat-2' });
      const { sessionId } = testable.unwrap(out);
      expect(sessionId).toBe('cur-chat-2');
    });

    it('falls back to raw stdout text when not an envelope', () => {
      const { text } = testable.unwrap('plain text output');
      expect(text).toBe('plain text output');
    });
  });

  describe('createTools', () => {
    it('returns empty array — Cursor owns its tooling', () => {
      expect(adapter.createTools('scout', '/tmp/repo')).toEqual([]);
    });
  });
});
