import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { existsSync } from 'node:fs';

import { handler } from '../commands/setup.js';

/**
 * Capture process.stdout / process.stderr writes.
 */
function captureStream(stream: NodeJS.WriteStream): { lines: string[]; restore: () => void } {
  const lines: string[] = [];
  const original = stream.write.bind(stream);
  (stream as any).write = (chunk: string | Uint8Array): boolean => {
    lines.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf-8'));
    return true;
  };
  return {
    lines,
    restore: () => {
      (stream as any).write = original;
    },
  };
}

let tempDir: string;
let outCapture: ReturnType<typeof captureStream>;
let errCapture: ReturnType<typeof captureStream>;
const originalEnv = { ...process.env };

beforeEach(async () => {
  tempDir = await mkdtemp(join(tmpdir(), 'case-setup-'));
  process.env.CASE_DATA_DIR = tempDir;
  process.env.HOME = tempDir;
  process.env.USERPROFILE = tempDir;
  outCapture = captureStream(process.stdout);
  errCapture = captureStream(process.stderr);
});

afterEach(async () => {
  outCapture.restore();
  errCapture.restore();
  process.env = { ...originalEnv };
  await rm(tempDir, { recursive: true, force: true });
});

describe('ca setup --help', () => {
  it('prints help and exits 0', async () => {
    const code = await handler(['--help']);
    expect(code).toBe(0);
    const output = outCapture.lines.join('');
    expect(output).toContain('ca setup');
    expect(output).toContain('--global');
    expect(output).toContain('--tool');
    expect(output).toContain('--force');
    expect(output).toContain('--mode');
    expect(output).toContain('native');
    expect(output).toContain('integrated');
  });

  it('-h is an alias for --help', async () => {
    const code = await handler(['-h']);
    expect(code).toBe(0);
  });
});

describe('ca setup validation', () => {
  it('rejects unknown flags', async () => {
    const code = await handler(['--bogus']);
    expect(code).toBe(1);
  });

  it('requires --global or a repo name', async () => {
    const code = await handler([]);
    expect(code).toBe(1);
    expect(errCapture.lines.join('')).toContain('specify --global or a repo name');
  });

  it('rejects --global and repo name together', async () => {
    const code = await handler(['--global', 'myrepo']);
    expect(code).toBe(1);
    expect(errCapture.lines.join('')).toContain('cannot use --global and a repo name together');
  });

  it('rejects invalid --tool name', async () => {
    const code = await handler(['--global', '--tool', 'invalid']);
    expect(code).toBe(1);
    expect(errCapture.lines.join('')).toContain("invalid tool 'invalid'");
  });

  it('rejects invalid --mode value', async () => {
    const code = await handler(['--global', '--mode', 'bogus']);
    expect(code).toBe(1);
    expect(errCapture.lines.join('')).toContain("invalid mode 'bogus'");
  });
});

describe('ca setup --global', () => {
  it('installs global files using real templates', async () => {
    // This test uses the actual case/templates/ directory
    const code = await handler(['--global']);
    expect(code).toBe(0);

    const output = outCapture.lines.join('');
    expect(output).toContain('CASE setup (global)');
    expect(output).toContain('file(s) installed');
  });

  it('respects --tool filter for global install', async () => {
    // Use --force so the test is deterministic even if files already exist on the host
    const code = await handler(['--global', '--tool', 'claude-code', '--force']);
    expect(code).toBe(0);

    const output = outCapture.lines.join('');
    expect(output).toContain('CASE setup (global)');
    // Should only reference claude-code paths (3 files), not junie or codex
    expect(output).not.toContain('.junie');
    expect(output).not.toContain('.codex');
    const lineCount = output.split('\n').filter((l: string) => l.includes('case-')).length;
    expect(lineCount).toBe(3);
  });
});

