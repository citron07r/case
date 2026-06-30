import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join, dirname } from 'node:path';

/**
 * Persist in-process agent message history for session continuity.
 *
 * SDK/in-process runtimes (Claude SDK, Gemini SDK, OpenAI SDK, PI) maintain
 * their own conversation state — unlike CLI adapters that delegate to the CLI's
 * own session management. Each runtime's message array is serialized to
 * `.case/<taskId>/sdk-messages-<runtime>.json` so that:
 *
 * 1. A subsequent phase dispatched to the same runtime can resume the
 *    conversation (session continuity across phases).
 * 2. Crash recovery can reload the last message state and continue.
 *
 * The store is generic over the message shape: each runtime persists its own
 * provider-native message type (Anthropic `MessageParam`, Gemini `Content`,
 * OpenAI `ChatCompletionMessageParam`, PI `AgentMessage`). The on-disk format
 * is plain JSON, so the store does not need to understand the message contents.
 */

/** File path convention for message persistence. */
export function messageStorePath(dataDir: string, runtimeLabel: string): string {
  return join(dataDir, `sdk-messages-${runtimeLabel}.json`);
}

/**
 * Save the full message history to disk.
 * @returns The path where messages were saved (acts as the session ID).
 */
export async function saveMessages<T>(
  dataDir: string,
  runtimeLabel: string,
  messages: T[],
): Promise<string> {
  const filePath = messageStorePath(dataDir, runtimeLabel);
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, JSON.stringify(messages, null, 2), 'utf-8');
  return filePath;
}

/**
 * Load a previously saved message history.
 * Returns an empty array if the file does not exist or cannot be parsed.
 */
export async function loadMessages<T>(sessionPath: string): Promise<T[]> {
  try {
    const raw = await readFile(sessionPath, 'utf-8');
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed as T[];
  } catch {
    return [];
  }
}
