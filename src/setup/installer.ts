/**
 * Template installer for `ca setup`.
 *
 * Copies template files from `case/templates/` to target locations and
 * handles the AGENTS.md partial-append strategy with idempotent markers.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type { TemplateMapping, ToolName } from './paths.js';
import { getGlobalMappings, getRepoMappings } from './paths.js';

const CASE_START_MARKER = '<!-- CASE_PIPELINE_START -->';
const CASE_END_MARKER = '<!-- CASE_PIPELINE_END -->';

export type InstallAction = 'created' | 'skipped' | 'overwritten' | 'appended';

export interface InstallResult {
  dest: string;
  action: InstallAction;
}

export interface InstallOptions {
  force?: boolean;
  tools?: ToolName[];
}

/**
 * Install templates to global (user-scoped) config directories.
 * Returns a list of actions taken for each file.
 */
export function installGlobal(templatesRoot: string, options: InstallOptions = {}): InstallResult[] {
  const tools = options.tools;
  const mappings = getGlobalMappings(tools ?? ['claude-code', 'junie', 'codex', 'droid']);
  return installMappings(templatesRoot, mappings, options.force ?? false);
}

/**
 * Install templates to a per-repo directory.
 * Returns a list of actions taken for each file.
 */
export function installRepo(templatesRoot: string, repoPath: string, options: InstallOptions = {}): InstallResult[] {
  const tools = options.tools;
  const mappings = getRepoMappings(repoPath, tools ?? ['claude-code', 'junie', 'codex', 'droid']);
  return installMappings(templatesRoot, mappings, options.force ?? false);
}

/** Process a list of template mappings, copying or appending as appropriate. */
function installMappings(templatesRoot: string, mappings: TemplateMapping[], force: boolean): InstallResult[] {
  const results: InstallResult[] = [];

  for (const mapping of mappings) {
    const srcPath = resolve(templatesRoot, mapping.src);
    const content = readFileSync(srcPath, 'utf-8');

    if (mapping.agentsMdAppend) {
      results.push(appendAgentsMd(mapping.dest, content, force));
    } else {
      results.push(copyTemplate(mapping.dest, content, force));
    }
  }

  return results;
}

/** Copy a template file to the destination path. */
function copyTemplate(dest: string, content: string, force: boolean): InstallResult {
  if (existsSync(dest) && !force) {
    return { dest, action: 'skipped' };
  }

  const dir = dirname(dest);
  mkdirSync(dir, { recursive: true });

  const action: InstallAction = existsSync(dest) ? 'overwritten' : 'created';
  writeFileSync(dest, content, 'utf-8');
  return { dest, action };
}

/**
 * Append a CASE section to an AGENTS.md file using start/end markers.
 *
 * - If the file doesn't exist, create it with the partial content.
 * - If the file exists and already contains the CASE section:
 *   - Without --force: skip.
 *   - With --force: replace the existing section.
 * - If the file exists but has no CASE section: append the partial content.
 */
export function appendAgentsMd(dest: string, partialContent: string, force: boolean): InstallResult {
  if (!existsSync(dest)) {
    const dir = dirname(dest);
    mkdirSync(dir, { recursive: true });
    writeFileSync(dest, partialContent, 'utf-8');
    return { dest, action: 'created' };
  }

  const existing = readFileSync(dest, 'utf-8');
  const hasSection = existing.includes(CASE_START_MARKER);

  if (hasSection && !force) {
    return { dest, action: 'skipped' };
  }

  if (hasSection && force) {
    // Replace the existing CASE section between markers (inclusive).
    const startIdx = existing.indexOf(CASE_START_MARKER);
    const endIdx = existing.indexOf(CASE_END_MARKER);
    if (startIdx !== -1 && endIdx !== -1) {
      const before = existing.slice(0, startIdx);
      const after = existing.slice(endIdx + CASE_END_MARKER.length);
      const merged = before + partialContent + after;
      writeFileSync(dest, merged, 'utf-8');
      return { dest, action: 'overwritten' };
    }
  }

  // Append — ensure there's a newline separator.
  const separator = existing.endsWith('\n') ? '\n' : '\n\n';
  writeFileSync(dest, existing + separator + partialContent, 'utf-8');
  return { dest, action: 'appended' };
}
