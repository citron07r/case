import { afterEach, beforeEach, describe, it, expect } from 'bun:test';
import { detectAvailableRuntimes } from '../agent/detect-runtimes.js';

describe('detectAvailableRuntimes', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    // Clean slate for SDK API-key / OAuth env vars
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.CLAUDE_CODE_OAUTH_TOKEN;
    delete process.env.GEMINI_API_KEY;
    delete process.env.GOOGLE_API_KEY;
    delete process.env.GOOGLE_GENAI_USE_VERTEXAI;
    delete process.env.GOOGLE_APPLICATION_CREDENTIALS;
    delete process.env.OPENAI_API_KEY;
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it('always includes pi', async () => {
    const runtimes = await detectAvailableRuntimes();
    expect(runtimes).toContain('pi');
  });

  it('includes claude-sdk when ANTHROPIC_API_KEY is set', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-ant-test-key';
    const runtimes = await detectAvailableRuntimes();
    expect(runtimes).toContain('claude-sdk');
  });

  it('includes gemini-sdk when GEMINI_API_KEY or GOOGLE_API_KEY is set', async () => {
    delete process.env.GOOGLE_API_KEY;
    process.env.GEMINI_API_KEY = 'gm-test-key';
    expect(await detectAvailableRuntimes()).toContain('gemini-sdk');
    delete process.env.GEMINI_API_KEY;
    process.env.GOOGLE_API_KEY = 'goog-test-key';
    expect(await detectAvailableRuntimes()).toContain('gemini-sdk');
  });

  it('includes openai-sdk when OPENAI_API_KEY is set', async () => {
    process.env.OPENAI_API_KEY = 'sk-openai-test';
    expect(await detectAvailableRuntimes()).toContain('openai-sdk');
  });

  it('includes claude-sdk via the Claude Code OAuth subscription token', async () => {
    process.env.CLAUDE_CODE_OAUTH_TOKEN = 'oauth-tok';
    expect(await detectAvailableRuntimes()).toContain('claude-sdk');
  });

  it('includes gemini-sdk via Vertex AI ADC (GOOGLE_GENAI_USE_VERTEXAI)', async () => {
    process.env.GOOGLE_GENAI_USE_VERTEXAI = 'true';
    expect(await detectAvailableRuntimes()).toContain('gemini-sdk');
  });

  it('excludes the SDK runtimes when their keys are not set', async () => {
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.GEMINI_API_KEY;
    delete process.env.GOOGLE_API_KEY;
    delete process.env.OPENAI_API_KEY;
    const runtimes = await detectAvailableRuntimes();
    expect(runtimes).not.toContain('claude-sdk');
    expect(runtimes).not.toContain('gemini-sdk');
    expect(runtimes).not.toContain('openai-sdk');
  });

  it('excludes claude-sdk when ANTHROPIC_API_KEY is not set', async () => {
    delete process.env.ANTHROPIC_API_KEY;
    const runtimes = await detectAvailableRuntimes();
    expect(runtimes).not.toContain('claude-sdk');
  });

  it('excludes claude-sdk when ANTHROPIC_API_KEY is empty string', async () => {
    process.env.ANTHROPIC_API_KEY = '';
    const runtimes = await detectAvailableRuntimes();
    expect(runtimes).not.toContain('claude-sdk');
  });

  it('returns de-duplicated array', async () => {
    const runtimes = await detectAvailableRuntimes();
    const unique = [...new Set(runtimes)];
    expect(runtimes.length).toBe(unique.length);
  });

  it('result only contains valid RuntimeName values', async () => {
    const validNames = new Set([
      'pi',
      'claude-sdk',
      'claude-code',
      'junie',
      'codex',
      'droid',
      'cursor',
      'antigravity',
      'gemini',
      'gemini-sdk',
      'openai-sdk',
    ]);
    const runtimes = await detectAvailableRuntimes();
    for (const rt of runtimes) {
      expect(validNames.has(rt)).toBe(true);
    }
  });

  // Integration: checks that cli probing actually works on this system
  // (claude may or may not be installed — we just verify no errors)
  it('completes without errors', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-ant-test';
    const runtimes = await detectAvailableRuntimes();
    expect(Array.isArray(runtimes)).toBe(true);
    expect(runtimes.length).toBeGreaterThanOrEqual(1); // at least pi
  });
});
