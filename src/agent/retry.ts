/**
 * Retry wrapper for agent spawns.
 *
 * Coding-agent CLIs and provider APIs fail transiently — timeouts, dropped
 * sockets, rate limits, brief overloads. A single retry with backoff recovers
 * most of these without a human in the loop. Adapted from the ADW pattern
 * (`prompt_claude_code_with_retry` / `RetryCode`).
 *
 * Only TRANSIENT failures are retried. A failure where the agent ran and
 * produced a (negative) result, an auth error, or a malformed AGENT_RESULT is
 * permanent — retrying would just burn time/tokens — so it returns immediately.
 */
import { createLogger } from '../util/logger.js';
import type { SpawnAgentResult } from '../types.js';

const log = createLogger();

/** Error substrings that indicate a transient, retryable failure. */
const TRANSIENT_PATTERNS = [
  'timed out',
  'timeout',
  'spawn error',
  'spawn failed',
  'econnreset',
  'etimedout',
  'enotfound',
  'socket hang up',
  'fetch failed',
  'stream error',
  'rate limit',
  'overloaded',
  'service unavailable',
  ' 429',
  ' 503',
  ' 529',
];

export interface RetryOptions {
  /** Max retries AFTER the first attempt (default 2 -> up to 3 attempts). */
  maxRetries?: number;
  /** Backoff delays in ms; the last value repeats if fewer than maxRetries. */
  delaysMs?: number[];
  /** Called before each retry with the attempt number, delay, and reason. */
  onRetry?: (attempt: number, delayMs: number, reason: string) => void;
}

/** True when a failed spawn result looks transient (worth retrying). */
export function isTransientFailure(result: SpawnAgentResult): boolean {
  if (result.result.status !== 'failed') return false;
  const error = result.result.error;
  if (typeof error !== 'string' || !error) return false;
  const haystack = error.toLowerCase();
  return TRANSIENT_PATTERNS.some((p) => haystack.includes(p));
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Invoke `fn` (an agent spawn) with retry-on-transient-failure + backoff.
 *
 * Returns the first successful or permanently-failed result, or the last
 * transient result once retries are exhausted. A thrown error is treated as
 * transient and retried; the final throw propagates.
 */
export async function withRetry(
  fn: () => Promise<SpawnAgentResult>,
  options: RetryOptions = {},
): Promise<SpawnAgentResult> {
  const maxRetries = options.maxRetries ?? 2;
  const delaysMs = options.delaysMs ?? [1000, 3000, 5000];
  let last: SpawnAgentResult | undefined;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (attempt > 0) {
      const delay = delaysMs[Math.min(attempt - 1, delaysMs.length - 1)] ?? 0;
      const reason = last ? (last.result.error ?? 'unknown') : 'thrown error';
      options.onRetry?.(attempt, delay, reason);
      log.info('retrying agent spawn', { attempt, maxRetries, delayMs: delay });
      await sleep(delay);
    }

    try {
      last = await fn();
    } catch (err) {
      // Adapters normally catch internally and return a failed result; a throw
      // here is unexpected and treated as transient.
      if (attempt >= maxRetries) throw err;
      last = undefined;
      continue;
    }

    if (!isTransientFailure(last)) return last; // success or permanent failure
  }

  return last!;
}
