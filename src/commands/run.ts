import { parseArgs } from 'node:util';
import { buildPipelineConfig } from '../config.js';
import { runPipeline } from '../pipeline.js';
import { runCliOrchestrator } from '../entry/cli-orchestrator.js';
import { runPipelineIsolated } from '../worktree/isolation.js';
import { createLogger } from '../util/logger.js';
import { resolvePackageRoot } from '../paths.js';
import type { PipelineMode, RuntimeName } from '../types.js';
import { isValidRuntimeName, RUNTIME_NAMES } from '../agent/adapters/registry.js';
import type { PipelineExecutionMode, OverridablePhase } from '../agent/phase-runtime-resolver.js';

const log = createLogger();

export const description = 'Run the agent pipeline (default)';

/**
 * Handler for `case run` (also the default when no verb is supplied).
 *
 * Mirrors the original inline dispatch in src/index.ts before Phase 2 — kept
 * intact for back-compat with existing `ca` invocations. Parses its own argv
 * slice via `parseArgs` so the router stays verb-agnostic.
 */
export async function handler(argv: string[]): Promise<number> {
  if (argv.includes('--help') || argv.includes('-h')) {
    printRunHelp();
    return 0;
  }

  const { values, positionals } = parseArgs({
    args: argv,
    options: {
      task: { type: 'string', short: 't' },
      mode: { type: 'string', short: 'm' },
      runtime: { type: 'string', short: 'r' },
      agent: { type: 'boolean' },
      model: { type: 'string' },
      'dry-run': { type: 'boolean' },
      fresh: { type: 'boolean' },
      tui: { type: 'boolean' },
      'scout-runtime': { type: 'string' },
      'implement-runtime': { type: 'string' },
      'verify-runtime': { type: 'string' },
      'review-runtime': { type: 'string' },
      'pipeline-mode': { type: 'string' },
      isolated: { type: 'boolean' },
    },
    allowPositionals: true,
    strict: false,
  });

  // --model flag: override model for all agents in this run
  if (values.model) {
    process.env.CASE_MODEL_OVERRIDE = values.model as string;
  }

  if (values.agent) {
    const argument = positionals[0];
    const caseRoot = resolvePackageRoot();

    try {
      // Imported lazily: the orchestrator session pulls in `pi-coding-agent`,
      // which the non-interactive run path (the common case, incl. --runtime
      // claude-sdk) should not need to load.
      const { startOrchestratorSession } = await import('../agent/orchestrator-session.js');
      await startOrchestratorSession({
        caseRoot,
        argument: argument || undefined,
        mode: 'attended',
      });
      return 0;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      log.error('orchestrator session crashed', { error: msg });
      process.stderr.write(`Fatal: ${msg}\n`);
      return 1;
    }
  }

  if (values.task) {
    // Explicit --task flag: existing pipeline-only flow
    return runTaskFlow(values);
  }

  // Positional argument routing: number, Linear ID, or freeform text
  const argument = positionals[0];

  const mode = values.mode as PipelineMode | undefined;
  if (mode && mode !== 'attended' && mode !== 'unattended') {
    process.stderr.write('Error: --mode must be "attended" or "unattended"\n');
    return 1;
  }

  const runtimeName = resolveRuntimeFlag(values.runtime as string | undefined);
  if (runtimeName === false) return 1;

  const phaseRuntimeOverrides = resolvePhaseRuntimeFlags(values);

  const pipelineMode = resolvePipelineModeFlag(values['pipeline-mode'] as string | undefined);
  if (pipelineMode === false) return 1;

  const caseRoot = resolvePackageRoot();

  // Suppress structured JSON logs for interactive CLI use
  process.env.CASE_QUIET = '1';

  try {
    await runCliOrchestrator({
      argument: argument || undefined,
      mode: mode ?? 'attended',
      dryRun: (values['dry-run'] as boolean) ?? false,
      fresh: (values.fresh as boolean) ?? false,
      caseRoot,
      renderer: values.tui ? 'tui' : undefined,
      runtimeName: runtimeName ?? undefined,
      phaseRuntimeOverrides: phaseRuntimeOverrides ?? undefined,
      pipelineMode: pipelineMode ?? undefined,
      isolated: (values.isolated as boolean) ?? false,
    });
    return 0;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    log.error('cli orchestrator crashed', { error: msg });
    process.stderr.write(`Fatal: ${msg}\n`);
    return 1;
  }
}

