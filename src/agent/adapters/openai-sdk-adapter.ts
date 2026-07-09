import OpenAI from 'openai';
import { loadSystemPrompt } from '../prompt-loader.js';
import { policyForAgent, resolveProfileEnv } from './cli-base-adapter.js';
import { getOpenAiToolDefinitions, executeTool } from './sdk-tools.js';
import { saveMessages, loadMessages } from './sdk-message-store.js';
import { resolveOpenAiAuth } from './sdk-auth.js';
import { emitToolStart, emitToolEnd, failedSdkResult } from './sdk-tool-events.js';
import { parseAgentResult } from '../../util/parse-agent-result.js';
import { createLogger } from '../../util/logger.js';
import type { SpawnAgentOptions, SpawnAgentResult } from '../../types.js';
import type { CaseAgentRuntime, WorkspacePolicy } from '../runtime.js';

const log = createLogger();

const RUNTIME_LABEL = 'openai-sdk';
const DEFAULT_MODEL = 'gpt-5';
const MAX_ITERATIONS = 50;

/** Minimal subset of the OpenAI client surface this adapter depends on. */
export interface OpenAiLike {
  chat: {
    completions: {
      create(body: Record<string, unknown>, options?: { signal?: AbortSignal }): Promise<any>;
    };
  };
}

/**
 * OpenAI SDK runtime adapter — uses the `openai` package directly with local
 * tool execution (read_file, write_file, edit_file, bash).
 *
 * An API-key-based alternative runtime (auth via `OPENAI_API_KEY`), mirroring
 * the Claude SDK adapter: a manual agentic tool loop over
 * `chat.completions.create`. Conversation history is persisted per task via the
 * shared message store so phases dispatched to this runtime resume the session.
 */
export class OpenAiSdkAdapter implements CaseAgentRuntime {
  private client: OpenAiLike | undefined;
  private abortController: AbortController | null = null;

  constructor(client?: OpenAiLike) {
    // Lazily constructed: `new OpenAI()` throws without OPENAI_API_KEY, so we
    // defer creation to the first spawn (by which point the key must be set).
    this.client = client;
  }

  /**
   * Get (or lazily create) the OpenAI client. The public OpenAI API has no
   * usable OAuth path, so this always authenticates with `OPENAI_API_KEY`
   * (see {@link resolveOpenAiAuth}).
   */
  private getClient(envOverrides?: Record<string, string>): OpenAiLike {
    if (!this.client) {
      const { options } = resolveOpenAiAuth({ ...process.env, ...resolveProfileEnv(envOverrides) });
      this.client = new OpenAI(options) as unknown as OpenAiLike;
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
      return failedSdkResult(
        RUNTIME_LABEL,
        `Failed to load system prompt: ${err instanceof Error ? err.message : String(err)}`,
        Date.now() - start,
      );
    }

    const tools = getOpenAiToolDefinitions(policy);

    // Build the message list, resuming prior history when available.
    const messages: any[] = options.sessionId ? await loadMessages<any>(options.sessionId) : [];
    if (messages.length === 0 || messages[0]?.role !== 'system') {
      messages.unshift({ role: 'system', content: systemPrompt });
    }
    messages.push({ role: 'user', content: options.prompt });

    log.info('spawning openai-sdk agent', {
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
      for (let i = 0; i < MAX_ITERATIONS; i++) {
        const response = await client.chat.completions.create(
          { model, messages, tools, tool_choice: 'auto' },
          { signal: this.abortController.signal },
        );

        if (options.onHeartbeat) options.onHeartbeat(Date.now() - start);

        const message = response?.choices?.[0]?.message;
        if (!message) break;
        messages.push(message);

        const toolCalls = message.tool_calls ?? [];
        if (toolCalls.length === 0) {
          responseText = typeof message.content === 'string' ? message.content : '';
          break;
        }

        for (const call of toolCalls) {
          const toolName = call.function?.name ?? 'unknown';
          const toolCallId = call.id ?? `${toolName}-${i}`;
          let args: unknown = {};
          try {
            args = call.function?.arguments ? JSON.parse(call.function.arguments) : {};
          } catch {
            args = {};
          }

          toolTimers.set(toolCallId, Date.now());
          emitToolStart(options, toolName, args, start, toolCallId);

          let resultContent: string;
          let isError = false;
          try {
            resultContent = await executeTool(toolName, args, options.cwd, policy);
          } catch (err) {
            resultContent = `Error: ${err instanceof Error ? err.message : String(err)}`;
            isError = true;
          }

          const toolStart = toolTimers.get(toolCallId);
          toolTimers.delete(toolCallId);
          emitToolEnd(options, toolName, toolStart ? Date.now() - toolStart : 0, isError, resultContent, toolCallId);

          messages.push({ role: 'tool', tool_call_id: toolCallId, content: resultContent });
        }
      }

      clearTimeout(timer);
      this.abortController = null;

      const durationMs = Date.now() - start;
      const result = parseAgentResult(responseText);

      let sessionId: string | undefined;
      try {
        sessionId = await saveMessages<any>(options.dataDir, RUNTIME_LABEL, messages);
      } catch (err) {
        log.error('Failed to persist OpenAI SDK messages', { error: err instanceof Error ? err.message : String(err) });
      }

      log.info('openai-sdk agent completed', { agent: options.agentName, durationMs, status: result.status });
      return { raw: responseText, result, durationMs, sessionId };
    } catch (err) {
      clearTimeout(timer);
      this.abortController = null;
      return failedSdkResult(RUNTIME_LABEL, err instanceof Error ? err.message : String(err), Date.now() - start);
    }
  }

  createTools(_agentName: string, _cwd: string, policy?: WorkspacePolicy): unknown[] {
    return getOpenAiToolDefinitions(policy ?? 'read-only');
  }

  abort(): void {
    if (this.abortController) {
      this.abortController.abort();
      this.abortController = null;
    }
  }
}