describe('ca setup <repo-name>', () => {
  it('reports error when repo is not found in projects.json', async () => {
    // Set up a minimal projects.json with config
    await writeFile(
      join(tempDir, 'projects.json'),
      JSON.stringify({ repos: [{ name: 'existing-repo', path: '/tmp/existing', remote: 'git@x', language: 'ts', packageManager: 'bun', commands: {} }] }),
    );

    // Write config.json so loadProjectsManifest finds it
    const { writeConfig } = await import('../data-dir.js');
    writeConfig({ projects: './projects.json' });

    const code = await handler(['nonexistent-repo']);
    expect(code).toBe(1);
    expect(errCapture.lines.join('')).toContain("repo 'nonexistent-repo' not found");
  });

  it('installs repo files when project is found', async () => {
    const repoDir = await mkdtemp(join(tmpdir(), 'case-repo-'));
    try {
      await writeFile(
        join(tempDir, 'projects.json'),
        JSON.stringify({
          repos: [{
            name: 'test-repo',
            path: repoDir,
            remote: 'git@github.com:org/test.git',
            language: 'typescript',
            packageManager: 'bun',
            commands: {},
          }],
        }),
      );

      const { writeConfig } = await import('../data-dir.js');
      writeConfig({ projects: './projects.json' });

      const code = await handler(['test-repo']);
      expect(code).toBe(0);

      const output = outCapture.lines.join('');
      expect(output).toContain('CASE setup');
      expect(output).toContain('file(s) installed');

      // Verify files were created
      expect(existsSync(join(repoDir, '.claude', 'commands', 'case-run.md'))).toBe(true);
      expect(existsSync(join(repoDir, '.junie', 'skills', 'case-pipeline', 'SKILL.md'))).toBe(true);
      expect(existsSync(join(repoDir, 'AGENTS.md'))).toBe(true);
    } finally {
      await rm(repoDir, { recursive: true, force: true });
    }
  });

  it('second run skips existing files', async () => {
    const repoDir = await mkdtemp(join(tmpdir(), 'case-repo-'));
    try {
      await writeFile(
        join(tempDir, 'projects.json'),
        JSON.stringify({
          repos: [{
            name: 'test-repo',
            path: repoDir,
            remote: 'git@github.com:org/test.git',
            language: 'typescript',
            packageManager: 'bun',
            commands: {},
          }],
        }),
      );

      const { writeConfig } = await import('../data-dir.js');
      writeConfig({ projects: './projects.json' });

      // First run
      await handler(['test-repo']);
      outCapture.lines.length = 0;

      // Second run
      const code = await handler(['test-repo']);
      expect(code).toBe(0);
      const output = outCapture.lines.join('');
      expect(output).toContain('0 file(s) installed');
      expect(output).toContain('skipped');
    } finally {
      await rm(repoDir, { recursive: true, force: true });
    }
  });

  it('--force overwrites existing files in repo', async () => {
    const repoDir = await mkdtemp(join(tmpdir(), 'case-repo-'));
    try {
      await writeFile(
        join(tempDir, 'projects.json'),
        JSON.stringify({
          repos: [{
            name: 'test-repo',
            path: repoDir,
            remote: 'git@github.com:org/test.git',
            language: 'typescript',
            packageManager: 'bun',
            commands: {},
          }],
        }),
      );

      const { writeConfig } = await import('../data-dir.js');
      writeConfig({ projects: './projects.json' });

      // First run
      await handler(['test-repo']);

      // Modify a file
      await writeFile(join(repoDir, '.claude', 'commands', 'case-run.md'), '# modified');

      outCapture.lines.length = 0;

      // Second run with --force
      const code = await handler(['--force', 'test-repo']);
      expect(code).toBe(0);

      const output = outCapture.lines.join('');
      expect(output).toContain('overwritten');

      // File should be restored to template content
      const content = await readFile(join(repoDir, '.claude', 'commands', 'case-run.md'), 'utf-8');
      expect(content).toContain('CASE Pipeline Run');
    } finally {
      await rm(repoDir, { recursive: true, force: true });
    }
  });
});

describe('ca setup --global --mode native', () => {
  it('installs native global files', async () => {
    const code = await handler(['--global', '--mode', 'native']);
    expect(code).toBe(0);

    const output = outCapture.lines.join('');
    expect(output).toContain('CASE setup (global, native)');
    expect(output).toContain('file(s) installed');
  });

  it('installs native junie files with --tool junie', async () => {
    const code = await handler(['--global', '--mode', 'native', '--tool', 'junie', '--force']);
    expect(code).toBe(0);

    const output = outCapture.lines.join('');
    // Should reference case-native and case-workflow paths, not integrated ones
    expect(output).toContain('case-native');
    expect(output).toContain('case-workflow');
    // 7 junie-native files
    const fileLines = output.split('\n').filter((l: string) => l.includes('case-native') || l.includes('case-workflow') || l.includes('case-hooks'));
    expect(fileLines.length).toBe(7);
  });

  it('installs native claude-code files with --tool claude-code', async () => {
    const code = await handler(['--global', '--mode', 'native', '--tool', 'claude-code', '--force']);
    expect(code).toBe(0);

    const output = outCapture.lines.join('');
    expect(output).not.toContain('.junie');
    // 5 claude-code-native files
    const fileLines = output.split('\n').filter((l: string) => l.includes('case-') && l.trim().startsWith('●'));
    expect(fileLines.length).toBe(5);
  });

  it('default mode is integrated (no --mode flag)', async () => {
    const code = await handler(['--global']);
    expect(code).toBe(0);

    const output = outCapture.lines.join('');
    // Should say "global" not "global, native"
    expect(output).toContain('CASE setup (global)');
    expect(output).not.toContain('native');
  });

  it('both modes can coexist without conflicts', async () => {
    // Install integrated first (uses --force since homedir may already have files)
    const code1 = await handler(['--global', '--force']);
    expect(code1).toBe(0);
    const integratedOutput = outCapture.lines.join('');
    outCapture.lines.length = 0;

    // Install native second
    const code2 = await handler(['--global', '--mode', 'native', '--force']);
    expect(code2).toBe(0);
    const nativeOutput = outCapture.lines.join('');

    // Integrated installed its files (case.md, case-scout.md, etc.)
    expect(integratedOutput).toContain('case.md');
    expect(integratedOutput).toContain('case-scout.md');
    expect(integratedOutput).not.toContain('case-native');

    // Native installed its files (case-native.md, case-native-scout.md, case-hooks.json, etc.)
    expect(nativeOutput).toContain('case-native');
    expect(nativeOutput).toContain('case-hooks.json');
    expect(nativeOutput).toContain('case-workflow');
  });
});
