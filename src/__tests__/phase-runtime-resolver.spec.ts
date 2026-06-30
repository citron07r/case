import { describe, it, expect } from 'bun:test';
import {
  resolvePhaseRuntime,
  resolveAllPhaseRuntimes,
  OVERRIDABLE_PHASES,
} from '../agent/phase-runtime-resolver.js';
import type { RuntimeName, PipelinePhase } from '../types.js';

describe('resolvePhaseRuntime', () => {
  // --- Layer 1: CLI flag override ---

  it('CLI flag override wins over everything', () => {
    const result = resolvePhaseRuntime(
      'scout',
      { scout: 'claude-sdk' },
      { scout: { runtime: 'junie' } },
      ['pi', 'claude-sdk', 'junie'],
      'codex',
      'multi',
    );
    expect(result.runtime).toBe('claude-sdk');
  });

  it('CLI flag override works for implement phase', () => {
    const result = resolvePhaseRuntime(
      'implement',
      { implement: 'junie' },
      {},
      ['pi'],
    );
    expect(result.runtime).toBe('junie');
  });

  it('CLI flag override works for verify phase', () => {
    const result = resolvePhaseRuntime(
      'verify',
      { verify: 'codex' },
      {},
      ['pi'],
    );
    expect(result.runtime).toBe('codex');
  });

  it('CLI flag override works for review phase', () => {
    const result = resolvePhaseRuntime(
      'review',
      { review: 'claude-code' },
      {},
      ['pi'],
    );
    expect(result.runtime).toBe('claude-code');
  });

  it('CLI flag does not apply to non-overridable phases (close)', () => {
    // close is not an overridable phase — CLI overrides should be ignored
    const result = resolvePhaseRuntime(
      'close',
      { scout: 'claude-sdk' } as any,
      {},
      ['pi'],
      'junie',
    );
    expect(result.runtime).toBe('junie');
  });

  it('CLI flag does not apply to non-overridable phases (retrospective)', () => {
    const result = resolvePhaseRuntime(
      'retrospective',
      {},
      {},
      ['pi'],
      'codex',
    );
    expect(result.runtime).toBe('codex');
  });

  // --- Layer 2: Config phaseRuntimes ---

  it('config phaseRuntimes wins when no CLI flag', () => {
    const result = resolvePhaseRuntime(
      'scout',
      {},
      { scout: { runtime: 'claude-sdk', model: 'claude-haiku-4-5' } },
      ['pi', 'claude-sdk'],
    );
    expect(result.runtime).toBe('claude-sdk');
    expect(result.model).toBe('claude-haiku-4-5');
  });

  it('config phaseRuntimes applies to non-overridable phases', () => {
    const result = resolvePhaseRuntime(
      'close',
      {},
      { close: { runtime: 'junie' } },
      ['pi', 'junie'],
    );
    expect(result.runtime).toBe('junie');
  });

  it('config phaseRuntimes ignores invalid runtime names', () => {
    const result = resolvePhaseRuntime(
      'scout',
      {},
      { scout: { runtime: 'invalid-thing' } },
      ['pi'],
      'codex',
    );
    // Should fall through to layer 4 (defaultRuntime)
    expect(result.runtime).toBe('codex');
  });

  it('config phaseRuntimes model is optional', () => {
    const result = resolvePhaseRuntime(
      'implement',
      {},
      { implement: { runtime: 'junie' } },
      ['pi', 'junie'],
    );
    expect(result.runtime).toBe('junie');
    expect(result.model).toBeUndefined();
  });

  // --- Layer 3: Auto-detect single non-pi runtime ---

  it('auto-selects single non-pi runtime when no config', () => {
    const result = resolvePhaseRuntime(
      'scout',
      {},
      {},
      ['pi', 'claude-code'],
    );
    expect(result.runtime).toBe('claude-code');
  });

  it('does not auto-select when multiple non-pi runtimes are detected', () => {
    const result = resolvePhaseRuntime(
      'scout',
      {},
      {},
      ['pi', 'claude-code', 'junie'],
    );
    // Falls through to layer 5 (pi fallback)
    expect(result.runtime).toBe('pi');
  });

  it('does not auto-select when only pi is detected', () => {
    const result = resolvePhaseRuntime(
      'scout',
      {},
      {},
      ['pi'],
    );
    expect(result.runtime).toBe('pi');
  });

  // --- Layer 4: defaultRuntime ---

  it('defaultRuntime wins when multiple runtimes detected and no config', () => {
    const result = resolvePhaseRuntime(
      'scout',
      {},
      {},
      ['pi', 'claude-code', 'junie'],
      'claude-code',
    );
    expect(result.runtime).toBe('claude-code');
  });

  // --- Layer 5: ultimate fallback ---

  it('falls back to pi when nothing else matches', () => {
    const result = resolvePhaseRuntime(
      'scout',
      {},
      {},
      ['pi'],
    );
    expect(result.runtime).toBe('pi');
  });

  it('falls back to pi with empty detected runtimes (edge case)', () => {
    const result = resolvePhaseRuntime(
      'scout',
      {},
      {},
      [],
    );
    expect(result.runtime).toBe('pi');
  });

  // --- Native mode ---

  it('native mode uses detected non-pi runtime for all phases', () => {
    const detected: RuntimeName[] = ['pi', 'claude-code'];

    const scout = resolvePhaseRuntime('scout', {}, {}, detected, undefined, 'native');
    const implement = resolvePhaseRuntime('implement', {}, {}, detected, undefined, 'native');
    const verify = resolvePhaseRuntime('verify', {}, {}, detected, undefined, 'native');

    expect(scout.runtime).toBe('claude-code');
    expect(implement.runtime).toBe('claude-code');
    expect(verify.runtime).toBe('claude-code');
  });

  it('native mode falls back to defaultRuntime when only pi detected', () => {
    const result = resolvePhaseRuntime(
      'scout',
      {},
      {},
      ['pi'],
      'junie',
      'native',
    );
    expect(result.runtime).toBe('junie');
  });

  it('native mode falls back to pi when nothing else available', () => {
    const result = resolvePhaseRuntime(
      'scout',
      {},
      {},
      ['pi'],
      undefined,
      'native',
    );
    expect(result.runtime).toBe('pi');
  });

  it('CLI flag still overrides even in native mode', () => {
    const result = resolvePhaseRuntime(
      'scout',
      { scout: 'claude-sdk' },
      {},
      ['pi', 'claude-code'],
      undefined,
      'native',
    );
    expect(result.runtime).toBe('claude-sdk');
  });

  it('native mode ignores config phaseRuntimes', () => {
    const result = resolvePhaseRuntime(
      'scout',
      {},
      { scout: { runtime: 'junie', model: 'custom-model' } },
      ['pi', 'claude-code'],
      undefined,
      'native',
    );
    // Native mode should skip phaseRuntimes config and use detected runtime
    expect(result.runtime).toBe('claude-code');
    expect(result.model).toBeUndefined();
  });

  // --- Multi mode (explicit) ---

  it('multi mode behaves the same as default (no mode)', () => {
    const withMode = resolvePhaseRuntime(
      'scout',
      {},
      { scout: { runtime: 'claude-sdk' } },
      ['pi', 'claude-sdk'],
      undefined,
      'multi',
    );
    const noMode = resolvePhaseRuntime(
      'scout',
      {},
      { scout: { runtime: 'claude-sdk' } },
      ['pi', 'claude-sdk'],
    );
    expect(withMode.runtime).toBe(noMode.runtime);
  });

  // --- Precedence integration ---

  it('full precedence chain: layer 2 beats layer 3', () => {
    const result = resolvePhaseRuntime(
      'scout',
      {},
      { scout: { runtime: 'junie' } },
      ['pi', 'claude-code'], // single non-pi detected
    );
    // Config should win over auto-detect
    expect(result.runtime).toBe('junie');
  });

  it('full precedence chain: layer 3 beats layer 4', () => {
    const result = resolvePhaseRuntime(
      'scout',
      {},
      {},
      ['pi', 'claude-code'], // single non-pi detected
      'junie', // defaultRuntime
    );
    // Auto-detect (single non-pi) should win over defaultRuntime
    expect(result.runtime).toBe('claude-code');
  });

  it('full precedence chain: layer 4 beats layer 5', () => {
    const result = resolvePhaseRuntime(
      'scout',
      {},
      {},
      ['pi', 'claude-code', 'junie'], // multiple non-pi: no auto-select
      'codex', // defaultRuntime
    );
    expect(result.runtime).toBe('codex');
  });
});

