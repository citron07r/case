import { spawn as cpSpawn, type ChildProcess } from 'node:child_process';
import { access, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { loadSystemPrompt } from '../prompt-loader.js';
import { parseAgentResult } from '../../util/parse-agent-result.js';
import { createLogger } from '../../util/logger.js';
import type { SpawnAgentOptions, SpawnAgentResult } from '../../types.js';
import type { CaseAgentRuntime, WorkspacePolicy } from '../runtime.js';

const log = createLogger();

const INSTRUCTION_FILE = 'AGENTS.md';

/**
 * Determine workspace policy from agent name.
 * Implementer and retrospective agents get full mutable access;
 * all others (scout, verifier, reviewer, closer) are read-only.
 */
export function policyForAgent(agentName: string): WorkspacePolicy {
  switch (agentName) {
    case 'implementer':
    case 'retrospective':
      return 'mutable';
    default:
      return 'read-only';
  }
}

/**
 * Extract a session ID from CLI JSON output.
 *
 * Claude Code with `--output-format json` emits a JSON object (or
 * newline-delimited JSON objects) that may contain a `session_id` field.
 * This function attempts multiple parsing strategies:
 *
 *  1. Parse the entire stdout as a single JSON object
 *  2. Parse the last non-empty line as JSON (streaming NDJSON)
 *  3. Regex extraction as a fallback
 *
 * Returns the session_id string if found, or undefined.
 */
export function extractSessionId(stdout: string): string | undefined {
  if (!stdout) return undefined;

  // Strategy 1: try parsing entire output as a single JSON object
  try {
    const parsed = JSON.parse(stdout);
    if (parsed && typeof parsed.session_id === 'string' && parsed.session_id) {
      return parsed.session_id;
    }
  } catch {
    // Not a single JSON blob — try line-by-line
  }

  // Strategy 2: NDJSON — parse each line, take the last session_id found
  const lines = stdout.split('\n').filter((l) => l.trim());
  let lastSessionId: string | undefined;
  for (const line of lines) {
    try {
      const parsed = JSON.parse(line);
      if (parsed && typeof parsed.session_id === 'string' && parsed.session_id) {
        lastSessionId = parsed.session_id;
      }
    } catch {
      // Not JSON — skip
    }
  }
  if (lastSessionId) return lastSessionId;

  // Strategy 3: regex fallback for "session_id": "..." patterns
  const match = stdout.match(/"session_id"\s*:\s*"([^"]+)"/);
  return match?.[1] ?? undefined;
}

/**
 * Result of unwrapping a CLI JSON envelope.
 */
export interface UnwrappedCliOutput {
  /** The assistant's text content (unwrapped from JSON `result` field, or raw stdout as fallback). */
  text: string;
  /** Session ID extracted from the envelope, if present. */
  sessionId?: string;
}

/**
 * Unwrap structured JSON output from a CLI adapter.
 *
 * Claude Code with `--output-format json` emits a JSON envelope:
 * ```json
 * {"type":"result","result":"<assistant text>","session_id":"..."}
 * ```
 *
 * The assistant text (which contains `<<<AGENT_RESULT ... AGENT_RESULT>>>`)
 * is JSON-escaped inside the `result` string. This function extracts both
 * the raw assistant text and the session ID from the envelope.
 *
 * Supports:
 * - Single JSON object output
 * - NDJSON (newline-delimited JSON) — takes the last line with a `result` field
 *
 * Falls back to returning raw stdout when the output isn't a parseable envelope.
 */
export function unwrapCliJsonOutput(stdout: string): UnwrappedCliOutput {
  if (!stdout) return { text: stdout };

  // Strategy 1: try parsing entire stdout as a single JSON object with a `result` field
  try {
    const parsed = JSON.parse(stdout);
    if (parsed && typeof parsed.result === 'string') {
      return {
        text: parsed.result,
        sessionId: typeof parsed.session_id === 'string' && parsed.session_id ? parsed.session_id : undefined,
      };
    }
  } catch {
    // Not a single JSON blob — try NDJSON
  }

  // Strategy 2: NDJSON — find the last line with a `result` field
  const lines = stdout.split('\n').filter((l) => l.trim());
  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      const parsed = JSON.parse(lines[i]);
      if (parsed && typeof parsed.result === 'string') {
        return {
          text: parsed.result,
          sessionId: typeof parsed.session_id === 'string' && parsed.session_id ? parsed.session_id : undefined,
        };
      }
    } catch {
      // Not JSON — skip
    }
  }

  // Fallback: return raw stdout, attempt regex session ID extraction
  const match = stdout.match(/"session_id"\s*:\s*"([^"]+)"/);
  return {
    text: stdout,
    sessionId: match?.[1],
  };
}

