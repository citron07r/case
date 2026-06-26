import { describe, it, expect, beforeEach, afterAll, mock, spyOn } from 'bun:test';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { CliRuntimeAdapter, policyForAgent } from '../agent/adapters/cli-base-adapter.js';
import type { SpawnAgentOptions } from '../types.js';
import type { WorkspacePolicy } from '../agent/runtime.js';

// --- Concrete test subclass ---

class TestCliAdapter extends CliRuntimeAdapter {
  getCommand(): string {
    return 'echo';
  }

  buildArgs(
    prompt: string,
    _systemPrompt: string,
    _options: SpawnAgentOptions,
    _policy: WorkspacePolicy,
  ): string[] {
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
          return [
            '-c',
            [
              "echo 'no delimiter here'",
              "echo 'auth failed: token expired' 1>&2",
              'exit 1',
            ].join('; '),
          ];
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
});
