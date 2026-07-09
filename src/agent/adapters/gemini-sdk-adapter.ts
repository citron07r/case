import { GoogleGenAI } from '@google/genai';
import { loadSystemPrompt } from '../prompt-loader.js';
import { policyForAgent, resolveProfileEnv } from './cli-base-adapter.js';
import { getGeminiToolDefinitions, executeTool } from './sdk-tools.js';
import { saveMessages, loadMessages } from './sdk-message-store.js';
import { resolveGeminiAuth } from './sdk-auth.js';
import { emitToolStart, emitToolEnd, failedSdkResult } from './sdk-tool-events.js';
import { parseAgentResult } from '../../util/parse-agent-result.js';
import { createLogger } from '../../util/logger.js';
import type { SpawnAgentOptions, SpawnAgentResult } from '../../types.js';
import type { CaseAgentRuntime, WorkspacePolicy } from '../runtime.js';

const log = createLogger();

const RUNTIME_LABEL = 'gemini-sdk';
const DEFAULT_MODEL = 'gemini-2.5-pro';
const MAX_ITERATIONS = 50;

/** A single Gemini content turn. */
interface GeminiContent {
  role: 'user' | 'model';
  parts: any[];
}

/** Minimal subset of the `@google/genai` client surface this adapter depends on. */
export interface GoogleGenAiLike {
  models: {
    generateContent(params: Record<string, unknown>): Promise<any>;
  };
}

/**
 * Gemini SDK runtime adapter — uses `@google/genai` directly with local tool
 * execution (read_file, write_file, edit_file, bash).
 *
 * An API-key-based alternative runtime (auth via `GEMINI_API_KEY` /
 * `GOOGLE_API_KEY`), mirroring the Claude SDK adapter: a manual agentic loop
 * over `models.generateContent` with function calling. Conversation history is
 * persisted per task via the shared message store so phases dispatched to this
 * runtime resume the session.
 *
 * NOTE: the Gemini response/function-call shapes follow the documented
 * `@google/genai` v2 API; verify against a live call before relying on resume.
 */
export class GeminiSdkAdapter implements CaseAgentRuntime {
  private client: GoogleGenAiLike | undefined;
  private abortController: AbortController | null = null;

  constructor(client?: GoogleGenAiLike) {
    // Lazily constructed so instantiating the adapter (e.g. in the registry)
    // doesn't require GEMINI_API_KEY/GOOGLE_API_KEY until a spawn actually runs.
    this.client = client;
  }

  /**
   * Get (or lazily create) the GoogleGenAI client, preferring Vertex AI + ADC
   * (OAuth) over a Gemini API key (see {@link resolveGeminiAuth}).
   */
  private getClient(envOverrides?: Record<string, string>): GoogleGenAiLike {
    if (!this.client) {
      const { options } = resolveGeminiAuth({ ...process.env, ...resolveProfileEnv(envOverrides) });
      this.client = new GoogleGenAI(options) as unknown as GoogleGenAiLike;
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

    const functionDeclarations = getGeminiToolDefinitions(policy);
    const contents: GeminiContent[] = options.sessionId ? await loadMessages<GeminiContent>(options.sessionId) : [];
    contents.push({ role: 'user', parts: [{ text: options.prompt }] });

    log.info('spawning gemini-sdk agent', {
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

    try {
      const client = this.getClient(options.env);
      for (let i = 0; i < MAX_ITERATIONS; i++) {
        const response = await client.models.generateContent({
          model,
          contents,
          config: {
            systemInstruction: systemPrompt,
            tools: [{ functionDeclarations }],
            abortSignal: this.abortController.signal,
          },
        });

        if (options.onHeartbeat) options.onHeartbeat(Date.now() - start);

        const parts: any[] = response?.candidates?.[0]?.content?.parts ?? [];
        contents.push({ role: 'model', parts });

        const calls = parts.filter((p) => p && p.functionCall);
        if (calls.length === 0) {
          responseText = parts
            .filter((p) => typeof p?.text === 'string')
            .map((p) => p.text)
            .join('');
          break;
        }

        const responseParts: any[] = [];
        for (let c = 0; c < calls.length; c++) {
          const fc = calls[c].functionCall;
          const toolName = fc?.name ?? 'unknown';
          const args = fc?.args ?? {};
          const toolCallId = `${toolName}-${i}-${c}`;

          const toolStart = Date.now();
          emitToolStart(options, toolName, args, start, toolCallId);

          let resultContent: string;
          let isError = false;
          try {
            resultContent = await executeTool(toolName, args, options.cwd, policy);
          } catch (err) {
            resultContent = `Error: ${err instanceof Error ? err.message : String(err)}`;
            isError = true;
          }

          emitToolEnd(options, toolName, Date.now() - toolStart, isError, resultContent, toolCallId);

          responseParts.push({ functionResponse: { name: toolName, response: { result: resultContent } } });
        }

        contents.push({ role: 'user', parts: responseParts });
      }

      clearTimeout(timer);
      this.abortController = null;

      const durationMs = Date.now() - start;
      const result = parseAgentResult(responseText);

      let sessionId: string | undefined;
      try {
        sessionId = await saveMessages<GeminiContent>(options.dataDir, RUNTIME_LABEL, contents);
      } catch (err) {
        log.error('Failed to persist Gemini SDK messages', { error: err instanceof Error ? err.message : String(err) });
      }

      log.info('gemini-sdk agent completed', { agent: options.agentName, durationMs, status: result.status });
      return { raw: responseText, result, durationMs, sessionId };
    } catch (err) {
      clearTimeout(timer);
      this.abortController = null;
      return failedSdkResult(RUNTIME_LABEL, err instanceof Error ? err.message : String(err), Date.now() - start);
    }
  }

  createTools(_agentName: string, _cwd: string, policy?: WorkspacePolicy): unknown[] {
    return getGeminiToolDefinitions(policy ?? 'read-only');
  }

  abort(): void {
    if (this.abortController) {
      this.abortController.abort();
      this.abortController = null;
    }
  }
}
