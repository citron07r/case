import type { SpawnAgentOptions, SpawnAgentResult, RuntimeName } from '../../types.js';
import type { CaseAgentRuntime, WorkspacePolicy } from '../runtime.js';
import { ClaudeCodeAdapter } from './claude-code-adapter.js';
import { JunieAdapter } from './junie-adapter.js';
import { CodexAdapter } from './codex-adapter.js';
import { DroidAdapter } from './droid-adapter.js';
import { CursorAdapter } from './cursor-adapter.js';
import { AntigravityAdapter } from './antigravity-adapter.js';
import { GeminiAdapter } from './gemini-adapter.js';
import { ClaudeSdkAdapter } from './claude-sdk-adapter.js';
import { GeminiSdkAdapter } from './gemini-sdk-adapter.js';
import { OpenAiSdkAdapter } from './openai-sdk-adapter.js';

/**
 * Lazily-loaded wrapper for the PI runtime.
 *
 * `PiRuntimeAdapter` pulls in heavy dependencies (`pi-agent-core`, `pi-ai`,
 * `pi-coding-agent`). Importing it eagerly would load those modules even when
 * the user selects a different runtime (e.g. `claude-sdk`). This wrapper defers
 * the `import('./pi-adapter.js')` until the first `spawn()`, so non-PI runtimes
 * never touch the PI dependency tree.
 *
 * `createTools` is part of the runtime interface but has no external callers
 * (PI invokes its own tools internally during `spawn`), so it safely returns
 * an empty list before the inner adapter is loaded.
 */
class LazyPiRuntimeAdapter implements CaseAgentRuntime {
  private inner: CaseAgentRuntime | undefined;

  private async load(): Promise<CaseAgentRuntime> {
    if (!this.inner) {
      const { PiRuntimeAdapter } = await import('./pi-adapter.js');
      this.inner = new PiRuntimeAdapter();
    }
    return this.inner;
  }

  async spawn(options: SpawnAgentOptions): Promise<SpawnAgentResult> {
    const adapter = await this.load();
    return adapter.spawn(options);
  }

  createTools(agentName: string, cwd: string, policy?: WorkspacePolicy): unknown[] {
    return this.inner ? this.inner.createTools(agentName, cwd, policy) : [];
  }

  abort(): void {
    this.inner?.abort();
  }
}

/**
 * Create a runtime adapter by name.
 *
 * CLI-based runtimes and the Claude SDK runtime are imported eagerly — their
 * modules are lightweight constructors that defer heavy work (binary detection,
 * subprocess spawning, API calls) to `spawn()`. The `pi` runtime is loaded
 * lazily via {@link LazyPiRuntimeAdapter} so its heavy dependencies are only
 * pulled in when PI is actually used.
 */
export function createRuntime(name: RuntimeName): CaseAgentRuntime {
  switch (name) {
    case 'pi':
      return new LazyPiRuntimeAdapter();
    case 'claude-sdk':
      return new ClaudeSdkAdapter();
    case 'claude-code':
      return new ClaudeCodeAdapter();
    case 'junie':
      return new JunieAdapter();
    case 'codex':
      return new CodexAdapter();
    case 'droid':
      return new DroidAdapter();
    case 'cursor':
      return new CursorAdapter();
    case 'antigravity':
      return new AntigravityAdapter();
    case 'gemini':
      return new GeminiAdapter();
    case 'gemini-sdk':
      return new GeminiSdkAdapter();
    case 'openai-sdk':
      return new OpenAiSdkAdapter();
    default: {
      const _exhaustive: never = name;
      throw new Error(`Unknown runtime: ${String(_exhaustive)}`);
    }
  }
}

/** All valid runtime names for CLI validation. */
export const RUNTIME_NAMES: readonly RuntimeName[] = [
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
] as const;

/** Type guard for RuntimeName. */
export function isValidRuntimeName(value: string): value is RuntimeName {
  return (RUNTIME_NAMES as readonly string[]).includes(value);
}
