import { readFile } from 'node:fs/promises';
import { writeFile, mkdir } from 'node:fs/promises';
import { dirname, relative, resolve, isAbsolute } from 'node:path';
import { spawn as cpSpawn } from 'node:child_process';
import type { WorkspacePolicy } from '../runtime.js';

/**
 * Tool definition shape expected by the Anthropic SDK messages API.
 * Uses JSON Schema for input_schema (not Zod).
 */
export interface SdkToolDefinition {
  name: string;
  description: string;
  input_schema: {
    type: 'object';
    properties: Record<string, unknown>;
    required: string[];
  };
}

// ---------------------------------------------------------------------------
// Tool definitions
// ---------------------------------------------------------------------------

const READ_FILE_TOOL: SdkToolDefinition = {
  name: 'read_file',
  description:
    'Read the contents of a file. Returns the full file content as a string. ' +
    'Optionally specify a line range to read only a portion of the file.',
  input_schema: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Absolute or relative path to the file to read.' },
      start_line: {
        type: 'number',
        description: 'Optional 1-based start line (inclusive). Omit to read from the beginning.',
      },
      end_line: {
        type: 'number',
        description: 'Optional 1-based end line (inclusive). Omit to read to the end.',
      },
    },
    required: ['path'],
  },
};

const WRITE_FILE_TOOL: SdkToolDefinition = {
  name: 'write_file',
  description:
    'Write content to a file. Creates the file (and parent directories) if it does not exist; ' +
    'overwrites existing content if it does.',
  input_schema: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Absolute or relative path to the file to write.' },
      content: { type: 'string', description: 'The full content to write to the file.' },
    },
    required: ['path', 'content'],
  },
};

const EDIT_FILE_TOOL: SdkToolDefinition = {
  name: 'edit_file',
  description:
    'Apply a search-and-replace edit to a file. The search string must match exactly one ' +
    'contiguous block of text in the file (including whitespace and indentation). ' +
    'If replace is empty, the matched block is deleted.',
  input_schema: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Absolute or relative path to the file to edit.' },
      search: { type: 'string', description: 'Exact text to find in the file (must match exactly once).' },
      replace: { type: 'string', description: 'Replacement text. Empty string deletes the matched block.' },
    },
    required: ['path', 'search', 'replace'],
  },
};

const BASH_TOOL: SdkToolDefinition = {
  name: 'bash',
  description:
    'Execute a shell command in bash. Returns the combined stdout and stderr. ' +
    'Commands are run with a configurable timeout (default 120 seconds). ' +
    'Use for running tests, git operations, file exploration, etc.',
  input_schema: {
    type: 'object',
    properties: {
      command: { type: 'string', description: 'The shell command to execute.' },
      cwd: {
        type: 'string',
        description: 'Optional working directory for the command. Defaults to the workspace root.',
      },
      timeout: {
        type: 'number',
        description: 'Timeout in seconds (default 120). The command is killed if it exceeds this.',
      },
    },
    required: ['command'],
  },
};

// ---------------------------------------------------------------------------
// Policy-based tool selection
// ---------------------------------------------------------------------------

/** All tools available for mutable agents (implementer, retrospective). */
const MUTABLE_TOOLS: SdkToolDefinition[] = [READ_FILE_TOOL, WRITE_FILE_TOOL, EDIT_FILE_TOOL, BASH_TOOL];

/** Read-only tools for scouts, verifiers, reviewers, closers. */
const READ_ONLY_TOOLS: SdkToolDefinition[] = [READ_FILE_TOOL];

/**
 * Return tool definitions filtered by workspace policy.
 * Matches CASE's phase policy: mutable -> all tools, read-only -> file reads only.
 *
 * These are Anthropic-shaped (`{ name, description, input_schema }`). Use the
 * provider converters below for the Gemini / OpenAI SDKs — all three share the
 * same underlying JSON Schemas and the same {@link executeTool} executor.
 */
export function getToolDefinitions(policy: WorkspacePolicy): SdkToolDefinition[] {
  return policy === 'mutable' ? [...MUTABLE_TOOLS] : [...READ_ONLY_TOOLS];
}

