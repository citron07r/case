import { CliRuntimeAdapter } from './cli-base-adapter.js';
import type { SpawnAgentOptions } from '../../types.js';
import type { WorkspacePolicy } from '../runtime.js';

/**
 * Runtime adapter that dispatches CASE pipeline phases through the
 * Claude Code CLI (`claude`).
 *
 * Uses `--print` for non-interactive output, `--system-prompt` for
 * agent prompt injection, and maps workspace policy to tool restrictions:
 *
 *  - **mutable** (implementer, retrospective): `--dangerously-skip-permissions`
 *  - **read-only** (scout, verifier, reviewer, closer): restricted via
 *    `--allowedTools` to read-only operations (Read, Bash)
 *
 * The working directory is set via the subprocess `cwd` option (handled
 * by the base class), not via a CLI flag — `claude` inherits cwd from
 * the spawned process.
 *
 * Authentication relies on the user's existing Claude Code OAuth session.
 */
export class ClaudeCodeAdapter extends CliRuntimeAdapter {
  getCommand(): string {
    return 'claude';
  }

  buildArgs(
    prompt: string,
    systemPrompt: string,
    options: SpawnAgentOptions,
    policy: WorkspacePolicy,
  ): string[] {
    const args: string[] = [
      '--print',
      '--output-format', 'text',
      '--system-prompt', systemPrompt,
    ];

    if (policy === 'mutable') {
      args.push('--dangerously-skip-permissions');
    } else {
      // Read-only agents: restrict to non-mutating tools
      args.push('--allowedTools', 'Read,Bash');
    }

    // The task prompt is the positional argument.
    // Working directory is set via subprocess cwd (base class), not a CLI flag.
    args.push(prompt);

    return args;
  }
}
