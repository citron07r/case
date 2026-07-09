import { describe, it, expect } from 'bun:test';
import { withRetry, isTransientFailure } from '../agent/retry.js';
import type { SpawnAgentResult } from '../types.js';

function makeResult(status: 'completed' | 'failed', error?: string): SpawnAgentResult {
  return {
    raw: '',
    result: {
      status,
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
      error: error ?? null,
    },
    durationMs: 1,
  };
}

const fastDelays = { delaysMs: [1, 1, 1] };

describe('isTransientFailure', () => {
  it('flags timeout / rate-limit / socket errors', () => {
    expect(isTransientFailure(makeResult('failed', 'CLI agent timed out after 600000ms'))).toBe(true);
    expect(isTransientFailure(makeResult('failed', 'Error: overloaded (529)'))).toBe(true);
    expect(isTransientFailure(makeResult('failed', 'fetch failed: ECONNRESET'))).toBe(true);
  });

  it('does not flag a successful result', () => {
    expect(isTransientFailure(makeResult('completed'))).toBe(false);
  });

  it('does not flag a permanent failure (AGENT_RESULT parse / auth)', () => {
    expect(isTransientFailure(makeResult('failed', 'AGENT_RESULT start delimiter not found'))).toBe(false);
    expect(isTransientFailure(makeResult('failed', 'authentication required'))).toBe(false);
  });
});

describe('withRetry', () => {
  it('returns immediately on success (one call)', async () => {
    let calls = 0;
    const result = await withRetry(async () => {
      calls++;
      return makeResult('completed');
    }, fastDelays);
    expect(calls).toBe(1);
    expect(result.result.status).toBe('completed');
  });

  it('does not retry a permanent failure', async () => {
    let calls = 0;
    const result = await withRetry(async () => {
      calls++;
      return makeResult('failed', 'AGENT_RESULT not found');
    }, fastDelays);
    expect(calls).toBe(1);
    expect(result.result.status).toBe('failed');
  });

  it('retries a transient failure then succeeds', async () => {
    let calls = 0;
    const result = await withRetry(async () => {
      calls++;
      return calls < 2 ? makeResult('failed', 'timed out') : makeResult('completed');
    }, fastDelays);
    expect(calls).toBe(2);
    expect(result.result.status).toBe('completed');
  });

  it('gives up after maxRetries and returns the last transient result', async () => {
    let calls = 0;
    const result = await withRetry(
      async () => {
        calls++;
        return makeResult('failed', 'overloaded');
      },
      { ...fastDelays, maxRetries: 2 },
    );
    expect(calls).toBe(3); // initial + 2 retries
    expect(result.result.status).toBe('failed');
  });

  it('fires onRetry for each retry with attempt/delay/reason', async () => {
    const events: Array<{ attempt: number; delayMs: number; reason: string }> = [];
    let calls = 0;
    await withRetry(
      async () => {
        calls++;
        return calls < 3 ? makeResult('failed', 'timeout') : makeResult('completed');
      },
      {
        delaysMs: [1, 1],
        maxRetries: 3,
        onRetry: (attempt, delayMs, reason) => events.push({ attempt, delayMs, reason }),
      },
    );
    expect(events.length).toBe(2);
    expect(events[0]!.attempt).toBe(1);
    expect(events[0]!.reason).toContain('timeout');
  });

  it('retries a thrown error then succeeds', async () => {
    let calls = 0;
    const result = await withRetry(async () => {
      calls++;
      if (calls === 1) throw new Error('socket hang up');
      return makeResult('completed');
    }, fastDelays);
    expect(calls).toBe(2);
    expect(result.result.status).toBe('completed');
  });

  it('propagates a thrown error after exhausting retries', async () => {
    await expect(
      withRetry(
        async () => {
          throw new Error('persistent boom');
        },
        { ...fastDelays, maxRetries: 1 },
      ),
    ).rejects.toThrow('persistent boom');
  });
});