/**
 * Abstract base class for CLI-subprocess-based runtime adapters.
 *
 * Handles the common lifecycle: load system prompt → write temporary
 * AGENTS.md → spawn CLI subprocess → capture stdout/stderr → parse
 * AGENT_RESULT → clean up temp files → return structured result.
 *
 * Subclasses implement the tool-specific details: CLI command name,
 * argument construction, and optional environment variables.
 */
export abstract class CliRuntimeAdapter implements CaseAgentRuntime {
  protected activeProcess: ChildProcess | null = null;

  /**
   * When true, the subclass emits JSON output that may contain a session_id
   * field. The base class will attempt to parse session IDs from stdout.
   * Override in subclasses that use `--output-format json` (e.g. Claude Code).
   */
  readonly supportsJsonOutput: boolean = false;

  /** CLI binary name (e.g. 'claude', 'junie', 'codex', 'droid'). */
  abstract getCommand(): string;

  /**
   * Build CLI arguments for a spawn invocation.
   * @param prompt  The assembled task prompt (user prompt).
   * @param systemPrompt  The loaded system prompt (agent .md content).
   * @param options  Full spawn options for context (cwd, agentName, etc.).
   * @param policy  Workspace policy derived from the agent name.
   */
  abstract buildArgs(
    prompt: string,
    systemPrompt: string,
    options: SpawnAgentOptions,
    policy: WorkspacePolicy,
  ): string[];

  /** Optional extra environment variables for the subprocess. */
  buildEnv(_options: SpawnAgentOptions): Record<string, string> {
    return {};
  }

  /**
   * Extract the assistant text and (optional) session ID from raw stdout.
   *
   * Default behavior:
   *  - When `supportsJsonOutput` is true, unwrap the Claude-Code-style
   *    `{ "result": "...", "session_id": "..." }` envelope (also handled by
   *    Droid, whose `-o json` output uses the same shape).
   *  - Otherwise, return stdout verbatim with no session ID.
   *
   * Subclasses whose JSON has a different shape (e.g. Codex's JSONL event
   * stream with a nested `thread_id`) override this method.
   */
  protected unwrapOutput(stdout: string): { text: string; sessionId?: string } {
    if (this.supportsJsonOutput) return unwrapCliJsonOutput(stdout);
    return { text: stdout };
  }

