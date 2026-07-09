import { describe, it, expect, beforeEach, afterAll } from 'bun:test';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import {
  CliRuntimeAdapter,
  policyForAgent,
  extractSessionId,
  unwrapCliJsonOutput,
  resolveProfileEnv,
} from '../agent/adapters/cli-base-adapter.js';
import type { SpawnAgentOptions } from '../types.js';
import type { WorkspacePolicy } from '../agent/runtime.js';

// --- Concrete test subclass ---

class TestCliAdapter extends CliRuntimeAdapter {
  getCommand(): string {
    return 'echo';
  }

  buildArgs(prompt: string, _systemPrompt: string, _options: SpawnAgentOptions, _policy: WorkspacePolicy): string[] {
    // echo outputs the prompt text to stdout
    return [prompt];
  }
}

// --- Fixtures ---

const tempDir = join(process.env.TMPDIR ?? '/tmp', `case-cli-adapter-test-${Date.now()}`);
const cwdDir = join(tempDir, 'repo');
const packageRoot = join(tempDir, 'pkg');

function makeOptions(overrides: Partial<SpawnAgentOptions> = {}): SpawnAgentOptions {
  return {
    prompt: 'test prompt',
    cwd: cwdDir,
    agentName: 'scout',
    packageRoot,
    dataDir: join(cwdDir, '.case'),
    timeout: 10_000,
    ...overrides,
  };
}

describe('policyForAgent', () => {
  it('returns mutable for implementer', () => {
    expect(policyForAgent('implementer')).toBe('mutable');
  });

  it('returns mutable for retrospective', () => {
    expect(policyForAgent('retrospective')).toBe('mutable');
  });

  it('returns read-only for scout', () => {
    expect(policyForAgent('scout')).toBe('read-only');
  });

  it('returns read-only for verifier', () => {
    expect(policyForAgent('verifier')).toBe('read-only');
  });

  it('returns read-only for reviewer', () => {
    expect(policyForAgent('reviewer')).toBe('read-only');
  });

  it('returns read-only for closer', () => {
    expect(policyForAgent('closer')).toBe('read-only');
  });

  it('returns read-only for unknown agent names', () => {
    expect(policyForAgent('unknown')).toBe('read-only');
  });
});

