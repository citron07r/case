/**
 * Tool-specific installation paths for `ca setup`.
 *
 * Returns the target directories/files where CASE integration templates
 * should be installed, for both global (user-scoped) and per-repo modes.
 */

import { join } from 'node:path';
import { homedir } from 'node:os';

export type ToolName = 'claude-code' | 'junie' | 'codex' | 'droid';

export const ALL_TOOLS: ToolName[] = ['claude-code', 'junie', 'codex', 'droid'];

export type SetupMode = 'integrated' | 'native';

export const ALL_MODES: SetupMode[] = ['integrated', 'native'];

export function isValidSetupMode(mode: string): mode is SetupMode {
  return (ALL_MODES as string[]).includes(mode);
}

export function isValidToolName(name: string): name is ToolName {
  return (ALL_TOOLS as string[]).includes(name);
}

/** A mapping from template source path (relative to templates/) to target path (absolute). */
export interface TemplateMapping {
  /** Relative path inside `templates/` directory. */
  src: string;
  /** Absolute destination path. */
  dest: string;
  /** Whether this is an append-to-AGENTS.md operation rather than a file copy. */
  agentsMdAppend?: boolean;
}

function setupHomeDir(): string {
  return process.env.HOME || process.env.USERPROFILE || homedir();
}

/** Get all template mappings for a global (user-scoped) install. */
export function getGlobalMappings(tools: ToolName[]): TemplateMapping[] {
  const home = setupHomeDir();
  const mappings: TemplateMapping[] = [];

  for (const tool of tools) {
    switch (tool) {
      case 'claude-code':
        mappings.push(
          { src: 'claude-code/commands/case-run.md', dest: join(home, '.claude', 'commands', 'case-run.md') },
          { src: 'claude-code/commands/case-status.md', dest: join(home, '.claude', 'commands', 'case-status.md') },
          { src: 'claude-code/commands/case-check.md', dest: join(home, '.claude', 'commands', 'case-check.md') },
        );
        break;
      case 'junie':
        mappings.push(
          {
            src: 'junie/skills/case-pipeline/SKILL.md',
            dest: join(home, '.junie', 'skills', 'case-pipeline', 'SKILL.md'),
          },
          { src: 'junie/commands/case.md', dest: join(home, '.junie', 'commands', 'case.md') },
          { src: 'junie/agents/case-scout.md', dest: join(home, '.junie', 'agents', 'case-scout.md') },
          { src: 'junie/agents/case-implementer.md', dest: join(home, '.junie', 'agents', 'case-implementer.md') },
          { src: 'junie/agents/case-verifier.md', dest: join(home, '.junie', 'agents', 'case-verifier.md') },
          { src: 'junie/agents/case-reviewer.md', dest: join(home, '.junie', 'agents', 'case-reviewer.md') },
        );
        break;
      case 'codex':
        mappings.push({
          src: 'codex-droid/AGENTS.md.partial',
          dest: join(home, '.codex', 'AGENTS.md'),
          agentsMdAppend: true,
        });
        break;
      case 'droid':
        // Droid has no user-scoped global config directory — it reads AGENTS.md from
        // the project root only. Skip for global installs.
        break;
    }
  }

  return mappings;
}

/** Get all native template mappings for a global (user-scoped) install. */
export function getNativeGlobalMappings(tools: ToolName[]): TemplateMapping[] {
  const home = setupHomeDir();
  const mappings: TemplateMapping[] = [];

  for (const tool of tools) {
    switch (tool) {
      case 'claude-code':
        mappings.push(
          { src: 'claude-code-native/commands/case-native.md', dest: join(home, '.claude', 'commands', 'case-native.md') },
          { src: 'claude-code-native/commands/case-scout.md', dest: join(home, '.claude', 'commands', 'case-scout.md') },
          { src: 'claude-code-native/commands/case-implement.md', dest: join(home, '.claude', 'commands', 'case-implement.md') },
          { src: 'claude-code-native/commands/case-verify.md', dest: join(home, '.claude', 'commands', 'case-verify.md') },
          { src: 'claude-code-native/skills/case-principles.md', dest: join(home, '.claude', 'skills', 'case-principles.md') },
        );
        break;
      case 'junie':
        mappings.push(
          {
            src: 'junie-native/skills/case-workflow/SKILL.md',
            dest: join(home, '.junie', 'skills', 'case-workflow', 'SKILL.md'),
          },
          { src: 'junie-native/commands/case-native.md', dest: join(home, '.junie', 'commands', 'case-native.md') },
          { src: 'junie-native/agents/case-native-scout.md', dest: join(home, '.junie', 'agents', 'case-native-scout.md') },
          { src: 'junie-native/agents/case-native-implementer.md', dest: join(home, '.junie', 'agents', 'case-native-implementer.md') },
          { src: 'junie-native/agents/case-native-verifier.md', dest: join(home, '.junie', 'agents', 'case-native-verifier.md') },
          { src: 'junie-native/agents/case-native-reviewer.md', dest: join(home, '.junie', 'agents', 'case-native-reviewer.md') },
          { src: 'junie-native/hooks/case-hooks.json', dest: join(home, '.junie', 'hooks', 'case-hooks.json') },
        );
        break;
      case 'codex':
        mappings.push({
          src: 'codex-droid-native/AGENTS.md.partial',
          dest: join(home, '.codex', 'AGENTS.md'),
          agentsMdAppend: true,
        });
        break;
      case 'droid':
        // Droid has no user-scoped global config directory — it reads AGENTS.md from
        // the project root only. Skip for global installs.
        break;
    }
  }

  return mappings;
}

