/**
 * Template installer for `ca setup`.
 *
 * Copies template files from `case/templates/` to target locations and
 * handles the AGENTS.md partial-append strategy with idempotent markers.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type { TemplateMapping, ToolName, SetupMode } from './paths.js';
import { getGlobalMappings, getRepoMappings, getNativeGlobalMappings, getNativeRepoMappings } from './paths.js';

const CASE_START_MARKER = '<!-- CASE_PIPELINE_START -->';
const CASE_END_MARKER = '<!-- CASE_PIPELINE_END -->';
const CASE_NATIVE_START_MARKER = '<!-- CASE_NATIVE_PIPELINE_START -->';
const CASE_NATIVE_END_MARKER = '<!-- CASE_NATIVE_PIPELINE_END -->';

export type InstallAction = 'created' | 'skipped' | 'overwritten' | 'appended';

export interface InstallResult {
  dest: string;
  action: InstallAction;
}

export interface InstallOptions {
  force?: boolean;
  tools?: ToolName[];
  mode?: SetupMode;
}

/**
 * Install templates to global (user-scoped) config directories.
 * Returns a list of actions taken for each file.
 */
export function installGlobal(templatesRoot: string, options: InstallOptions = {}): InstallResult[] {
  const tools = options.tools ?? ['claude-code', 'junie', 'codex', 'droid'];
  const mode = options.mode ?? 'integrated';
  const mappings = mode === 'native'
    ? getNativeGlobalMappings(tools)
    : getGlobalMappings(tools);
  const markers = mode === 'native'
    ? { start: CASE_NATIVE_START_MARKER, end: CASE_NATIVE_END_MARKER }
    : { start: CASE_START_MARKER, end: CASE_END_MARKER };
  return installMappings(templatesRoot, mappings, options.force ?? false, markers);
}

/**
 * Install templates to a per-repo directory.
 * Returns a list of actions taken for each file.
 */
export function installRepo(templatesRoot: string, repoPath: string, options: InstallOptions = {}): InstallResult[] {
  const tools = options.tools ?? ['claude-code', 'junie', 'codex', 'droid'];
  const mode = options.mode ?? 'integrated';
  const mappings = mode === 'native'
    ? getNativeRepoMappings(repoPath, tools)
    : getRepoMappings(repoPath, tools);
  const markers = mode === 'native'
    ? { start: CASE_NATIVE_START_MARKER, end: CASE_NATIVE_END_MARKER }
    : { start: CASE_START_MARKER, end: CASE_END_MARKER };
  return installMappings(templatesRoot, mappings, options.force ?? false, markers);
}

interface MarkerPair {
  start: string;
  end: string;
}

/** Process a list of template mappings, copying or appending as appropriate. */
function installMappings(
  templatesRoot: string,
  mappings: TemplateMapping[],
  force: boolean,
  markers: MarkerPair = { start: CASE_START_MARKER, end: CASE_END_MARKER },
): InstallResult[] {
  const results: InstallResult[] = [];

  for (const mapping of mappings) {
    const srcPath = resolve(templatesRoot, mapping.src);
    const content = readFileSync(srcPath, 'utf-8');

    if (mapping.agentsMdAppend) {
      results.push(appendAgentsMd(mapping.dest, content, force, markers));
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
export function appendAgentsMd(
  dest: string,
  partialContent: string,
  force: boolean,
  markers: MarkerPair = { start: CASE_START_MARKER, end: CASE_END_MARKER },
): InstallResult {
  if (!existsSync(dest)) {
    const dir = dirname(dest);
    mkdirSync(dir, { recursive: true });
    writeFileSync(dest, partialContent, 'utf-8');
    return { dest, action: 'created' };
  }

  const existing = readFileSync(dest, 'utf-8');
  const hasSection = existing.includes(markers.start);

  if (hasSection && !force) {
    return { dest, action: 'skipped' };
  }

  if (hasSection && force) {
    // Replace the existing section between markers (inclusive).
    const startIdx = existing.indexOf(markers.start);
    const endIdx = existing.indexOf(markers.end);
    if (startIdx !== -1 && endIdx !== -1) {
      const before = existing.slice(0, startIdx);
      const after = existing.slice(endIdx + markers.end.length);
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