function printRunHelp(): void {
  const text = `Usage: ca run [options] [issue]
       ca [issue]
       ca --agent [issue]

Run the agent pipeline for a GitHub or Linear issue.

Options:
  --task, -t <file>       Run an existing task JSON file directly
  --agent                 Start an interactive steering session
  --runtime, -r <name>    Runtime adapter: ${RUNTIME_NAMES.join(', ')} (default: pi)
  --model <model>         Override model for all agents in this run
  --mode, -m <mode>       "attended" (default) or "unattended"
  --dry-run               Validate without spawning agents
  --fresh                 Ignore existing task state and start clean
  --tui                   Launch full-screen TUI mode
  --scout-runtime <name>      Override runtime (or profile) for the scout phase
  --implement-runtime <name>  Override runtime (or profile) for the implement phase
  --verify-runtime <name>     Override runtime (or profile) for the verify phase
  --review-runtime <name>     Override runtime (or profile) for the review phase
  --pipeline-mode <mode>      "single" (one runtime for all phases) or "multi" (per-phase dispatch)

  Per-phase flags accept a runtime name or a "runtimeProfiles" key from
  config.json — a profile pins a runtime + model + env (API key / OAuth home),
  so the same runtime can serve several agents with different credentials.
  Runtimes verified end-to-end: pi, claude-code, codex, droid, antigravity.
  Experimental (docs-based, unverified locally): junie, cursor, gemini, gemini-sdk, openai-sdk.
  gemini has no headless session resume — each phase starts a fresh session.
  --isolated                  Run the pipeline in a dedicated git worktree (concurrent-safe)
  --help, -h              Show this help
`;
  process.stdout.write(text);
}

async function runTaskFlow(values: Record<string, unknown>): Promise<number> {
  const taskPath = values.task as string;
  if (!(await Bun.file(taskPath).exists())) {
    process.stderr.write(`Error: task file not found: ${taskPath}\n`);
    return 1;
  }

  const mode = values.mode as PipelineMode | undefined;
  if (mode && mode !== 'attended' && mode !== 'unattended') {
    process.stderr.write('Error: --mode must be "attended" or "unattended"\n');
    return 1;
  }

  const runtimeName = resolveRuntimeFlag(values.runtime as string | undefined);
  if (runtimeName === false) return 1;

  const phaseRuntimeOverrides = resolvePhaseRuntimeFlags(values);

  const pipelineMode = resolvePipelineModeFlag(values['pipeline-mode'] as string | undefined);
  if (pipelineMode === false) return 1;

  try {
    const config = await buildPipelineConfig({
      taskJsonPath: taskPath,
      mode,
      dryRun: values['dry-run'] as boolean | undefined,
      runtimeName: runtimeName ?? undefined,
      phaseRuntimeOverrides: phaseRuntimeOverrides ?? undefined,
      pipelineMode: pipelineMode ?? undefined,
    });

    if (values.tui) {
      config.renderer = 'tui';
    }

    if ((values.isolated as boolean) ?? false) {
      await runPipelineIsolated(config, { repoPath: config.repoPath, renderer: config.renderer });
    } else {
      await runPipeline(config);
    }
    return 0;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    log.error('pipeline crashed', { error: msg });
    process.stderr.write(`Fatal: ${msg}\n`);
    return 1;
  }
}

/**
 * Validate the --runtime flag value.
 * Returns the validated RuntimeName, null if not provided, or false on validation error.
 */
function resolveRuntimeFlag(raw: string | undefined): RuntimeName | null | false {
  if (!raw) return null;
  if (!isValidRuntimeName(raw)) {
    process.stderr.write(`Error: --runtime must be one of: ${RUNTIME_NAMES.join(', ')}\n`);
    return false;
  }
  return raw;
}

/**
 * Collect per-phase runtime override flags. A value may be a runtime name or
 * a `runtimeProfiles` key from config.json — profile keys are validated at
 * dispatch time by the phase runtime resolver (config is not loaded yet here).
 * Returns the overrides map, or null if none provided.
 */
function resolvePhaseRuntimeFlags(values: Record<string, unknown>): Partial<Record<OverridablePhase, string>> | null {
  const phases: OverridablePhase[] = ['scout', 'implement', 'verify', 'review'];
  const overrides: Partial<Record<OverridablePhase, string>> = {};
  let hasAny = false;

  for (const phase of phases) {
    const raw = values[`${phase}-runtime`] as string | undefined;
    if (raw) {
      overrides[phase] = raw;
      hasAny = true;
    }
  }

  return hasAny ? overrides : null;
}

/**
 * Validate the --pipeline-mode flag value.
 * Returns the validated mode, null if not provided, or false on validation error.
 */
function resolvePipelineModeFlag(raw: string | undefined): PipelineExecutionMode | null | false {
  if (!raw) return null;
  // 'native' is a deprecated alias for 'single' — it predates the
  // `ca setup --mode native` templates and the overloaded name confused both.
  if (raw === 'native') {
    process.stderr.write('Warning: --pipeline-mode native is deprecated; use "single"\n');
    return 'single';
  }
  if (raw !== 'single' && raw !== 'multi') {
    process.stderr.write('Error: --pipeline-mode must be "single" or "multi"\n');
    return false;
  }
  return raw;
}
