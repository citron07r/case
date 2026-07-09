import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { CliRuntimeAdapter } from './cli-base-adapter.js';
import { createLogger } from '../../util/logger.js';
import type { SpawnAgentOptions, SpawnAgentResult } from '../../types.js';
import type { WorkspacePolicy } from '../runtime.js';

const log = createLogger();

/**
 * Runtime adapter that dispatches CASE pipeline phases through the
 * Google Antigravity CLI (`agy`).
 *
 * Uses headless print mode via the `--print=<prompt>` flag. The `=` form is
 * required twice over: `agy` has no `--` option terminator (verified against
 * antigravity-cli 1.1.0), and assembled prompts start with agent .md
 * frontmatter (`---`), which the flag parser would reject as a flag.
 *
 * Output is plain text (no JSON envelope), so `AGENT_RESULT` parsing runs on
 * raw stdout. The conversation id is not printed; `agy` records it in
 * `~/.gemini/antigravity-cli/cache/last_conversations.json` keyed by the
 * working directory, and the adapter reads it from there after each run.
 *
 * AUTONOMY (critical for headless execution): there is no TTY to answer
 * approval prompts, so the CLI must never block waiting for confirmation.
 * `--dangerously-skip-permissions` is used for ALL agents — `agy` has no
 * granular allowlist, and even read-only agents run terminal commands
 * (tests, lints). The read-only constraint for scout/verifier/reviewer is a
 * soft instruction via the AGENTS.md file written by the base class,
 * mirroring the cursor and gemini adapters.
 *
 * Session continuity: when `options.sessionId` is set, `--conversation <id>`
 * resumes the previous conversation across phases (verified live).
 *
 * Model passthrough: when `options.model` is set, passes `--model`
 * (display names from `agy models`, e.g. "Gemini 3.1 Pro (High)").
 *
 * Authentication relies on the user's existing Antigravity Google login
 * (state under `~/.gemini/antigravity-cli/`).
 */
export class AntigravityAdapter extends CliRuntimeAdapter {
  getCommand(): string {
    return 'agy';
  }

  buildArgs(prompt: string, _systemPrompt: string, options: SpawnAgentOptions, _policy: WorkspacePolicy): string[] {
    const args: string[] = [`--print=${prompt}`];

    // Model passthrough
    if (options.model) {
      args.push('--model', options.model);
    }

    // Session continuity — resume an existing conversation when we have its id.
    if (options.sessionId) {
      args.push('--conversation', options.sessionId);
    }

    // Auto-approve everything — headless mode has no way to answer prompts
    // and agy has no read-only sandbox; read-only is a soft AGENTS.md
    // constraint (see class docs).
    args.push('--dangerously-skip-permissions');

    return args;
  }

  /**
   * `agy` never prints the conversation id; recover it from the CLI's own
   * cwd-keyed cache after the run so later phases can resume the session.
   *
   * The cache is shared across processes, so the fallback is guarded against
   * cross-run bleed: resumed spawns keep the id they were given, and fresh
   * spawns only trust the cache when its value changed during this spawn
   * (a fresh `agy` run always creates a new conversation). An unchanged
   * value could belong to another non-isolated run on the same repo path.
   */
  override async spawn(options: SpawnAgentOptions): Promise<SpawnAgentResult> {
    if (options.sessionId) {
      const result = await super.spawn(options);
      return { ...result, sessionId: result.sessionId ?? options.sessionId };
    }

    const before = readConversationIdForCwd(options.cwd);
    const result = await super.spawn(options);
    if (!result.sessionId) {
      const after = readConversationIdForCwd(options.cwd);
      if (after && after !== before) return { ...result, sessionId: after };
    }
    return result;
  }
}

/**
 * Read the conversation id `agy` recorded for a working directory from
 * `~/.gemini/antigravity-cli/cache/last_conversations.json`.
 */
function readConversationIdForCwd(cwd: string): string | undefined {
  const cachePath = join(homedir(), '.gemini', 'antigravity-cli', 'cache', 'last_conversations.json');
  try {
    const map = JSON.parse(readFileSync(cachePath, 'utf-8')) as Record<string, string>;
    return map[cwd];
  } catch (err) {
    log.info('antigravity conversation cache unavailable', {
      cachePath,
      error: err instanceof Error ? err.message : String(err),
    });
    return undefined;
  }
}
