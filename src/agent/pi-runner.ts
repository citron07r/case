/**
 * @deprecated Use PiRuntimeAdapter from './adapters/pi-adapter.js' instead.
 * Retained as a convenience re-export for non-pipeline callers (and as the
 * fallback used by phase runners when `config.runtime` is unset).
 *
 * The PI adapter is imported lazily so that pulling `spawnAgent` into a module
 * (e.g. every phase runner) does NOT eagerly load the heavy `pi-agent-core` /
 * `pi-coding-agent` dependency tree. The import happens on first invocation,
 * which only occurs when PI is actually the runtime in use.
 */
import type { SpawnAgentOptions, SpawnAgentResult } from '../types.js';
import type { CaseAgentRuntime } from './runtime.js';

let adapter: CaseAgentRuntime | undefined;

export async function spawnAgent(options: SpawnAgentOptions): Promise<SpawnAgentResult> {
  if (!adapter) {
    const { PiRuntimeAdapter } = await import('./adapters/pi-adapter.js');
    adapter = new PiRuntimeAdapter();
  }
  return adapter.spawn(options);
}
