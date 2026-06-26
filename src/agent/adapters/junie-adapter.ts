import { CliRuntimeAdapter } from './cli-base-adapter.js';
import type { SpawnAgentOptions } from '../../types.js';
import type { WorkspacePolicy } from '../runtime.js';

/**
 * Runtime adapter that dispatches CASE pipeline phases through the
 * Junie CLI (`junie`).
 *
 * Uses a positional prompt argument for headless (non-interactive) mode,
 * following the documented CI/CD pattern:
 *   `junie --auth="$JUNIE_API_KEY" "Fix any failing tests"`
 *
 * Headless mode is inherently autonomous — the CLI runs the task to
 * completion without user interaction, performing file reads, writes,
 * and shell commands as needed. There is no CLI flag to toggle autonomy
 * level in headless mode (`--brave` is an interactive-only feature
 * toggled via `/brave` slash command or Ctrl+B, not a CLI flag).
 *
 * Workspace policy mapping:
 *
 *  - **mutable** (implementer, retrospective): plain headless invocation;
 *    headless mode itself provides full autonomous access
 *  - **read-only** (scout, verifier, reviewer, closer): same headless
 *    invocation, with read-only constraint enforced as a soft instruction
 *    via the AGENTS.md file written by the base class
 *
 * Authentication relies on the user's existing Junie session / auth token
 * (set via `JUNIE_API_KEY` env var or prior interactive login).
 */
export class JunieAdapter extends CliRuntimeAdapter {
  getCommand(): string {
    return 'junie';
  }

  buildArgs(
    prompt: string,
    _systemPrompt: string,
    _options: SpawnAgentOptions,
    _policy: WorkspacePolicy,
  ): string[] {
    // Positional prompt argument — triggers headless (non-interactive) mode.
    // This follows the documented CI/CD invocation pattern rather than
    // `--prompt` which pre-fills the interactive TUI.
    //
    // Both mutable and read-only agents use the same invocation; read-only
    // is a soft constraint via the AGENTS.md instruction file (Junie has no
    // headless CLI flag to restrict tool access).
    return [prompt];
  }
}
