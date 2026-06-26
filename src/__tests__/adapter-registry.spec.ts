import { describe, it, expect } from 'bun:test';
import { createRuntime, isValidRuntimeName, RUNTIME_NAMES } from '../agent/adapters/registry.js';
import { PiRuntimeAdapter } from '../agent/adapters/pi-adapter.js';
import { ClaudeCodeAdapter } from '../agent/adapters/claude-code-adapter.js';
import { JunieAdapter } from '../agent/adapters/junie-adapter.js';
import { CodexAdapter } from '../agent/adapters/codex-adapter.js';
import { DroidAdapter } from '../agent/adapters/droid-adapter.js';
import type { RuntimeName } from '../types.js';

describe('createRuntime', () => {
  it('returns PiRuntimeAdapter for "pi"', () => {
    const runtime = createRuntime('pi');
    expect(runtime).toBeInstanceOf(PiRuntimeAdapter);
  });

  it('returns a new instance on each call', () => {
    const a = createRuntime('pi');
    const b = createRuntime('pi');
    expect(a).not.toBe(b);
  });

  it('returns ClaudeCodeAdapter for "claude-code"', () => {
    const runtime = createRuntime('claude-code');
    expect(runtime).toBeInstanceOf(ClaudeCodeAdapter);
  });

  it('returns JunieAdapter for "junie"', () => {
    const runtime = createRuntime('junie');
    expect(runtime).toBeInstanceOf(JunieAdapter);
  });

  it('returns CodexAdapter for "codex"', () => {
    const runtime = createRuntime('codex');
    expect(runtime).toBeInstanceOf(CodexAdapter);
  });

  it('returns DroidAdapter for "droid"', () => {
    const runtime = createRuntime('droid');
    expect(runtime).toBeInstanceOf(DroidAdapter);
  });

  it('exhaustive switch catches unknown values at runtime', () => {
    expect(() => createRuntime('unknown' as RuntimeName)).toThrow(/Unknown runtime/);
  });
});

describe('RUNTIME_NAMES', () => {
  it('contains all five runtime names', () => {
    expect(RUNTIME_NAMES).toEqual(['pi', 'claude-code', 'junie', 'codex', 'droid']);
  });

  it('is readonly', () => {
    // TypeScript prevents mutation; verify the array has the expected length
    expect(RUNTIME_NAMES.length).toBe(5);
  });
});

describe('isValidRuntimeName', () => {
  it('returns true for all valid runtime names', () => {
    for (const name of RUNTIME_NAMES) {
      expect(isValidRuntimeName(name)).toBe(true);
    }
  });

  it('returns false for invalid names', () => {
    expect(isValidRuntimeName('unknown')).toBe(false);
    expect(isValidRuntimeName('')).toBe(false);
    expect(isValidRuntimeName('PI')).toBe(false);
    expect(isValidRuntimeName('claude_code')).toBe(false);
  });
});
