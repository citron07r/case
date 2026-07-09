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
 * Session continuity: when `options.sessionId` is set, passes `--resume`
 * to continue a previous conversation. Output uses `--output-format json`
 * so the adapter can capture the session ID from structured output.
 *
 * Model passthrough: when `options.model` is set, passes `--model` to
 * select a specific model for this invocation.
 *
 * Authentication relies on the user's existing Claude Code OAuth session.
 */
export class ClaudeCodeAdapter extends CliRuntimeAdapter {
  /** Enable JSON output parsing for session ID extraction. */
  override readonly supportsJsonOutput = true;

  getCommand(): string {
    return 'claude';
  }

  buildArgs(prompt: string, systemPrompt: string, options: SpawnAgentOptions, policy: WorkspacePolicy): string[] {
    const args: string[] = ['--print', '--output-format', 'json', '--system-prompt', systemPrompt];

    // Model passthrough
    if (options.model) {
      args.push('--model', options.model);
    }

    // Reasoning effort passthrough (low | medium | high | xhigh | max)
    if (options.reasoningEffort) {
      args.push('--effort', options.reasoningEffort);
    }

    // Session resumption
    if (options.sessionId) {
      args.push('--resume', options.sessionId);
    }

    // Opt-in MCP servers (e.g. RepoPromptCE) — passed inline as JSON so no temp
    // file is needed. `--strict-mcp-config` ignores any ambient project config.
    // For read-only agents the server config itself is scoped to the
    // allow-listed (RepoPrompt) servers, not just the tool allow-list —
    // defense-in-depth so a non-allow-listed server is never even loaded.
    const mcpServerNames = options.mcpServers ? Object.keys(options.mcpServers) : [];
    const readOnlyMcpTools = policy === 'read-only' ? allowedReadOnlyMcpTools(mcpServerNames) : [];
    if (mcpServerNames.length > 0 && (policy === 'mutable' || readOnlyMcpTools.length > 0)) {
      const exposedServers =
        policy === 'mutable'
          ? options.mcpServers
          : Object.fromEntries(Object.entries(options.mcpServers!).filter(([name]) => /^RepoPrompt/i.test(name)));
      args.push('--mcp-config', JSON.stringify({ mcpServers: exposedServers }), '--strict-mcp-config');
    }

    if (policy === 'mutable') {
      args.push('--dangerously-skip-permissions');
    } else {
      // `--allowedTools` is variadic in the Claude CLI and would swallow the
      // positional prompt; the `=` form keeps it to a single token.
      args.push(`--allowedTools=${['Read', 'Bash', ...readOnlyMcpTools].join(',')}`);
    }

    // The task prompt is the positional argument. `--` stops option parsing —
    // assembled prompts embed agent .md frontmatter and start with `---`,
    // which the CLI would otherwise reject as an unknown flag.
    // Working directory is set via subprocess cwd (base class), not a CLI flag.
    args.push('--', prompt);

    return args;
  }
}

const REPOPROMPT_READ_ONLY_TOOLS = ['get_file_tree', 'get_code_structure', 'read_file', 'file_search', 'git'];

function allowedReadOnlyMcpTools(serverNames: string[]): string[] {
  return serverNames
    .filter((name) => /^RepoPrompt/i.test(name))
    .flatMap((name) => REPOPROMPT_READ_ONLY_TOOLS.map((tool) => `mcp__${name}__${tool}`));
}
