import { describe, it, expect } from 'bun:test';
import { join } from 'node:path';
import { mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { getToolDefinitions, executeTool } from '../agent/adapters/sdk-tools.js';

describe('getToolDefinitions', () => {
  it('returns 4 tools for mutable policy', () => {
    const tools = getToolDefinitions('mutable');
    expect(tools).toHaveLength(4);
    const names = tools.map((t) => t.name);
    expect(names).toContain('read_file');
    expect(names).toContain('write_file');
    expect(names).toContain('edit_file');
    expect(names).toContain('bash');
  });

  it('returns only read_file for read-only policy', () => {
    const tools = getToolDefinitions('read-only');
    expect(tools).toHaveLength(1);
    const names = tools.map((t) => t.name);
    expect(names).toContain('read_file');
  });

  it('read-only policy excludes write_file and edit_file', () => {
    const tools = getToolDefinitions('read-only');
    const names = tools.map((t) => t.name);
    expect(names).not.toContain('write_file');
    expect(names).not.toContain('edit_file');
    expect(names).not.toContain('bash');
  });

  it('each tool has required name, description, and input_schema', () => {
    const tools = getToolDefinitions('mutable');
    for (const tool of tools) {
      expect(typeof tool.name).toBe('string');
      expect(tool.name.length).toBeGreaterThan(0);
      expect(typeof tool.description).toBe('string');
      expect(tool.description.length).toBeGreaterThan(0);
      expect(tool.input_schema.type).toBe('object');
      expect(tool.input_schema.properties).toBeDefined();
      expect(Array.isArray(tool.input_schema.required)).toBe(true);
    }
  });

  it('returns new arrays on each call (no shared mutation)', () => {
    const a = getToolDefinitions('mutable');
    const b = getToolDefinitions('mutable');
    expect(a).not.toBe(b);
    expect(a).toEqual(b);
  });
});

describe('executeTool', () => {
  const tmpBase = join(process.env.TMPDIR ?? '/tmp', `case-sdk-tools-test-${Date.now()}`);
  const cwd = join(tmpBase, 'workspace');

  // Setup temp workspace
  async function setup() {
    await mkdir(cwd, { recursive: true });
    await writeFile(join(cwd, 'hello.txt'), 'line1\nline2\nline3\nline4\nline5\n', 'utf-8');
  }

  // Cleanup temp workspace
  async function cleanup() {
    await rm(tmpBase, { recursive: true, force: true });
  }

  describe('read_file', () => {
    it('reads entire file', async () => {
      await setup();
      try {
        const result = await executeTool('read_file', { path: 'hello.txt' }, cwd);
        expect(result).toBe('line1\nline2\nline3\nline4\nline5\n');
      } finally {
        await cleanup();
      }
    });

    it('reads a line range', async () => {
      await setup();
      try {
        const result = await executeTool('read_file', { path: 'hello.txt', start_line: 2, end_line: 4 }, cwd);
        expect(result).toBe('line2\nline3\nline4');
      } finally {
        await cleanup();
      }
    });

    it('throws for nonexistent file', async () => {
      await setup();
      try {
        await expect(executeTool('read_file', { path: 'nonexistent.txt' }, cwd)).rejects.toThrow();
      } finally {
        await cleanup();
      }
    });

    it('rejects paths outside the workspace', async () => {
      await setup();
      try {
        await writeFile(join(tmpBase, 'outside.txt'), 'secret', 'utf-8');
        await expect(executeTool('read_file', { path: '../outside.txt' }, cwd)).rejects.toThrow('escapes workspace');
      } finally {
        await cleanup();
      }
    });
  });

  describe('write_file', () => {
    it('creates a new file with content', async () => {
      await setup();
      try {
        const result = await executeTool('write_file', { path: 'new.txt', content: 'hello world' }, cwd);
        expect(result).toContain('File written');
        const content = await readFile(join(cwd, 'new.txt'), 'utf-8');
        expect(content).toBe('hello world');
      } finally {
        await cleanup();
      }
    });

    it('creates parent directories', async () => {
      await setup();
      try {
        await executeTool('write_file', { path: 'sub/dir/file.txt', content: 'nested' }, cwd);
        const content = await readFile(join(cwd, 'sub/dir/file.txt'), 'utf-8');
        expect(content).toBe('nested');
      } finally {
        await cleanup();
      }
    });

    it('overwrites existing file', async () => {
      await setup();
      try {
        await executeTool('write_file', { path: 'hello.txt', content: 'overwritten' }, cwd);
        const content = await readFile(join(cwd, 'hello.txt'), 'utf-8');
        expect(content).toBe('overwritten');
      } finally {
        await cleanup();
      }
    });

    it('rejects write_file for read-only policy', async () => {
      await setup();
      try {
        await expect(executeTool('write_file', { path: 'new.txt', content: 'x' }, cwd, 'read-only')).rejects.toThrow(
          'not allowed',
        );
      } finally {
        await cleanup();
      }
    });
  });

  describe('edit_file', () => {
    it('replaces matching text', async () => {
      await setup();
      try {
        await executeTool('edit_file', { path: 'hello.txt', search: 'line2\nline3', replace: 'replaced' }, cwd);
        const content = await readFile(join(cwd, 'hello.txt'), 'utf-8');
        expect(content).toBe('line1\nreplaced\nline4\nline5\n');
      } finally {
        await cleanup();
      }
    });

    it('throws when search string not found', async () => {
      await setup();
      try {
        await expect(
          executeTool('edit_file', { path: 'hello.txt', search: 'not_here', replace: 'x' }, cwd),
        ).rejects.toThrow('not found');
      } finally {
        await cleanup();
      }
    });

    it('throws when search matches multiple locations', async () => {
      await setup();
      try {
        // "line" appears in every line
        await expect(
          executeTool('edit_file', { path: 'hello.txt', search: 'line', replace: 'x' }, cwd),
        ).rejects.toThrow('multiple');
      } finally {
        await cleanup();
      }
    });

    it('deletes text when replace is empty', async () => {
      await setup();
      try {
        await executeTool('edit_file', { path: 'hello.txt', search: 'line3\n', replace: '' }, cwd);
        const content = await readFile(join(cwd, 'hello.txt'), 'utf-8');
        expect(content).toBe('line1\nline2\nline4\nline5\n');
      } finally {
        await cleanup();
      }
    });

    it('rejects edit_file for read-only policy', async () => {
      await setup();
      try {
        await expect(
          executeTool('edit_file', { path: 'hello.txt', search: 'line1', replace: 'x' }, cwd, 'read-only'),
        ).rejects.toThrow('not allowed');
      } finally {
        await cleanup();
      }
    });
  });

  describe('bash', () => {
    it('executes a simple command', async () => {
      await setup();
      try {
        const result = await executeTool('bash', { command: 'echo hello' }, cwd);
        expect(result.trim()).toBe('hello');
      } finally {
        await cleanup();
      }
    });

    it('returns non-zero exit code output', async () => {
      await setup();
      try {
        const result = await executeTool('bash', { command: 'exit 42' }, cwd);
        expect(result).toContain('exit code 42');
      } finally {
        await cleanup();
      }
    });

    it('uses workspace cwd by default', async () => {
      await setup();
      try {
        const { realpathSync } = await import('node:fs');
        const result = await executeTool('bash', { command: 'pwd' }, cwd);
        expect(result.trim()).toBe(realpathSync(cwd));
      } finally {
        await cleanup();
      }
    });

    it('respects custom cwd', async () => {
      await setup();
      try {
        const { realpathSync } = await import('node:fs');
        const subDir = join(cwd, 'sub');
        await mkdir(subDir, { recursive: true });
        const result = await executeTool('bash', { command: 'pwd', cwd: 'sub' }, cwd);
        expect(result.trim()).toBe(realpathSync(subDir));
      } finally {
        await cleanup();
      }
    });

    it('rejects bash for read-only policy', async () => {
      await setup();
      try {
        await expect(executeTool('bash', { command: 'touch nope' }, cwd, 'read-only')).rejects.toThrow('not allowed');
      } finally {
        await cleanup();
      }
    });
  });

  it('throws for unknown tool name', async () => {
    await expect(executeTool('unknown_tool', {}, '/tmp')).rejects.toThrow('Unknown tool');
  });
});
