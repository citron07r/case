import { CliRuntimeAdapter } from './cli-base-adapter.js';
import type { SpawnAgentOptions } from '../../types.js';
import type { WorkspacePolicy } from '../runtime.js';

/**
 * Runtime adapter that dispatches CASE pipeline phases through the
 * OpenAI Codex CLI (`codex`).
 *
 * Uses `codex exec --json` for non-interactive execution with a parseable
 * event stream, and maps workspace policy to Codex's sandbox permission model:
 *
 *  - **mutable** (implementer, retrospective):
 *    `--dangerously-bypass-approvals-and-sandbox`. Codex's workspace-write
 *    sandbox hard-protects `.git` (index.lock cannot be created), which
 *    blocks the commits mutable agents are required to make. The bypass
 *    mirrors the trust level of Claude Code's `--dangerously-skip-permissions`
 *    used for the same policy; pair with `ca run --isolated` for containment.
 *  - **read-only** (scout, verifier, reviewer, closer): `--sandbox read-only`
 *    restricts the agent to read-only file operations
 *
 * The working directory is set via `-C` / `--cd` flag.
 * Codex reads AGENTS.md natively from the project root.
 *
 * Session continuity: `codex exec --json` emits a `thread.started` event whose
 * `thread_id` is captured as the session ID. When `options.sessionId` is set,
 * the adapter resumes via the `codex exec resume <SESSION_ID>` subcommand so
 * the conversation continues across phases.
 *
 * Model passthrough: when `options.model` is set, passes `-m/--model`.
 *
 * Authentication relies on the user's existing Codex login session
 * (managed via `codex login`).
 */
export class CodexAdapter extends CliRuntimeAdapter {
  /** Enable JSON output parsing (Codex emits a JSONL event stream with `--json`). */
  override readonly supportsJsonOutput = true;

  getCommand(): string {
    return 'codex';
  }

  buildArgs(prompt: string, _systemPrompt: string, options: SpawnAgentOptions, policy: WorkspacePolicy): string[] {
    // Resume an existing session via the `resume` subcommand when we have a
    // prior session ID; otherwise start a fresh `exec` run.
    const args: string[] = options.sessionId ? ['exec', 'resume'] : ['exec'];

    // JSONL event stream — lets us capture the thread/session id and the
    // agent's final message.
    args.push('--json');

    // Model passthrough
    if (options.model) {
      args.push('--model', options.model);
    }

    // Reasoning effort passthrough via config override — works on both
    // `exec` and `exec resume` (which rejects most dedicated flags but
    // always accepts `-c`).
    if (options.reasoningEffort) {
      args.push('-c', `model_reasoning_effort="${options.reasoningEffort}"`);
    }

    // Sandbox permission mapping. Mutable agents must commit, but Codex's
    // workspace-write sandbox hard-protects `.git` even with writable_roots
    // overrides (verified against codex 0.143.0) — so mutable maps to the
    // full bypass, matching Claude Code's `--dangerously-skip-permissions`
    // trust level. The `resume` subcommand rejects `--sandbox` and `-C`; it
    // only takes `-c` config overrides and inherits the subprocess cwd.
    if (policy === 'mutable') {
      args.push('--dangerously-bypass-approvals-and-sandbox');
      if (!options.sessionId) args.push('-C', options.cwd);
    } else if (options.sessionId) {
      args.push('-c', 'sandbox_mode="read-only"');
    } else {
      args.push('--sandbox', 'read-only');
      args.push('-C', options.cwd);
    }

    // For `resume`, the session id is the positional that precedes the prompt:
    //   codex exec resume [OPTIONS] [SESSION_ID] [PROMPT]
    if (options.sessionId) {
      args.push(options.sessionId);
    }

    // The task prompt is the final positional argument. `--` stops option
    // parsing — assembled prompts start with `---` (agent .md frontmatter),
    // which clap would otherwise reject as an unexpected argument.
    args.push('--', prompt);

    return args;
  }

  /**
   * Parse Codex's JSONL event stream.
   *
   * Real `codex exec --json` stdout shape (verified against codex 0.x):
   *   {"type":"thread.started","thread_id":"<uuid>"}
   *   {"type":"turn.started"}
   *   {"type":"item.completed","item":{"type":"agent_message","text":"..."}}
   *   {"type":"turn.completed","usage":{...}}
   *
   * The session ID is the `thread_id`; the assistant text (which carries the
   * `<<<AGENT_RESULT ... AGENT_RESULT>>>` block) is concatenated from
   * `agent_message` items. Falls back to raw stdout if no events parse.
   */
  protected override unwrapOutput(stdout: string): { text: string; sessionId?: string } {
    if (!stdout) return { text: stdout };

    let sessionId: string | undefined;
    const messages: string[] = [];

    for (const line of stdout.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      let event: unknown;
      try {
        event = JSON.parse(trimmed);
      } catch {
        continue; // Not a JSON event line — skip.
      }
      if (!event || typeof event !== 'object') continue;
      const e = event as Record<string, unknown>;

      if (e.type === 'thread.started' && typeof e.thread_id === 'string') {
        sessionId = e.thread_id;
      }

      if (e.type === 'item.completed' && e.item && typeof e.item === 'object') {
        const item = e.item as Record<string, unknown>;
        if (item.type === 'agent_message' && typeof item.text === 'string') {
          messages.push(item.text);
        }
      }
    }

    // If we recovered agent text, use it; otherwise fall back to raw stdout so
    // parseAgentResult still has something to work with.
    const text = messages.length > 0 ? messages.join('\n') : stdout;
    return { text, sessionId };
  }
}