describe('OVERRIDABLE_PHASES', () => {
  it('contains exactly scout, implement, verify, review', () => {
    expect([...OVERRIDABLE_PHASES]).toEqual(['scout', 'implement', 'verify', 'review']);
  });
});

describe('resolveAllPhaseRuntimes', () => {
  it('resolves all phases at once', () => {
    const phases: PipelinePhase[] = ['scout', 'implement', 'verify', 'review'];
    const result = resolveAllPhaseRuntimes(
      phases,
      { scout: 'claude-sdk' },
      { implement: { runtime: 'junie' } },
      ['pi', 'claude-sdk', 'junie'],
      'codex',
    );

    expect(result.get('scout')!.runtime).toBe('claude-sdk'); // CLI override
    expect(result.get('implement')!.runtime).toBe('junie'); // config
    expect(result.get('verify')!.runtime).toBe('codex'); // defaultRuntime (multiple non-pi detected)
    expect(result.get('review')!.runtime).toBe('codex'); // defaultRuntime
  });

  it('returns a map with an entry for each phase', () => {
    const phases: PipelinePhase[] = ['scout', 'implement', 'close', 'retrospective'];
    const result = resolveAllPhaseRuntimes(phases, {}, {}, ['pi']);

    expect(result.size).toBe(4);
    for (const phase of phases) {
      expect(result.has(phase)).toBe(true);
    }
  });
});
