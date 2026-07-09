import { CliRuntimeAdapter } from './cli-base-adapter.js';
import type { SpawnAgentOptions } from '../../types.js';
import type { WorkspacePolicy } from '../runtime.js';

/**
 * Runtime adapter that dispatches CASE pipeline phases through the
 * Factory Droid CLI (`droid`).
 *
 * Uses `droid exec` for non-interactive execution and maps workspace
 * policy to Droid's autonomy levels:
 *
 *  - **mutable** (implementer, retrospective): `--auto high` grants
 *    full autonomy for file writes, shell commands, and system changes
 *  - **read-only** (scout, verifier, reviewer, closer): `--auto medium`.
 *    Droid's flagless default blocks command execution entirely, but CASE
 *    read-only agents must still run test/lint commands (the verifier's whole
 *    job) — matching Claude Code's read-only `Read,Bash` allowlist. Medium
 *    permits builds/tests and local git while still blocking pushes.
 *
 * The working directory is set via `--cwd` flag.
 * The system prompt is injected via `--append-system-prompt`.
 * Output format is set to JSON via `-o json` so the adapter can capture the
 * `session_id` and the agent's final message (Droid's JSON envelope uses the
 * same `{ "result": "...", "session_id": "..." }` shape as Claude Code, so the
 * base class's default `unwrapOutput` handles it).
 * Droid reads AGENTS.md natively from the project root.
 *
 * Session continuity: when `options.sessionId` is set, `-s/--session-id`
 * continues the existing session across phases.
 *
 * Model passthrough: when `options.model` is set, passes `-m/--model`
 * (Droid defaults to `claude-opus-4-8` otherwise).
 *
 * Authentication relies on the user's existing Factory session
 * (managed via the Droid CLI's built-in auth).
 */
export class DroidAdapter extends CliRuntimeAdapter {
  /** Enable JSON output parsing — `droid exec -o json` emits a `{result, session_id}` envelope. */
  override readonly supportsJsonOutput = true;

  getCommand(): string {
    return 'droid';
  }

  buildArgs(prompt: string, systemPrompt: string, options: SpawnAgentOptions, policy: WorkspacePolicy): string[] {
    const args: string[] = ['exec'];

    // Output format — JSON envelope carries the session id and final message.
    args.push('-o', 'json');

    // Model passthrough
    if (options.model) {
      args.push('-m', options.model);
    }

    // Reasoning effort passthrough (low | medium | high, defaults per model)
    if (options.reasoningEffort) {
      args.push('-r', options.reasoningEffort);
    }

    // Autonomy level mapping. Read-only still needs `--auto medium`: droid's
    // flagless default cannot execute commands, but CASE read-only agents run
    // tests and lints (verifier), mirroring Claude Code's Read,Bash allowlist.
    args.push('--auto', policy === 'mutable' ? 'high' : 'medium');

    // Session continuity — continue an existing session when resuming.
    if (options.sessionId) {
      args.push('-s', options.sessionId);
    }

    // System prompt injection
    args.push('--append-system-prompt', systemPrompt);

    // Working directory
    args.push('--cwd', options.cwd);

    // The task prompt is the positional argument (last). `--` stops option
    // parsing so prompts starting with `-` are not treated as flags.
    args.push('--', prompt);

    return args;
  }
}
