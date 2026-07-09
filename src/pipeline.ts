import type { AgentName, AgentResult, PipelineConfig, RevisionRequest, ScoutFindings } from './types.js';
import { PROFILE_PHASES } from './types.js';
import { TaskStore } from './state/task-store.js';
import { formatDuration } from './notify.js';
import { createStructuredLogRenderer } from './render/structured-log.js';
import { createTuiRenderer, type TuiRenderer } from './render/tui-renderer.js';
import type { Notifier } from './notify.js';
import { runImplementPhase } from './phases/implement.js';
import { runScoutPhase } from './phases/scout.js';
import { runVerifyPhase } from './phases/verify.js';
import { runReviewPhase } from './phases/review.js';
import { runClosePhase } from './phases/close.js';
import { runRetrospectivePhase, type MetricsSnapshot } from './phases/retrospective.js';
import { writeRunMetrics } from './metrics/writer.js';
import { getCurrentPromptVersions, findPriorRunId } from './versioning/prompt-tracker.js';
import { EventAppender } from './events/appender.js';
import { generatePlan } from './events/plan.js';
import { projectMetrics } from './events/projections.js';
import { createRuntime, isValidRuntimeName } from './agent/adapters/registry.js';
import { createLogger } from './util/logger.js';
import { buildGraph } from './dag/builder.js';
import { executeGraph, type ExecuteGraphContext } from './dag/executor.js';
import { resolveOutcome } from './dag/outcome-table.js';
import type { DagNode } from './dag/types.js';
import { loadEventsFromFile, reduceEvents } from './events/reducer.js';
import { restoreGraphState } from './dag/restore.js';
import type { PipelineGraph } from './dag/types.js';
import { RuntimePool } from './agent/runtime-pool.js';
import { withRetry } from './agent/retry.js';
import { resolvePhaseRuntime } from './agent/phase-runtime-resolver.js';
import { detectAvailableRuntimes } from './agent/detect-runtimes.js';
import { saveSessions, loadSessions } from './state/session-store.js';
import type { OverridablePhase } from './agent/phase-runtime-resolver.js';

const log = createLogger();

export async function runPipeline(config: PipelineConfig): Promise<void> {
  // Task JSON lives in the target repo's ignored .case directory.
  const store = new TaskStore(config.taskJsonPath, config.packageRoot);
  // Renderer selection: TUI wins when explicitly requested (even over a
  // pre-built notifier from cli-orchestrator's setup phase). Otherwise an
  // explicit notifier takes priority, falling back to structured log.
  let tuiRenderer: TuiRenderer | null = null;
  let notifier: Notifier;
  if (config.renderer === 'tui') {
    tuiRenderer = createTuiRenderer({ mode: config.mode });
    notifier = tuiRenderer;
  } else if (config.notifier) {
    notifier = config.notifier;
  } else {
    notifier = createStructuredLogRenderer({ mode: config.mode });
  }
  const previousResults = new Map<AgentName, AgentResult>();

  // Bridge tool activity from adapters into the renderer.
  config.onToolActivity = (event) => {
    if (event.type === 'start') {
      notifier.toolStart(event.tool, event.args ?? '');
    } else {
      notifier.toolEnd(event.tool, event.durationMs ?? 0, event.isError ?? false);
    }
  };
  // Keep legacy heartbeat as a safety net for adapters that don't fire onToolActivity.
  config.onAgentHeartbeat = (elapsedMs) => {
    notifier.send(`  ... still running (${formatDuration(elapsedMs)})`);
  };

  // Ctrl+C: abort the active agent and clean up.
  const sigintHandler = () => {
    if (config.runtimePool) {
      config.runtimePool.abortAll();
    } else {
      config.runtime?.abort();
    }
    if (tuiRenderer) tuiRenderer.destroy();
    process.exit(130);
  };
  process.on('SIGINT', sigintHandler);

  try {
    await runPipelineBody(config, store, notifier, previousResults);
  } finally {
    process.off('SIGINT', sigintHandler);
    tuiRenderer?.destroy();
  }
}

