---
name: case-pipeline
description: CASE multi-agent pipeline for producing reliable PRs. Provides commands for scouting, implementing, verifying, reviewing, and closing issues.
---

# CASE Pipeline

Use this skill when the user asks to run the CASE pipeline, work on a GitHub/Linear issue
through the CASE workflow, or use any `ca` commands.

## Available Commands

| Command                                 | Purpose                                                                           |
| --------------------------------------- | --------------------------------------------------------------------------------- |
| `ca run <issue>`                        | Run the full pipeline (scout → implementer → verifier → reviewer → closer)        |
| `ca run --runtime <name> <issue>`       | Run with a specific runtime (pi, claude-code, junie, codex, droid)                |
| `ca session <repo-path>`                | Print session context (git state, task state, evidence markers)                   |
| `ca status <task.json> <field> [value]` | Read or update a specific field in the task JSON                                  |
| `ca check`                              | Run convention checks across repos                                                |
| `ca check --repo <name>`                | Run convention checks for a specific repo                                         |
| `ca bootstrap <repo>`                   | Verify a repo is ready for agent work                                             |
| `ca mark-tested`                        | Mark the current repo as auto-tested (pipe test output to stdin or pass file arg) |
| `ca mark-manual-tested`                 | Mark the current repo as manually tested                                          |
| `ca mark-reviewed`                      | Mark the current repo as reviewed                                                 |
| `ca watch <taskSlug>`                   | Live-tail the task event log for a given task                                     |

## Pipeline Phases

scout → implementer → verifier → reviewer → closer → retrospective

Each phase is an agent with a specific role:

- **Scout**: Read-only exploration. Surfaces relevant files, patterns, and constraints before implementation.
- **Implementer**: Writes code, runs tests, commits with conventional messages.
- **Verifier**: Validates the implementation meets acceptance criteria and evidence requirements.
- **Reviewer**: Reviews the PR for quality, correctness, and adherence to conventions.
- **Closer**: Finalizes the PR and closes the issue.
- **Retrospective**: Captures learnings for future tasks.

The pipeline handles:

- Crash recovery and checkpointing
- Evidence gates between phases
- Revision loops when verification fails

## When to Use Each Command

- **Starting a new task**: `ca run <issue>` — provide a GitHub issue number, URL, or Linear ID.
- **Checking progress**: `ca session .` — see current branch, active task, and evidence markers.
- **Reading/updating task fields**: `ca status <task.json> <field>` — read or write individual fields (status, prUrl, tested, etc.).
- **Debugging failures**: `ca watch <taskSlug>` — live-tail the event log to see what's happening.
- **Before working in a repo**: `ca session <path>` — get full context on git state and task state.
- **Validating setup**: `ca bootstrap <repo>` — ensure a repo has all prerequisites.
- **Enforcing standards**: `ca check` — verify conventions across all repos.

## Runtime Selection

The pipeline can dispatch work through different coding tool runtimes:

| Runtime       | Description              |
| ------------- | ------------------------ |
| `pi`          | Default built-in runtime |
| `claude-code` | Claude Code CLI          |
| `junie`       | JetBrains Junie CLI      |
| `codex`       | OpenAI Codex CLI         |
| `droid`       | Droid CLI                |

Use `ca run --runtime <name> <issue>` to select a specific runtime.