  async spawn(options: SpawnAgentOptions): Promise<SpawnAgentResult> {
    const timeout = options.timeout ?? 600_000;
    const start = Date.now();
    const command = this.getCommand();

    // --- Verify CLI binary exists (fail fast before any file I/O) ---
    try {
      await this.assertCommandExists(command);
    } catch (err) {
      const durationMs = Date.now() - start;
      const errorMsg = err instanceof Error ? err.message : String(err);
      log.error('CLI agent spawn failed', { agent: options.agentName, command, durationMs, error: errorMsg });
      return {
        raw: '',
        result: {
          status: 'failed',
          summary: '',
          artifacts: {
            commit: null,
            filesChanged: [],
            testsPassed: null,
            screenshotUrls: [],
            evidenceMarkers: [],
            prUrl: null,
            prNumber: null,
          },
          error: `CLI agent spawn error: ${errorMsg}`,
        },
        durationMs,
      };
    }

    // --- Load system prompt ---
    const systemPrompt = await loadSystemPrompt(options.packageRoot, options.agentName);
    const policy = policyForAgent(options.agentName);

    // --- Write temporary AGENTS.md (with backup/restore) ---
    const instructionPath = join(options.cwd, INSTRUCTION_FILE);
    const backupPath = `${instructionPath}.case-backup`;
    let hadExisting = false;

    try {
      await access(instructionPath);
      hadExisting = true;
      await rename(instructionPath, backupPath);
    } catch {
      // No existing AGENTS.md — nothing to back up.
    }

    try {
      // Inside the try/finally so a failed write (ENOSPC, permissions) still
      // restores the user's original AGENTS.md from the backup.
      const instructionContent = this.buildInstructionContent(systemPrompt, options.prompt);
      await writeFile(instructionPath, instructionContent, 'utf-8');

      log.info('spawning CLI agent', {
        agent: options.agentName,
        command,
        cwd: options.cwd,
        policy,
        timeout,
      });

      const args = this.buildArgs(options.prompt, systemPrompt, options, policy);
      const env = { ...process.env, ...this.buildEnv(options), ...resolveProfileEnv(options.env) };

      const { stdout, stderr, exitCode } = await this.runProcess(command, args, {
        cwd: options.cwd,
        env,
        timeout,
        start,
        onHeartbeat: options.onHeartbeat,
      });

      const durationMs = Date.now() - start;

      // When the adapter produces structured JSON output (e.g. Claude Code
      // with --output-format json), unwrap the envelope so parseAgentResult
      // sees the raw assistant text rather than the JSON-escaped envelope.
      // Subclasses with a different JSON shape (e.g. Codex JSONL events)
      // override `unwrapOutput` to extract text + session ID their own way.
      const { text: outputText, sessionId } = this.unwrapOutput(stdout);

      const hasAgentResultDelimiter = outputText.includes('<<<AGENT_RESULT');
      let result = parseAgentResult(outputText);

      // Attach captured stderr to parse/agent failures to improve diagnostics
      // (auth failures and CLI crashes often surface on stderr only).
      const stderrTrimmed = stderr.trim();
      const isAgentResultParseFailure =
        result.status === 'failed' && typeof result.error === 'string' && result.error.includes('AGENT_RESULT');
      const isExitUnsuccessfulWithoutParseableResult = exitCode !== 0 && !hasAgentResultDelimiter;
      const shouldAttachStderr =
        stderrTrimmed && (isAgentResultParseFailure || isExitUnsuccessfulWithoutParseableResult);

      if (shouldAttachStderr) {
        const baseError = result.error ?? '';
        result = {
          ...result,
          error: `${baseError}\n\nCLI stderr:\n${stderrTrimmed}`,
        };
      }

      log.info('CLI agent completed', {
        agent: options.agentName,
        command,
        durationMs,
        exitCode,
        status: result.status,
      });

      return { raw: stdout, result, durationMs, sessionId };
    } catch (err) {
      const durationMs = Date.now() - start;
      const errorMsg = err instanceof Error ? err.message : String(err);

      log.error('CLI agent spawn failed', {
        agent: options.agentName,
        command,
        durationMs,
        error: errorMsg,
      });

      return {
        raw: '',
        result: {
          status: 'failed',
          summary: '',
          artifacts: {
            commit: null,
            filesChanged: [],
            testsPassed: null,
            screenshotUrls: [],
            evidenceMarkers: [],
            prUrl: null,
            prNumber: null,
          },
          error: `CLI agent spawn error: ${errorMsg}`,
        },
        durationMs,
      };
    } finally {
      // --- Clean up AGENTS.md / restore backup ---
      await this.restoreInstructionFile(instructionPath, backupPath, hadExisting);
    }
  }

  createTools(_agentName: string, _cwd: string, _policy?: WorkspacePolicy): unknown[] {
    // External CLI tools own their own tooling — no tools to expose.
    return [];
  }

  abort(): void {
    if (this.activeProcess) {
      killWithEscalation(this.activeProcess);
      this.activeProcess = null;
    }
  }

  /**
   * Build the content for the temporary AGENTS.md instruction file.
   * Combines the system prompt with the task prompt.
   */
  protected buildInstructionContent(systemPrompt: string, taskPrompt: string): string {
    return `${systemPrompt}\n\n---\n\n## Task\n\n${taskPrompt}\n`;
  }

