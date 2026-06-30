import { createRuntime } from './adapters/registry.js';
import type { RuntimeName } from '../types.js';
import type { CaseAgentRuntime } from './runtime.js';

/**
 * Manages a pool of runtime adapter instances and tracks session state.
 *
 * Adapters are lazily created on first access and reused for subsequent
 * calls to the same runtime. Session IDs (CLI session IDs or SDK message
 * file paths) are tracked per-runtime so that the pipeline can pass them
 * back for session continuity when the same runtime handles multiple phases.
 */
export class RuntimePool {
  private adapters: Map<RuntimeName, CaseAgentRuntime> = new Map();
  private sessions: Map<RuntimeName, string> = new Map();

  /**
   * Get (or lazily create) the adapter for a given runtime name.
   * Subsequent calls with the same name return the same instance.
   */
  getAdapter(runtime: RuntimeName): CaseAgentRuntime {
    let adapter = this.adapters.get(runtime);
    if (!adapter) {
      adapter = createRuntime(runtime);
      this.adapters.set(runtime, adapter);
    }
    return adapter;
  }

  /**
   * Record a session ID for a runtime after a phase completes.
   * This enables session resumption when the same runtime runs a later phase.
   */
  recordSession(runtime: RuntimeName, sessionId: string): void {
    this.sessions.set(runtime, sessionId);
  }

  /**
   * Get the stored session ID for a runtime (if any).
   * Returns undefined when no session has been recorded for that runtime.
   */
  getSessionId(runtime: RuntimeName): string | undefined {
    return this.sessions.get(runtime);
  }

  /**
   * Check whether an adapter instance exists for the given runtime.
   */
  hasAdapter(runtime: RuntimeName): boolean {
    return this.adapters.has(runtime);
  }

  /**
   * Check whether a session ID has been recorded for the given runtime.
   */
  hasSession(runtime: RuntimeName): boolean {
    return this.sessions.has(runtime);
  }

  /**
   * Return all tracked runtime names that have adapter instances.
   */
  get runtimeNames(): RuntimeName[] {
    return [...this.adapters.keys()];
  }

  /**
   * Serialize session state for persistence (e.g., to sessions.json).
   * Returns a plain record mapping runtime names to session IDs.
   */
  toJSON(): Record<string, string> {
    const obj: Record<string, string> = {};
    for (const [runtime, sessionId] of this.sessions) {
      obj[runtime] = sessionId;
    }
    return obj;
  }

  /**
   * Restore session state from a previously persisted record.
   * Used for crash recovery: the pipeline reloads session IDs so that
   * adapters can resume CLI/SDK conversations.
   */
  restore(data: Record<string, string>): void {
    for (const [runtime, sessionId] of Object.entries(data)) {
      if (sessionId) {
        this.sessions.set(runtime as RuntimeName, sessionId);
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
