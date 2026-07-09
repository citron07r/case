import { describe, it, expect } from 'bun:test';
import {
  resolveAnthropicAuth,
  resolveGeminiAuth,
  resolveOpenAiAuth,
  ANTHROPIC_OAUTH_BETA,
} from '../agent/adapters/sdk-auth.js';

describe('resolveAnthropicAuth', () => {
  it('prefers the Claude Code OAuth subscription token', () => {
    const auth = resolveAnthropicAuth({ CLAUDE_CODE_OAUTH_TOKEN: 'oauth-tok', ANTHROPIC_API_KEY: 'sk-ant' });
    expect(auth.kind).toBe('oauth');
    expect(auth.options.authToken).toBe('oauth-tok');
    expect((auth.options.defaultHeaders as Record<string, string>)['anthropic-beta']).toBe(ANTHROPIC_OAUTH_BETA);
    // Must NOT also set an api key when using OAuth.
    expect(auth.options.apiKey).toBeUndefined();
  });

  it('falls back to an explicit API key so profile env overrides apply', () => {
    const auth = resolveAnthropicAuth({ ANTHROPIC_API_KEY: 'sk-ant' });
    expect(auth.kind).toBe('apiKey');
    expect(auth.options).toEqual({ apiKey: 'sk-ant' });
  });
});

describe('resolveGeminiAuth', () => {
  it('uses Vertex AI + ADC (OAuth) when GOOGLE_GENAI_USE_VERTEXAI=true', () => {
    const auth = resolveGeminiAuth({
      GOOGLE_GENAI_USE_VERTEXAI: 'true',
      GOOGLE_CLOUD_PROJECT: 'proj',
      GOOGLE_CLOUD_LOCATION: 'europe-west1',
    });
    expect(auth.kind).toBe('oauth');
    expect(auth.options.vertexai).toBe(true);
    expect(auth.options.project).toBe('proj');
    expect(auth.options.location).toBe('europe-west1');
  });

  it('uses Vertex AI when GOOGLE_APPLICATION_CREDENTIALS is set (defaults location)', () => {
    const auth = resolveGeminiAuth({ GOOGLE_APPLICATION_CREDENTIALS: '/path/sa.json' });
    expect(auth.kind).toBe('oauth');
    expect(auth.options.location).toBe('us-central1');
  });

  it('falls back to a Gemini API key', () => {
    const auth = resolveGeminiAuth({ GEMINI_API_KEY: 'gm-key' });
    expect(auth.kind).toBe('apiKey');
    expect(auth.options.apiKey).toBe('gm-key');
  });

  it('accepts GOOGLE_API_KEY as the api-key fallback', () => {
    const auth = resolveGeminiAuth({ GOOGLE_API_KEY: 'goog-key' });
    expect(auth.kind).toBe('apiKey');
    expect(auth.options.apiKey).toBe('goog-key');
  });

  it('returns empty options when nothing is configured', () => {
    const auth = resolveGeminiAuth({});
    expect(auth.kind).toBe('apiKey');
    expect(auth.options).toEqual({});
  });
});

describe('resolveOpenAiAuth', () => {
  it('always uses API key (no OAuth path)', () => {
    expect(resolveOpenAiAuth({ OPENAI_API_KEY: 'sk-openai' }).kind).toBe('apiKey');
    expect(resolveOpenAiAuth({}).options).toEqual({});
  });
});
