import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtemp, rm, readFile, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { installRepo, appendAgentsMd } from '../setup/installer.js';

let templatesDir: string;
let targetDir: string;

const PARTIAL_CONTENT = [
  '<!-- CASE_PIPELINE_START -->',
  '## CASE Pipeline Commands',
  '',
  'Some pipeline content here.',
  '<!-- CASE_PIPELINE_END -->',
].join('\n');

/** Create a minimal template tree that mirrors case/templates/. */
async function scaffoldTemplates(root: string): Promise<void> {
  // Integrated templates
  await mkdir(join(root, 'claude-code', 'commands'), { recursive: true });
  await mkdir(join(root, 'junie', 'skills', 'case-pipeline'), { recursive: true });
  await mkdir(join(root, 'junie', 'commands'), { recursive: true });
  await mkdir(join(root, 'junie', 'agents'), { recursive: true });
  await mkdir(join(root, 'codex-droid'), { recursive: true });

  await writeFile(join(root, 'claude-code', 'commands', 'case-run.md'), '# case-run template');
  await writeFile(join(root, 'claude-code', 'commands', 'case-status.md'), '# case-status template');
  await writeFile(join(root, 'claude-code', 'commands', 'case-check.md'), '# case-check template');
  await writeFile(join(root, 'junie', 'skills', 'case-pipeline', 'SKILL.md'), '# SKILL template');
  await writeFile(join(root, 'junie', 'commands', 'case.md'), '# case command template');
  await writeFile(join(root, 'junie', 'agents', 'case-scout.md'), '# scout template');
  await writeFile(join(root, 'junie', 'agents', 'case-implementer.md'), '# implementer template');
  await writeFile(join(root, 'junie', 'agents', 'case-verifier.md'), '# verifier template');
  await writeFile(join(root, 'junie', 'agents', 'case-reviewer.md'), '# reviewer template');
  await writeFile(join(root, 'codex-droid', 'AGENTS.md.partial'), PARTIAL_CONTENT);
}

beforeEach(async () => {
  templatesDir = await mkdtemp(join(tmpdir(), 'case-tpl-'));
  targetDir = await mkdtemp(join(tmpdir(), 'case-target-'));
  await scaffoldTemplates(templatesDir);
});

afterEach(async () => {
  await rm(templatesDir, { recursive: true, force: true });
  await rm(targetDir, { recursive: true, force: true });
});

describe('installRepo', () => {
  it('creates all expected files for all tools', () => {
    const results = installRepo(templatesDir, targetDir);

    // Claude Code: 3 commands
    expect(existsSync(join(targetDir, '.claude', 'commands', 'case-run.md'))).toBe(true);
    expect(existsSync(join(targetDir, '.claude', 'commands', 'case-status.md'))).toBe(true);
    expect(existsSync(join(targetDir, '.claude', 'commands', 'case-check.md'))).toBe(true);

    // Junie: skill + command + 4 agents
    expect(existsSync(join(targetDir, '.junie', 'skills', 'case-pipeline', 'SKILL.md'))).toBe(true);
    expect(existsSync(join(targetDir, '.junie', 'commands', 'case.md'))).toBe(true);
    expect(existsSync(join(targetDir, '.junie', 'agents', 'case-scout.md'))).toBe(true);
    expect(existsSync(join(targetDir, '.junie', 'agents', 'case-implementer.md'))).toBe(true);
    expect(existsSync(join(targetDir, '.junie', 'agents', 'case-verifier.md'))).toBe(true);
    expect(existsSync(join(targetDir, '.junie', 'agents', 'case-reviewer.md'))).toBe(true);

    // AGENTS.md (codex + droid share one)
    expect(existsSync(join(targetDir, 'AGENTS.md'))).toBe(true);

    // All actions should be 'created' (except AGENTS.md which is also 'created' on first run)
    const created = results.filter((r) => r.action === 'created');
    expect(created.length).toBe(results.length);
  });

  it('copies template content correctly', async () => {
    installRepo(templatesDir, targetDir);
    const content = await readFile(join(targetDir, '.claude', 'commands', 'case-run.md'), 'utf-8');
    expect(content).toBe('# case-run template');
  });

  it('skips existing files without --force', async () => {
    // First install
    installRepo(templatesDir, targetDir);

    // Modify a file to verify it's not overwritten
    await writeFile(join(targetDir, '.claude', 'commands', 'case-run.md'), '# modified');

    // Second install
    const results = installRepo(templatesDir, targetDir);
    const skipped = results.filter((r) => r.action === 'skipped');
    expect(skipped.length).toBe(results.length);

    // Content should still be the modified version
    const content = await readFile(join(targetDir, '.claude', 'commands', 'case-run.md'), 'utf-8');
    expect(content).toBe('# modified');
  });

  it('overwrites existing files with --force', async () => {
    // First install
    installRepo(templatesDir, targetDir);

    // Modify a file
    await writeFile(join(targetDir, '.claude', 'commands', 'case-run.md'), '# modified');

    // Second install with force
    const results = installRepo(templatesDir, targetDir, { force: true });
    const overwritten = results.filter((r) => r.action === 'overwritten');
    expect(overwritten.length).toBeGreaterThan(0);

    // Content should be back to the template
    const content = await readFile(join(targetDir, '.claude', 'commands', 'case-run.md'), 'utf-8');
    expect(content).toBe('# case-run template');
  });

  it('filters by tool with --tool claude-code', () => {
    const results = installRepo(templatesDir, targetDir, { tools: ['claude-code'] });

    // Only Claude Code files
    expect(existsSync(join(targetDir, '.claude', 'commands', 'case-run.md'))).toBe(true);
    expect(existsSync(join(targetDir, '.junie', 'commands', 'case.md'))).toBe(false);
    expect(existsSync(join(targetDir, 'AGENTS.md'))).toBe(false);
    expect(results.length).toBe(3);
  });

  it('filters by tool with --tool junie', () => {
    const results = installRepo(templatesDir, targetDir, { tools: ['junie'] });

    expect(existsSync(join(targetDir, '.junie', 'skills', 'case-pipeline', 'SKILL.md'))).toBe(true);
    expect(existsSync(join(targetDir, '.junie', 'commands', 'case.md'))).toBe(true);
    expect(existsSync(join(targetDir, '.junie', 'agents', 'case-scout.md'))).toBe(true);
    expect(existsSync(join(targetDir, '.claude', 'commands', 'case-run.md'))).toBe(false);
    expect(results.length).toBe(6);
  });

  it('filters by tool with --tool codex (creates AGENTS.md)', () => {
    const results = installRepo(templatesDir, targetDir, { tools: ['codex'] });

    expect(existsSync(join(targetDir, 'AGENTS.md'))).toBe(true);
    expect(existsSync(join(targetDir, '.claude', 'commands', 'case-run.md'))).toBe(false);
    expect(results.length).toBe(1);
  });

  it('codex + droid together produce only one AGENTS.md entry', () => {
    const results = installRepo(templatesDir, targetDir, { tools: ['codex', 'droid'] });
    const agentsMd = results.filter((r) => r.dest.endsWith('AGENTS.md'));
    expect(agentsMd.length).toBe(1);
  });
});

