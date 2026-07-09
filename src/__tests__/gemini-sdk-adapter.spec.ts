import { describe, it, expect, mock } from 'bun:test';
import { join } from 'node:path';
import { mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { GeminiSdkAdapter, type GoogleGenAiLike } from '../agent/adapters/gemini-sdk-adapter.js';
import type { SpawnAgentOptions } from '../types.js';

const tmpBase = join(process.env.TMPDIR ?? '/tmp', `case-gemini-sdk-test-${Date.now()}`);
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
  return { candidates: [{ content: { parts: [{ text }] } }] };
}
function toolCallResponse(name: string, args: unknown) {
  return { candidates: [{ content: { parts: [{ functionCall: { name, args } }] } }] };
}

function mockClient(responses: unknown[]): { client: GoogleGenAiLike; create: ReturnType<typeof mock> } {
  let i = 0;
  const create = mock((_params: Record<string, unknown>) => Promise.resolve(responses[i++] ?? finalResponse('')));
  return { client: { models: { generateContent: create } } as unknown as GoogleGenAiLike, create };
}

describe('GeminiSdkAdapter', () => {
  it('returns a parsed AgentResult on a direct final response', async () => {
    const dirs = makeDirs();
    await setupDirs(dirs);
    const { client } = mockClient([finalResponse(AGENT_RESULT_TEXT)]);
    try {
      const result = await new GeminiSdkAdapter(client).spawn(makeOptions(dirs));
      expect(result.result.status).toBe('completed');
      expect(result.raw).toContain('AGENT_RESULT');
    } finally {
      await rm(dirs.testDir, { recursive: true, force: true });
    }
  });

  it('runs the tool loop: executes a functionCall then returns the final result', async () => {
    const dirs = makeDirs();
    await setupDirs(dirs);
    await writeFile(join(dirs.repoDir, 'note.txt'), 'hello');
    const { client, create } = mockClient([
      toolCallResponse('read_file', { path: 'note.txt' }),
      finalResponse(AGENT_RESULT_TEXT),
    ]);
    try {
      const result = await new GeminiSdkAdapter(client).spawn(makeOptions(dirs));
      expect(create).toHaveBeenCalledTimes(2);
      expect(result.result.status).toBe('completed');
    } finally {
      await rm(dirs.testDir, { recursive: true, force: true });
    }
  });

  it('passes the model and tools config to the API', async () => {
    const dirs = makeDirs();
    await setupDirs(dirs);
    const { client, create } = mockClient([finalResponse(AGENT_RESULT_TEXT)]);
    try {
      await new GeminiSdkAdapter(client).spawn(makeOptions(dirs, { model: 'gemini-3-pro' }));
      const params = create.mock.calls[0]![0] as any;
      expect(params.model).toBe('gemini-3-pro');
      expect(params.config.tools[0].functionDeclarations.length).toBeGreaterThan(0);
    } finally {
      await rm(dirs.testDir, { recursive: true, force: true });
    }
  });

  it('persists contents and returns its path as the session id', async () => {
    const dirs = makeDirs();
    await setupDirs(dirs);
    const { client } = mockClient([finalResponse(AGENT_RESULT_TEXT)]);
    try {
      const result = await new GeminiSdkAdapter(client).spawn(makeOptions(dirs));
      expect(result.sessionId).toBeTruthy();
      expect(existsSync(result.sessionId!)).toBe(true);
      const saved = JSON.parse(await readFile(result.sessionId!, 'utf-8'));
      expect(saved[0].role).toBe('user');
    } finally {
      await rm(dirs.testDir, { recursive: true, force: true });
    }
  });

  it('resumes from a persisted session (prior contents are sent)', async () => {
    const dirs = makeDirs();
    await setupDirs(dirs);
    const sessionPath = join(dirs.dataDir, 'sdk-messages-gemini-sdk.json');
    await writeFile(sessionPath, JSON.stringify([{ role: 'user', parts: [{ text: 'earlier turn' }] }]));
    const { client, create } = mockClient([finalResponse(AGENT_RESULT_TEXT)]);
    try {
      await new GeminiSdkAdapter(client).spawn(makeOptions(dirs, { sessionId: sessionPath }));
      const sentContents = (create.mock.calls[0]![0] as any).contents;
      expect(JSON.stringify(sentContents)).toContain('earlier turn');
    } finally {
      await rm(dirs.testDir, { recursive: true, force: true });
    }
  });
});