async function runPipelineBody(
  config: PipelineConfig,
  store: TaskStore,
  notifier: Notifier,
  previousResults: Map<AgentName, AgentResult>,
): Promise<void> {
  let humanOverrides = 0;

  const task = await store.read();
  const profile = task.profile ?? 'standard';
  const maxRevisionCycles = config.maxRevisionCycles ?? 2;

  const runId = crypto.randomUUID();

  // Multi-runtime support: initialize RuntimePool for per-phase dispatch.
  // The pool lazily creates adapters and tracks session IDs across phases.
  const pool = config.runtimePool ?? new RuntimePool();
  config.runtimePool = pool;

  // Auto-detect available runtimes for the phase resolver fallback layer.
  const detectedRuntimes = await detectAvailableRuntimes();

  const hadInjectedRuntime = config.runtime !== undefined;
  const singleRuntimeName = config.runtimeName ?? 'pi';

  // Legacy single-runtime: still set config.runtime for phases that read it directly.
  // When a test or caller injects a runtime object, keep that object unless
  // explicit per-phase dispatch is configured.
  config.runtime ??= createRuntime(singleRuntimeName);

  // Event log is mutable runtime state — lives under <repo>/.case/<taskId>/events/.
  const appender = new EventAppender(config.dataDir, task.id, runId, store);
  config.eventAppender = appender;

  const plan = generatePlan(task, config, runId);

  const { mkdir: mkdirPlan, writeFile: writePlan } = await import('node:fs/promises');
  const { resolve: resolvePlan } = await import('node:path');
  // Plan + event log live under <repo>/.case/<taskId>/ — mutable runtime state.
  const planDir = resolvePlan(config.dataDir, '.case', task.id);
  await mkdirPlan(planDir, { recursive: true });
  await writePlan(resolvePlan(planDir, 'plan.json'), JSON.stringify(plan, null, 2));

  const graph = buildGraph(profile, maxRevisionCycles);

  // Crash recovery: restore graph state from event log if a prior run didn't complete
  const existingEventLogPath = resolvePlan(config.dataDir, '.case', task.id, 'events');
  let resumed = false;
  try {
    const { readdir: readdirFs } = await import('node:fs/promises');
    const files = await readdirFs(existingEventLogPath);
    const latestLog = files
      .filter((f) => f.endsWith('.jsonl'))
      .sort()
      .pop();
    if (latestLog) {
      const events = await loadEventsFromFile(resolvePlan(existingEventLogPath, latestLog));
      if (events.length > 0) {
        const state = reduceEvents(events);
        // Resume if the prior run didn't complete (no pipeline_end event)
        if (state.outcome === 'running') {
          restoreGraphState(graph, state);
          appender.restoreState(state);
          // Restore session IDs from event log state (phase_session events)
          if (state.sessionIds) {
            pool.restore(state.sessionIds);
          }
          resumed = true;
        }
      }
    }
  } catch {
    // No existing event log — fresh start
  }

  let initialRevisionRequests: Map<number, RevisionRequest[]> | undefined;

  if (!resumed) {
    await appender.append({ event: 'pipeline_start', taskId: task.id, profile, plan });

    if (task.pendingRevision) {
      const revCycle = task.pendingRevision.cycle ?? 1;
      const prevCycle = revCycle - 1;
      markCyclesCompleted(graph, profile, 0, prevCycle);
      seedPendingRevision(graph, task.pendingRevision);
      initialRevisionRequests = new Map([[prevCycle, [task.pendingRevision]]]);
      const state = appender.getState();
      state.revisionCycles = revCycle;
      state.pendingRevision = task.pendingRevision;
      resumed = true;
    } else if (task.status !== 'active') {
      seedGraphFromTaskStatus(graph, profile, task.status);
      resumed = true;
    }
  }

  // Restore sessions from the on-disk session store (belt-and-suspenders with
  // the event log — the file may have sessions from a prior run that crashed
  // before emitting all phase_session events). Runs after ALL resume paths —
  // crash recovery, pending-revision restarts, and status-seeded restarts —
  // so revision cycles keep their conversation continuity too.
  if (resumed) {
    try {
      const diskSessions = await loadSessions(config.dataDir, task.id);
      // Only restore sessions that aren't already in the pool (event log wins)
      for (const [key, sessionId] of Object.entries(diskSessions)) {
        // Keys are runtime names or profile names from config.runtimeProfiles.
        const isKnownKey = isValidRuntimeName(key) || Boolean(config.runtimeProfiles?.[key]);
        if (isKnownKey && !pool.hasSession(key)) {
          pool.restore({ [key]: sessionId });
        }
      }
    } catch {
      // Session file missing or corrupt — continue without
    }
  }

  // Prompt versions are static package assets; run metrics are appended under the repo .case dir.
  const promptVersions = await getCurrentPromptVersions(config.packageRoot);
  let outcome: 'completed' | 'failed' = 'completed';
  let failedAgent: AgentName | undefined;

  log.info('pipeline started', { phase: 'init', mode: config.mode, task: task.id, runId });

  // Shared scout findings — populated by the scout dispatch, consumed by
  // the implementer dispatch. Closed-over so revision cycles also see the
  // same findings (scout runs once per pipeline).
  const scoutSlot: { current: ScoutFindings | null } = { current: null };

  // Determine whether per-phase dispatch is active. When no per-phase
  // overrides are set, we normally use the original config.runtime for
  // back-compat with injected test runtimes. Auto/native resolution may still
  // choose a different runtime than the single-runtime default; in that case
  // CLI-created configs must dispatch through the pool.
  const hasMultiRuntime =
    (config.phaseRuntimeOverrides && Object.keys(config.phaseRuntimeOverrides).length > 0) ||
    (config.phaseRuntimes && Object.keys(config.phaseRuntimes).length > 0) ||
    config.pipelineMode === 'multi';

  // Preserve the original runtime for single-runtime fallback path.
  const originalRuntime = config.runtime!;

  const ctx: ExecuteGraphContext = {
    graph,
    appender,
    config,
    notifier,
    initialRevisionRequests,
    dispatchPhase: async (node: DagNode, revision?: RevisionRequest) => {
      // Resolve the runtime for this phase before dispatch
      const phaseResolution = resolvePhaseRuntime(
        node.phase,
        (config.phaseRuntimeOverrides ?? {}) as Partial<Record<OverridablePhase, string>>,
        config.phaseRuntimes ?? {},
        detectedRuntimes,
        config.runtimeName,
        config.pipelineMode,
        config.runtimeProfiles ?? {},
      );

      const usePoolForResolvedRuntime =
        hasMultiRuntime || (!hadInjectedRuntime && phaseResolution.runtime !== singleRuntimeName);

      // Choose the adapter: resolved-runtime dispatch uses the pool (keyed by
      // profile name when one applies, so two profiles on the same runtime
      // stay independent); legacy single-runtime keeps the original
      // config.runtime.
      const phaseAdapter = usePoolForResolvedRuntime
        ? pool.getAdapter(phaseResolution.key, phaseResolution.runtime)
        : originalRuntime;

      // Pass session ID from pool for session continuity (same profile/runtime
      // running multiple phases resumes the conversation).
      const existingSessionId = pool.getSessionId(phaseResolution.key);

      // Wrap the adapter to inject model/sessionId/env into spawn options and
      // capture the returned sessionId — avoids modifying every phase runner.
      //
      // INVARIANT: this mutates shared `config.runtime`, which is only safe
      // because the pipeline DAG is strictly linear (every node has a single
      // upstream chain, so `findReadyNodes` yields at most one node per
      // iteration). If parallel phases are ever introduced, pass the wrapper
      // through `dispatchNode` instead of mutating config.
      let capturedSessionId: string | undefined;
      config.runtime = {
        spawn: async (options) => {
          const enriched = { ...options };
          if (phaseResolution.model) enriched.model = phaseResolution.model;
          if (phaseResolution.env) enriched.env = phaseResolution.env;
          if (phaseResolution.reasoningEffort) enriched.reasoningEffort = phaseResolution.reasoningEffort;
          if (existingSessionId) enriched.sessionId = existingSessionId;
          if (config.agentMcpServers) enriched.mcpServers = config.agentMcpServers;
          // Retry transient failures (timeouts, rate limits, dropped sockets)
          // with backoff before surfacing them to the pipeline.
          const spawnResult = await withRetry(() => phaseAdapter.spawn(enriched), {
            onRetry: (attempt, delayMs, reason) =>
              notifier?.send?.(`Retry ${attempt} for ${node.phase} (${delayMs}ms): ${reason}`.slice(0, 200)),
          });
          capturedSessionId = spawnResult.sessionId;
          return spawnResult;
        },
        createTools: phaseAdapter.createTools.bind(phaseAdapter),
        abort: phaseAdapter.abort.bind(phaseAdapter),
      };

      const result = await dispatchNode(node, config, store, previousResults, notifier, revision, {
        incrementHumanOverrides: () => {
          humanOverrides++;
        },
        outcome: () => outcome,
        setOutcome: (o) => {
          outcome = o;
        },
        setFailedAgent: (a) => {
          failedAgent = a;
        },
        getScoutFindings: () => scoutSlot.current,
        setScoutFindings: (f) => {
          scoutSlot.current = f;
        },
      });

      // Capture session state after phase completes
      if (capturedSessionId) {
        pool.recordSession(phaseResolution.key, capturedSessionId);

        // Emit phase_session event for crash recovery
        try {
          await appender.append({
            event: 'phase_session',
            phase: node.phase,
            runtime: phaseResolution.key,
            sessionId: capturedSessionId,
          });
        } catch {
          // Non-fatal — session state is also persisted to disk below
        }

        // Persist session map to disk for belt-and-suspenders crash recovery
        try {
          await saveSessions(config.dataDir, task.id, pool.toJSON());
        } catch {
          // Non-fatal — event log has the session data too
        }
      }

      return result;
    },
  };

  await executeGraph(ctx);

  const totalDurationMs = Date.now() - Date.parse(appender.getState().startedAt);

  // Check if any node failed
  for (const [, node] of graph.nodes) {
    if (node.state === 'failed' && node.agent !== 'retrospective') {
      outcome = 'failed';
      failedAgent = node.agent as AgentName;
      break;
    }
  }

  await appender.append({ event: 'pipeline_end', outcome, failedAgent, durationMs: totalDurationMs });

  const runMetrics = projectMetrics(appender.getState());
  runMetrics.promptVersions = promptVersions;
  runMetrics.humanOverrides = humanOverrides;
  const priorRunId = await findPriorRunId(config.repoPath, task.id);
  await writeRunMetrics(config.dataDir, task.id, config.repoName, runMetrics, {
    priorRunId,
    parentTaskId: task.contractPath,
  });

  log.info('pipeline finished', {
    outcome,
    failedAgent,
    runId,
    totalDurationMs: runMetrics.totalDurationMs,
    eventLog: appender.path,
  });

  if (outcome === 'failed') {
    notifier.send(`Pipeline failed at ${failedAgent ?? 'unknown'} phase.`);
  } else {
    notifier.send('Pipeline completed successfully.');
  }
}