describe('appendAgentsMd', () => {
  it('creates AGENTS.md when it does not exist', async () => {
    const dest = join(targetDir, 'AGENTS.md');
    const result = appendAgentsMd(dest, PARTIAL_CONTENT, false);

    expect(result.action).toBe('created');
    const content = await readFile(dest, 'utf-8');
    expect(content).toBe(PARTIAL_CONTENT);
  });

  it('appends CASE section to existing AGENTS.md without markers', async () => {
    const dest = join(targetDir, 'AGENTS.md');
    await writeFile(dest, '# My Project\n\nExisting content.\n');

    const result = appendAgentsMd(dest, PARTIAL_CONTENT, false);

    expect(result.action).toBe('appended');
    const content = await readFile(dest, 'utf-8');
    expect(content).toContain('# My Project');
    expect(content).toContain('<!-- CASE_PIPELINE_START -->');
    expect(content).toContain('<!-- CASE_PIPELINE_END -->');
  });

  it('skips when CASE section already exists (no --force)', async () => {
    const dest = join(targetDir, 'AGENTS.md');
    await writeFile(dest, '# Project\n\n' + PARTIAL_CONTENT);

    const result = appendAgentsMd(dest, PARTIAL_CONTENT, false);
    expect(result.action).toBe('skipped');
  });

  it('is idempotent: running twice does not duplicate', async () => {
    const dest = join(targetDir, 'AGENTS.md');
    await writeFile(dest, '# My Project\n\nExisting content.\n');

    appendAgentsMd(dest, PARTIAL_CONTENT, false);
    const result2 = appendAgentsMd(dest, PARTIAL_CONTENT, false);

    expect(result2.action).toBe('skipped');
    const content = await readFile(dest, 'utf-8');
    const markerCount = content.split('<!-- CASE_PIPELINE_START -->').length - 1;
    expect(markerCount).toBe(1);
  });

  it('replaces existing CASE section with --force', async () => {
    const dest = join(targetDir, 'AGENTS.md');
    const original = '# Project\n\n' + PARTIAL_CONTENT + '\n\n# Footer\n';
    await writeFile(dest, original);

    const newPartial = '<!-- CASE_PIPELINE_START -->\n## Updated\n<!-- CASE_PIPELINE_END -->';
    const result = appendAgentsMd(dest, newPartial, true);

    expect(result.action).toBe('overwritten');
    const content = await readFile(dest, 'utf-8');
    expect(content).toContain('## Updated');
    expect(content).toContain('# Footer');
    expect(content).not.toContain('Some pipeline content here.');
  });
});
