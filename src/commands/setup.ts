/**
 * `ca setup` — install CASE integration files for coding tools.
 *
 * Modes:
 *   `ca setup --global`       Install user-scoped configs for all tools
 *   `ca setup <repo-name>`    Install per-repo configs for a project from projects.json
 *   `ca setup --tool <name>`  Limit to a specific tool (claude-code, junie, codex, droid)
 *   `ca setup --force`        Overwrite existing files
 *   `ca setup --mode native`  Install principle-driven (agent-native) templates
 */

import { parseArgs } from 'node:util';
import { resolve } from 'node:path';
// config.js is imported dynamically inside handler() with a query parameter
// to avoid Bun mock.module contamination from other spec files.
import { resolvePackageRoot } from '../paths.js';
import { installGlobal, installRepo } from '../setup/installer.js';
import { isValidToolName, isValidSetupMode, ALL_TOOLS, ALL_MODES } from '../setup/paths.js';
import type { ToolName, SetupMode } from '../setup/paths.js';
import type { InstallResult } from '../setup/installer.js';

export const description = 'Install CASE integration files for coding tools';

export async function handler(argv: string[]): Promise<number> {
  if (argv.includes('--help') || argv.includes('-h')) {
    printHelp();
    return 0;
  }

  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      options: {
        global: { type: 'boolean' },
        tool: { type: 'string' },
        force: { type: 'boolean' },
        mode: { type: 'string' },
      },
      allowPositionals: true,
      strict: true,
    });
  } catch (err) {
    process.stderr.write(`ca setup: ${(err as Error).message}\n`);
    printHelp();
    return 1;
  }

  const isGlobal = parsed.values.global ?? false;
  const force = parsed.values.force ?? false;
  const toolFlag = parsed.values.tool as string | undefined;
  const modeFlag = parsed.values.mode as string | undefined;
  const repoName = parsed.positionals[0];

  // Validate --tool flag
  let tools: ToolName[] | undefined;
  if (toolFlag) {
    if (!isValidToolName(toolFlag)) {
      process.stderr.write(`ca setup: invalid tool '${toolFlag}'. Must be one of: ${ALL_TOOLS.join(', ')}\n`);
      return 1;
    }
    tools = [toolFlag];
  }

  // Validate --mode flag
  let mode: SetupMode = 'integrated';
  if (modeFlag) {
    if (!isValidSetupMode(modeFlag)) {
      process.stderr.write(`ca setup: invalid mode '${modeFlag}'. Must be one of: ${ALL_MODES.join(', ')}\n`);
      return 1;
    }
    mode = modeFlag;
  }

  // Must specify either --global or a repo name
  if (!isGlobal && !repoName) {
    process.stderr.write('ca setup: specify --global or a repo name.\n');
    printHelp();
    return 1;
  }

  // Cannot specify both --global and a repo name
  if (isGlobal && repoName) {
    process.stderr.write('ca setup: cannot use --global and a repo name together.\n');
    return 1;
  }

  const caseRoot = resolvePackageRoot();
  const templatesRoot = resolve(caseRoot, 'templates');

  let results: InstallResult[];

  if (isGlobal) {
    results = installGlobal(templatesRoot, { force, tools, mode });
    const modeLabel = mode === 'native' ? 'global, native' : 'global';
    process.stdout.write(`CASE setup (${modeLabel}):\n`);
  } else {
    // Resolve repo path from projects.json
    let repoPath: string;
    try {
      // Non-literal specifier with the `?setup` query: the query gives Bun a
      // distinct module instance (dodging mock.module contamination from other
      // spec files), and the indirection stops tsc from resolving the
      // query-suffixed path (TS2307). The cast restores full typing.
      const configSpecifier = '../config.js?setup';
      const { loadProjectsManifest, resolveRepoPath: resolveRepo } = (await import(
        configSpecifier
      )) as typeof import('../config.js');
      const manifest = await loadProjectsManifest(caseRoot);
      const project = manifest.repos.find((p) => p.name === repoName);
      if (!project) {
        const available = manifest.repos.map((p) => p.name).join(', ');
        process.stderr.write(`ca setup: repo '${repoName}' not found in projects.json. Available: ${available}\n`);
        return 1;
      }
      repoPath = resolveRepo(manifest.repoBasePath, project.path);
    } catch (err) {
      process.stderr.write(`ca setup: ${(err as Error).message}\n`);
      return 1;
    }

    results = installRepo(templatesRoot, repoPath, { force, tools, mode });
    process.stdout.write(`CASE setup (${repoName} → ${repoPath}):\n`);
  }

  // Print summary
  for (const r of results) {
    const icon = r.action === 'skipped' ? '○' : '●';
    process.stdout.write(`  ${icon} ${r.action.padEnd(12)} ${r.dest}\n`);
  }

  const created = results.filter((r) => r.action !== 'skipped').length;
  const skipped = results.filter((r) => r.action === 'skipped').length;
  process.stdout.write(`\n${created} file(s) installed, ${skipped} skipped.\n`);
  if (skipped > 0 && !force) {
    process.stdout.write('Use --force to overwrite existing files.\n');
  }

  return 0;
}

function printHelp(): void {
  process.stdout.write(
    [
      'Usage: ca setup [options] [repo-name]',
      '',
      'Install CASE integration files for coding tools (Claude Code, Junie, Codex, Droid).',
      '',
      'Modes:',
      '  ca setup --global          Install user-scoped configs (~/.claude/, ~/.junie/, ~/.codex/)',
      '  ca setup <repo-name>       Install per-repo configs for a project from projects.json',
      '',
      'Options:',
      '  --mode <mode>              Template mode: integrated (default) or native (principle-driven)',
      '  --tool <name>              Limit to a specific tool: claude-code, junie, codex, droid',
      '  --force                    Overwrite existing files',
      '  --help, -h                 Show this help',
      '',
      'The integrated mode (default) installs templates that shell out to `ca` commands.',
      'The native mode installs principle-driven templates that encode CASE phase workflow',
      'directly into agent-native instructions, with optional `ca` usage when available.',
      '',
      'Templates are read from case/templates/ and copied to the appropriate directories.',
      'Running setup multiple times is safe — existing files are skipped unless --force is used.',
      'Both modes can coexist — native templates use distinct file names (case-native-*).',
      'Re-run after updating CASE to refresh integration files.',
      '',
    ].join('\n'),
  );
}