interface PipelineCallbacks {
  incrementHumanOverrides: () => void;
  outcome: () => 'completed' | 'failed';
  setOutcome: (o: 'completed' | 'failed') => void;
  setFailedAgent: (a: AgentName) => void;
  getScoutFindings: () => ScoutFindings | null;
  setScoutFindings: (f: ScoutFindings | null) => void;
}

/**
 * Validate a phase's typed outcome against the unified failure matrix. The
 * matrix is the source of truth for `(phase, outcome) → next-action`; this
 * call surfaces drift between a phase impl and the matrix immediately. The
 * legacy `nextPhase` field still drives control flow until the executor is
 * fully migrated.
 */
function consultMatrix(outcome: import('./types.js').PhaseOutcome | undefined): void {
  if (!outcome) return;
  try {
    resolveOutcome(outcome.phase, outcome.outcome);
  } catch (err) {
    log.error('outcome matrix lookup failed', {
      phase: outcome.phase,
      outcome: outcome.outcome,
      error: (err as Error).message,
    });
  }
}

async function dispatchNode(
  node: DagNode,
  config: PipelineConfig,
  store: TaskStore,
  previousResults: Map<AgentName, AgentResult>,
  notifier: Notifier,
  revision: RevisionRequest | undefined,
  callbacks: PipelineCallbacks,
): Promise<AgentResult> {
  switch (node.phase) {
    case 'scout': {
      const output = await runScoutPhase(config, store);
      consultMatrix(output.outcome);
      callbacks.setScoutFindings(output.findings);
      // Emit a lightweight audit event so cross-run analytics can track
      // scout coverage without reading the phase_end payload.
      if (config.eventAppender) {
        const elapsedMs = output.result.summary.startsWith('[dry-run]')
          ? 0
          : Date.now() - Date.parse(node.startedAt ?? new Date().toISOString());
        await config.eventAppender.append({
          event: 'scout_completed',
          hasFindings: output.findings !== null,
          relevantFileCount: output.findings?.relevantFiles.length ?? 0,
          patternCount: output.findings?.patterns.length ?? 0,
          durationMs: Math.max(0, elapsedMs),
        });
      }
      // Scout is non-blocking: always surface a `completed` status so the
      // executor advances to implement_0 regardless of whether findings
      // were produced. The typed outcome (consulted above) records the
      // real success/failure for audit fidelity.
      return { ...output.result, status: 'completed' };
    }

    case 'implement': {
      if (revision) {
        await store.setPendingRevision(revision);
      }
      const output = await runImplementPhase(config, store, previousResults, revision, callbacks.getScoutFindings());
      consultMatrix(output.outcome);
      if (output.nextPhase === 'abort') {
        const choice = await handleFailure(notifier, config, 'implementer', output.result, [
          'Retry with guidance',
          'Abort',
        ]);
        if (choice === 'Abort') {
          callbacks.setOutcome('failed');
          callbacks.setFailedAgent('implementer');
          return output.result;
        }
        return { ...output.result, status: 'completed' };
      }
      await store.setPendingRevision(null);
      previousResults.set('implementer', output.result);
      return output.result;
    }

    case 'verify': {
      const output = await runVerifyPhase(config, store, previousResults);
      consultMatrix(output.outcome);
      if (output.nextPhase === 'abort') {
        const choice = await handleFailure(notifier, config, 'verifier', output.result, [
          'Re-implement and re-verify',
          'Skip verification',
          'Abort',
        ]);
        if (choice === 'Abort') {
          callbacks.setOutcome('failed');
          callbacks.setFailedAgent('verifier');
          return output.result;
        }
        return { ...output.result, status: 'completed' };
      }
      previousResults.set('verifier', output.result);
      return output.result;
    }

    case 'review': {
      const output = await runReviewPhase(config, store, previousResults);
      consultMatrix(output.outcome);
      if (output.nextPhase === 'abort') {
        const choice = await handleFailure(notifier, config, 'reviewer', output.result, [
          'Re-implement and re-review',
          'Override and continue',
          'Abort',
        ]);
        if (choice === 'Abort') {
          callbacks.setOutcome('failed');
          callbacks.setFailedAgent('reviewer');
          return output.result;
        }
        if (choice === 'Override and continue') {
          callbacks.incrementHumanOverrides();
        }
        return { ...output.result, status: 'completed' };
      }
      previousResults.set('reviewer', output.result);
      return output.result;
    }

    case 'close': {
      const output = await runClosePhase(config, store, previousResults);
      consultMatrix(output.outcome);
      if (output.nextPhase === 'abort') {
        const choice = await handleFailure(notifier, config, 'closer', output.result, ['Retry', 'Abort']);
        if (choice === 'Abort') {
          callbacks.setOutcome('failed');
          callbacks.setFailedAgent('closer');
          return output.result;
        }
        return { ...output.result, status: 'completed' };
      }
      const prUrl = output.result.artifacts.prUrl;
      if (prUrl) notifier.send(`PR created: ${prUrl}`);
      previousResults.set('closer', output.result);
      return output.result;
    }

    case 'retrospective': {
      const appenderState = config.eventAppender!.getState();
      const metricsSnapshot: MetricsSnapshot = {
        revisionCycles: appenderState.revisionCycles,
        humanOverrides: 0,
        profile: appenderState.profile,
        evaluatorEffectiveness: projectMetrics(appenderState).evaluatorEffectiveness,
      };
      await runRetrospectivePhase(config, store, previousResults, callbacks.outcome(), undefined, metricsSnapshot);
      return {
        status: 'completed',
        summary: 'Retrospective complete',
        artifacts: {
          commit: null,
          filesChanged: [],
          testsPassed: null,
          screenshotUrls: [],
          evidenceMarkers: [],
          prUrl: null,
          prNumber: null,
        },
        error: null,
      };
    }

    default:
      throw new Error(`Unknown phase: ${node.phase}`);
  }
}

