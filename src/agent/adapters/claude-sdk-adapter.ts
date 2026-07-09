import Anthropic from '@anthropic-ai/sdk';
import { loadSystemPrompt } from '../prompt-loader.js';
import { policyForAgent, resolveProfileEnv } from './cli-base-adapter.js';
import { getToolDefinitions, executeTool } from './sdk-tools.js';
import { saveMessages, loadMessages } from './sdk-message-store.js';
import { resolveAnthropicAuth } from './sdk-auth.js';
import { parseAgentResult } from '../../util/parse-agent-result.js';
import { sanitizeForTrace } from '../../tracing/sanitize.js';
import { createLogger } from '../../util/logger.js';
import type { SpawnAgentOptions, SpawnAgentResult } from '../../types.js';
import type { CaseAgentRuntime, WorkspacePolicy } from '../runtime.js';
import type { SdkToolDefinition } from './sdk-tools.js';

const log = createLogger();

const DEFAULT_MODEL = 'claude-sonnet-4-6';
const DEFAULT_MAX_TOKENS = 16_000;

/**
 * Claude SDK runtime adapter — uses `@anthropic-ai/sdk` directly with
 * local tool execution (read_file, write_file, edit_file, bash).
 *
 * This is an API-key-based alternative to the PI runtime: same agentic
 * tool loop pattern but without the `pi-agent-core` dependency. Auth
 * uses `ANTHROPIC_API_KEY` from the environment (standard Anthropic SDK).
 */
export class ClaudeSdkAdapter implements CaseAgentRuntime {
  private client: Anthropic | undefined;
  private abortController: AbortController | null = null;

  constructor(client?: Anthropic) {
    // Lazily constructed so auth (OAuth subscription token vs API key) is
    // resolved at first use, and instantiating the adapter never requires creds.
    this.client = client;
  }

  /**
   * Get (or lazily create) the Anthropic client, preferring a Claude Code OAuth
   * subscription token over `ANTHROPIC_API_KEY` (see {@link resolveAnthropicAuth}).
   * Profile env overrides take precedence over the process environment, so a
   * profile can pin its own key; the pool keeps one adapter per profile.
   */
  private getClient(envOverrides?: Record<string, string>): Anthropic {
    if (!this.client) {
      const { options } = resolveAnthropicAuth({ ...process.env, ...resolveProfileEnv(envOverrides) });
      this.client = new Anthropic(options);
    }
    return this.client;
  }