describe('CliRuntimeAdapter', () => {
  beforeEach(async () => {
    await mkdir(join(packageRoot, 'agents'), { recursive: true });
    await mkdir(cwdDir, { recursive: true });
    // Write a minimal agent prompt file
    await writeFile(
      join(packageRoot, 'agents/scout.md'),
      '---\nname: scout\n---\n\n# Scout\n\nYou are the scout agent.',
    );
    await writeFile(
      join(packageRoot, 'agents/implementer.md'),
      '---\nname: implementer\n---\n\n# Implementer\n\nYou are the implementer agent.',
    );
  });

  afterAll(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  describe('createTools', () => {
    it('returns empty array — external CLIs own tooling', () => {
      const adapter = new TestCliAdapter();
      expect(adapter.createTools('scout', cwdDir)).toEqual([]);
    });

    it('returns empty array regardless of agent name', () => {
      const adapter = new TestCliAdapter();
      expect(adapter.createTools('implementer', cwdDir, 'mutable')).toEqual([]);
      expect(adapter.createTools('reviewer', cwdDir, 'read-only')).toEqual([]);
    });
  });

  describe('spawn', () => {
    it('spawns echo and captures stdout', async () => {
      const adapter = new TestCliAdapter();
      const result = await adapter.spawn(makeOptions({ prompt: 'hello world' }));
      // echo outputs the prompt; no AGENT_RESULT delimiter → synthetic failed
      expect(result.raw).toContain('hello world');
      expect(result.result.status).toBe('failed');
      expect(result.result.error).toContain('AGENT_RESULT start delimiter not found');
      expect(result.durationMs).toBeGreaterThanOrEqual(0);
    });

    it('parses AGENT_RESULT from stdout when present', async () => {
      const agentOutput =
        '<<<AGENT_RESULT\n' +
        '{"status":"completed","summary":"done","artifacts":{},"error":null}\n' +
        'AGENT_RESULT>>>';

      const adapter = new TestCliAdapter();
      const result = await adapter.spawn(makeOptions({ prompt: agentOutput }));
      expect(result.result.status).toBe('completed');
      expect(result.result.summary).toBe('done');
      expect(result.result.error).toBeNull();
    });

    it('returns structured failed result when AGENT_RESULT is missing', async () => {
      const adapter = new TestCliAdapter();
      const result = await adapter.spawn(makeOptions({ prompt: 'no result here' }));
      expect(result.result.status).toBe('failed');
      expect(result.result.error).toContain('start delimiter not found');
      expect(result.result.artifacts.commit).toBeNull();
      expect(result.result.artifacts.filesChanged).toEqual([]);
    });

    it('attaches stderr when AGENT_RESULT parsing fails (diagnostic visibility)', async () => {
      class StderrAdapter extends CliRuntimeAdapter {
        getCommand(): string {
          return 'bash';
        }

        buildArgs(): string[] {
          return ['-c', ["echo 'no delimiter here'", "echo 'auth failed: token expired' 1>&2", 'exit 1'].join('; ')];
        }
      }

      const adapter = new StderrAdapter();
      const result = await adapter.spawn(makeOptions());

      expect(result.result.status).toBe('failed');
      expect(result.result.error).toContain('AGENT_RESULT start delimiter not found');
      expect(result.result.error).toContain('auth failed: token expired');
      expect(result.result.error).toContain('CLI stderr:');
    });

    it('writes temporary AGENTS.md and cleans up after spawn', async () => {
      const adapter = new TestCliAdapter();
      const agentsPath = join(cwdDir, 'AGENTS.md');

      // Ensure no AGENTS.md before spawn
      expect(existsSync(agentsPath)).toBe(false);

      await adapter.spawn(makeOptions());

      // AGENTS.md should be cleaned up
      expect(existsSync(agentsPath)).toBe(false);
    });

    it('backs up existing AGENTS.md and restores it after spawn', async () => {
      const adapter = new TestCliAdapter();
      const agentsPath = join(cwdDir, 'AGENTS.md');
      const originalContent = '# Original AGENTS.md\n\nDo not remove me.';

      await writeFile(agentsPath, originalContent, 'utf-8');
      await adapter.spawn(makeOptions());

      // Original should be restored
      const restored = await readFile(agentsPath, 'utf-8');
      expect(restored).toBe(originalContent);
    });

    it('calls onHeartbeat during execution', async () => {
      const heartbeats: number[] = [];
      const adapter = new TestCliAdapter();
      await adapter.spawn(
        makeOptions({
          prompt: 'heartbeat test',
          onHeartbeat: (elapsed) => heartbeats.push(elapsed),
        }),
      );
      // echo produces output → at least one heartbeat from stdout chunk
      expect(heartbeats.length).toBeGreaterThanOrEqual(1);
      expect(heartbeats[0]).toBeGreaterThanOrEqual(0);
    });

    it('returns failed result when CLI binary is not found', async () => {
      class MissingBinaryAdapter extends CliRuntimeAdapter {
        getCommand(): string {
          return 'nonexistent-cli-tool-xyz-999';
        }
        buildArgs(): string[] {
          return [];
        }
      }

      const adapter = new MissingBinaryAdapter();
      const result = await adapter.spawn(makeOptions());
      expect(result.result.status).toBe('failed');
      expect(result.result.error).toContain('CLI agent spawn error');
      expect(result.result.error).toContain('nonexistent-cli-tool-xyz-999');
      expect(result.result.error).toContain('not installed or not on PATH');
    });

    it('handles non-zero exit code but still parses AGENT_RESULT', async () => {
      // Use a subclass that runs a command which exits non-zero but emits output
      class FailExitAdapter extends CliRuntimeAdapter {
        getCommand(): string {
          return 'bash';
        }
        buildArgs(): string[] {
          return [
            '-c',
            'echo \'<<<AGENT_RESULT\n{"status":"completed","summary":"ok","artifacts":{},"error":null}\nAGENT_RESULT>>>\'; exit 1',
          ];
        }
      }

      const adapter = new FailExitAdapter();
      const result = await adapter.spawn(makeOptions());
      // Should still parse AGENT_RESULT despite non-zero exit
      expect(result.result.status).toBe('completed');
      expect(result.result.summary).toBe('ok');
    });
  });

  describe('abort', () => {
    it('does nothing when no active process', () => {
      const adapter = new TestCliAdapter();
      // Should not throw
      expect(() => adapter.abort()).not.toThrow();
    });

    it('kills active process on abort', async () => {
      // Use a long-running process we can abort
      class SlowAdapter extends CliRuntimeAdapter {
        getCommand(): string {
          return 'sleep';
        }
        buildArgs(): string[] {
          return ['60'];
        }
      }

      const adapter = new SlowAdapter();
      const spawnPromise = adapter.spawn(makeOptions({ timeout: 30_000 }));

      // Give the process a moment to start
      await new Promise((resolve) => setTimeout(resolve, 100));

      adapter.abort();

      const result = await spawnPromise;
      // After abort, the process is killed; since no AGENT_RESULT, parsing fails
      expect(result.result.status).toBe('failed');
      expect(result.durationMs).toBeLessThan(5_000);
    });
  });

  describe('timeout', () => {
    it('kills process after timeout and returns failed result', async () => {
      class SlowAdapter extends CliRuntimeAdapter {
        getCommand(): string {
          return 'sleep';
        }
        buildArgs(): string[] {
          return ['60'];
        }
      }

      const adapter = new SlowAdapter();
      const result = await adapter.spawn(makeOptions({ timeout: 200 }));
      expect(result.result.status).toBe('failed');
      expect(result.result.error).toContain('timed out');
    });
  });

  describe('buildInstructionContent', () => {
    it('combines system prompt and task prompt', () => {
      const adapter = new TestCliAdapter();
      // Access protected method through subclass
      const content = (adapter as any).buildInstructionContent('System prompt here', 'Task prompt here');
      expect(content).toContain('System prompt here');
      expect(content).toContain('Task prompt here');
      expect(content).toContain('---');
      expect(content).toContain('## Task');
    });
  });

  describe('supportsJsonOutput', () => {
    it('defaults to false in base class', () => {
      const adapter = new TestCliAdapter();
      expect(adapter.supportsJsonOutput).toBe(false);
    });

    it('can be overridden by subclass', () => {
      class JsonAdapter extends CliRuntimeAdapter {
        override readonly supportsJsonOutput = true;
        getCommand(): string {
          return 'echo';
        }
        buildArgs(): string[] {
          return ['{}'];
        }
      }
      const adapter = new JsonAdapter();
      expect(adapter.supportsJsonOutput).toBe(true);
    });
  });

  describe('spawn with supportsJsonOutput (JSON envelope unwrapping)', () => {
    it('unwraps JSON envelope and parses AGENT_RESULT from result field', async () => {
      const agentResultJson = JSON.stringify({
        status: 'completed',
        summary: 'Scout analysis done',
        artifacts: { commit: null, filesChanged: ['src/main.ts'], testsPassed: true },
        error: null,
      });
      const assistantText = `I analyzed the codebase.\n\n<<<AGENT_RESULT\n${agentResultJson}\nAGENT_RESULT>>>`;
      const envelope = JSON.stringify({
        type: 'result',
        session_id: 'cc-session-abc-123',
        result: assistantText,
        cost_usd: 0.05,
      });

      class JsonEnvelopeAdapter extends CliRuntimeAdapter {
        override readonly supportsJsonOutput = true;
        getCommand(): string {
          return 'bash';
        }
        buildArgs(): string[] {
          // printf to avoid echo interpretation of escape sequences
          return ['-c', `printf '%s' ${JSON.stringify(envelope)}`];
        }
      }

      const adapter = new JsonEnvelopeAdapter();
      const result = await adapter.spawn(makeOptions());

      expect(result.result.status).toBe('completed');
      expect(result.result.summary).toBe('Scout analysis done');
      expect(result.result.artifacts.filesChanged).toEqual(['src/main.ts']);
      expect(result.sessionId).toBe('cc-session-abc-123');
      // raw should contain the original JSON envelope
      expect(result.raw).toContain('cc-session-abc-123');
    });

    it('handles NDJSON streaming output with final result envelope', async () => {
      const agentResultJson = JSON.stringify({
        status: 'completed',
        summary: 'Done',
        artifacts: {},
        error: null,
      });
      const assistantText = `<<<AGENT_RESULT\n${agentResultJson}\nAGENT_RESULT>>>`;
      const line1 = JSON.stringify({ type: 'progress', content: 'thinking...' });
      const line2 = JSON.stringify({ type: 'result', session_id: 'ndjson-session-456', result: assistantText });

      class NdjsonAdapter extends CliRuntimeAdapter {
        override readonly supportsJsonOutput = true;
        getCommand(): string {
          return 'bash';
        }
        buildArgs(): string[] {
          // Use echo to produce actual newline-separated lines
          return ['-c', `echo '${line1.replace(/'/g, "'\\''")}'; echo '${line2.replace(/'/g, "'\\''")}'`];
        }
      }

      const adapter = new NdjsonAdapter();
      const result = await adapter.spawn(makeOptions());

      expect(result.result.status).toBe('completed');
      expect(result.result.summary).toBe('Done');
      expect(result.sessionId).toBe('ndjson-session-456');
    });

    it('falls back to raw stdout parsing when JSON has no result field', async () => {
      class NoResultFieldAdapter extends CliRuntimeAdapter {
        override readonly supportsJsonOutput = true;
        getCommand(): string {
          return 'bash';
        }
        buildArgs(): string[] {
          // Output is not a JSON envelope (no `result` field) — just raw text with AGENT_RESULT
          return [
            '-c',
            `printf '<<<AGENT_RESULT\n{"status":"completed","summary":"fallback","artifacts":{},"error":null}\nAGENT_RESULT>>>'`,
          ];
        }
      }

      const adapter = new NoResultFieldAdapter();
      const result = await adapter.spawn(makeOptions());

      // Falls back to raw stdout since no JSON envelope with `result` field
      expect(result.result.status).toBe('completed');
      expect(result.result.summary).toBe('fallback');
    });

    it('text-output adapters still parse AGENT_RESULT directly from stdout', async () => {
      // Verify backward compatibility: text-output adapters (supportsJsonOutput=false)
      // pass stdout directly to parseAgentResult without any envelope unwrapping
      class TextAdapter extends CliRuntimeAdapter {
        override readonly supportsJsonOutput = false;
        getCommand(): string {
          return 'bash';
        }
        buildArgs(): string[] {
          return [
            '-c',
            'printf \'<<<AGENT_RESULT\n{"status":"completed","summary":"text mode","artifacts":{},"error":null}\nAGENT_RESULT>>>\'',
          ];
        }
      }

      const adapter = new TextAdapter();
      const result = await adapter.spawn(makeOptions());

      expect(result.result.status).toBe('completed');
      expect(result.result.summary).toBe('text mode');
      expect(result.sessionId).toBeUndefined();
    });
  });
});

describe('extractSessionId', () => {
  it('returns undefined for empty string', () => {
    expect(extractSessionId('')).toBeUndefined();
  });

  it('returns undefined for non-JSON text', () => {
    expect(extractSessionId('hello world')).toBeUndefined();
  });

  it('extracts session_id from a single JSON object', () => {
    const json = JSON.stringify({ session_id: 'abc-123', result: 'ok' });
    expect(extractSessionId(json)).toBe('abc-123');
  });

  it('returns undefined when JSON has no session_id', () => {
    const json = JSON.stringify({ result: 'ok', status: 'done' });
    expect(extractSessionId(json)).toBeUndefined();
  });

  it('returns undefined when session_id is not a string', () => {
    const json = JSON.stringify({ session_id: 123 });
    expect(extractSessionId(json)).toBeUndefined();
  });

  it('returns undefined when session_id is empty string', () => {
    const json = JSON.stringify({ session_id: '' });
    expect(extractSessionId(json)).toBeUndefined();
  });

  it('extracts session_id from NDJSON (last object wins)', () => {
    const lines = [
      JSON.stringify({ type: 'start', session_id: 'first-id' }),
      JSON.stringify({ type: 'progress', data: 'working...' }),
      JSON.stringify({ type: 'end', session_id: 'final-id' }),
    ].join('\n');
    expect(extractSessionId(lines)).toBe('final-id');
  });

  it('handles mixed JSON and non-JSON lines', () => {
    const output = ['Starting agent...', JSON.stringify({ session_id: 'found-it' }), 'Done.'].join('\n');
    expect(extractSessionId(output)).toBe('found-it');
  });

  it('falls back to regex extraction', () => {
    const output = 'Some text with "session_id": "regex-match" embedded';
    expect(extractSessionId(output)).toBe('regex-match');
  });

  it('handles Claude Code JSON output format', () => {
    // Simulates Claude Code --output-format json
    const output = JSON.stringify({
      type: 'result',
      session_id: 'cc-session-uuid-456',
      result: 'Analysis complete.',
      cost_usd: 0.05,
    });
    expect(extractSessionId(output)).toBe('cc-session-uuid-456');
  });

  it('handles JSON with nested objects', () => {
    const json = JSON.stringify({
      session_id: 'top-level-id',
      nested: { session_id: 'nested-id' },
    });
    // Should extract top-level session_id
    expect(extractSessionId(json)).toBe('top-level-id');
  });
});

describe('unwrapCliJsonOutput', () => {
  it('returns raw text for empty string', () => {
    const result = unwrapCliJsonOutput('');
    expect(result.text).toBe('');
    expect(result.sessionId).toBeUndefined();
  });

  it('returns raw text for non-JSON input', () => {
    const result = unwrapCliJsonOutput('hello world');
    expect(result.text).toBe('hello world');
    expect(result.sessionId).toBeUndefined();
  });

  it('unwraps result field from single JSON object', () => {
    const envelope = JSON.stringify({
      type: 'result',
      result: 'The assistant says hello.',
      session_id: 'sess-123',
    });
    const result = unwrapCliJsonOutput(envelope);
    expect(result.text).toBe('The assistant says hello.');
    expect(result.sessionId).toBe('sess-123');
  });

  it('unwraps result field containing AGENT_RESULT delimiters', () => {
    const agentResult = '<<<AGENT_RESULT\n{"status":"completed"}\nAGENT_RESULT>>>';
    const envelope = JSON.stringify({
      type: 'result',
      result: agentResult,
      session_id: 'sess-456',
    });
    const result = unwrapCliJsonOutput(envelope);
    expect(result.text).toContain('<<<AGENT_RESULT');
    expect(result.text).toContain('AGENT_RESULT>>>');
    expect(result.sessionId).toBe('sess-456');
  });

  it('returns undefined sessionId when not present', () => {
    const envelope = JSON.stringify({ type: 'result', result: 'text only' });
    const result = unwrapCliJsonOutput(envelope);
    expect(result.text).toBe('text only');
    expect(result.sessionId).toBeUndefined();
  });

  it('returns undefined sessionId when session_id is empty string', () => {
    const envelope = JSON.stringify({ type: 'result', result: 'text', session_id: '' });
    const result = unwrapCliJsonOutput(envelope);
    expect(result.text).toBe('text');
    expect(result.sessionId).toBeUndefined();
  });

  it('returns raw text when JSON has no result field', () => {
    const json = JSON.stringify({ type: 'status', session_id: 'sess-789' });
    // No `result` field — falls through to NDJSON, then to fallback
    const result = unwrapCliJsonOutput(json);
    expect(result.text).toBe(json);
    // Session ID should still be extracted via regex fallback
    expect(result.sessionId).toBe('sess-789');
  });

  it('unwraps from NDJSON (last line with result field)', () => {
    const lines = [
      JSON.stringify({ type: 'progress', content: 'working...' }),
      JSON.stringify({ type: 'result', result: 'final answer', session_id: 'ndjson-id' }),
    ].join('\n');
    const result = unwrapCliJsonOutput(lines);
    expect(result.text).toBe('final answer');
    expect(result.sessionId).toBe('ndjson-id');
  });

  it('handles NDJSON with multiple result lines (takes last)', () => {
    const lines = [
      JSON.stringify({ type: 'result', result: 'partial', session_id: 'first' }),
      JSON.stringify({ type: 'progress', content: 'more work' }),
      JSON.stringify({ type: 'result', result: 'complete', session_id: 'second' }),
    ].join('\n');
    const result = unwrapCliJsonOutput(lines);
    expect(result.text).toBe('complete');
    expect(result.sessionId).toBe('second');
  });

  it('handles mixed JSON and non-JSON lines', () => {
    const lines = [
      'Starting...',
      JSON.stringify({ type: 'result', result: 'found it', session_id: 'mixed-id' }),
      'Done.',
    ].join('\n');
    const result = unwrapCliJsonOutput(lines);
    expect(result.text).toBe('found it');
    expect(result.sessionId).toBe('mixed-id');
  });

  it('falls back to regex for session_id when no envelope found', () => {
    const output = 'Some text with "session_id": "regex-found" embedded';
    const result = unwrapCliJsonOutput(output);
    expect(result.text).toBe(output); // raw text returned
    expect(result.sessionId).toBe('regex-found');
  });

  it('preserves newlines and special characters in unwrapped result', () => {
    const assistantText = 'Line 1\nLine 2\n<<<AGENT_RESULT\n{"status":"completed"}\nAGENT_RESULT>>>';
    const envelope = JSON.stringify({
      type: 'result',
      result: assistantText,
      session_id: 'special-chars',
    });
    const result = unwrapCliJsonOutput(envelope);
    expect(result.text).toBe(assistantText);
    expect(result.text).toContain('\n');
    expect(result.sessionId).toBe('special-chars');
  });
});

describe('resolveProfileEnv', () => {
  it('returns literals as-is and resolves $VAR indirections from the parent env', () => {
    process.env.CASE_TEST_SECRET = 'from-parent';
    try {
      expect(resolveProfileEnv({ A: 'literal', B: '$CASE_TEST_SECRET' })).toEqual({
        A: 'literal',
        B: 'from-parent',
      });
    } finally {
      delete process.env.CASE_TEST_SECRET;
    }
  });

  it('drops unresolvable indirections and handles undefined input', () => {
    expect(resolveProfileEnv({ A: '$CASE_TEST_MISSING_VAR' })).toEqual({});
    expect(resolveProfileEnv(undefined)).toEqual({});
  });
});
