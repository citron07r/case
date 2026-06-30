/**
 * Task-persistent session storage for runtime adapter session IDs.
 *
 * Stores both CLI session IDs (opaque strings like `abc-123-def`) and SDK
 * message file paths (e.g., `.case/task-123/sdk-messages-claude-sdk.json`)
 * under `.case/<taskId>/sessions.json`. This enables crash recovery: when
 * a pipeline resumes, it reloads session IDs so adapters can continue
 * existing CLI/SDK conversations rather than starting fresh.
 */

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';

/** On-disk shape of sessions.json. */
export interface SessionRecord {
  [runtimeName: string]: string | null;
}

/**
 * Resolve the path to the sessions.json file for a given task.
 *
 * Sessions live at `<dataDir>/.case/<taskId>/sessions.json` — co-located
 * with the task's event log and plan.
 */
export function sessionStorePath(dataDir: string, taskId: string): string {
  return resolve(dataDir, '.case', taskId, 'sessions.json');
}

/**
 * Persist session state for a task.
 *
 * Writes the runtime→sessionId map to `.case/<taskId>/sessions.json`.
 * Creates parent directories if they don't exist (first run).
 */
export async function saveSessions(
  dataDir: string,
  taskId: string,
  sessions: Record<string, string>,
): Promise<void> {
  const filePath = sessionStorePath(dataDir, taskId);
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, JSON.stringify(sessions, null, 2) + '\n');
}

/**
 * Load persisted session state for a task.
 *
 * Returns the stored runtime→sessionId map, or an empty object when
 * no sessions.json exists (fresh run or pre-session-persistence tasks).
 */
export async function loadSessions(
  dataDir: string,
  taskId: string,
): Promise<Record<string, string>> {
  const filePath = sessionStorePath(dataDir, taskId);
  try {
    const raw = await readFile(filePath, 'utf-8');
    const parsed = JSON.parse(raw) as SessionRecord;
    // Filter out null entries and return only valid session IDs
    const result: Record<string, string> = {};
    for (const [runtime, sessionId] of Object.entries(parsed)) {
      if (sessionId) {
        result[runtime] = sessionId;
      }
    }
    return result;
  } catch {
    // File doesn't exist or is unparseable — fresh start
    return {};
  }
}
