import { CliRuntimeAdapter } from './cli-base-adapter.js';
import type { SpawnAgentOptions } from '../../types.js';
import type { WorkspacePolicy } from '../runtime.js';

/**
 * Runtime adapter that dispatches CASE pipeline phases through the
 * OpenAI Codex CLI (`codex`).
 *
 * Uses `codex exec` for non-interactive execution and maps workspace
 * policy to Codex's sandbox permission model:
 *
 *  - **mutable** (implementer, retrospective): `--sandbox workspace-write`
 *    allows file mutations within the project workspace
 *  - **read-only** (scout, verifier, reviewer, closer): `--sandbox read-only`
 *    restricts the agent to read-only file operations
 *
 * The working directory is set via `-C` / `--cd` flag.
 * Codex reads AGENTS.md natively from the project root.
 *
 * Authentication relies on the user's existing Codex login session
 * (managed via `codex login`).
 */
export class CodexAdapter extends CliRuntimeAdapter {
  getCommand(): string {
    return 'codex';
  }

  buildArgs(
    prompt: string,
    _systemPrompt: string,
    options: SpawnAgentOptions,
    policy: WorkspacePolicy,
  ): string[] {
    const args: string[] = ['exec'];

    // Sandbox permission mapping
    if (policy === 'mutable') {
      args.push('--sandbox', 'workspace-write');
    } else {
      args.push('--sandbox', 'read-only');
    }

    // Working directory
    args.push('-C', options.cwd);

    // The task prompt is the positional argument (last).
    args.push(prompt);

    return args;
  }
}
