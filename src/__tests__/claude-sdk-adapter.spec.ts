import { describe, it, expect, mock } from 'bun:test';
import { join } from 'node:path';
import { mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { ClaudeSdkAdapter } from '../agent/adapters/claude-sdk-adapter.js';
import type { SpawnAgentOptions } from '../types.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const tmpBase = join(process.env.TMPDIR ?? '/tmp', `case-sdk-adapter-test-${Date.now()}`);
let testCounter = 0;

function makeDirs() {
  testCounter++;
  const testDir = join(tmpBase, `t${testCounter}`);
  const pkgDir = join(testDir, 'pkg', 'agents');
  const repoDir = join(testDir, 'repo');
  const dataDir = join(repoDir, '.case');
  return { testDir, pkgDir, repoDir, dataDir };
}

async function setupDirs(dirs: ReturnType<typeof makeDirs>) {
  await mkdir(dirs.pkgDir, { recursive: true });
  await mkdir(dirs.repoDir, { recursive: true });
  await mkdir(dirs.dataDir, { recursive: true });
  await writeFile(join(dirs.pkgDir, 'scout.md'), '---\nname: scout\n---\n# Scout system prompt');
  await writeFile(join(dirs.pkgDir, 'implementer.md'), '---\nname: implementer\n---\n# Implementer prompt');
}

function makeOptions(dirs: ReturnType<typeof makeDirs>, overrides: Partial<SpawnAgentOptions> = {}): SpawnAgentOptions {
  return {
    prompt: 'Analyze the codebase',
    cwd: dirs.repoDir,
    agentName: 'scout',
    packageRoot: join(dirs.testDir, 'pkg'),
    dataDir: dirs.dataDir,
    timeout: 10_000,
    ...overrides,
  };
}

/** Build a mock Message response from the Anthropic API. */
function makeEndTurnResponse(text: string) {
  return {
    id: 'msg_test',
    type: 'message' as const,
    role: 'assistant' as const,
    content: [{ type: 'text' as const, text }],
    model: 'claude-sonnet-4-6',
    stop_reason: 'end_turn' as const,
    stop_details: null,
    container: null,
    stop_sequence: null,
    usage: { input_tokens: 10, output_tokens: 20, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
  };
}

function makeToolUseResponse(toolCalls: Array<{ id: string; name: string; input: unknown }>) {
  return {
    id: 'msg_test',
    type: 'message' as const,
    role: 'assistant' as const,
    content: toolCalls.map((tc) => ({
      type: 'tool_use' as const,
      id: tc.id,
      name: tc.name,
      input: tc.input,
      caller: { type: 'direct' as const },
    })),
    model: 'claude-sonnet-4-6',
    stop_reason: 'tool_use' as const,
    stop_details: null,
    container: null,
    stop_sequence: null,
    usage: { input_tokens: 10, output_tokens: 20, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
  };
}

const AGENT_RESULT_TEXT = `<<<AGENT_RESULT
{
  "status": "completed",
  "summary": "Analysis complete",
  "artifacts": {
    "commit": null,
    "filesChanged": [],
    "testsPassed": true,
    "screenshotUrls": [],
    "evidenceMarkers": [],
    "prUrl": null,
    "prNumber": null
  },
  "error": null
}
AGENT_RESULT>>>`;

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('ClaudeSdkAdapter', () => {
  describe('spawn — simple end_turn', () => {
    it('returns parsed AgentResult on end_turn with AGENT_RESULT', async () => {
      const dirs = makeDirs();
      await setupDirs(dirs);

      const mockCreate = mock(() => Promise.resolve(makeEndTurnResponse(AGENT_RESULT_TEXT)));
      const mockClient = { messages: { create: mockCreate } } as any;
      const adapter = new ClaudeSdkAdapter(mockClient);

      try {
        const result = await adapter.spawn(makeOptions(dirs));
        expect(result.result.status).toBe('completed');
        expect(result.result.summary).toBe('Analysis complete');
        expect(result.durationMs).toBeGreaterThanOrEqual(0);
        expect(result.raw).toContain('AGENT_RESULT');
      } finally {
        await rm(dirs.testDir, { recursive: true, force: true });
      }
    });

    it('passes model from options to API', async () => {
      const dirs = makeDirs();
      await setupDirs(dirs);

      const mockCreate = mock(() => Promise.resolve(makeEndTurnResponse(AGENT_RESULT_TEXT)));
      const mockClient = { messages: { create: mockCreate } } as any;
      const adapter = new ClaudeSdkAdapter(mockClient);

      try {
        await adapter.spawn(makeOptions(dirs, { model: 'claude-haiku-4-5' }));
        expect(mockCreate).toHaveBeenCalledTimes(1);
        const callArgs = mockCreate.mock.calls[0][0];
        expect(callArgs.model).toBe('claude-haiku-4-5');
      } finally {
        await rm(dirs.testDir, { recursive: true, force: true });
      }
    });

    it('uses default model when none specified', async () => {
      const dirs = makeDirs();
      await setupDirs(dirs);

      const mockCreate = mock(() => Promise.resolve(makeEndTurnResponse(AGENT_RESULT_TEXT)));
      const mockClient = { messages: { create: mockCreate } } as any;
      const adapter = new ClaudeSdkAdapter(mockClient);

      try {
        await adapter.spawn(makeOptions(dirs));
        const callArgs = mockCreate.mock.calls[0][0];
        expect(callArgs.model).toBe('claude-sonnet-4-6');
      } finally {
        await rm(dirs.testDir, { recursive: true, force: true });
      }
    });

    it('enables adaptive thinking', async () => {
      const dirs = makeDirs();
      await setupDirs(dirs);

      const mockCreate = mock(() => Promise.resolve(makeEndTurnResponse(AGENT_RESULT_TEXT)));
      const mockClient = { messages: { create: mockCreate } } as any;
      const adapter = new ClaudeSdkAdapter(mockClient);

      try {
        await adapter.spawn(makeOptions(dirs));
        const callArgs = mockCreate.mock.calls[0][0];
        expect(callArgs.thinking).toEqual({ type: 'adaptive' });
      } finally {
        await rm(dirs.testDir, { recursive: true, force: true });
      }
    });
  });

  describe('spawn — tool loop', () => {
    it('executes tool calls and feeds results back', async () => {
      const dirs = makeDirs();
      await setupDirs(dirs);

      // Create a file for the tool to read
      await writeFile(join(dirs.repoDir, 'data.txt'), 'file contents here');

      let callCount = 0;
      // Snapshot messages at each call since the array is mutated in place
      const messageSnapshots: any[][] = [];
      const mockCreate = mock((params: any) => {
        callCount++;
        messageSnapshots.push(JSON.parse(JSON.stringify(params.messages)));
        if (callCount === 1) {
          // First call: model requests read_file
          return Promise.resolve(
            makeToolUseResponse([{ id: 'tool_1', name: 'read_file', input: { path: 'data.txt' } }]),
          );
        }
        // Second call: model returns final answer
        return Promise.resolve(makeEndTurnResponse(AGENT_RESULT_TEXT));
      });
      const mockClient = { messages: { create: mockCreate } } as any;
      const adapter = new ClaudeSdkAdapter(mockClient);

      try {
        const result = await adapter.spawn(makeOptions(dirs));
        expect(mockCreate).toHaveBeenCalledTimes(2);
        expect(result.result.status).toBe('completed');

        // Second call should have tool_result as the last user message
        const secondCallMsgs = messageSnapshots[1];
        const lastMsg = secondCallMsgs[secondCallMsgs.length - 1];
        expect(lastMsg.role).toBe('user');
        expect(lastMsg.content[0].type).toBe('tool_result');
        expect(lastMsg.content[0].content).toBe('file contents here');
      } finally {
        await rm(dirs.testDir, { recursive: true, force: true });
      }
    });

    it('handles tool execution errors gracefully', async () => {
      const dirs = makeDirs();
      await setupDirs(dirs);

      let callCount = 0;
      const messageSnapshots: any[][] = [];
      const mockCreate = mock((params: any) => {
        callCount++;
        messageSnapshots.push(JSON.parse(JSON.stringify(params.messages)));
        if (callCount === 1) {
          // Request read of a nonexistent file
          return Promise.resolve(
            makeToolUseResponse([{ id: 'tool_1', name: 'read_file', input: { path: 'nope.txt' } }]),
          );
        }
        return Promise.resolve(makeEndTurnResponse(AGENT_RESULT_TEXT));
      });
      const mockClient = { messages: { create: mockCreate } } as any;
      const adapter = new ClaudeSdkAdapter(mockClient);

      try {
        const result = await adapter.spawn(makeOptions(dirs));
        expect(result.result.status).toBe('completed');

        // Second call should have tool_result with is_error=true
        const secondCallMsgs = messageSnapshots[1];
        const lastMsg = secondCallMsgs[secondCallMsgs.length - 1];
        expect(lastMsg.content[0].is_error).toBe(true);
        expect(lastMsg.content[0].content).toContain('Error');
      } finally {
        await rm(dirs.testDir, { recursive: true, force: true });
      }
    });
  });

  describe('spawn — policy enforcement', () => {
    it('uses read-only tools for scout agent', async () => {
      const dirs = makeDirs();
      await setupDirs(dirs);

      const mockCreate = mock(() => Promise.resolve(makeEndTurnResponse(AGENT_RESULT_TEXT)));
      const mockClient = { messages: { create: mockCreate } } as any;
      const adapter = new ClaudeSdkAdapter(mockClient);

      try {
        await adapter.spawn(makeOptions(dirs, { agentName: 'scout' }));
        const callArgs = mockCreate.mock.calls[0][0];
        const toolNames = callArgs.tools.map((t: any) => t.name);
        expect(toolNames).toHaveLength(1);
        expect(toolNames).toContain('read_file');
        expect(toolNames).not.toContain('write_file');
        expect(toolNames).not.toContain('edit_file');
        expect(toolNames).not.toContain('bash');
      } finally {
        await rm(dirs.testDir, { recursive: true, force: true });
      }
    });

    it('uses mutable tools for implementer agent', async () => {
      const dirs = makeDirs();
      await setupDirs(dirs);

      const mockCreate = mock(() => Promise.resolve(makeEndTurnResponse(AGENT_RESULT_TEXT)));
      const mockClient = { messages: { create: mockCreate } } as any;
      const adapter = new ClaudeSdkAdapter(mockClient);

      try {
        await adapter.spawn(makeOptions(dirs, { agentName: 'implementer' }));
        const callArgs = mockCreate.mock.calls[0][0];
        const toolNames = callArgs.tools.map((t: any) => t.name);
        expect(toolNames).toContain('read_file');
        expect(toolNames).toContain('write_file');
        expect(toolNames).toContain('edit_file');
        expect(toolNames).toContain('bash');
      } finally {
        await rm(dirs.testDir, { recursive: true, force: true });
      }
    });

    it('uses read-only tools for verifier agent', async () => {
      const dirs = makeDirs();
      await setupDirs(dirs);

      const mockCreate = mock(() => Promise.resolve(makeEndTurnResponse(AGENT_RESULT_TEXT)));
      const mockClient = { messages: { create: mockCreate } } as any;
      const adapter = new ClaudeSdkAdapter(mockClient);

      try {
        await adapter.spawn(makeOptions(dirs, { agentName: 'verifier' }));
        const callArgs = mockCreate.mock.calls[0][0];
        const toolNames = callArgs.tools.map((t: any) => t.name);
        expect(toolNames).toHaveLength(1);
        expect(toolNames).toContain('read_file');
        expect(toolNames).not.toContain('bash');
      } finally {
        await rm(dirs.testDir, { recursive: true, force: true });
      }
    });
  });

  describe('spawn — callbacks', () => {
    it('fires onHeartbeat during execution', async () => {
      const dirs = makeDirs();
      await setupDirs(dirs);

      const mockCreate = mock(() => Promise.resolve(makeEndTurnResponse(AGENT_RESULT_TEXT)));
      const mockClient = { messages: { create: mockCreate } } as any;
      const adapter = new ClaudeSdkAdapter(mockClient);
      const heartbeats: number[] = [];

      try {
        await adapter.spawn(makeOptions(dirs, { onHeartbeat: (ms) => heartbeats.push(ms) }));
        expect(heartbeats.length).toBeGreaterThan(0);
      } finally {
        await rm(dirs.testDir, { recursive: true, force: true });
      }
    });

    it('fires onToolActivity for tool start/end', async () => {
      const dirs = makeDirs();
      await setupDirs(dirs);
      await writeFile(join(dirs.repoDir, 'test.txt'), 'content');

      let callCount = 0;
      const mockCreate = mock(() => {
        callCount++;
        if (callCount === 1) {
          return Promise.resolve(
            makeToolUseResponse([{ id: 'tool_1', name: 'read_file', input: { path: 'test.txt' } }]),
          );
        }
        return Promise.resolve(makeEndTurnResponse(AGENT_RESULT_TEXT));
      });
      const mockClient = { messages: { create: mockCreate } } as any;
      const adapter = new ClaudeSdkAdapter(mockClient);
      const toolEvents: Array<{ type: string; tool: string }> = [];

      try {
        await adapter.spawn(
          makeOptions(dirs, {
            onToolActivity: (event) => toolEvents.push({ type: event.type, tool: event.tool }),
          }),
        );
        expect(toolEvents).toEqual([
          { type: 'start', tool: 'read_file' },
          { type: 'end', tool: 'read_file' },
        ]);
      } finally {
        await rm(dirs.testDir, { recursive: true, force: true });
      }
    });
  });

  describe('spawn — error handling', () => {
    it('returns failed result when API throws', async () => {
      const dirs = makeDirs();
      await setupDirs(dirs);

      const mockCreate = mock(() => Promise.reject(new Error('API rate limit exceeded')));
      const mockClient = { messages: { create: mockCreate } } as any;
      const adapter = new ClaudeSdkAdapter(mockClient);

      try {
        const result = await adapter.spawn(makeOptions(dirs));
        expect(result.result.status).toBe('failed');
        expect(result.result.error).toContain('API rate limit exceeded');
      } finally {
        await rm(dirs.testDir, { recursive: true, force: true });
      }
    });

    it('returns failed result when system prompt cannot be loaded', async () => {
      const dirs = makeDirs();
      // Use a packageRoot with no agents/ dir at all
      await mkdir(dirs.repoDir, { recursive: true });
      await mkdir(dirs.dataDir, { recursive: true });
      const emptyPkgDir = join(dirs.testDir, 'empty-pkg');
      await mkdir(emptyPkgDir, { recursive: true });

      const mockCreate = mock();
      const mockClient = { messages: { create: mockCreate } } as any;
      const adapter = new ClaudeSdkAdapter(mockClient);

      try {
        const result = await adapter.spawn(makeOptions(dirs, { packageRoot: emptyPkgDir }));
        expect(result.result.status).toBe('failed');
        expect(result.result.error).toContain('Claude SDK agent error');
      } finally {
        await rm(dirs.testDir, { recursive: true, force: true });
      }
    });
  });

  describe('spawn — session persistence', () => {
    it('persists messages to dataDir after completion', async () => {
      const dirs = makeDirs();
      await setupDirs(dirs);

      const mockCreate = mock(() => Promise.resolve(makeEndTurnResponse(AGENT_RESULT_TEXT)));
      const mockClient = { messages: { create: mockCreate } } as any;
      const adapter = new ClaudeSdkAdapter(mockClient);

      try {
        const result = await adapter.spawn(makeOptions(dirs));
        expect(result.sessionId).toBeDefined();
        expect(result.sessionId).toContain('sdk-messages-claude-sdk.json');

        // Verify the file exists and contains messages
        const stored = JSON.parse(await readFile(result.sessionId!, 'utf-8'));
        expect(Array.isArray(stored)).toBe(true);
        expect(stored.length).toBeGreaterThan(0);
      } finally {
        await rm(dirs.testDir, { recursive: true, force: true });
      }
    });
  });

  describe('createTools', () => {
    it('returns read-only tools by default', () => {
      const mockClient = { messages: { create: mock() } } as any;
      const adapter = new ClaudeSdkAdapter(mockClient);
      const tools = adapter.createTools('scout', '/tmp/repo');
      expect(tools).toHaveLength(1);
    });

    it('returns mutable tools when policy is mutable', () => {
      const mockClient = { messages: { create: mock() } } as any;
      const adapter = new ClaudeSdkAdapter(mockClient);
      const tools = adapter.createTools('implementer', '/tmp/repo', 'mutable');
      expect(tools).toHaveLength(4);
    });
  });

  describe('abort', () => {
    it('does not throw when called without active operation', () => {
      const mockClient = { messages: { create: mock() } } as any;
      const adapter = new ClaudeSdkAdapter(mockClient);
      expect(() => adapter.abort()).not.toThrow();
    });
  });

  describe('spawn — pause_turn handling', () => {
    it('continues the loop on pause_turn', async () => {
      const dirs = makeDirs();
      await setupDirs(dirs);

      let callCount = 0;
      const mockCreate = mock(() => {
        callCount++;
        if (callCount === 1) {
          return Promise.resolve({
            ...makeEndTurnResponse('partial '),
            stop_reason: 'pause_turn',
          });
        }
        return Promise.resolve(makeEndTurnResponse(AGENT_RESULT_TEXT));
      });
      const mockClient = { messages: { create: mockCreate } } as any;
      const adapter = new ClaudeSdkAdapter(mockClient);

      try {
        const result = await adapter.spawn(makeOptions(dirs));
        expect(mockCreate).toHaveBeenCalledTimes(2);
        expect(result.result.status).toBe('completed');
      } finally {
        await rm(dirs.testDir, { recursive: true, force: true });
      }
    });
  });
});
