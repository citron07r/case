/**
 * Auth resolution for the in-process SDK runtimes.
 *
 * Policy (per the project preference): prefer OAuth / subscription credentials
 * when available so the SDK runtimes can ride an existing subscription instead
 * of metered API-key billing; fall back to an API key otherwise.
 *
 * Provider support:
 *  - Anthropic: OAuth via a Claude Code subscription token
 *    (`CLAUDE_CODE_OAUTH_TOKEN`, produced by `claude setup-token`), passed as a
 *    Bearer `authToken` with the `anthropic-beta: oauth-2025-04-20` header.
 *    Falls back to `ANTHROPIC_API_KEY` (the SDK's default).
 *  - Gemini: OAuth via Vertex AI + Google Application Default Credentials
 *    (`gcloud auth application-default login`, a service account, or
 *    `GOOGLE_GENAI_USE_VERTEXAI=true`). Falls back to `GEMINI_API_KEY` /
 *    `GOOGLE_API_KEY`.
 *  - OpenAI: no usable OAuth path — the public API does not accept ChatGPT /
 *    Codex OAuth tokens — so API key (`OPENAI_API_KEY`) only.
 *
 * These resolvers are pure (env is injectable) so the policy is unit-testable
 * without real credentials.
 */

type Env = Record<string, string | undefined>;

export type SdkAuthKind = 'oauth' | 'apiKey';

export interface ResolvedSdkAuth {
  kind: SdkAuthKind;
  /** Constructor options to pass to the provider SDK client. */
  options: Record<string, unknown>;
}

/** The `anthropic-beta` header value required when authenticating with an OAuth token. */
export const ANTHROPIC_OAUTH_BETA = 'oauth-2025-04-20';

/**
 * Resolve Anthropic SDK auth: prefer a Claude Code OAuth subscription token,
 * else let the SDK use `ANTHROPIC_API_KEY` from the environment.
 */
export function resolveAnthropicAuth(env: Env = process.env): ResolvedSdkAuth {
  const oauthToken = env.CLAUDE_CODE_OAUTH_TOKEN;
  if (oauthToken) {
    return {
      kind: 'oauth',
      options: {
        authToken: oauthToken,
        defaultHeaders: { 'anthropic-beta': ANTHROPIC_OAUTH_BETA },
      },
    };
  }
  // Pass the key explicitly so runtime-profile env overrides apply; the SDK
  // would otherwise only read the process environment.
  const apiKey = env.ANTHROPIC_API_KEY;
  return { kind: 'apiKey', options: apiKey ? { apiKey } : {} };
}

/**
 * Resolve Gemini SDK auth: prefer Vertex AI + Application Default Credentials
 * (OAuth), else use a Gemini Developer API key.
 */
export function resolveGeminiAuth(env: Env = process.env): ResolvedSdkAuth {
  const useVertex = env.GOOGLE_GENAI_USE_VERTEXAI === 'true' || Boolean(env.GOOGLE_APPLICATION_CREDENTIALS);
  if (useVertex) {
    return {
      kind: 'oauth',
      options: {
        vertexai: true,
        project: env.GOOGLE_CLOUD_PROJECT,
        location: env.GOOGLE_CLOUD_LOCATION ?? 'us-central1',
      },
    };
  }
  const apiKey = env.GEMINI_API_KEY ?? env.GOOGLE_API_KEY;
  return { kind: 'apiKey', options: apiKey ? { apiKey } : {} };
}

/**
 * Resolve OpenAI SDK auth. No OAuth path is available for the public API, so
 * this always uses an API key (`OPENAI_API_KEY`, read by the SDK).
 */
export function resolveOpenAiAuth(env: Env = process.env): ResolvedSdkAuth {
  // Pass the key explicitly so runtime-profile env overrides apply.
  const apiKey = env.OPENAI_API_KEY;
  return { kind: 'apiKey', options: apiKey ? { apiKey } : {} };
}
