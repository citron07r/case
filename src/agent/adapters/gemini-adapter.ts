import { CliRuntimeAdapter, unwrapCliJsonOutput } from './cli-base-adapter.js';
import type { SpawnAgentOptions } from '../../types.js';
import type { WorkspacePolicy } from '../runtime.js';

/**
 * Runtime adapter that dispatches CASE pipeline phases through the
 * Gemini CLI (`gemini`).
 *
 * Uses non-interactive prompt mode (`-p`) with `--output-format json`.
 *
 * AUTONOMY (critical for headless execution): there is no TTY to answer
 * approval prompts, so the CLI must never block waiting for confirmation.
 * `--yolo` auto-approves every action. Gemini has no read-only sandbox flag,
 * so — like Cursor — `--yolo` is used for ALL agents to guarantee the run never
 * deadlocks; the read-only constraint for scout/verifier/reviewer is a soft
 * instruction via the AGENTS.md file written by the base class.
 *
 * Model passthrough: `-m/--model` when `options.model` is set.
 *
 * SESSION LIMITATION: the Gemini CLI does not currently expose headless session
 * resume (its `/chat save|resume` is an interactive-only slash command, and the
 * JSON output carries no session id). This adapter therefore starts a fresh
 * session each phase; `options.sessionId` is accepted but ignored until the CLI
 * gains a headless resume flag. Verify against the installed `gemini` before
 * relying on session continuity for this runtime.
 */
export class GeminiAdapter extends CliRuntimeAdapter {
  /** Enable JSON output parsing (Gemini `--output-format json`). */
  override readonly supportsJsonOutput = true;

  getCommand(): string {
    return 'gemini';
  }

  buildArgs(
    prompt: string,
    _systemPrompt: string,
    options: SpawnAgentOptions,
    _policy: WorkspacePolicy,
  ): string[] {
    const args: string[] = ['--output-format', 'json'];

    // Model passthrough
    if (options.model) {
      args.push('-m', options.model);
    }

    // Auto-approve everything — headless mode has no way to answer prompts.
    args.push('--yolo');

    // Non-interactive prompt.
    args.push('-p', prompt);

    return args;
  }

  /**
   * Gemini's `--output-format json` emits `{"response": "<text>", "stats": {...}}`
   * (the assistant text is in `response`, not `result`). No session id is
   * exposed. Falls back to the generic envelope unwrap, then raw stdout.
   */
  protected override unwrapOutput(stdout: string): { text: string; sessionId?: string } {
    if (!stdout) return { text: stdout };
    try {
      const parsed = JSON.parse(stdout) as Record<string, unknown>;
      if (parsed && typeof parsed === 'object' && typeof parsed.response === 'string') {
        return { text: parsed.response };
      }
    } catch {
      // Not a single JSON object — fall through.
    }
    // Generic envelope ({result, session_id}) as a secondary attempt, else raw.
    const unwrapped = unwrapCliJsonOutput(stdout);
    return { text: unwrapped.text, sessionId: unwrapped.sessionId };
  }
}
