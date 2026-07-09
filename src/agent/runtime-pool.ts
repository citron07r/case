import { createRuntime } from './adapters/registry.js';
import type { RuntimeName } from '../types.js';
import type { CaseAgentRuntime } from './runtime.js';

/**
 * Manages a pool of runtime adapter instances and tracks session state.
 *
 * Entries are keyed by the resolved pool key — a profile name when a runtime
 * profile is in play, otherwise the runtime name — so two profiles on the
 * same runtime (different credentials/models) keep independent adapter
 * instances and sessions. Adapters are lazily created on first access.
 */
export class RuntimePool {
  private adapters: Map<string, CaseAgentRuntime> = new Map();
  private sessions: Map<string, string> = new Map();

  /**
   * Get (or lazily create) the adapter for a pool key.
   * Subsequent calls with the same key return the same instance.
   */
  getAdapter(key: string, runtime?: RuntimeName): CaseAgentRuntime {
    let adapter = this.adapters.get(key);
    if (!adapter) {
      adapter = createRuntime(runtime ?? (key as RuntimeName));
      this.adapters.set(key, adapter);
    }
    return adapter;
  }

  /**
   * Record a session ID for a pool key after a phase completes.
   * This enables session resumption when the same key runs a later phase.
   */
  recordSession(key: string, sessionId: string): void {
    this.sessions.set(key, sessionId);
  }

  /**
   * Get the stored session ID for a pool key (if any).
   * Returns undefined when no session has been recorded for that key.
   */
  getSessionId(key: string): string | undefined {
    return this.sessions.get(key);
  }

  /**
   * Check whether an adapter instance exists for the given pool key.
   */
  hasAdapter(key: string): boolean {
    return this.adapters.has(key);
  }

  /**
   * Check whether a session ID has been recorded for the given pool key.
   */
  hasSession(key: string): boolean {
    return this.sessions.has(key);
  }

  /**
   * Return all pool keys that have adapter instances.
   */
  get runtimeNames(): string[] {
    return [...this.adapters.keys()];
  }

  /**
   * Serialize session state for persistence (e.g., to sessions.json).
   * Returns a plain record mapping pool keys to session IDs.
   */
  toJSON(): Record<string, string> {
    const obj: Record<string, string> = {};
    for (const [key, sessionId] of this.sessions) {
      obj[key] = sessionId;
    }
    return obj;
  }

  /**
   * Restore session state from a previously persisted record.
   * Used for crash recovery: the pipeline reloads session IDs so that
   * adapters can resume CLI/SDK conversations.
   */
  restore(data: Record<string, string>): void {
    for (const [key, sessionId] of Object.entries(data)) {
      if (sessionId) {
        this.sessions.set(key, sessionId);
      }
    }
  }

  /**
   * Abort all active adapters. Called during pipeline shutdown.
   */
  abortAll(): void {
    for (const adapter of this.adapters.values()) {
      adapter.abort();
    }
  }
}