/** Get all template mappings for a per-repo install. */
export function getRepoMappings(repoPath: string, tools: ToolName[]): TemplateMapping[] {
  const mappings: TemplateMapping[] = [];

  for (const tool of tools) {
    switch (tool) {
      case 'claude-code':
        mappings.push(
          { src: 'claude-code/commands/case-run.md', dest: join(repoPath, '.claude', 'commands', 'case-run.md') },
          {
            src: 'claude-code/commands/case-status.md',
            dest: join(repoPath, '.claude', 'commands', 'case-status.md'),
          },
          { src: 'claude-code/commands/case-check.md', dest: join(repoPath, '.claude', 'commands', 'case-check.md') },
        );
        break;
      case 'junie':
        mappings.push(
          {
            src: 'junie/skills/case-pipeline/SKILL.md',
            dest: join(repoPath, '.junie', 'skills', 'case-pipeline', 'SKILL.md'),
          },
          { src: 'junie/commands/case.md', dest: join(repoPath, '.junie', 'commands', 'case.md') },
          { src: 'junie/agents/case-scout.md', dest: join(repoPath, '.junie', 'agents', 'case-scout.md') },
          {
            src: 'junie/agents/case-implementer.md',
            dest: join(repoPath, '.junie', 'agents', 'case-implementer.md'),
          },
          { src: 'junie/agents/case-verifier.md', dest: join(repoPath, '.junie', 'agents', 'case-verifier.md') },
          { src: 'junie/agents/case-reviewer.md', dest: join(repoPath, '.junie', 'agents', 'case-reviewer.md') },
        );
        break;
      case 'codex':
      case 'droid':
        // Both codex and droid read AGENTS.md from the project root.
        // Only add once (avoid duplicate if both tools are selected).
        if (!mappings.some((m) => m.dest === join(repoPath, 'AGENTS.md'))) {
          mappings.push({
            src: 'codex-droid/AGENTS.md.partial',
            dest: join(repoPath, 'AGENTS.md'),
            agentsMdAppend: true,
          });
        }
        break;
    }
  }

  return mappings;
}

/** Get all native template mappings for a per-repo install. */
export function getNativeRepoMappings(repoPath: string, tools: ToolName[]): TemplateMapping[] {
  const mappings: TemplateMapping[] = [];

  for (const tool of tools) {
    switch (tool) {
      case 'claude-code':
        mappings.push(
          { src: 'claude-code-native/commands/case-native.md', dest: join(repoPath, '.claude', 'commands', 'case-native.md') },
          { src: 'claude-code-native/commands/case-scout.md', dest: join(repoPath, '.claude', 'commands', 'case-scout.md') },
          { src: 'claude-code-native/commands/case-implement.md', dest: join(repoPath, '.claude', 'commands', 'case-implement.md') },
          { src: 'claude-code-native/commands/case-verify.md', dest: join(repoPath, '.claude', 'commands', 'case-verify.md') },
          { src: 'claude-code-native/skills/case-principles.md', dest: join(repoPath, '.claude', 'skills', 'case-principles.md') },
        );
        break;
      case 'junie':
        mappings.push(
          {
            src: 'junie-native/skills/case-workflow/SKILL.md',
            dest: join(repoPath, '.junie', 'skills', 'case-workflow', 'SKILL.md'),
          },
          { src: 'junie-native/commands/case-native.md', dest: join(repoPath, '.junie', 'commands', 'case-native.md') },
          { src: 'junie-native/agents/case-native-scout.md', dest: join(repoPath, '.junie', 'agents', 'case-native-scout.md') },
          {
            src: 'junie-native/agents/case-native-implementer.md',
            dest: join(repoPath, '.junie', 'agents', 'case-native-implementer.md'),
          },
          { src: 'junie-native/agents/case-native-verifier.md', dest: join(repoPath, '.junie', 'agents', 'case-native-verifier.md') },
          { src: 'junie-native/agents/case-native-reviewer.md', dest: join(repoPath, '.junie', 'agents', 'case-native-reviewer.md') },
          { src: 'junie-native/hooks/case-hooks.json', dest: join(repoPath, '.junie', 'hooks', 'case-hooks.json') },
        );
        break;
      case 'codex':
      case 'droid':
        // Both codex and droid read AGENTS.md from the project root.
        // Only add once (avoid duplicate if both tools are selected).
        if (!mappings.some((m) => m.dest === join(repoPath, 'AGENTS.md'))) {
          mappings.push({
            src: 'codex-droid-native/AGENTS.md.partial',
            dest: join(repoPath, 'AGENTS.md'),
            agentsMdAppend: true,
          });
        }
        break;
    }
  }

  return mappings;
}
