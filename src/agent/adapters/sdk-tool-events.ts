/**
 * Shared tool-activity event emission for in-process SDK adapters
 * (Gemini SDK, OpenAI SDK). Mirrors the event shape the PI and Claude SDK
 * adapters emit, so renderers and the event log treat every runtime uniformly.
 */
import { sanitizeForTrace } from '../../tracing/sanitize.js';
import { createLogger } from '../../util/logger.js';
import type { SpawnAgentOptions } from '../../types.js';

const log = createLogger();

/** Emit a `tool_start` activity/event for a tool invocation. */
export function emitToolStart(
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
      options.eventAppender.append(toolEvent).catch((e: unknown) => {
        log.error('tool event append failed', { error: e instanceof Error ? e.message : String(e) });
      });
    } else if (options.traceWriter) {
      options.traceWriter.write({ ts: new Date().toISOString(), ...toolEvent });
    }
  }
}

/** Emit a `tool_end` activity/event for a completed tool invocation. */
export function emitToolEnd(
  options: SpawnAgentOptions,
  toolName: string,
  durationMs: number,
  isError: boolean,
  result: string,
  toolCallId: string,
): void {
  if (options.onToolActivity) {
    try {
      options.onToolActivity({ type: 'end', tool: toolName, durationMs, isError });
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
      options.eventAppender.append(toolEvent).catch((e: unknown) => {
        log.error('tool event append failed', { error: e instanceof Error ? e.message : String(e) });
      });
    } else if (options.traceWriter) {
      options.traceWriter.write({ ts: new Date().toISOString(), ...toolEvent });
    }
  }
}

/** Build a failed SpawnAgentResult with a uniform error payload. */
export function failedSdkResult(runtimeLabel: string, errorMsg: string, durationMs: number) {
  return {
    raw: '',
    result: {
      status: 'failed' as const,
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
      error: `${runtimeLabel} agent error: ${errorMsg}`,
    },
    durationMs,
  };
}
