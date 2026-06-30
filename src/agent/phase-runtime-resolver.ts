/**
 * Per-phase runtime resolution with layered precedence.
 *
 * Each pipeline phase can use a different runtime adapter. The resolver
 * applies a strict precedence chain:
 *
 *   1. CLI flag override (e.g., `--scout-runtime claude-sdk`)
 *   2. `phaseRuntimes` from config.json
 *   3. First auto-detected runtime (when only one non-pi runtime is available)
 *   4. `defaultRuntime` from config.json
 *   5. `'pi'` as the ultimate fallback
 *
 * The resolver also supports a `--mode` flag:
 *   - `native`: forces all phases to use the single detected runtime
 *   - `multi`: allows per-phase runtime dispatch (default behavior)
 */

import type { RuntimeName, PipelinePhase } from '../types.js';
import { isValidRuntimeName } from './adapters/registry.js';

/** Resolved runtime configuration for a single phase. */
export interface PhaseRuntimeConfig {
  runtime: RuntimeName;
  model?: string;
}

/** Per-phase runtime configuration entry in config.json. */
export interface PhaseRuntimeEntry {
  runtime: string;
  model?: string;
}

/** Pipeline execution mode. */
export type PipelineExecutionMode = 'native' | 'multi';

/** Phases that support per-phase runtime overrides via CLI flags. */
export const OVERRIDABLE_PHASES = ['scout', 'implement', 'verify', 'review'] as const;
export type OverridablePhase = (typeof OVERRIDABLE_PHASES)[number];

/**
 * Resolve the runtime adapter for a given pipeline phase.
 *
 * Precedence (highest to lowest):
 *   1. CLI flag override (`cliOverrides[phase]`)
 *   2. Config `phaseRuntimes[phase]` entry
 *   3. Auto-detected runtime (when in native mode or only one non-pi runtime available)
 *   4. `defaultRuntime` from config
 *   5. `'pi'` fallback
 *
 * @param phase            Current pipeline phase
 * @param cliOverrides     Per-phase runtime overrides from CLI flags
 * @param configPhaseRuntimes  Per-phase config from config.json `phaseRuntimes`
 * @param detectedRuntimes Available runtimes from auto-detection
 * @param defaultRuntime   Default runtime from config.json `defaultRuntime`
 * @param mode             Pipeline execution mode ('native' | 'multi')
 */
export function resolvePhaseRuntime(
  phase: PipelinePhase,
  cliOverrides: Partial<Record<OverridablePhase, RuntimeName>>,
  configPhaseRuntimes: Partial<Record<string, PhaseRuntimeEntry>>,
  detectedRuntimes: RuntimeName[],
  defaultRuntime?: RuntimeName,
  mode?: PipelineExecutionMode,
): PhaseRuntimeConfig {
  // Layer 1: CLI flag override (only for overridable phases)
  if (isOverridablePhase(phase) && cliOverrides[phase]) {
    return { runtime: cliOverrides[phase]! };
  }

  // Native mode: use single detected runtime for all phases
  if (mode === 'native') {
    const nativeRuntime = pickNativeRuntime(detectedRuntimes, defaultRuntime);
    return { runtime: nativeRuntime };
  }

  // Layer 2: Config phaseRuntimes
  const configEntry = configPhaseRuntimes[phase];
  if (configEntry && isValidRuntimeName(configEntry.runtime)) {
    return {
      runtime: configEntry.runtime as RuntimeName,
      model: configEntry.model,
    };
  }

  // Layer 3: Auto-detect — if only one non-pi runtime is available, use it
  const nonPiRuntimes = detectedRuntimes.filter((r) => r !== 'pi');
  if (nonPiRuntimes.length === 1) {
    return { runtime: nonPiRuntimes[0]! };
  }

  // Layer 4: defaultRuntime from config
  if (defaultRuntime) {
    return { runtime: defaultRuntime };
  }

  // Layer 5: ultimate fallback
  return { runtime: 'pi' };
}

/**
 * Pick the best single runtime for native mode.
 *
 * Prefers the first non-pi detected runtime; falls back to defaultRuntime or 'pi'.
 */
function pickNativeRuntime(
  detectedRuntimes: RuntimeName[],
  defaultRuntime?: RuntimeName,
): RuntimeName {
  const nonPi = detectedRuntimes.filter((r) => r !== 'pi');
  if (nonPi.length > 0) return nonPi[0]!;
  return defaultRuntime ?? 'pi';
}

/** Type guard for overridable phase names. */
function isOverridablePhase(phase: PipelinePhase): phase is OverridablePhase {
  return (OVERRIDABLE_PHASES as readonly string[]).includes(phase);
}

/**
 * Resolve runtime for all applicable phases at once.
 *
 * Convenience wrapper around `resolvePhaseRuntime()` that returns a
 * map of phase → resolved config. Useful for diagnostics and logging.
 */
export function resolveAllPhaseRuntimes(
  phases: PipelinePhase[],
  cliOverrides: Partial<Record<OverridablePhase, RuntimeName>>,
  configPhaseRuntimes: Partial<Record<string, PhaseRuntimeEntry>>,
  detectedRuntimes: RuntimeName[],
  defaultRuntime?: RuntimeName,
  mode?: PipelineExecutionMode,
): Map<PipelinePhase, PhaseRuntimeConfig> {
  const result = new Map<PipelinePhase, PhaseRuntimeConfig>();
  for (const phase of phases) {
    result.set(
      phase,
      resolvePhaseRuntime(phase, cliOverrides, configPhaseRuntimes, detectedRuntimes, defaultRuntime, mode),
    );
  }
  return result;
}
