/**
 * Auto-detection of available runtime adapters.
 *
 * Probes PATH for known agent CLIs and checks environment variables
 * for SDK availability. Used as a fallback layer in the phase runtime
 * resolver when no explicit configuration is provided.
 */

import type { RuntimeName } from '../types.js';

/** CLI binary names mapped to their runtime adapter. */
const CLI_RUNTIME_MAP: ReadonlyArray<{ binary: string; runtime: RuntimeName }> = [
  { binary: 'claude', runtime: 'claude-code' },
  { binary: 'junie', runtime: 'junie' },
  { binary: 'codex', runtime: 'codex' },
  { binary: 'droid', runtime: 'droid' },
  { binary: 'cursor-agent', runtime: 'cursor' },
  { binary: 'agy', runtime: 'antigravity' },
  { binary: 'gemini', runtime: 'gemini' },
];

/**
 * SDK runtimes mapped to the env var(s) that make them available — either an
 * API key or an OAuth/subscription credential (see sdk-auth.ts):
 *  - claude-sdk: ANTHROPIC_API_KEY, or CLAUDE_CODE_OAUTH_TOKEN (subscription).
 *  - gemini-sdk: GEMINI_API_KEY/GOOGLE_API_KEY, or Vertex AI + ADC
 *    (GOOGLE_GENAI_USE_VERTEXAI / GOOGLE_APPLICATION_CREDENTIALS).
 *  - openai-sdk: OPENAI_API_KEY (no OAuth path).
 */
const SDK_RUNTIME_MAP: ReadonlyArray<{ runtime: RuntimeName; available: (env: NodeJS.ProcessEnv) => boolean }> = [
  { runtime: 'claude-sdk', available: (env) => Boolean(env.ANTHROPIC_API_KEY || env.CLAUDE_CODE_OAUTH_TOKEN) },
  {
    runtime: 'gemini-sdk',
    // GOOGLE_GENAI_USE_VERTEXAI is a boolean toggle — only 'true' enables
    // Vertex auth (mirrors resolveGeminiAuth), so 'false'/'0' must not make
    // the runtime look available.
    available: (env) =>
      Boolean(
        env.GEMINI_API_KEY ||
        env.GOOGLE_API_KEY ||
        env.GOOGLE_GENAI_USE_VERTEXAI === 'true' ||
        env.GOOGLE_APPLICATION_CREDENTIALS,
      ),
  },
  { runtime: 'openai-sdk', available: (env) => Boolean(env.OPENAI_API_KEY) },
];

/**
 * Probe the system for available runtimes.
 *
 * Detection rules:
 *   - `pi` is always available (built-in).
 *   - SDK runtimes are available when their provider API key env var is set
 *     (claude-sdk → ANTHROPIC_API_KEY, gemini-sdk → GEMINI_API_KEY/GOOGLE_API_KEY,
 *     openai-sdk → OPENAI_API_KEY).
 *   - CLI-based runtimes are available when their binary is found on PATH.
 *
 * Returns a de-duplicated array of available `RuntimeName` values.
 */
export async function detectAvailableRuntimes(): Promise<RuntimeName[]> {
  const available: RuntimeName[] = ['pi'];

  // SDK runtimes: available when the provider credentials are set.
  for (const { runtime, available: isAvailable } of SDK_RUNTIME_MAP) {
    if (isAvailable(process.env)) {
      available.push(runtime);
    }
  }

  // Probe PATH for CLI binaries
  for (const { binary, runtime } of CLI_RUNTIME_MAP) {
    if (await isBinaryOnPath(binary)) {
      available.push(runtime);
    }
  }

  return available;
}

/**
 * Check whether a binary is available on PATH using `which`.
 *
 * Returns true if the binary resolves, false otherwise. Errors
 * (e.g., `which` itself not found) are silently treated as false.
 */
async function isBinaryOnPath(binary: string): Promise<boolean> {
  try {
    const proc = Bun.spawn(['which', binary], {
      stdout: 'ignore',
      stderr: 'ignore',
    });
    const code = await proc.exited;
    return code === 0;
  } catch {
    return false;
  }
}
