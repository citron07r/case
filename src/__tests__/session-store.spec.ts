import { describe, it, expect, beforeEach, afterAll } from 'bun:test';
import { mkdir, rm, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { saveSessions, loadSessions, sessionStorePath } from '../state/session-store.js';

const tempDir = join(process.env.TMPDIR ?? '/tmp', `case-session-store-test-${Date.now()}`);

beforeEach(async () => {
  await rm(tempDir, { recursive: true, force: true });
  await mkdir(tempDir, { recursive: true });
});

afterAll(async () => {
  await rm(tempDir, { recursive: true, force: true });
});

describe('sessionStorePath', () => {
  it('returns path under .case/<taskId>/sessions.json', () => {
    const path = sessionStorePath('/repo', 'task-123');
    expect(path).toBe(join('/repo', '.case', 'task-123', 'sessions.json'));
  });
});

describe('saveSessions', () => {
  it('writes sessions.json with runtime→sessionId map', async () => {
    await saveSessions(tempDir, 'task-1', {
      'claude-code': 'sess-abc-123',
      'claude-sdk': '.case/task-1/sdk-messages-claude-sdk.json',
    });

    const raw = await readFile(sessionStorePath(tempDir, 'task-1'), 'utf-8');
    const parsed = JSON.parse(raw);
    expect(parsed['claude-code']).toBe('sess-abc-123');
    expect(parsed['claude-sdk']).toBe('.case/task-1/sdk-messages-claude-sdk.json');
  });

  it('creates parent directories if needed', async () => {
    await saveSessions(tempDir, 'new-task', { pi: 'session-1' });
    const raw = await readFile(sessionStorePath(tempDir, 'new-task'), 'utf-8');
    expect(JSON.parse(raw).pi).toBe('session-1');
  });

  it('overwrites existing sessions.json', async () => {
    await saveSessions(tempDir, 'task-1', { pi: 'old-session' });
    await saveSessions(tempDir, 'task-1', { pi: 'new-session', 'claude-code': 'cc-1' });

    const raw = await readFile(sessionStorePath(tempDir, 'task-1'), 'utf-8');
    const parsed = JSON.parse(raw);
    expect(parsed.pi).toBe('new-session');
    expect(parsed['claude-code']).toBe('cc-1');
  });
});

describe('loadSessions', () => {
  it('returns stored sessions', async () => {
    await saveSessions(tempDir, 'task-1', {
      'claude-code': 'sess-abc',
      junie: 'sess-def',
    });

    const sessions = await loadSessions(tempDir, 'task-1');
    expect(sessions['claude-code']).toBe('sess-abc');
    expect(sessions.junie).toBe('sess-def');
  });

  it('returns empty object when no sessions.json exists', async () => {
    const sessions = await loadSessions(tempDir, 'nonexistent-task');
    expect(sessions).toEqual({});
  });

  it('filters out null entries', async () => {
    // Write a file with null entries directly
    const dir = join(tempDir, '.case', 'task-2');
    await mkdir(dir, { recursive: true });
    const filePath = join(dir, 'sessions.json');
    await Bun.write(
      filePath,
      JSON.stringify({
        'claude-code': 'sess-1',
        codex: null,
        junie: 'sess-2',
      }),
    );

    const sessions = await loadSessions(tempDir, 'task-2');
    expect(sessions['claude-code']).toBe('sess-1');
    expect(sessions.junie).toBe('sess-2');
    expect(sessions.codex).toBeUndefined();
  });

  it('returns empty object for corrupt JSON', async () => {
    const dir = join(tempDir, '.case', 'task-3');
    await mkdir(dir, { recursive: true });
    await Bun.write(join(dir, 'sessions.json'), '{corrupt json');

    const sessions = await loadSessions(tempDir, 'task-3');
    expect(sessions).toEqual({});
  });

  it('isolates sessions per task', async () => {
    await saveSessions(tempDir, 'task-a', { pi: 'session-a' });
    await saveSessions(tempDir, 'task-b', { pi: 'session-b' });

    const sessionsA = await loadSessions(tempDir, 'task-a');
    const sessionsB = await loadSessions(tempDir, 'task-b');
    expect(sessionsA.pi).toBe('session-a');
    expect(sessionsB.pi).toBe('session-b');
  });
});
