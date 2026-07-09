import { CliRuntimeAdapter, unwrapCliJsonOutput } from './cli-base-adapter.js';
import type { SpawnAgentOptions } from '../../types.js';
import type { WorkspacePolicy } from '../runtime.js';

/**
 * Runtime adapter that dispatches CASE pipeline phases through the
 * Cursor CLI (`cursor-agent`).
 *
 * Uses headless print mode (`-p`) with `--output-format json` so the adapter
 * can capture the chat/session id and the agent's final message.
 *
 * AUTONOMY (critical for headless execution): there is no TTY to answer
 * approval prompts, so the CLI must never block waiting for confirmation.
 * `--force` bypasses all command-approval prompts. cursor-agent has no
 * read-only sandbox flag, so `--force` is used for ALL agents to guarantee the
 * run never deadlocks (even read-only agents run `bash` for `rg`/`cat`, which
 * would otherwise prompt). The read-only constraint for scout/verifier/reviewer
 * is a soft instruction via the AGENTS.md file written by the base class.
 *
 * Session continuity: when `options.sessionId` is set, `--resume <chatId>`
 * continues the previous conversation across phases.
 *
 * Model passthrough: when `options.model` is set, passes `-m/--model`.
 *
 * Authentication relies on the user's existing Cursor login session
 * (managed via `cursor-agent login`).
 *
 * NOTE: `cursor-agent` was not available on PATH at implementation time. The
 * flags follow Cursor's documented headless interface; the JSON session-id key
 * (`session_id`, with `chat_id` as a fallback) should be re-verified against a
 * real `cursor-agent --output-format json` run before relying on resume.
 */
export class CursorAdapter extends CliRuntimeAdapter {
  /** Enable JSON output parsing for session id + final-message extraction. */
  override readonly supportsJsonOutput = true;

  getCommand(): string {
    return 'cursor-agent';
  }

  buildArgs(prompt: string, _systemPrompt: string, options: SpawnAgentOptions, _policy: WorkspacePolicy): string[] {
    const args: string[] = ['-p', '--output-format', 'json'];

    // Model passthrough
    if (options.model) {
      args.push('-m', options.model);
    }

    // Session continuity — resume an existing chat when we have its id.
    if (options.sessionId) {
      args.push('--resume', options.sessionId);
    }

    // Auto-approve everything — headless mode has no way to answer prompts.
    // Used for all agents (cursor-agent has no read-only sandbox); read-only is
    // a soft AGENTS.md constraint.
    args.push('--force');

    // The task prompt is the positional argument (last). `--` stops option
    // parsing so prompts starting with `-` are not treated as flags.
    args.push('--', prompt);

    return args;
  }

  /**
   * Cursor's `--output-format json` emits a Claude-Code-style result envelope
   * (`{ "result": "...", "session_id": "..." }`). Some versions key the chat id
   * as `chat_id` instead; this override falls back to that when `session_id`
   * is absent.
   */
  protected override unwrapOutput(stdout: string): { text: string; sessionId?: string } {
    const unwrapped = unwrapCliJsonOutput(stdout);
    if (unwrapped.sessionId) return unwrapped;

    // Fallback: look for a `chat_id` / `chatId` field.
    const match = stdout.match(/"chat_?[iI]d"\s*:\s*"([^"]+)"/);
    return { text: unwrapped.text, sessionId: match?.[1] };
  }
}
