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
    const env = { ...process.env, ...this.buildEnv(options) };

    try {
      const { stdout, stderr, exitCode } = await this.runProcess(command, args, {
        cwd: options.cwd,
        env,
        timeout,
        start,
        onHeartbeat: options.onHeartbeat,
      });

      const durationMs = Date.now() - start;
      const hasAgentResultDelimiter = stdout.includes('<<<AGENT_RESULT');
      let result = parseAgentResult(stdout);

      // Attach captured stderr to parse/agent failures to improve diagnostics
      // (auth failures and CLI crashes often surface on stderr only).
      const stderrTrimmed = stderr.trim();
      const isAgentResultParseFailure =
        result.status === 'failed' && typeof result.error === 'string' && result.error.includes('AGENT_RESULT');
      const isExitUnsuccessfulWithoutParseableResult = exitCode !== 0 && !hasAgentResultDelimiter;
      const shouldAttachStderr = stderrTrimmed && (isAgentResultParseFailure || isExitUnsuccessfulWithoutParseableResult);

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

      return { raw: stdout, result, durationMs };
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
      this.activeProcess.kill('SIGTERM');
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
        child.kill('SIGTERM');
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