function markCyclesCompleted(
  graph: PipelineGraph,
  profile: import('./types.js').PipelineProfile,
  fromCycle: number,
  toCycle: number,
): void {
  const phases = PROFILE_PHASES[profile];
  // Scout runs only at cycle 0 and only once per pipeline. When the pending
  // revision lives at cycle >= 1, scout has already completed.
  if (fromCycle === 0 && phases.includes('scout')) {
    const scoutNode = graph.nodes.get('scout_0');
    if (scoutNode && scoutNode.state === 'pending') {
      scoutNode.state = 'completed';
      scoutNode.startedAt = new Date().toISOString();
      scoutNode.completedAt = new Date().toISOString();
    }
  }
  for (let c = fromCycle; c <= toCycle; c++) {
    for (const phase of ['implement', 'verify', 'review']) {
      if (phase === 'verify' && !phases.includes('verify')) continue;
      const node = graph.nodes.get(`${phase}_${c}`);
      if (node && node.state === 'pending') {
        node.state = 'completed';
        node.startedAt = new Date().toISOString();
        node.completedAt = new Date().toISOString();
      }
    }
  }
}

function seedGraphFromTaskStatus(
  graph: PipelineGraph,
  profile: import('./types.js').PipelineProfile,
  status: import('./types.js').TaskStatus,
): void {
  const phaseOrder = ['implementing', 'verifying', 'reviewing', 'evaluating', 'closing'] as const;
  const phaseToNode: Record<string, string> = {
    implementing: 'implement_0',
    verifying: 'verify_0',
    reviewing: 'review_0',
    evaluating: 'review_0',
    closing: 'close',
  };

  // Scout has no dedicated TaskStatus — when we resume past `active`, the
  // scout phase already ran (or was skipped because the profile didn't
  // include it). Mark scout_0 completed so its outgoing edge to implement_0
  // is satisfied during resume.
  if (status !== 'active' && PROFILE_PHASES[profile].includes('scout')) {
    const scoutNode = graph.nodes.get('scout_0');
    if (scoutNode && scoutNode.state === 'pending') {
      scoutNode.state = 'completed';
      scoutNode.startedAt = new Date().toISOString();
      scoutNode.completedAt = new Date().toISOString();
    }
  }

  for (const phase of phaseOrder) {
    if (phase === status) break;
    const nodeId = phaseToNode[phase];
    if (!nodeId) continue;
    if (phase === 'verifying' && !PROFILE_PHASES[profile].includes('verify')) continue;
    const node = graph.nodes.get(nodeId);
    if (node && node.state === 'pending') {
      node.state = 'completed';
      node.startedAt = new Date().toISOString();
      node.completedAt = new Date().toISOString();
    }
  }
}

function seedPendingRevision(graph: PipelineGraph, revision: RevisionRequest): void {
  const sourceCycle = (revision.cycle ?? 1) - 1;
  const sourcePhase = revision.source === 'reviewer' ? 'review' : 'verify';
  const sourceNode = graph.nodes.get(`${sourcePhase}_${sourceCycle}`);
  if (sourceNode) {
    sourceNode.result = {
      status: 'completed',
      summary: revision.summary,
      artifacts: {
        commit: null,
        filesChanged: revision.suggestedFocus,
        testsPassed: null,
        screenshotUrls: [],
        evidenceMarkers: [],
        prUrl: null,
        prNumber: null,
      },
      rubric: {
        role: revision.source === 'reviewer' ? 'reviewer' : 'verifier',
        categories: revision.failedCategories,
      },
      error: null,
    };
  }
}

async function handleFailure(
  notifier: Notifier,
  config: PipelineConfig,
  agent: AgentName,
  result: AgentResult,
  options: string[],
): Promise<string> {
  const errorMsg = result.error ?? result.summary ?? 'unknown error';
  const prompt = `${agent} failed: ${errorMsg}`;
  return notifier.askUser(prompt, options);
}
