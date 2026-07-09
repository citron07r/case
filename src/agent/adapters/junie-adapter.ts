import { CliRuntimeAdapter } from './cli-base-adapter.js';
import type { SpawnAgentOptions } from '../../types.js';
import type { WorkspacePolicy } from '../runtime.js';

/**
 * Runtime adapter that dispatches CASE pipeline phases through the
 * Junie CLI (`junie`).
 *
 * Uses headless (non-interactive) mode with `--output-format json` so the
 * adapter can capture the session id and the agent's final result. The task
 * prompt is passed as the positional argument (the documented CI/CD pattern).
 *
 * Workspace policy mapping:
 *  - **mutable** (implementer, retrospective): plain headless invocation;
 *    headless mode itself provides full autonomous access
 *  - **read-only** (scout, verifier, reviewer, closer): same invocation, with
 *    the read-only constraint enforced as a soft instruction via the AGENTS.md
 *    file written by the base class (Junie has no headless tool-restriction flag)
 *
 * Session continuity: `junie --output-format json` emits `{"sessionId": "...",
 * "result": "..."}`. The `sessionId` is captured; when `options.sessionId` is
 * set, `--session-id <id>` follows up (resumes) that previous session.
 *
 * Model passthrough: when `options.model` is set, passes `--model`.
 *
 * Authentication relies on the user's existing Junie session / auth token
 * (set via `JUNIE_API_KEY` env var or prior interactive login).
 */
export class JunieAdapter extends CliRuntimeAdapter {
  /** Enable JSON output parsing for session id + result extraction. */
  override readonly supportsJsonOutput = true;

  getCommand(): string {
    return 'junie';
  }

  buildArgs(prompt: string, _systemPrompt: string, options: SpawnAgentOptions, _policy: WorkspacePolicy): string[] {
    const args: string[] = ['--output-format', 'json'];

    // Model passthrough
    if (options.model) {
      args.push('--model', options.model);
    }

    // Session continuity — follow up (resume) a previous session.
    if (options.sessionId) {
      args.push('--session-id', options.sessionId);
    }

    // Positional prompt argument triggers headless (non-interactive) mode.
    // `--` stops option parsing so prompts starting with `-` are not flags.
    args.push('--', prompt);

    return args;
  }

  /**
   * Junie's `--output-format json` emits a single object:
   *   {"sessionId":"session-...","taskName":"...","result":"<markdown>"}
   *
   * Note the camelCase `sessionId` (the base class's default parser looks for
   * snake_case `session_id`), and the assistant output in `result`.
   */
  protected override unwrapOutput(stdout: string): { text: string; sessionId?: string } {
    if (!stdout) return { text: stdout };

    // Try whole-output parse first, then the last JSON line (NDJSON safety).
    const candidates: string[] = [stdout, ...stdout.split('\n').filter((l) => l.trim())];
    for (let i = candidates.length - 1; i >= 0; i--) {
      try {
        const parsed = JSON.parse(candidates[i]!) as Record<string, unknown>;
        if (parsed && typeof parsed === 'object' && 'result' in parsed) {
          return {
            text: typeof parsed.result === 'string' ? parsed.result : stdout,
            sessionId: typeof parsed.sessionId === 'string' ? parsed.sessionId : undefined,
          };
        }
      } catch {
        // Not JSON — keep scanning.
      }
    }

    // Fallback: raw stdout, best-effort sessionId regex.
    const match = stdout.match(/"sessionId"\s*:\s*"([^"]+)"/);
    return { text: stdout, sessionId: match?.[1] };
  }
}