/** OpenAI Chat Completions function-tool shape. */
export interface OpenAiToolDefinition {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

/** Tool definitions in OpenAI's `tools: [{ type: 'function', function }]` shape. */
export function getOpenAiToolDefinitions(policy: WorkspacePolicy): OpenAiToolDefinition[] {
  return getToolDefinitions(policy).map((t) => ({
    type: 'function' as const,
    function: { name: t.name, description: t.description, parameters: t.input_schema },
  }));
}

/** Gemini function-declaration shape (one entry per tool). */
export interface GeminiFunctionDeclaration {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

/**
 * Tool definitions as Gemini function declarations. Wrap the result in
 * `{ functionDeclarations: [...] }` when passing to `@google/genai`.
 */
export function getGeminiToolDefinitions(policy: WorkspacePolicy): GeminiFunctionDeclaration[] {
  return getToolDefinitions(policy).map((t) => ({
    name: t.name,
    description: t.description,
    parameters: t.input_schema,
  }));
}

// ---------------------------------------------------------------------------
// Tool execution
// ---------------------------------------------------------------------------

/**
 * Resolve a path relative to the workspace cwd and keep it inside cwd.
 */
function resolvePath(inputPath: string, cwd: string): string {
  const resolved = isAbsolute(inputPath) ? resolve(inputPath) : resolve(cwd, inputPath);
  const root = resolve(cwd);
  const rel = relative(root, resolved);
  if (rel === '..' || rel.startsWith(`..${pathSeparator()}`) || isAbsolute(rel)) {
    throw new Error(`Path escapes workspace: ${inputPath}`);
  }
  return resolved;
}

function pathSeparator(): string {
  return process.platform === 'win32' ? '\\' : '/';
}

async function executeReadFile(
  input: { path: string; start_line?: number; end_line?: number },
  cwd: string,
): Promise<string> {
  const filePath = resolvePath(input.path, cwd);
  const content = await readFile(filePath, 'utf-8');

  if (input.start_line !== undefined || input.end_line !== undefined) {
    const lines = content.split('\n');
    const start = (input.start_line ?? 1) - 1; // Convert to 0-indexed
    const end = input.end_line ?? lines.length;
    return lines.slice(Math.max(0, start), end).join('\n');
  }

  return content;
}

async function executeWriteFile(input: { path: string; content: string }, cwd: string): Promise<string> {
  const filePath = resolvePath(input.path, cwd);
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, input.content, 'utf-8');
  return `File written: ${filePath}`;
}

async function executeEditFile(input: { path: string; search: string; replace: string }, cwd: string): Promise<string> {
  const filePath = resolvePath(input.path, cwd);
  const content = await readFile(filePath, 'utf-8');

  const searchStr = input.search;
  const firstIdx = content.indexOf(searchStr);
  if (firstIdx === -1) {
    throw new Error(`Search string not found in ${filePath}`);
  }
  const lastIdx = content.lastIndexOf(searchStr);
  if (firstIdx !== lastIdx) {
    throw new Error(`Search string matches multiple locations in ${filePath}. Make the search more specific.`);
  }

  const updated = content.slice(0, firstIdx) + input.replace + content.slice(firstIdx + searchStr.length);
  await writeFile(filePath, updated, 'utf-8');
  return `File edited: ${filePath}`;
}

async function executeBash(input: { command: string; cwd?: string; timeout?: number }, cwd: string): Promise<string> {
  const workDir = input.cwd ? resolvePath(input.cwd, cwd) : cwd;
  const timeoutMs = (input.timeout ?? 120) * 1000;

  return new Promise<string>((resolve, reject) => {
    const child = cpSpawn('bash', ['-c', input.command], {
      cwd: workDir,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env },
    });

    let stdout = '';
    let stderr = '';

    child.stdout!.on('data', (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr!.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });

    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      reject(new Error(`Command timed out after ${input.timeout ?? 120}s`));
    }, timeoutMs);

    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      const output = stdout + (stderr ? `\n[stderr]\n${stderr}` : '');
      if (code !== 0) {
        resolve(`[exit code ${code}]\n${output}`);
      } else {
        resolve(output);
      }
    });
  });
}

/**
 * Execute a tool by name with the given input.
 * Returns the tool result as a string.
 * Throws on unrecognized tool names.
 */
export async function executeTool(
  name: string,
  input: unknown,
  cwd: string,
  policy: WorkspacePolicy = 'mutable',
): Promise<string> {
  const args = input as Record<string, unknown>;

  switch (name) {
    case 'read_file':
      return executeReadFile(args as { path: string; start_line?: number; end_line?: number }, cwd);
    case 'write_file':
      if (policy !== 'mutable') throw new Error('Tool write_file is not allowed for read-only agents');
      return executeWriteFile(args as { path: string; content: string }, cwd);
    case 'edit_file':
      if (policy !== 'mutable') throw new Error('Tool edit_file is not allowed for read-only agents');
      return executeEditFile(args as { path: string; search: string; replace: string }, cwd);
    case 'bash':
      if (policy !== 'mutable') throw new Error('Tool bash is not allowed for read-only agents');
      return executeBash(args as { command: string; cwd?: string; timeout?: number }, cwd);
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}
