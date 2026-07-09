import { describe, it, expect, mock } from 'bun:test';
import { join } from 'node:path';
import { mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { OpenAiSdkAdapter, type OpenAiLike } from '../agent/adapters/openai-sdk-adapter.js';
import type { SpawnAgentOptions } from '../types.js';

const tmpBase = join(process.env.TMPDIR ?? '/tmp', `case-openai-sdk-test-${Date.now()}`);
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

const AGENT_RESULT_TEXT = `<<<AGENT_RESULT
{ "status": "completed", "summary": "done", "artifacts": { "commit": null, "filesChanged": [], "testsPassed": true, "screenshotUrls": [], "evidenceMarkers": [], "prUrl": null, "prNumber": null }, "error": null }
AGENT_RESULT>>>`;

function finalResponse(text: string) {
  return { choices: [{ message: { role: 'assistant', content: text } }] };
}
function toolCallResponse(name: string, args: unknown) {
  return {
    choices: [
      {
        message: {
          role: 'assistant',
          content: null,
          tool_calls: [{ id: 'call_1', type: 'function', function: { name, arguments: JSON.stringify(args) } }],
        },
      },
    ],
  };
}

/** A mock OpenAI client that returns a scripted queue of responses. */
function mockClient(responses: unknown[]): { client: OpenAiLike; create: ReturnType<typeof mock> } {
  let i = 0;
  const create = mock((_body: Record<string, unknown>) => Promise.resolve(responses[i++] ?? finalResponse('')));
  return { client: { chat: { completions: { create } } } as unknown as OpenAiLike, create };
}

describe('OpenAiSdkAdapter', () => {
  it('returns a parsed AgentResult on a direct final message', async () => {
    const dirs = makeDirs();
    await setupDirs(dirs);
    const { client } = mockClient([finalResponse(AGENT_RESULT_TEXT)]);
    try {
      const result = await new OpenAiSdkAdapter(client).spawn(makeOptions(dirs));
      expect(result.result.status).toBe('completed');
      expect(result.raw).toContain('AGENT_RESULT');
    } finally {
      await rm(dirs.testDir, { recursive: true, force: true });
    }
  });

  it('runs the tool loop: executes a tool call then returns the final result', async () => {
    const dirs = makeDirs();
    await setupDirs(dirs);
    await writeFile(join(dirs.repoDir, 'note.txt'), 'hello from file');
    const { client, create } = mockClient([
      toolCallResponse('read_file', { path: 'note.txt' }),
      finalResponse(AGENT_RESULT_TEXT),
    ]);
    try {
      const result = await new OpenAiSdkAdapter(client).spawn(makeOptions(dirs));
      expect(create).toHaveBeenCalledTimes(2);
      expect(result.result.status).toBe('completed');
    } finally {
      await rm(dirs.testDir, { recursive: true, force: true });
    }
  });

  it('passes the model from options to the API', async () => {
    const dirs = makeDirs();
    await setupDirs(dirs);
    const { client, create } = mockClient([finalResponse(AGENT_RESULT_TEXT)]);
    try {
      await new OpenAiSdkAdapter(client).spawn(makeOptions(dirs, { model: 'gpt-5.1' }));
      expect((create.mock.calls[0]![0] as any).model).toBe('gpt-5.1');
    } finally {
      await rm(dirs.testDir, { recursive: true, force: true });
    }
  });

  it('persists message history and returns its path as the session id', async () => {
    const dirs = makeDirs();
    await setupDirs(dirs);
    const { client } = mockClient([finalResponse(AGENT_RESULT_TEXT)]);
    try {
      const result = await new OpenAiSdkAdapter(client).spawn(makeOptions(dirs));
      expect(result.sessionId).toBeTruthy();
      expect(existsSync(result.sessionId!)).toBe(true);
      const saved = JSON.parse(await readFile(result.sessionId!, 'utf-8'));
      expect(Array.isArray(saved)).toBe(true);
      expect(saved[0].role).toBe('system');
    } finally {
      await rm(dirs.testDir, { recursive: true, force: true });
    }
  });

  it('resumes from a persisted session (prior messages are sent)', async () => {
    const dirs = makeDirs();
    await setupDirs(dirs);
    const sessionPath = join(dirs.dataDir, 'sdk-messages-openai-sdk.json');
    await writeFile(
      sessionPath,
      JSON.stringify([
        { role: 'system', content: 'prev' },
        { role: 'user', content: 'earlier' },
      ]),
    );
    const { client, create } = mockClient([finalResponse(AGENT_RESULT_TEXT)]);
    try {
      await new OpenAiSdkAdapter(client).spawn(makeOptions(dirs, { sessionId: sessionPath }));
      const sentMessages = (create.mock.calls[0]![0] as any).messages;
      expect(sentMessages.some((m: any) => m.content === 'earlier')).toBe(true);
    } finally {
      await rm(dirs.testDir, { recursive: true, force: true });
    }
  });
});
