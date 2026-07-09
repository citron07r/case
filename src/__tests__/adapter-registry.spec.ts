import { describe, it, expect } from 'bun:test';
import { createRuntime, isValidRuntimeName, RUNTIME_NAMES } from '../agent/adapters/registry.js';
import { ClaudeCodeAdapter } from '../agent/adapters/claude-code-adapter.js';
import { JunieAdapter } from '../agent/adapters/junie-adapter.js';
import { CodexAdapter } from '../agent/adapters/codex-adapter.js';
import { DroidAdapter } from '../agent/adapters/droid-adapter.js';
import { CursorAdapter } from '../agent/adapters/cursor-adapter.js';
import { GeminiAdapter } from '../agent/adapters/gemini-adapter.js';
import { ClaudeSdkAdapter } from '../agent/adapters/claude-sdk-adapter.js';
import { GeminiSdkAdapter } from '../agent/adapters/gemini-sdk-adapter.js';
import { OpenAiSdkAdapter } from '../agent/adapters/openai-sdk-adapter.js';
import type { RuntimeName } from '../types.js';

describe('createRuntime', () => {
  it('returns a lazy PI runtime for "pi" (heavy pi deps not loaded eagerly)', () => {
    // PiRuntimeAdapter is intentionally NOT imported here — `pi` is wrapped in a
    // lazy adapter so its heavy dependency tree only loads on first spawn().
    const runtime = createRuntime('pi');
    expect(typeof runtime.spawn).toBe('function');
    expect(typeof runtime.abort).toBe('function');
    // createTools returns [] before the inner adapter is loaded.
    expect(runtime.createTools('scout', '/tmp/repo')).toEqual([]);
    // abort() before load is a no-op (must not throw).
    expect(() => runtime.abort()).not.toThrow();
  });

  it('returns a new instance on each call', () => {
    const a = createRuntime('pi');
    const b = createRuntime('pi');
    expect(a).not.toBe(b);
  });

  it('returns ClaudeSdkAdapter for "claude-sdk"', () => {
    const runtime = createRuntime('claude-sdk');
    expect(runtime).toBeInstanceOf(ClaudeSdkAdapter);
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

  it('returns CursorAdapter for "cursor"', () => {
    const runtime = createRuntime('cursor');
    expect(runtime).toBeInstanceOf(CursorAdapter);
  });

  it('returns GeminiAdapter for "gemini"', () => {
    expect(createRuntime('gemini')).toBeInstanceOf(GeminiAdapter);
  });

  it('returns GeminiSdkAdapter for "gemini-sdk"', () => {
    expect(createRuntime('gemini-sdk')).toBeInstanceOf(GeminiSdkAdapter);
  });

  it('returns OpenAiSdkAdapter for "openai-sdk"', () => {
    expect(createRuntime('openai-sdk')).toBeInstanceOf(OpenAiSdkAdapter);
  });

  it('exhaustive switch catches unknown values at runtime', () => {
    expect(() => createRuntime('unknown' as RuntimeName)).toThrow(/Unknown runtime/);
  });
});

describe('RUNTIME_NAMES', () => {
  it('contains all eleven runtime names', () => {
    expect(RUNTIME_NAMES).toEqual([
      'pi',
      'claude-sdk',
      'claude-code',
      'junie',
      'codex',
      'droid',
      'cursor',
      'antigravity',
      'gemini',
      'gemini-sdk',
      'openai-sdk',
    ]);
  });

  it('is readonly', () => {
    // TypeScript prevents mutation; verify the array has the expected length
    expect(RUNTIME_NAMES.length).toBe(11);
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
