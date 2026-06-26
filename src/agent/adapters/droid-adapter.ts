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
 *  - **read-only** (scout, verifier, reviewer, closer): defaults to
 *    read-only mode when no `--auto` flag is provided
 *
 * The working directory is set via `--cwd` flag.
 * The system prompt is injected via `--append-system-prompt`.
 * Output format is set to text via `-o text`.
 * Droid reads AGENTS.md natively from the project root.
 *
 * Authentication relies on the user's existing Factory session
 * (managed via the Droid CLI's built-in auth).
 */
export class DroidAdapter extends CliRuntimeAdapter {
  getCommand(): string {
    return 'droid';
  }

  buildArgs(
    prompt: string,
    systemPrompt: string,
    options: SpawnAgentOptions,
    policy: WorkspacePolicy,
  ): string[] {
    const args: string[] = ['exec'];

    // Output format
    args.push('-o', 'text');

    // Autonomy level mapping
    if (policy === 'mutable') {
      args.push('--auto', 'high');
    }

    // System prompt injection
    args.push('--append-system-prompt', systemPrompt);

    // Working directory
    args.push('--cwd', options.cwd);

    // The task prompt is the positional argument (last).
    args.push(prompt);

    return args;
  }
}
