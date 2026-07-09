import { describe, it, expect } from 'bun:test';
import { ClaudeCodeAdapter } from '../agent/adapters/claude-code-adapter.js';
import type { SpawnAgentOptions } from '../types.js';

function makeOptions(overrides: Partial<SpawnAgentOptions> = {}): SpawnAgentOptions {
  return {
    prompt: 'test prompt',
    cwd: '/tmp/repo',
    agentName: 'scout',
    packageRoot: '/tmp/pkg',
    dataDir: '/tmp/repo/.case',
    timeout: 10_000,
    ...overrides,
  };
}

describe('ClaudeCodeAdapter', () => {
  const adapter = new ClaudeCodeAdapter();

  describe('getCommand', () => {
    it('returns "claude"', () => {
      expect(adapter.getCommand()).toBe('claude');
    });
  });

  describe('supportsJsonOutput', () => {
    it('is true for session ID extraction', () => {
      expect(adapter.supportsJsonOutput).toBe(true);
    });
  });

  describe('buildArgs', () => {
    it('includes --print and --output-format json for machine-readable output', () => {
      const args = adapter.buildArgs('do stuff', 'system prompt', makeOptions(), 'read-only');
      expect(args).toContain('--print');
      expect(args.indexOf('--output-format')).toBeGreaterThanOrEqual(0);
      expect(args[args.indexOf('--output-format') + 1]).toBe('json');
    });

    it('includes --system-prompt with the system prompt content', () => {
      const args = adapter.buildArgs('do stuff', 'You are the scout.', makeOptions(), 'read-only');
      const idx = args.indexOf('--system-prompt');
      expect(idx).toBeGreaterThanOrEqual(0);
      expect(args[idx + 1]).toBe('You are the scout.');
    });

    it('does not include --cwd (working directory is set via subprocess cwd)', () => {
      const opts = makeOptions({ cwd: '/home/user/project' });
      const args = adapter.buildArgs('do stuff', 'sys', opts, 'read-only');
      expect(args).not.toContain('--cwd');
    });

    it('includes the prompt as the last positional argument', () => {
      const args = adapter.buildArgs('implement the feature', 'sys', makeOptions(), 'mutable');
      expect(args[args.length - 1]).toBe('implement the feature');
    });

    describe('model passthrough', () => {
      it('adds --model when options.model is set', () => {
        const opts = makeOptions({ model: 'claude-haiku-4-5' });
        const args = adapter.buildArgs('do stuff', 'sys', opts, 'read-only');
        const idx = args.indexOf('--model');
        expect(idx).toBeGreaterThanOrEqual(0);
        expect(args[idx + 1]).toBe('claude-haiku-4-5');
      });

      it('does not add --model when options.model is not set', () => {
        const args = adapter.buildArgs('do stuff', 'sys', makeOptions(), 'read-only');
        expect(args).not.toContain('--model');
      });
    });

    describe('session resumption', () => {
      it('adds --resume when options.sessionId is set', () => {
        const opts = makeOptions({ sessionId: 'abc-123-def' });
        const args = adapter.buildArgs('do stuff', 'sys', opts, 'read-only');
        const idx = args.indexOf('--resume');
        expect(idx).toBeGreaterThanOrEqual(0);
        expect(args[idx + 1]).toBe('abc-123-def');
      });

      it('does not add --resume when options.sessionId is not set', () => {
        const args = adapter.buildArgs('do stuff', 'sys', makeOptions(), 'read-only');
        expect(args).not.toContain('--resume');
      });
    });

    describe('reasoning effort passthrough', () => {
      it('adds --effort when options.reasoningEffort is set', () => {
        const args = adapter.buildArgs('do', 'sys', makeOptions({ reasoningEffort: 'low' }), 'read-only');
        const idx = args.indexOf('--effort');
        expect(idx).toBeGreaterThanOrEqual(0);
        expect(args[idx + 1]).toBe('low');
      });

      it('omits --effort when not set', () => {
        const args = adapter.buildArgs('do', 'sys', makeOptions(), 'read-only');
        expect(args).not.toContain('--effort');
      });
    });

    describe('permission mapping', () => {
      it('adds --dangerously-skip-permissions for mutable (implementer) policy', () => {
        const args = adapter.buildArgs('do stuff', 'sys', makeOptions({ agentName: 'implementer' }), 'mutable');
        expect(args).toContain('--dangerously-skip-permissions');
        expect(args).not.toContain('--allowedTools');
      });

      it('adds --dangerously-skip-permissions for mutable (retrospective) policy', () => {
        const args = adapter.buildArgs('do stuff', 'sys', makeOptions({ agentName: 'retrospective' }), 'mutable');
        expect(args).toContain('--dangerously-skip-permissions');
        expect(args).not.toContain('--allowedTools');
      });

      it('adds --allowedTools=Read,Bash for read-only (scout) policy', () => {
        const args = adapter.buildArgs('do stuff', 'sys', makeOptions({ agentName: 'scout' }), 'read-only');
        expect(args).not.toContain('--dangerously-skip-permissions');
        expect(args).toContain('--allowedTools=Read,Bash');
      });

      it('adds --allowedTools=Read,Bash for read-only (verifier) policy', () => {
        const args = adapter.buildArgs('do stuff', 'sys', makeOptions({ agentName: 'verifier' }), 'read-only');
        expect(args).toContain('--allowedTools=Read,Bash');
      });

      it('adds --allowedTools=Read,Bash for read-only (reviewer) policy', () => {
        const args = adapter.buildArgs('do stuff', 'sys', makeOptions({ agentName: 'reviewer' }), 'read-only');
        expect(args).toContain('--allowedTools=Read,Bash');
      });

      it('adds --allowedTools=Read,Bash for read-only (closer) policy', () => {
        const args = adapter.buildArgs('do stuff', 'sys', makeOptions({ agentName: 'closer' }), 'read-only');
        expect(args).toContain('--allowedTools=Read,Bash');
      });
    });

    it('produces consistent arg order across calls', () => {
      const opts = makeOptions();
      const a = adapter.buildArgs('p', 's', opts, 'read-only');
      const b = adapter.buildArgs('p', 's', opts, 'read-only');
      expect(a).toEqual(b);
    });

    it('includes model, resume, and permissions in correct order', () => {
      const opts = makeOptions({
        model: 'claude-opus-4-6',
        sessionId: 'session-xyz',
        agentName: 'implementer',
      });
      const args = adapter.buildArgs('do stuff', 'sys', opts, 'mutable');
      // Model and resume should appear before permissions and prompt
      const modelIdx = args.indexOf('--model');
      const resumeIdx = args.indexOf('--resume');
      const permsIdx = args.indexOf('--dangerously-skip-permissions');
      const promptIdx = args.indexOf('do stuff');
      expect(modelIdx).toBeLessThan(permsIdx);
      expect(resumeIdx).toBeLessThan(permsIdx);
      expect(permsIdx).toBeLessThan(promptIdx);
    });
  });

  describe('createTools', () => {
    it('returns empty array — Claude Code owns its tooling', () => {
      expect(adapter.createTools('scout', '/tmp/repo')).toEqual([]);
    });
  });

  describe('binary detection (spawn integration)', () => {
    it('returns failed result with descriptive error when CLI binary is missing', async () => {
      // Use a subclass with a guaranteed-missing binary to test the
      // inherited binary detection flow without depending on host state.
      const { ClaudeCodeAdapter: CC } = await import('../agent/adapters/claude-code-adapter.js');
      class MissingClaudeAdapter extends CC {
        getCommand(): string {
          return 'claude-nonexistent-binary-xyz';
        }
      }

      const { mkdir, writeFile, rm } = await import('node:fs/promises');
      const { join } = await import('node:path');
      const tmpDir = join(process.env.TMPDIR ?? '/tmp', `case-cc-test-${Date.now()}`);
      const pkgDir = join(tmpDir, 'pkg', 'agents');
      const repoDir = join(tmpDir, 'repo');
      await mkdir(pkgDir, { recursive: true });
      await mkdir(repoDir, { recursive: true });
      await writeFile(join(pkgDir, 'scout.md'), '---\nname: scout\n---\n# Scout');

      try {
        const missing = new MissingClaudeAdapter();
        const result = await missing.spawn({
          prompt: 'test',
          cwd: repoDir,
          agentName: 'scout',
          packageRoot: join(tmpDir, 'pkg'),
          dataDir: join(repoDir, '.case'),
          timeout: 5_000,
        });

        expect(result.result.status).toBe('failed');
        expect(result.result.error).toContain('claude-nonexistent-binary-xyz');
        expect(result.result.error).toContain('not installed or not on PATH');
      } finally {
        await rm(tmpDir, { recursive: true, force: true });
      }
    });
  });

  describe('JSON envelope integration (spawn)', () => {
    it('unwraps JSON envelope and parses AGENT_RESULT + captures session ID', async () => {
      // Simulates realistic Claude Code --output-format json output:
      // The CLI emits a JSON envelope where the `result` field contains the
      // assistant's full text response (with AGENT_RESULT block JSON-escaped
      // inside the string), and `session_id` is a top-level field.
      const { ClaudeCodeAdapter: CC } = await import('../agent/adapters/claude-code-adapter.js');

      const agentResultJson = JSON.stringify({
        status: 'completed',
        summary: 'Implemented the feature successfully',
        artifacts: {
          commit: 'abc123',
          filesChanged: ['src/feature.ts', 'src/feature.spec.ts'],
          testsPassed: true,
        },
        error: null,
      });
      const assistantText =
        'I analyzed the codebase and implemented the requested feature.\n\n' +
        'Here is what I did:\n' +
        '1. Created feature.ts with the core logic\n' +
        '2. Added comprehensive tests\n\n' +
        `<<<AGENT_RESULT\n${agentResultJson}\nAGENT_RESULT>>>`;

      const jsonEnvelope = JSON.stringify({
        type: 'result',
        subtype: 'success',
        cost_usd: 0.0847,
        is_error: false,
        duration_ms: 45230,
        duration_api_ms: 42100,
        num_turns: 3,
        result: assistantText,
        session_id: 'cc-session-e7b3a4f2-9d1c-4e8a-b5f6-2c3d4e5f6a7b',
      });

      // Use a subclass that emits the JSON envelope via bash instead of claude CLI
      class MockClaudeAdapter extends CC {
        getCommand(): string {
          return 'bash';
        }
        override buildArgs(): string[] {
          return ['-c', `printf '%s' ${JSON.stringify(jsonEnvelope)}`];
        }
      }

      const { mkdir, writeFile, rm } = await import('node:fs/promises');
      const { join } = await import('node:path');
      const tmpDir = join(process.env.TMPDIR ?? '/tmp', `case-cc-json-test-${Date.now()}`);
      const pkgDir = join(tmpDir, 'pkg', 'agents');
      const repoDir = join(tmpDir, 'repo');
      await mkdir(pkgDir, { recursive: true });
      await mkdir(repoDir, { recursive: true });
      await writeFile(join(pkgDir, 'scout.md'), '---\nname: scout\n---\n# Scout');

      try {
        const adapter = new MockClaudeAdapter();
        const result = await adapter.spawn({
          prompt: 'implement the feature',
          cwd: repoDir,
          agentName: 'scout',
          packageRoot: join(tmpDir, 'pkg'),
          dataDir: join(repoDir, '.case'),
          timeout: 10_000,
        });

        // AGENT_RESULT must be correctly parsed from unwrapped envelope
        expect(result.result.status).toBe('completed');
        expect(result.result.summary).toBe('Implemented the feature successfully');
        expect(result.result.artifacts.commit).toBe('abc123');
        expect(result.result.artifacts.filesChanged).toEqual(['src/feature.ts', 'src/feature.spec.ts']);
        expect(result.result.artifacts.testsPassed).toBe(true);
        expect(result.result.error).toBeNull();

        // Session ID must be captured from the JSON envelope
        expect(result.sessionId).toBe('cc-session-e7b3a4f2-9d1c-4e8a-b5f6-2c3d4e5f6a7b');

        // Raw output should contain the original JSON envelope
        expect(result.raw).toContain('"session_id"');
        expect(result.raw).toContain('"cost_usd"');
      } finally {
        await rm(tmpDir, { recursive: true, force: true });
      }
    });

    it('handles JSON envelope where agent returned failed status', async () => {
      const { ClaudeCodeAdapter: CC } = await import('../agent/adapters/claude-code-adapter.js');

      const agentResultJson = JSON.stringify({
        status: 'failed',
        summary: 'Could not complete the task',
        artifacts: {},
        error: 'Tests are failing',
      });
      const assistantText = `I tried but failed.\n\n<<<AGENT_RESULT\n${agentResultJson}\nAGENT_RESULT>>>`;
      const jsonEnvelope = JSON.stringify({
        type: 'result',
        result: assistantText,
        session_id: 'cc-failed-session-xyz',
      });

      class MockClaudeAdapter extends CC {
        getCommand(): string {
          return 'bash';
        }
        override buildArgs(): string[] {
          return ['-c', `printf '%s' ${JSON.stringify(jsonEnvelope)}`];
        }
      }

      const { mkdir, writeFile, rm } = await import('node:fs/promises');
      const { join } = await import('node:path');
      const tmpDir = join(process.env.TMPDIR ?? '/tmp', `case-cc-fail-test-${Date.now()}`);
      const pkgDir = join(tmpDir, 'pkg', 'agents');
      const repoDir = join(tmpDir, 'repo');
      await mkdir(pkgDir, { recursive: true });
      await mkdir(repoDir, { recursive: true });
      await writeFile(join(pkgDir, 'scout.md'), '---\nname: scout\n---\n# Scout');

      try {
        const adapter = new MockClaudeAdapter();
        const result = await adapter.spawn({
          prompt: 'try something',
          cwd: repoDir,
          agentName: 'scout',
          packageRoot: join(tmpDir, 'pkg'),
          dataDir: join(repoDir, '.case'),
          timeout: 10_000,
        });

        expect(result.result.status).toBe('failed');
        expect(result.result.summary).toBe('Could not complete the task');
        expect(result.result.error).toContain('Tests are failing');
        expect(result.sessionId).toBe('cc-failed-session-xyz');
      } finally {
        await rm(tmpDir, { recursive: true, force: true });
      }
    });
  });

  describe('MCP servers (opt-in)', () => {
    const servers = { RepoPromptCE: { type: 'stdio', command: 'repoprompt', args: ['mcp'] } };

    it('exposes only read-only RepoPrompt MCP tools to read-only agents', () => {
      const args = adapter.buildArgs('do', 'sys', makeOptions({ mcpServers: servers }), 'read-only');
      expect(args).toContain('--mcp-config');
      expect(args).toContain('--strict-mcp-config');
      expect(args).toContain(
        `--allowedTools=${[
          'Read',
          'Bash',
          'mcp__RepoPromptCE__get_file_tree',
          'mcp__RepoPromptCE__get_code_structure',
          'mcp__RepoPromptCE__read_file',
          'mcp__RepoPromptCE__file_search',
          'mcp__RepoPromptCE__git',
        ].join(',')}`,
      );
    });

    it('does not expose non-RepoPrompt MCP servers to read-only agents', () => {
      const args = adapter.buildArgs(
        'do',
        'sys',
        makeOptions({ mcpServers: { Custom: servers.RepoPromptCE } }),
        'read-only',
      );
      expect(args).not.toContain('--mcp-config');
      expect(args).not.toContain('--strict-mcp-config');
      expect(args).toContain('--allowedTools=Read,Bash');
    });

    it('passes --mcp-config inline JSON + --strict-mcp-config for mutable agents', () => {
      const args = adapter.buildArgs(
        'do',
        'sys',
        makeOptions({ agentName: 'implementer', mcpServers: servers }),
        'mutable',
      );
      const idx = args.indexOf('--mcp-config');
      expect(idx).toBeGreaterThanOrEqual(0);
      expect(JSON.parse(args[idx + 1]!)).toEqual({ mcpServers: servers });
      expect(args).toContain('--strict-mcp-config');
    });

    it('omits MCP flags when no mcpServers configured', () => {
      const args = adapter.buildArgs('do', 'sys', makeOptions(), 'read-only');
      expect(args).not.toContain('--mcp-config');
      expect(args).toContain('--allowedTools=Read,Bash');
    });

    it('mutable policy still skips permissions (MCP allowed via skip)', () => {
      const args = adapter.buildArgs(
        'do',
        'sys',
        makeOptions({ agentName: 'implementer', mcpServers: servers }),
        'mutable',
      );
      expect(args).toContain('--dangerously-skip-permissions');
      expect(args).toContain('--mcp-config');
    });
  });
});