  /**
   * Spawn a child process and capture its stdout/stderr.
   * Resolves when the process exits; rejects on error or timeout.
   */
  private runProcess(
    command: string,
    args: string[],
    opts: {
      cwd: string;
      env: Record<string, string | undefined>;
      timeout: number;
      start: number;
      onHeartbeat?: (elapsedMs: number) => void;
    },
  ): Promise<{ stdout: string; stderr: string; exitCode: number | null }> {
    return new Promise((resolve, reject) => {
      const child = cpSpawn(command, args, {
        cwd: opts.cwd,
        env: opts.env as NodeJS.ProcessEnv,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      this.activeProcess = child;

      let stdout = '';
      let stderr = '';

      child.stdout!.on('data', (chunk: Buffer) => {
        stdout += chunk.toString();
        if (opts.onHeartbeat) opts.onHeartbeat(Date.now() - opts.start);
      });

      child.stderr!.on('data', (chunk: Buffer) => {
        stderr += chunk.toString();
      });

      const timer = setTimeout(() => {
        killWithEscalation(child);
        reject(new Error(`CLI agent timed out after ${opts.timeout}ms`));
      }, opts.timeout);

      child.on('error', (err) => {
        clearTimeout(timer);
        this.activeProcess = null;
        reject(err);
      });

      child.on('close', (code) => {
        clearTimeout(timer);
        this.activeProcess = null;
        resolve({ stdout, stderr, exitCode: code });
      });
    });
  }

  /**
   * Verify the CLI binary is available on PATH.
   * Throws a descriptive error if the command is not found.
   */
  private async assertCommandExists(command: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const whichCmd = process.platform === 'win32' ? 'where' : 'which';
      const child = cpSpawn(whichCmd, [command], { stdio: ['ignore', 'ignore', 'ignore'] });
      child.on('error', () => {
        reject(
          new Error(
            `CLI tool "${command}" is not installed or not on PATH. ` +
              `Install it and ensure it is available before using the ${command} runtime adapter.`,
          ),
        );
      });
      child.on('close', (code) => {
        if (code === 0) {
          resolve();
        } else {
          reject(
            new Error(
              `CLI tool "${command}" is not installed or not on PATH. ` +
                `Install it and ensure it is available before using the ${command} runtime adapter.`,
            ),
          );
        }
      });
    });
  }

  /**
   * Restore or remove the temporary AGENTS.md file.
   */
  private async restoreInstructionFile(
    instructionPath: string,
    backupPath: string,
    hadExisting: boolean,
  ): Promise<void> {
    try {
      if (hadExisting) {
        // Restore the original
        await unlink(instructionPath).catch(() => {});
        await rename(backupPath, instructionPath);
      } else {
        // Remove the temporary file we created
        await unlink(instructionPath);
      }
    } catch {
      // Best-effort cleanup — don't fail the pipeline.
      log.error('Failed to clean up instruction file', { instructionPath });
    }
  }
}

/** Grace period before a SIGTERM'd CLI subprocess is force-killed. */
const SIGKILL_GRACE_MS = 5_000;

/**
 * Send SIGTERM, then escalate to SIGKILL after a grace period if the child
 * has not exited — hung CLIs that ignore SIGTERM must not leak.
 */
function killWithEscalation(child: ChildProcess): void {
  child.kill('SIGTERM');
  const killer = setTimeout(() => {
    if (child.exitCode === null) {
      child.kill('SIGKILL');
    }
  }, SIGKILL_GRACE_MS);
  // Don't hold the event loop open for the grace timer.
  killer.unref?.();
}

/**
 * Resolve a profile's env overrides for a subprocess. Values starting with
 * `$` are indirections into the parent environment (e.g. `"$DROID_KEY_1"`),
 * so secrets stay out of config.json; unresolvable indirections are dropped.
 */
export function resolveProfileEnv(overrides?: Record<string, string>): Record<string, string> {
  if (!overrides) return {};
  const resolved: Record<string, string> = {};
  for (const [name, value] of Object.entries(overrides)) {
    if (value.startsWith('$')) {
      const fromParent = process.env[value.slice(1)];
      if (fromParent !== undefined) resolved[name] = fromParent;
    } else {
      resolved[name] = value;
    }
  }
  return resolved;
}
