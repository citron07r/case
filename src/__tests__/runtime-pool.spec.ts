import { describe, it, expect } from 'bun:test';
import { RuntimePool } from '../agent/runtime-pool.js';
import { ClaudeCodeAdapter } from '../agent/adapters/claude-code-adapter.js';
import { ClaudeSdkAdapter } from '../agent/adapters/claude-sdk-adapter.js';
import { JunieAdapter } from '../agent/adapters/junie-adapter.js';
import { CodexAdapter } from '../agent/adapters/codex-adapter.js';
import { DroidAdapter } from '../agent/adapters/droid-adapter.js';
import { CursorAdapter } from '../agent/adapters/cursor-adapter.js';

describe('RuntimePool', () => {
  describe('getAdapter', () => {
    it('lazily creates an adapter on first access', () => {
      const pool = new RuntimePool();
      expect(pool.hasAdapter('pi')).toBe(false);
      const adapter = pool.getAdapter('pi');
      // `pi` is wrapped in a lazy adapter (heavy deps load on first spawn),
      // so we assert the runtime shape rather than the concrete PI class.
      expect(typeof adapter.spawn).toBe('function');
      expect(typeof adapter.abort).toBe('function');
      expect(pool.hasAdapter('pi')).toBe(true);
    });

    it('returns the same instance on subsequent calls', () => {
      const pool = new RuntimePool();
      const a = pool.getAdapter('claude-code');
      const b = pool.getAdapter('claude-code');
      expect(a).toBe(b);
    });

    it('creates correct adapter type for each runtime', () => {
      const pool = new RuntimePool();
      // `pi` returns the lazy wrapper — assert runtime shape, not the PI class.
      expect(typeof pool.getAdapter('pi').spawn).toBe('function');
      expect(pool.getAdapter('claude-sdk')).toBeInstanceOf(ClaudeSdkAdapter);
      expect(pool.getAdapter('claude-code')).toBeInstanceOf(ClaudeCodeAdapter);
      expect(pool.getAdapter('junie')).toBeInstanceOf(JunieAdapter);
      expect(pool.getAdapter('codex')).toBeInstanceOf(CodexAdapter);
      expect(pool.getAdapter('droid')).toBeInstanceOf(DroidAdapter);
      expect(pool.getAdapter('cursor')).toBeInstanceOf(CursorAdapter);
    });

    it('manages multiple adapters independently', () => {
      const pool = new RuntimePool();
      const pi = pool.getAdapter('pi');
      const cc = pool.getAdapter('claude-code');
      expect(pi).not.toBe(cc);
      expect(pool.runtimeNames).toContain('pi');
      expect(pool.runtimeNames).toContain('claude-code');
    });
  });

  describe('session tracking', () => {
    it('records and retrieves session IDs', () => {
      const pool = new RuntimePool();
      pool.recordSession('claude-code', 'session-abc-123');
      expect(pool.getSessionId('claude-code')).toBe('session-abc-123');
    });

    it('returns undefined for untracked runtimes', () => {
      const pool = new RuntimePool();
      expect(pool.getSessionId('claude-code')).toBeUndefined();
    });

    it('overwrites session ID on subsequent calls', () => {
      const pool = new RuntimePool();
      pool.recordSession('claude-code', 'session-1');
      pool.recordSession('claude-code', 'session-2');
      expect(pool.getSessionId('claude-code')).toBe('session-2');
    });

    it('tracks sessions independently per runtime', () => {
      const pool = new RuntimePool();
      pool.recordSession('claude-code', 'cc-session');
      pool.recordSession('claude-sdk', '/path/to/sdk-messages.json');
      pool.recordSession('codex', 'codex-session');
      expect(pool.getSessionId('claude-code')).toBe('cc-session');
      expect(pool.getSessionId('claude-sdk')).toBe('/path/to/sdk-messages.json');
      expect(pool.getSessionId('codex')).toBe('codex-session');
    });

    it('hasSession returns correct state', () => {
      const pool = new RuntimePool();
      expect(pool.hasSession('claude-code')).toBe(false);
      pool.recordSession('claude-code', 'session-1');
      expect(pool.hasSession('claude-code')).toBe(true);
    });
  });

  describe('toJSON', () => {
    it('serializes empty sessions to empty object', () => {
      const pool = new RuntimePool();
      expect(pool.toJSON()).toEqual({});
    });

    it('serializes all recorded sessions', () => {
      const pool = new RuntimePool();
      pool.recordSession('claude-code', 'cc-session');
      pool.recordSession('claude-sdk', '/path/to/messages.json');
      const json = pool.toJSON();
      expect(json).toEqual({
        'claude-code': 'cc-session',
        'claude-sdk': '/path/to/messages.json',
      });
    });

    it('returns a plain object (not a Map)', () => {
      const pool = new RuntimePool();
      pool.recordSession('pi', 'pi-session');
      const json = pool.toJSON();
      expect(typeof json).toBe('object');
      expect(json.constructor).toBe(Object);
    });
  });

  describe('restore', () => {
    it('restores session state from a plain record', () => {
      const pool = new RuntimePool();
      pool.restore({
        'claude-code': 'cc-session',
        codex: 'codex-session',
      });
      expect(pool.getSessionId('claude-code')).toBe('cc-session');
      expect(pool.getSessionId('codex')).toBe('codex-session');
    });

    it('skips empty/falsy session values', () => {
      const pool = new RuntimePool();
      pool.restore({
        'claude-code': 'valid',
        codex: '',
      });
      expect(pool.getSessionId('claude-code')).toBe('valid');
      expect(pool.hasSession('codex')).toBe(false);
    });

    it('merges with existing session state', () => {
      const pool = new RuntimePool();
      pool.recordSession('pi', 'existing');
      pool.restore({
        'claude-code': 'restored',
      });
      expect(pool.getSessionId('pi')).toBe('existing');
      expect(pool.getSessionId('claude-code')).toBe('restored');
    });

    it('roundtrips through toJSON → restore', () => {
      const pool1 = new RuntimePool();
      pool1.recordSession('claude-code', 'cc-123');
      pool1.recordSession('claude-sdk', '/tmp/messages.json');

      const pool2 = new RuntimePool();
      pool2.restore(pool1.toJSON());

      expect(pool2.getSessionId('claude-code')).toBe('cc-123');
      expect(pool2.getSessionId('claude-sdk')).toBe('/tmp/messages.json');
    });
  });

  describe('runtimeNames', () => {
    it('returns empty array when no adapters created', () => {
      const pool = new RuntimePool();
      expect(pool.runtimeNames).toEqual([]);
    });

    it('returns names of all created adapters', () => {
      const pool = new RuntimePool();
      pool.getAdapter('pi');
      pool.getAdapter('claude-code');
      const names = pool.runtimeNames;
      expect(names).toHaveLength(2);
      expect(names).toContain('pi');
      expect(names).toContain('claude-code');
    });
  });

  describe('abortAll', () => {
    it('calls abort on all created adapters without error', () => {
      const pool = new RuntimePool();
      pool.getAdapter('pi');
      pool.getAdapter('claude-code');
      // Should not throw — no active processes
      expect(() => pool.abortAll()).not.toThrow();
    });
  });

  describe('hasAdapter', () => {
    it('returns false before adapter is created', () => {
      const pool = new RuntimePool();
      expect(pool.hasAdapter('junie')).toBe(false);
    });

    it('returns true after adapter is created', () => {
      const pool = new RuntimePool();
      pool.getAdapter('junie');
      expect(pool.hasAdapter('junie')).toBe(true);
    });
  });
});

describe('profile keys', () => {
  it('keeps distinct adapter instances for two profiles on the same runtime', () => {
    const pool = new RuntimePool();
    const a = pool.getAdapter('droid-impl', 'droid');
    const b = pool.getAdapter('droid-scout', 'droid');
    expect(a).not.toBe(b);
    expect(pool.hasAdapter('droid-impl')).toBe(true);
    expect(pool.hasAdapter('droid-scout')).toBe(true);
  });

  it('tracks sessions independently per profile key', () => {
    const pool = new RuntimePool();
    pool.recordSession('droid-impl', 'sess-1');
    pool.recordSession('droid-scout', 'sess-2');
    expect(pool.getSessionId('droid-impl')).toBe('sess-1');
    expect(pool.getSessionId('droid-scout')).toBe('sess-2');
    expect(pool.toJSON()).toEqual({ 'droid-impl': 'sess-1', 'droid-scout': 'sess-2' });
  });
});
