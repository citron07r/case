import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeConfig } from '../data-dir.js';
import { EMBEDDED_PACKAGE_ROOT } from '../paths.js';

// Import real config module bypassing any mock.module('../config.js') from other
// test files (e.g., pipeline-tool.spec.ts, cli-orchestrator.spec.ts). The query
// parameter creates a fresh module identity that isn't affected by the mock registry.
const { loadProjectsManifest, resolveRepoPath, buildPipelineConfig } = await import('../config.ts?test-real');

let tempDir: string;
const originalEnv = { ...process.env };

describe('projects config', () => {
  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'case-config-'));
    process.env.CASE_DATA_DIR = tempDir;
  });

  afterEach(async () => {
    process.env = { ...originalEnv };
    await rm(tempDir, { recursive: true, force: true });
  });

  it('uses the configured projects file as the repo path base when package assets are embedded', async () => {
    await mkdir(join(tempDir, 'repos'), { recursive: true });
    await Bun.write(
      join(tempDir, 'projects.json'),
      JSON.stringify({
        repos: [
          {
            name: 'cli',
            evidenceStrategy: 'scenario-script',
            path: 'repos/cli',
            remote: 'git@github.com:workos/workos-cli.git',
            language: 'typescript',
            packageManager: 'pnpm',
            commands: { test: 'pnpm test' },
          },
        ],
      }),
    );
    writeConfig({ projects: './projects.json' });

    const manifest = await loadProjectsManifest(EMBEDDED_PACKAGE_ROOT);

    expect(manifest.repoBasePath).toBe(tempDir);
    expect(resolveRepoPath(manifest.repoBasePath, manifest.repos[0]!.path)).toBe(join(tempDir, 'repos/cli'));
  });
});

describe('buildPipelineConfig — runtime resolution', () => {
  const projectsJson = {
    repos: [
      {
        name: 'myrepo',
        evidenceStrategy: 'test-output',
        path: '/tmp/myrepo',
        remote: 'git@github.com:org/myrepo.git',
        language: 'typescript',
        packageManager: 'bun',
        commands: { test: 'bun test' },
      },
    ],
  };

  let taskJsonPath: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'case-config-rt-'));
    process.env.CASE_DATA_DIR = tempDir;

    // Write projects.json and config.json
    await Bun.write(join(tempDir, 'projects.json'), JSON.stringify(projectsJson));
    writeConfig({ projects: './projects.json' });

    // Create a minimal task.json
    taskJsonPath = join(tempDir, 'test.task.json');
    await writeFile(taskJsonPath, JSON.stringify({ repo: 'myrepo' }));
  });

  afterEach(async () => {
    process.env = { ...originalEnv };
    await rm(tempDir, { recursive: true, force: true });
  });

  it('returns undefined runtimeName when no flag and no config default', async () => {
    // Config has no defaultRuntime
    const config = await buildPipelineConfig({ taskJsonPath });
    expect(config.runtimeName).toBeUndefined();
  });

  it('reads defaultRuntime from config.json', async () => {
    writeConfig({ projects: './projects.json', defaultRuntime: 'claude-code' });
    const config = await buildPipelineConfig({ taskJsonPath });
    expect(config.runtimeName).toBe('claude-code');
  });

  it('CLI flag overrides config defaultRuntime', async () => {
    writeConfig({ projects: './projects.json', defaultRuntime: 'junie' });
    const config = await buildPipelineConfig({ taskJsonPath, runtimeName: 'codex' });
    expect(config.runtimeName).toBe('codex');
  });

  it('ignores invalid defaultRuntime in config.json', async () => {
    writeConfig({ projects: './projects.json', defaultRuntime: 'invalid-runtime' });
    const config = await buildPipelineConfig({ taskJsonPath });
    expect(config.runtimeName).toBeUndefined();
  });

  it('passes pi runtimeName from CLI flag', async () => {
    const config = await buildPipelineConfig({ taskJsonPath, runtimeName: 'pi' });
    expect(config.runtimeName).toBe('pi');
  });

  it('passes droid runtimeName from CLI flag', async () => {
    const config = await buildPipelineConfig({ taskJsonPath, runtimeName: 'droid' });
    expect(config.runtimeName).toBe('droid');
  });
});