  async spawn(options: SpawnAgentOptions): Promise<SpawnAgentResult> {
    const timeout = options.timeout ?? 600_000;
    const start = Date.now();
    const model = options.model ?? DEFAULT_MODEL;
    const policy = policyForAgent(options.agentName);

    let systemPrompt: string;
    try {
      systemPrompt = await loadSystemPrompt(options.packageRoot, options.agentName);
    } catch (err) {
      return this.failedResult(
        start,
        options.agentName,
        `Failed to load system prompt: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    const tools = this.buildSdkTools(policy);
    const messages: Anthropic.MessageParam[] = [];

    // Resume from persisted messages if a session ID (path) is provided
    if (options.sessionId) {
      const stored = await loadMessages<Anthropic.MessageParam>(options.sessionId);
      messages.push(...stored);
    }

    // Add the new user prompt
    messages.push({ role: 'user', content: options.prompt });

    log.info('spawning claude-sdk agent', {
      agent: options.agentName,
      cwd: options.cwd,
      model,
      policy,
      timeout,
      resuming: !!options.sessionId,
    });

    this.abortController = new AbortController();
    const timer = setTimeout(() => this.abort(), timeout);
    let responseText = '';
    const toolTimers = new Map<string, number>();

    try {
      const client = this.getClient(options.env);
      // Agentic tool loop — mirrors PI adapter pattern
      while (true) {
        const response = await client.messages.create(
          {
            model,
            max_tokens: DEFAULT_MAX_TOKENS,
            system: systemPrompt,
            tools: tools as Anthropic.Tool[],
            messages,
            thinking: { type: 'adaptive' },
          },
          { signal: this.abortController.signal },
        );

        // Heartbeat after each API call
        if (options.onHeartbeat) options.onHeartbeat(Date.now() - start);

        // Extract text from response
        const textBlocks = response.content.filter((b): b is Anthropic.TextBlock => b.type === 'text');
        for (const block of textBlocks) {
          responseText += block.text;
        }

        // Terminal: model finished naturally
        if (response.stop_reason === 'end_turn' || response.stop_reason === 'max_tokens') {
          messages.push({ role: 'assistant', content: response.content as Anthropic.ContentBlockParam[] });
          break;
        }

        // Pause turn: model paused a long-running turn — continue with same messages
        if (response.stop_reason === 'pause_turn') {
          messages.push({ role: 'assistant', content: response.content as Anthropic.ContentBlockParam[] });
          continue;
        }

        // Tool use: execute tool calls locally
        if (response.stop_reason === 'tool_use') {
          const toolBlocks = response.content.filter((b): b is Anthropic.ToolUseBlock => b.type === 'tool_use');

          // Push assistant message with the tool_use blocks
          messages.push({ role: 'assistant', content: response.content as Anthropic.ContentBlockParam[] });

          // Execute each tool and collect results
          const results: Anthropic.ToolResultBlockParam[] = [];
          for (const tool of toolBlocks) {
            const toolCallId = tool.id;

            // Emit tool start event
            toolTimers.set(toolCallId, Date.now());
            this.emitToolStart(options, tool.name, tool.input, start, toolCallId);

            let resultContent: string;
            let isError = false;
            try {
              resultContent = await executeTool(tool.name, tool.input, options.cwd, policy);
            } catch (err) {
              resultContent = `Error: ${err instanceof Error ? err.message : String(err)}`;
              isError = true;
            }

            // Emit tool end event
            const toolStart = toolTimers.get(toolCallId);
            toolTimers.delete(toolCallId);
            const durationMs = toolStart ? Date.now() - toolStart : 0;
            this.emitToolEnd(options, tool.name, durationMs, isError, resultContent, start, toolCallId);

            results.push({
              type: 'tool_result',
              tool_use_id: toolCallId,
              content: resultContent,
              is_error: isError,
            });
          }

          // Push tool results as user message
          messages.push({ role: 'user', content: results });
          continue;
        }

        // Unknown stop reason — break to avoid infinite loop
        log.error('claude-sdk unexpected stop_reason', { stopReason: response.stop_reason });
        messages.push({ role: 'assistant', content: response.content as Anthropic.ContentBlockParam[] });
        break;
      }

      clearTimeout(timer);
      this.abortController = null;

      const durationMs = Date.now() - start;
      const result = parseAgentResult(responseText);

      // Persist messages for session continuity
      let sessionId: string | undefined;
      try {
        sessionId = await saveMessages(options.dataDir, 'claude-sdk', messages);
      } catch (err) {
        log.error('Failed to persist SDK messages', { error: err instanceof Error ? err.message : String(err) });
      }

      log.info('claude-sdk agent completed', {
        agent: options.agentName,
        durationMs,
        status: result.status,
      });

      return { raw: responseText, result, durationMs, sessionId };
    } catch (err) {
      clearTimeout(timer);
      this.abortController = null;
      return this.failedResult(start, options.agentName, err instanceof Error ? err.message : String(err));
    }
  }

  createTools(_agentName: string, _cwd: string, policy?: WorkspacePolicy): unknown[] {
    return this.buildSdkTools(policy ?? 'read-only');
  }

  abort(): void {
    if (this.abortController) {
      this.abortController.abort();
      this.abortController = null;
    }
  }

  // ---------------------------------------------------------------------------
  // Private helpers
  // ---------------------------------------------------------------------------

  private buildSdkTools(policy: WorkspacePolicy): SdkToolDefinition[] {
    return getToolDefinitions(policy);
  }

  private emitToolStart(
    options: SpawnAgentOptions,
    toolName: string,
    args: unknown,
    pipelineStart: number,
    toolCallId: string,
  ): void {
    if (options.onHeartbeat) options.onHeartbeat(Date.now() - pipelineStart);

    const sanitizedArgs = sanitizeForTrace(args);
    if (options.onToolActivity) {
      try {
        options.onToolActivity({
          type: 'start',
          tool: toolName,
          args: typeof sanitizedArgs === 'string' ? sanitizedArgs : JSON.stringify(sanitizedArgs),
        });
      } catch (e) {
        log.error('onToolActivity start callback threw', { error: e instanceof Error ? e.message : String(e) });
      }
    }

    if (options.phase) {
      const toolEvent = {
        event: 'tool_start' as const,
        phase: options.phase,
        agent: options.agentName,
        toolCallId,
        tool: toolName,
        args: sanitizedArgs,
      };
      if (options.eventAppender) {
        void options.eventAppender.append(toolEvent);
      } else if (options.traceWriter) {
        options.traceWriter.write({ ts: new Date().toISOString(), ...toolEvent });
      }
    }
  }

  private emitToolEnd(
    options: SpawnAgentOptions,
    toolName: string,
    durationMs: number,
    isError: boolean,
    result: string,
    pipelineStart: number,
    toolCallId: string,
  ): void {
    if (options.onToolActivity) {
      try {
        options.onToolActivity({
          type: 'end',
          tool: toolName,
          durationMs,
          isError,
        });
      } catch (e) {
        log.error('onToolActivity end callback threw', { error: e instanceof Error ? e.message : String(e) });
      }
    }

    if (options.phase) {
      const toolEvent = {
        event: 'tool_end' as const,
        phase: options.phase,
        agent: options.agentName,
        toolCallId,
        tool: toolName,
        durationMs,
        isError,
        result: sanitizeForTrace(result),
      };
      if (options.eventAppender) {
        void options.eventAppender.append(toolEvent);
      } else if (options.traceWriter) {
        options.traceWriter.write({ ts: new Date().toISOString(), ...toolEvent });
      }
    }
  }

  private failedResult(start: number, agentName: string, errorMsg: string): SpawnAgentResult {
    const durationMs = Date.now() - start;
    log.error('claude-sdk agent spawn failed', { agent: agentName, durationMs, error: errorMsg });
    return {
      raw: '',
      result: {
        status: 'failed',
        summary: '',
        artifacts: {
          commit: null,
          filesChanged: [],
          testsPassed: null,
          screenshotUrls: [],
          evidenceMarkers: [],
          prUrl: null,
          prNumber: null,
        },
        error: `Claude SDK agent error: ${errorMsg}`,
      },
      durationMs,
    };
  }
}
