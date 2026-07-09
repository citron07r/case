/**
 * Pipeline integration tests for multi-runtime dispatch, session continuity,
 * and crash recovery. Tests the RuntimePool + phase-runtime-resolver +
 * session-store wiring in pipeline.ts.
 *
 * These tests exercise the multi-runtime code path (hasMultiRuntime=true)
 * by setting phaseRuntimes config. Each phase gets a mock adapter from a
 * pre-populated RuntimePool.
 */
import { describe, it, expect, mock, beforeEach, afterAll } from 'bun:test';
import {
  mockSpawnAgent,
  mockRunCommand,
  mockWriteRunMetrics,
  mockGetCurrentPromptVersions,
  mockFindPriorRunId,
  mockGatherSessionContext,
  mockAnalyzeFailure,
} from './mocks.js';
import type { AgentResult, PipelineConfig, TaskJson } from '../types.js';
import { mkdir, rm, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { RuntimePool } from '../agent/runtime-pool.js';

// Pipeline-specific mocks (mirrors pipeline.spec.ts)
const mockStoreRead = mock();
const mockStoreReadStatus = mock();
const mockStoreSetStatus = mock();
const mockStoreSetAgentPhase = mock();
const mockStoreSetField = mock();
const mockStoreSetPendingRevision = mock();
const mockStoreWriteFromProjection = mock();
const MockTaskStore = mock(() => ({
  read: mockStoreRead,
  readStatus: mockStoreReadStatus,
  setStatus: mockStoreSetStatus,
  setAgentPhase: mockStoreSetAgentPhase,
  setField: mockStoreSetField,
  setPendingRevision: mockStoreSetPendingRevision,
  writeFromProjection: mockStoreWriteFromProjection,
}));

const mockNotifierSend = mock();
const mockNotifierAskUser = mock();
const mockNotifierPhaseStart = mock();
const mockNotifierPhaseEnd = mock();
const mockCreateNotifier = mock(() => ({
  send: mockNotifierSend,
  askUser: mockNotifierAskUser,
  phaseStart: mockNotifierPhaseStart,
  phaseEnd: mockNotifierPhaseEnd,
  toolStart: mock(),
  toolEnd: mock(),
  stepIndicator: mock(),
  startHeartbeat: mock(),
  stopHeartbeat: mock(),
}));

mock.module('../state/task-store.js', () => ({ TaskStore: MockTaskStore }));
mock.module('../notify.js', () => ({
  createNotifier: mockCreateNotifier,
  formatDuration: (ms: number) => `${Math.floor(ms / 1000)}s`,
  defaultAskUser: async (_mode: any, _prompt: string, options: string[]) => options[options.length - 1],
}));

// Use a query parameter to get a fresh module identity for the pipeline,
// avoiding interference from pipeline-tool.spec.ts's mock.module('../pipeline.js')
// which replaces the real pipeline with a stub in the full test suite.
const { runPipeline } = await import('../pipeline.ts?multi-runtime-test');

const tempCaseRoot = join(process.env.TMPDIR ?? '/tmp', `case-multi-runtime-test-${Date.now()}`);

async function setupTempFiles() {
  const agentsDir = join(tempCaseRoot, 'agents');
  await mkdir(agentsDir, { recursive: true });
  await mkdir(join(tempCaseRoot, '.case'), { recursive: true });
  for (const agent of ['scout', 'implementer', 'verifier', 'reviewer', 'closer', 'retrospective']) {
    await Bun.write(join(agentsDir, `${agent}.md`), `# ${agent}`);
  }
}

const completedAgentOutput: AgentResult = {
  status: 'completed',
  summary: 'Done',
  artifacts: {
    commit: 'abc',
    filesChanged: [],
    testsPassed: true,
    screenshotUrls: [],
    evidenceMarkers: [],
    prUrl: null,
    prNumber: null,
  },
  error: null,
};

const prAgentOutput: AgentResult = {
  ...completedAgentOutput,
  summary: 'PR created',
  artifacts: { ...completedAgentOutput.artifacts, prUrl: 'https://github.com/test/pull/1', prNumber: 1 },
};

const scoutAgentOutput: AgentResult = {
  ...completedAgentOutput,
  summary: 'Scout found 0 relevant files',
  findings: { relevantFiles: [], patterns: [], constraints: [] } as any,
};

function agentRaw(result: AgentResult): string {
  return `\n<<<AGENT_RESULT\n${JSON.stringify(result)}\nAGENT_RESULT>>>\n`;
}

const mockTask: TaskJson = {
  id: 'multi-1',
  status: 'active',
  created: '2026-06-28T00:00:00Z',
  repo: 'test-repo',
  agents: {},
  tested: false,
  manualTested: false,
  prUrl: null,
  prNumber: null,
};

/** Create a mock adapter that tracks spawn calls and returns session IDs */
function createMockAdapter(name: string) {
  let sessionCounter = 0;
  const spawnMock = mock(async (_options: any) => ({
    raw: agentRaw(completedAgentOutput),
    result: completedAgentOutput,
    durationMs: 50,
    sessionId: `${name}-session-${++sessionCounter}`,
  }));
  return {
    spawn: spawnMock,
    createTools: () => [],
    abort: () => {},
    _name: name,
    _spawnMock: spawnMock,
  };
}

function makeMultiRuntimeConfig(overrides: Partial<PipelineConfig> = {}): PipelineConfig {
  return {
    mode: 'attended',
    taskJsonPath: join(tempCaseRoot, '.case/tasks/active/multi-1.task.json'),
    taskMdPath: join(tempCaseRoot, '.case/tasks/active/multi-1.md'),
    repoPath: tempCaseRoot,
    repoName: 'test-repo',
    packageRoot: tempCaseRoot,
    dataDir: tempCaseRoot,
    maxRetries: 1,
    dryRun: false,
    notifier: mockCreateNotifier() as any,
    // Multi-runtime: configure per-phase runtimes
    phaseRuntimes: {
      scout: { runtime: 'claude-sdk' },
      implement: { runtime: 'junie' },
      verify: { runtime: 'codex' },
      review: { runtime: 'claude-sdk' },
    },
    ...overrides,
  };
}

describe('multi-runtime pipeline', () => {
  let scoutAdapter: ReturnType<typeof createMockAdapter>;
  let implementAdapter: ReturnType<typeof createMockAdapter>;
  let verifyAdapter: ReturnType<typeof createMockAdapter>;
  let _reviewAdapter: ReturnType<typeof createMockAdapter>;
  let pool: RuntimePool;

  beforeEach(async () => {
    mockSpawnAgent.mockReset();
    mockRunCommand.mockReset();
    mockWriteRunMetrics.mockReset();
    mockGetCurrentPromptVersions.mockReset();
    mockFindPriorRunId.mockReset();
    mockStoreRead.mockReset();
    mockStoreReadStatus.mockReset();
    mockStoreSetStatus.mockReset();
    mockStoreSetAgentPhase.mockReset();
    mockStoreSetField.mockReset();
    mockStoreSetPendingRevision.mockReset();
    mockNotifierSend.mockReset();
    mockNotifierAskUser.mockReset();
    mockGatherSessionContext.mockReset();
    mockGatherSessionContext.mockResolvedValue({});
    mockAnalyzeFailure.mockReset();
    mockAnalyzeFailure.mockResolvedValue({
      failureClass: 'unknown',
      failedAgent: 'implementer',
      errorSummary: 'error',
      filesInvolved: [],
      whatWasTried: [],
      suggestedFocus: 'try again',
      retryViable: true,
    });

    let currentStatus = 'active';
    mockStoreRead.mockResolvedValue(mockTask);
    mockStoreReadStatus.mockImplementation(() => Promise.resolve(currentStatus));
    mockStoreSetStatus.mockImplementation((s: string) => {
      currentStatus = s;
      return Promise.resolve(undefined);
    });
    mockStoreSetAgentPhase.mockResolvedValue(undefined);
    mockStoreSetField.mockResolvedValue(undefined);
    mockStoreSetPendingRevision.mockResolvedValue(undefined);
    mockRunCommand.mockResolvedValue({ stdout: '{}', stderr: '', exitCode: 0 });
    mockWriteRunMetrics.mockResolvedValue(undefined);
    mockGetCurrentPromptVersions.mockResolvedValue({});
    mockFindPriorRunId.mockResolvedValue(null);

    await setupTempFiles();

    // Create mock adapters for each runtime
    scoutAdapter = createMockAdapter('claude-sdk');
    implementAdapter = createMockAdapter('junie');
    verifyAdapter = createMockAdapter('codex');
    _reviewAdapter = createMockAdapter('claude-sdk');

    pool = new RuntimePool();
    // Pre-populate pool with mock adapters by directly setting the internal map
    // (RuntimePool.getAdapter normally calls createRuntime, but we want mocks)
    (pool as any).adapters.set('claude-sdk', scoutAdapter);
    (pool as any).adapters.set('junie', implementAdapter);
    (pool as any).adapters.set('codex', verifyAdapter);
  });

  afterAll(async () => {
    await rm(tempCaseRoot, { recursive: true, force: true });
  });

  it('dispatches each phase to its configured runtime adapter', async () => {
    // Set up adapters to return appropriate results for each phase
    scoutAdapter._spawnMock
      .mockResolvedValueOnce({
        raw: agentRaw(scoutAgentOutput),
        result: scoutAgentOutput,
        durationMs: 50,
        sessionId: 'sdk-scout-sess',
      })
      // second call is for review phase (same runtime)
      .mockResolvedValueOnce({
        raw: agentRaw(completedAgentOutput),
        result: completedAgentOutput,
        durationMs: 50,
        sessionId: 'sdk-review-sess',
      });

    implementAdapter._spawnMock.mockResolvedValueOnce({
      raw: agentRaw(completedAgentOutput),
      result: completedAgentOutput,
      durationMs: 50,
      sessionId: 'junie-impl-sess',
    });

    verifyAdapter._spawnMock.mockResolvedValueOnce({
      raw: agentRaw(completedAgentOutput),
      result: completedAgentOutput,
      durationMs: 50,
      sessionId: 'codex-verify-sess',
    });

    // close + retrospective use the fallback runtime (pi) — the pool creates
    // real adapters for these, but they hit mockSpawnAgent via the mock system.
    // We need to also handle those — they use the pi adapter which calls spawnAgent.
    mockSpawnAgent
      .mockResolvedValueOnce({ raw: agentRaw(prAgentOutput), result: prAgentOutput, durationMs: 50 }) // closer
      .mockResolvedValueOnce({ raw: '', result: completedAgentOutput, durationMs: 50 }); // retrospective

    await runPipeline(makeMultiRuntimeConfig({ runtimePool: pool }));

    // Scout dispatched to claude-sdk adapter
    expect(scoutAdapter._spawnMock).toHaveBeenCalledTimes(2); // scout + review
    expect(scoutAdapter._spawnMock.mock.calls[0][0].agentName).toBe('scout');

    // Implement dispatched to junie adapter
    expect(implementAdapter._spawnMock).toHaveBeenCalledTimes(1);
    expect(implementAdapter._spawnMock.mock.calls[0][0].agentName).toBe('implementer');

    // Verify dispatched to codex adapter
    expect(verifyAdapter._spawnMock).toHaveBeenCalledTimes(1);
    expect(verifyAdapter._spawnMock.mock.calls[0][0].agentName).toBe('verifier');

    // Review dispatched to claude-sdk adapter (same as scout)
    expect(scoutAdapter._spawnMock.mock.calls[1][0].agentName).toBe('reviewer');
  });

  it('passes session ID to adapter when same runtime runs multiple phases', async () => {
    // claude-sdk runs scout first, then review — review should get scout's session ID
    scoutAdapter._spawnMock
      .mockResolvedValueOnce({
        raw: agentRaw(scoutAgentOutput),
        result: scoutAgentOutput,
        durationMs: 50,
        sessionId: 'sdk-session-1',
      })
      .mockResolvedValueOnce({
        raw: agentRaw(completedAgentOutput),
        result: completedAgentOutput,
        durationMs: 50,
        sessionId: 'sdk-session-2',
      });

    implementAdapter._spawnMock.mockResolvedValueOnce({
      raw: agentRaw(completedAgentOutput),
      result: completedAgentOutput,
      durationMs: 50,
      sessionId: 'junie-sess',
    });

    verifyAdapter._spawnMock.mockResolvedValueOnce({
      raw: agentRaw(completedAgentOutput),
      result: completedAgentOutput,
      durationMs: 50,
      sessionId: 'codex-sess',
    });

    mockSpawnAgent
      .mockResolvedValueOnce({ raw: agentRaw(prAgentOutput), result: prAgentOutput, durationMs: 50 })
      .mockResolvedValueOnce({ raw: '', result: completedAgentOutput, durationMs: 50 });

    await runPipeline(makeMultiRuntimeConfig({ runtimePool: pool }));

    // The review phase (second claude-sdk call) should receive the session ID
    // from the scout phase (first claude-sdk call)
    const reviewCall = scoutAdapter._spawnMock.mock.calls[1][0];
    expect(reviewCall.sessionId).toBe('sdk-session-1');
  });

  it('passes model from phaseRuntimes config to adapter', async () => {
    scoutAdapter._spawnMock
      .mockResolvedValueOnce({
        raw: agentRaw(scoutAgentOutput),
        result: scoutAgentOutput,
        durationMs: 50,
      })
      .mockResolvedValueOnce({
        raw: agentRaw(completedAgentOutput),
        result: completedAgentOutput,
        durationMs: 50,
      });

    implementAdapter._spawnMock.mockResolvedValueOnce({
      raw: agentRaw(completedAgentOutput),
      result: completedAgentOutput,
      durationMs: 50,
    });

    verifyAdapter._spawnMock.mockResolvedValueOnce({
      raw: agentRaw(completedAgentOutput),
      result: completedAgentOutput,
      durationMs: 50,
    });

    mockSpawnAgent
      .mockResolvedValueOnce({ raw: agentRaw(prAgentOutput), result: prAgentOutput, durationMs: 50 })
      .mockResolvedValueOnce({ raw: '', result: completedAgentOutput, durationMs: 50 });

    await runPipeline(
      makeMultiRuntimeConfig({
        runtimePool: pool,
        phaseRuntimes: {
          scout: { runtime: 'claude-sdk', model: 'claude-haiku-4-5' },
          implement: { runtime: 'junie' },
          verify: { runtime: 'codex', model: 'o3' },
          review: { runtime: 'claude-sdk', model: 'claude-sonnet-4-6' },
        },
      }),
    );

    // Scout should get claude-haiku-4-5
    expect(scoutAdapter._spawnMock.mock.calls[0][0].model).toBe('claude-haiku-4-5');

    // Verify should get o3
    expect(verifyAdapter._spawnMock.mock.calls[0][0].model).toBe('o3');

    // Review should get claude-sonnet-4-6
    expect(scoutAdapter._spawnMock.mock.calls[1][0].model).toBe('claude-sonnet-4-6');

    // Implement has no model — should not override
    expect(implementAdapter._spawnMock.mock.calls[0][0].model).toBeUndefined();
  });

  it('persists sessions to disk after each phase', async () => {
    scoutAdapter._spawnMock
      .mockResolvedValueOnce({
        raw: agentRaw(scoutAgentOutput),
        result: scoutAgentOutput,
        durationMs: 50,
        sessionId: 'sdk-sess-1',
      })
      .mockResolvedValueOnce({
        raw: agentRaw(completedAgentOutput),
        result: completedAgentOutput,
        durationMs: 50,
        sessionId: 'sdk-sess-2',
      });

    implementAdapter._spawnMock.mockResolvedValueOnce({
      raw: agentRaw(completedAgentOutput),
      result: completedAgentOutput,
      durationMs: 50,
      sessionId: 'junie-sess-1',
    });

    verifyAdapter._spawnMock.mockResolvedValueOnce({
      raw: agentRaw(completedAgentOutput),
      result: completedAgentOutput,
      durationMs: 50,
      sessionId: 'codex-sess-1',
    });

    mockSpawnAgent
      .mockResolvedValueOnce({ raw: agentRaw(prAgentOutput), result: prAgentOutput, durationMs: 50 })
      .mockResolvedValueOnce({ raw: '', result: completedAgentOutput, durationMs: 50 });

    await runPipeline(makeMultiRuntimeConfig({ runtimePool: pool }));

    // sessions.json should exist with accumulated session IDs
    const sessionsPath = resolve(tempCaseRoot, '.case', 'multi-1', 'sessions.json');
    const raw = await readFile(sessionsPath, 'utf-8');
    const sessions = JSON.parse(raw);

    // claude-sdk should have the latest session ID (from review phase)
    expect(sessions['claude-sdk']).toBe('sdk-sess-2');
    expect(sessions['junie']).toBe('junie-sess-1');
    expect(sessions['codex']).toBe('codex-sess-1');
  });

  it('does not capture session when adapter returns no sessionId', async () => {
    scoutAdapter._spawnMock
      .mockResolvedValueOnce({
        raw: agentRaw(scoutAgentOutput),
        result: scoutAgentOutput,
        durationMs: 50,
        // No sessionId
      })
      .mockResolvedValueOnce({
        raw: agentRaw(completedAgentOutput),
        result: completedAgentOutput,
        durationMs: 50,
      });

    implementAdapter._spawnMock.mockResolvedValueOnce({
      raw: agentRaw(completedAgentOutput),
      result: completedAgentOutput,
      durationMs: 50,
    });

    verifyAdapter._spawnMock.mockResolvedValueOnce({
      raw: agentRaw(completedAgentOutput),
      result: completedAgentOutput,
      durationMs: 50,
    });

    mockSpawnAgent
      .mockResolvedValueOnce({ raw: agentRaw(prAgentOutput), result: prAgentOutput, durationMs: 50 })
      .mockResolvedValueOnce({ raw: '', result: completedAgentOutput, durationMs: 50 });

    await runPipeline(makeMultiRuntimeConfig({ runtimePool: pool }));

    // No sessions should be persisted since adapters returned no sessionId
    expect(pool.hasSession('claude-sdk' as any)).toBe(false);
    expect(pool.hasSession('junie' as any)).toBe(false);
  });

  it('uses detected native runtime instead of the pi fallback when no runtime is injected', async () => {
    mock.module('../agent/detect-runtimes.js', () => ({
      detectAvailableRuntimes: async () => ['pi', 'claude-sdk'],
    }));
    const { runPipeline: runPipelineNative } = await import('../pipeline.ts?native-runtime-test');

    const nativeAdapter = createMockAdapter('claude-sdk-native');
    nativeAdapter._spawnMock
      .mockResolvedValueOnce({ raw: agentRaw(scoutAgentOutput), result: scoutAgentOutput, durationMs: 50 })
      .mockResolvedValueOnce({ raw: agentRaw(completedAgentOutput), result: completedAgentOutput, durationMs: 50 })
      .mockResolvedValueOnce({ raw: agentRaw(completedAgentOutput), result: completedAgentOutput, durationMs: 50 })
      .mockResolvedValueOnce({ raw: agentRaw(completedAgentOutput), result: completedAgentOutput, durationMs: 50 })
      .mockResolvedValueOnce({ raw: agentRaw(prAgentOutput), result: prAgentOutput, durationMs: 50 })
      .mockResolvedValueOnce({ raw: agentRaw(completedAgentOutput), result: completedAgentOutput, durationMs: 50 });

    const nativePool = new RuntimePool();
    (nativePool as any).adapters.set('claude-sdk', nativeAdapter);

    await runPipelineNative(
      makeMultiRuntimeConfig({
        phaseRuntimes: undefined,
        pipelineMode: 'single',
        runtimePool: nativePool,
      }),
    );

    expect(nativeAdapter._spawnMock).toHaveBeenCalled();
    expect(mockSpawnAgent).not.toHaveBeenCalled();
  });

  it('restores sessions from disk on crash recovery', async () => {
    // Simulate a prior run that crashed after scout phase:
    // 1. Write sessions.json with scout's session ID
    const taskDir = resolve(tempCaseRoot, '.case', 'multi-1');
    await mkdir(taskDir, { recursive: true });
    await writeFile(resolve(taskDir, 'sessions.json'), JSON.stringify({ 'claude-sdk': 'prior-sdk-session' }));

    // 2. Write an event log that shows scout completed but pipeline still running
    const eventsDir = resolve(taskDir, 'events');
    await mkdir(eventsDir, { recursive: true });
    const events = [
      {
        event: 'pipeline_start',
        taskId: 'multi-1',
        profile: 'standard',
        plan: { phases: [], taskId: 'multi-1', runId: 'prior-run', profile: 'standard' },
        ts: '2026-06-28T00:00:00Z',
        sequence: 1,
        runId: 'prior-run',
      },
      {
        event: 'phase_start',
        phase: 'scout',
        agent: 'scout',
        ts: '2026-06-28T00:00:01Z',
        sequence: 2,
        runId: 'prior-run',
      },
      {
        event: 'phase_end',
        phase: 'scout',
        agent: 'scout',
        outcome: 'completed',
        durationMs: 1000,
        ts: '2026-06-28T00:00:02Z',
        sequence: 3,
        runId: 'prior-run',
      },
      {
        event: 'phase_session',
        phase: 'scout',
        runtime: 'claude-sdk',
        sessionId: 'event-log-sdk-session',
        ts: '2026-06-28T00:00:02Z',
        sequence: 4,
        runId: 'prior-run',
      },
    ];
    await writeFile(resolve(eventsDir, 'run-prior-run.jsonl'), events.map((e) => JSON.stringify(e)).join('\n') + '\n');

    // Create a fresh pool — sessions should be restored into it
    const freshPool = new RuntimePool();
    (freshPool as any).adapters.set('claude-sdk', scoutAdapter);
    (freshPool as any).adapters.set('junie', implementAdapter);
    (freshPool as any).adapters.set('codex', verifyAdapter);

    // Scout already completed in event log, so pipeline should skip it
    // and start from implement
    implementAdapter._spawnMock.mockResolvedValueOnce({
      raw: agentRaw(completedAgentOutput),
      result: completedAgentOutput,
      durationMs: 50,
      sessionId: 'junie-new-sess',
    });

    verifyAdapter._spawnMock.mockResolvedValueOnce({
      raw: agentRaw(completedAgentOutput),
      result: completedAgentOutput,
      durationMs: 50,
    });

    scoutAdapter._spawnMock.mockResolvedValueOnce({
      raw: agentRaw(completedAgentOutput),
      result: completedAgentOutput,
      durationMs: 50,
      sessionId: 'sdk-review-sess',
    });

    mockSpawnAgent
      .mockResolvedValueOnce({ raw: agentRaw(prAgentOutput), result: prAgentOutput, durationMs: 50 })
      .mockResolvedValueOnce({ raw: '', result: completedAgentOutput, durationMs: 50 });

    await runPipeline(makeMultiRuntimeConfig({ runtimePool: freshPool }));

    // The event log's phase_session should have restored the session ID
    // Review phase (claude-sdk) should receive the restored session ID
    const reviewCall = scoutAdapter._spawnMock.mock.calls[0][0];
    expect(reviewCall.sessionId).toBe('event-log-sdk-session');
  });

  it('event log session takes precedence over disk session on crash recovery', async () => {
    const taskDir = resolve(tempCaseRoot, '.case', 'multi-1');
    await mkdir(taskDir, { recursive: true });

    // Disk has an older session ID
    await writeFile(resolve(taskDir, 'sessions.json'), JSON.stringify({ 'claude-sdk': 'disk-session-old' }));

    // Event log has a newer session ID via phase_session event
    const eventsDir = resolve(taskDir, 'events');
    await mkdir(eventsDir, { recursive: true });
    const events = [
      {
        event: 'pipeline_start',
        taskId: 'multi-1',
        profile: 'standard',
        plan: { phases: [], taskId: 'multi-1', runId: 'run-2', profile: 'standard' },
        ts: '2026-06-28T01:00:00Z',
        sequence: 1,
        runId: 'run-2',
      },
      {
        event: 'phase_start',
        phase: 'scout',
        agent: 'scout',
        ts: '2026-06-28T01:00:01Z',
        sequence: 2,
        runId: 'run-2',
      },
      {
        event: 'phase_end',
        phase: 'scout',
        agent: 'scout',
        outcome: 'completed',
        durationMs: 500,
        ts: '2026-06-28T01:00:02Z',
        sequence: 3,
        runId: 'run-2',
      },
      {
        event: 'phase_session',
        phase: 'scout',
        runtime: 'claude-sdk',
        sessionId: 'event-log-session-newer',
        ts: '2026-06-28T01:00:02Z',
        sequence: 4,
        runId: 'run-2',
      },
    ];
    await writeFile(resolve(eventsDir, 'run-run-2.jsonl'), events.map((e) => JSON.stringify(e)).join('\n') + '\n');

    const freshPool = new RuntimePool();
    (freshPool as any).adapters.set('claude-sdk', scoutAdapter);
    (freshPool as any).adapters.set('junie', implementAdapter);
    (freshPool as any).adapters.set('codex', verifyAdapter);

    implementAdapter._spawnMock.mockResolvedValueOnce({
      raw: agentRaw(completedAgentOutput),
      result: completedAgentOutput,
      durationMs: 50,
    });

    verifyAdapter._spawnMock.mockResolvedValueOnce({
      raw: agentRaw(completedAgentOutput),
      result: completedAgentOutput,
      durationMs: 50,
    });

    scoutAdapter._spawnMock.mockResolvedValueOnce({
      raw: agentRaw(completedAgentOutput),
      result: completedAgentOutput,
      durationMs: 50,
    });

    mockSpawnAgent
      .mockResolvedValueOnce({ raw: agentRaw(prAgentOutput), result: prAgentOutput, durationMs: 50 })
      .mockResolvedValueOnce({ raw: '', result: completedAgentOutput, durationMs: 50 });

    await runPipeline(makeMultiRuntimeConfig({ runtimePool: freshPool }));

    // Event log session should win over disk session
    const reviewCall = scoutAdapter._spawnMock.mock.calls[0][0];
    expect(reviewCall.sessionId).toBe('event-log-session-newer');
  });
});
