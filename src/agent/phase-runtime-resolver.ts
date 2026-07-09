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
 * The resolver also supports a `--pipeline-mode` flag:
 *   - `single`: forces all phases to use the single detected runtime
 *   - `multi`: allows per-phase runtime dispatch (default behavior)
 */

import type { RuntimeName, PipelinePhase, RuntimeProfile } from '../types.js';
import { isValidRuntimeName } from './adapters/registry.js';

/** Resolved runtime configuration for a single phase. */
export interface PhaseRuntimeConfig {
  runtime: RuntimeName;
  model?: string;
  /**
   * Pool/session key: the profile name when a profile resolved this phase,
   * otherwise the runtime name. Distinct profiles on the same runtime keep
   * separate adapter instances and sessions.
   */
  key: string;
  /** Environment overrides from the resolved profile. */
  env?: Record<string, string>;
  /** Reasoning effort for runtimes that support it. */
  reasoningEffort?: string;
}

/** Per-phase runtime configuration entry in config.json. */
export interface PhaseRuntimeEntry {
  runtime?: string;
  model?: string;
  /** Name of a `runtimeProfiles` entry; mutually exclusive with `runtime`. */
  profile?: string;
  /** Reasoning effort for runtimes that support it. */
  reasoningEffort?: string;
}

/** Pipeline execution mode. */
export type PipelineExecutionMode = 'single' | 'multi';

/** Phases that support per-phase runtime overrides via CLI flags. */
export const OVERRIDABLE_PHASES = ['scout', 'implement', 'verify', 'review'] as const;
export type OverridablePhase = (typeof OVERRIDABLE_PHASES)[number];

/**
 * Resolve the runtime adapter for a given pipeline phase.
 *
 * Precedence (highest to lowest):
 *   1. CLI flag override (`cliOverrides[phase]`)
 *   2. Config `phaseRuntimes[phase]` entry
 *   3. Auto-detected runtime (when in single mode or only one non-pi runtime available)
 *   4. `defaultRuntime` from config
 *   5. `'pi'` fallback
 *
 * @param phase            Current pipeline phase
 * @param cliOverrides     Per-phase runtime overrides from CLI flags
 * @param configPhaseRuntimes  Per-phase config from config.json `phaseRuntimes`
 * @param detectedRuntimes Available runtimes from auto-detection
 * @param defaultRuntime   Default runtime from config.json `defaultRuntime`
 * @param mode             Pipeline execution mode ('single' | 'multi')
 */
export function resolvePhaseRuntime(
  phase: PipelinePhase,
  cliOverrides: Partial<Record<OverridablePhase, string>>,
  configPhaseRuntimes: Partial<Record<string, PhaseRuntimeEntry>>,
  detectedRuntimes: RuntimeName[],
  defaultRuntime?: RuntimeName,
  mode?: PipelineExecutionMode,
  profiles: Record<string, RuntimeProfile> = {},
): PhaseRuntimeConfig {
  // Layer 1: CLI flag override (only for overridable phases). Accepts a
  // runtime name or a profile key.
  const cliOverride = isOverridablePhase(phase) ? cliOverrides[phase] : undefined;
  if (cliOverride) {
    const resolved = expandName(cliOverride, profiles);
    if (!resolved) {
      throw new Error(
        `Unknown runtime or profile "${cliOverride}" for --${phase}-runtime. ` +
          `Known profiles: ${Object.keys(profiles).join(', ') || '(none)'}`,
      );
    }
    return resolved;
  }

  // Single mode: use one detected runtime for all phases
  if (mode === 'single') {
    const runtime = pickSingleRuntime(detectedRuntimes, defaultRuntime);
    return { runtime, key: runtime };
  }

  // Layer 2: Config phaseRuntimes — either an inline `{runtime, model?}`
  // entry or a `{profile}` reference into `runtimeProfiles`. A dangling
  // profile reference is a config error and must surface, not silently fall
  // through to `pi` (same contract as the CLI override path above).
  const configEntry = configPhaseRuntimes[phase];
  if (configEntry?.profile) {
    const profile = profiles[configEntry.profile];
    if (!profile || !isValidRuntimeName(profile.runtime)) {
      throw new Error(
        `phaseRuntimes.${phase} references unknown or invalid profile "${configEntry.profile}". ` +
          `Known profiles: ${Object.keys(profiles).join(', ') || '(none)'}`,
      );
    }
    return {
      runtime: profile.runtime,
      model: configEntry.model ?? profile.model,
      key: configEntry.profile,
      env: profile.env,
      reasoningEffort: configEntry.reasoningEffort ?? profile.reasoningEffort,
    };
  }
  if (configEntry?.runtime && isValidRuntimeName(configEntry.runtime)) {
    return {
      runtime: configEntry.runtime,
      model: configEntry.model,
      key: configEntry.runtime,
      reasoningEffort: configEntry.reasoningEffort,
    };
  }

  // Layer 3: Auto-detect — if only one non-pi runtime is available, use it
  const nonPiRuntimes = detectedRuntimes.filter((r) => r !== 'pi');
  if (nonPiRuntimes.length === 1) {
    return { runtime: nonPiRuntimes[0]!, key: nonPiRuntimes[0]! };
  }

  // Layer 4: defaultRuntime from config
  if (defaultRuntime) {
    return { runtime: defaultRuntime, key: defaultRuntime };
  }

  // Layer 5: ultimate fallback
  return { runtime: 'pi', key: 'pi' };
}

/**
 * Expand a CLI-supplied name into a resolved config: a plain runtime name
 * maps to itself; otherwise the name is looked up in `runtimeProfiles`.
 * Returns null when the name is neither.
 */
function expandName(name: string, profiles: Record<string, RuntimeProfile>): PhaseRuntimeConfig | null {
  if (isValidRuntimeName(name)) {
    return { runtime: name, key: name };
  }
  const profile = profiles[name];
  if (profile && isValidRuntimeName(profile.runtime)) {
    return {
      runtime: profile.runtime,
      model: profile.model,
      key: name,
      env: profile.env,
      reasoningEffort: profile.reasoningEffort,
    };
  }
  return null;
}

/**
 * Pick the best runtime for single mode.
 *
 * Prefers the first non-pi detected runtime; falls back to defaultRuntime or 'pi'.
 */
function pickSingleRuntime(detectedRuntimes: RuntimeName[], defaultRuntime?: RuntimeName): RuntimeName {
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
  cliOverrides: Partial<Record<OverridablePhase, string>>,
  configPhaseRuntimes: Partial<Record<string, PhaseRuntimeEntry>>,
  detectedRuntimes: RuntimeName[],
  defaultRuntime?: RuntimeName,
  mode?: PipelineExecutionMode,
  profiles: Record<string, RuntimeProfile> = {},
): Map<PipelinePhase, PhaseRuntimeConfig> {
  const result = new Map<PipelinePhase, PhaseRuntimeConfig>();
  for (const phase of phases) {
    result.set(
      phase,
      resolvePhaseRuntime(phase, cliOverrides, configPhaseRuntimes, detectedRuntimes, defaultRuntime, mode, profiles),
    );
  }
  return result;
}
