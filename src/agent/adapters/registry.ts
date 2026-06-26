import type { RuntimeName } from '../../types.js';
import type { CaseAgentRuntime } from '../runtime.js';
import { PiRuntimeAdapter } from './pi-adapter.js';
import { ClaudeCodeAdapter } from './claude-code-adapter.js';
import { JunieAdapter } from './junie-adapter.js';
import { CodexAdapter } from './codex-adapter.js';
import { DroidAdapter } from './droid-adapter.js';

/**
 * Create a runtime adapter by name.
 *
 * The `pi` runtime is always available (default). CLI-based runtimes
 * are imported eagerly — their modules are lightweight constructors
 * that defer heavy work (binary detection, subprocess spawning) to
 * the `spawn()` call.
 */
export function createRuntime(name: RuntimeName): CaseAgentRuntime {
  switch (name) {
    case 'pi':
      return new PiRuntimeAdapter();
    case 'claude-code':
      return new ClaudeCodeAdapter();
    case 'junie':
      return new JunieAdapter();
    case 'codex':
      return new CodexAdapter();
    case 'droid':
      return new DroidAdapter();
    default: {
      const _exhaustive: never = name;
      throw new Error(`Unknown runtime: ${String(_exhaustive)}`);
    }
  }
}

/** All valid runtime names for CLI validation. */
export const RUNTIME_NAMES: readonly RuntimeName[] = ['pi', 'claude-code', 'junie', 'codex', 'droid'] as const;

/** Type guard for RuntimeName. */
export function isValidRuntimeName(value: string): value is RuntimeName {
  return (RUNTIME_NAMES as readonly string[]).includes(value);
}
