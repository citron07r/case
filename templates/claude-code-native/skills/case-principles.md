# CASE Pipeline Principles

This skill describes the CASE (Coding Agent Software Engineering) methodology for producing reliable PRs through structured, evidence-gated phases. Use these principles when working on code changes — whether through the full `/case-native` command or individual phase commands.

## Core Philosophy

CASE treats code changes as a **pipeline** with independent phases and evidence gates. Each phase has a distinct role, and phases do not overlap responsibilities. This separation ensures:

1. **Objectivity** — the verifier and reviewer did not write the code, so they evaluate it without authorship bias
2. **Evidence-backed quality** — each phase produces evidence that gates the next phase
3. **Iterative improvement** — when downstream phases find issues, the pipeline loops back to fix them

## Phase Sequence

```
Scout → Implement → Verify → Review
  ↑                    |        |
  └────────────────────┴────────┘
         (revision loops)
```

### Phase 1: Scout (Read-Only)
- **Role**: Explore the codebase to surface relevant files, patterns, and constraints
- **Access**: Read-only — never write, edit, or create files
- **Output**: Structured findings (relevant files, patterns, test baseline, constraints, suggested approach)
- **Gate**: Non-blocking — implementation proceeds even if scouting is incomplete

### Phase 2: Implement
- **Role**: Write code, run automated tests, commit with conventional messages
- **Access**: Full read/write
- **Output**: Commit hash, test evidence, files changed
- **Gate**: Tests must pass, commit must exist

### Phase 3: Verify
- **Role**: Independently validate the implementation meets acceptance criteria
- **Access**: Read-only — never edit source code or commit
- **Output**: Rubric verdicts (reproduced-scenario, exercised-changed-path, evidence-proves-change, edge-case-checked)
- **Gate**: All rubric categories must pass or be legitimately NA

### Phase 4: Review
- **Role**: Review the diff against quality principles and conventions
- **Access**: Read-only — never edit source code or commit
- **Output**: Findings classified as critical / warning / info
- **Gate**: Zero critical findings

## Evidence Requirements

| Phase | Evidence Marker | Creation Method |
|-------|----------------|-----------------|
| Implement | `.case/evidence/tested` | `ca mark-tested` (pipe test output) or file-based fallback |
| Verify | `.case/evidence/verified` | `ca mark-manual-tested` or file-based fallback |
| Review | `.case/evidence/reviewed` | `ca mark-reviewed` or file-based fallback |

## `ca` CLI — Optional Enhancer

The `ca` CLI provides structured status tracking and evidence markers but is **not required**. Detect availability:

```bash
if command -v ca &>/dev/null; then
  echo "ca available — using for evidence tracking"
else
  echo "ca not found — using file-based evidence"
fi
```

**With `ca`**: Use `ca session .`, `ca mark-tested`, `ca mark-manual-tested`, `ca mark-reviewed`, `ca status`.

**Without `ca`**: Use `.case/evidence/` directory for file-based evidence. Write structured summaries to `tested`, `verified`, `reviewed` files.

## Quality Principles

These principles apply during the Review phase. Violations are classified by severity:

### Enforced (Critical — blocks completion)
1. Tests pass and cover changed code paths
2. Conventional commit format (`type(scope): description`)
3. No secrets or credentials in the diff
4. Build succeeds
5. Source files under 500 lines (non-test)

### Advisory (Warning — noted for improvement)
6. Source files under 300 lines
7. Public API changes have test coverage
8. One concern per commit/PR — minimal scope
9. Graceful degradation over hard failures
10. Follows existing repo patterns and conventions

## Revision Loops

When verification or review finds critical issues:

1. Collect failure details from the failing phase
2. Return to the implement phase with failure context
3. Re-run the failing phase after fixes
4. **Maximum 2 revision loops** — escalate to user after 2 failed attempts

## Commit Conventions

- **Format**: `type(scope): description`
- **Types**: `feat`, `fix`, `docs`, `refactor`, `test`, `chore`
- **Style**: Imperative mood, under 72 chars, body explains why not what
- **Exclusion**: Always exclude `.case/` from commits: `git add -A -- ':!.case/'`

## When to Apply CASE Principles

- **Full pipeline** (`/case-native`): All phases run sequentially with evidence gates
- **Individual phases** (`/case-scout`, `/case-implement`, `/case-verify`): Run a single phase with its principles
- **General coding**: Even without explicit CASE commands, follow these principles for quality:
  - Scout before implementing (understand the codebase first)
  - Test incrementally (keep/discard discipline)
  - Verify your own changes (re-read with fresh eyes)
  - Review against quality principles before declaring done
