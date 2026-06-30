---
description: Run the full CASE pipeline natively (scout → implement → verify → review) with autonomous iteration until quality gates pass
argument-hint: "<task-description>"
---

# CASE Native Pipeline

Run the full CASE agent pipeline for the given task using native Claude Code capabilities. Each phase runs sequentially with evidence gates between them. The pipeline iterates autonomously until all quality gates are met or a maximum of 2 revision loops is reached.

## `ca` CLI Detection

Before starting, detect whether the `ca` CLI is available:

```bash
if command -v ca &>/dev/null; then
  echo "CASE_CA=available"
else
  echo "CASE_CA=unavailable"
fi
```

When `ca` **is available**, use it for:
- `ca session .` — gather repo context (git state, task state, evidence markers)
- `ca mark-tested` — create tested evidence markers (pipe test output to it)
- `ca mark-reviewed --critical 0 --warnings <N> --info <N>` — create reviewed evidence markers
- `ca status <task.json> <field> [value]` — read/update task JSON fields

When `ca` **is not available**, fall back to:
- `git log`, `git status`, `git diff` for repo context
- File-based evidence in `.case/evidence/` directory:
  - `.case/evidence/scout-findings.md` — scout output
  - `.case/evidence/tested` — test pass evidence (write test summary here)
  - `.case/evidence/reviewed` — review pass evidence (write review summary here)

## Phase 1: Scout (Read-Only Exploration)

**Objective**: Explore the codebase and surface relevant files, patterns, and constraints before any code changes.

**Rules**: Strictly read-only. Never write, edit, or create source files. Never run mutating commands.

### Steps

1. **Gather context**:
   ```bash
   if command -v ca &>/dev/null; then ca session .; fi
   git status && git log --oneline -5
   ```

2. **Read the task** (`$ARGUMENTS`): Understand the objective, scope, and acceptance criteria. Note the issue type (bug / feature / refactor).

3. **Locate relevant code**: Use `grep`, `find`, and file reading to find:
   - Files mentioned in the task by name
   - Files containing keywords from the objective (function names, error messages)
   - Test files exercising the affected area (`*.spec.ts`, `*.test.ts`, `__tests__/`)
   - Keep to **at most 15 relevant files** — quality over quantity

4. **Identify patterns**: Read 2–5 relevant files and identify:
   - Naming conventions, module structure, test structure
   - Error handling, logging, validation idioms
   - Record as structured notes (at most 8 patterns)

5. **Surface constraints**: Note gotchas the implementation must respect:
   - Deprecated APIs, pending migrations, `TODO`/`FIXME` items
   - Project conventions not obvious from the code

6. **Record scout findings**:
   ```bash
   if command -v ca &>/dev/null; then
     echo "Scout completed — findings recorded via ca"
   else
     mkdir -p .case/evidence
     # Write findings summary to evidence file
     cat > .case/evidence/scout-findings.md << 'FINDINGS'
   ## Scout Findings
   - Relevant files: <list>
   - Patterns: <list>
   - Constraints: <list>
   - Suggested approach: <if applicable>
   FINDINGS
   fi
   ```

**Evidence gate**: Scout findings are non-blocking. Proceed to implementation even if scouting produced minimal results.

---

## Phase 2: Implement

**Objective**: Write code, run automated tests, commit with a conventional message. Make the minimum change that addresses the task.

### Steps

1. **Plan the implementation** based on scout findings and task description.

2. **Implement the fix/feature**:
   - For bugs: write a failing test first, then fix the root cause
   - For features: implement incrementally, running tests after each change
   - For refactors: ensure existing tests still pass after each change

3. **Redirect command output** — never let raw output fill the context:
   ```bash
   # Tests — redirect, extract summary
   <test-command> > /tmp/test.log 2>&1; tail -5 /tmp/test.log
   # Typecheck — only error count
   <typecheck-command> > /tmp/tsc.log 2>&1; grep -c "error" /tmp/tsc.log || echo "0 errors"
   ```

4. **Keep/discard discipline**: After each attempt, check if you made progress:
   - Tests improved → keep the change
   - Tests regressed or stayed the same → `git reset --hard HEAD~1` and try a different approach

5. **Validate** (two tiers):
   - **Tier 1** (fast): Run tests for changed files, typecheck, lint
   - **Tier 2** (full, only if Tier 1 passes): Full test suite, format, build

6. **Commit with conventional message**:
   ```
   type(scope): description
   ```
   Types: `feat`, `fix`, `docs`, `refactor`, `test`, `chore`. Imperative mood. Under 72 chars. Always exclude `.case/` from commits:
   ```bash
   git add -A -- ':!.case/' && git commit -m "type(scope): description"
   ```

7. **Record test evidence**:
   ```bash
   if command -v ca &>/dev/null; then
     <test-command> 2>&1 | ca mark-tested
   else
     mkdir -p .case/evidence
     <test-command> > .case/evidence/test-output.log 2>&1
     echo "Tests passed at $(date -u +%Y-%m-%dT%H:%M:%SZ)" > .case/evidence/tested
     tail -5 .case/evidence/test-output.log >> .case/evidence/tested
   fi
   ```

**Evidence gate**: Implementation must produce:
- A commit with passing tests
- Test evidence (via `ca mark-tested` or `.case/evidence/tested`)

If tests fail, fix the issues before proceeding. Do not move to verification with failing tests.

---

## Phase 3: Verify

**Objective**: Independently validate that the implementation meets acceptance criteria. You are an objective verifier — re-read the diff with fresh eyes.

**Rules**: Read-only. Never edit source code. Never commit.

### Steps

1. **Read the diff**:
   ```bash
   git log --oneline -5
   git diff HEAD~1 --stat
   git diff HEAD~1
   ```

2. **Re-run the test suite** independently:
   ```bash
   <test-command> > /tmp/verify-test.log 2>&1; tail -10 /tmp/verify-test.log
   ```

3. **Verify the specific change**:
   - For bug fixes: confirm the bug is actually fixed by the code change (trace the logic)
   - For features: confirm the new capability works as specified
   - For refactors: confirm behavior is preserved

4. **Score against rubric**:

   | Category | Question |
   |----------|----------|
   | `reproduced-scenario` | Does the change address the exact scenario from the task? |
   | `exercised-changed-path` | Does the test exercise the new/modified code path? |
   | `evidence-proves-change` | Would reverting the commit make the tests fail? |
   | `edge-case-checked` | Was at least one edge case considered? |

5. **Record verification result**:
   ```bash
   if command -v ca &>/dev/null; then
     ca mark-manual-tested
   else
     mkdir -p .case/evidence
     echo "Verification passed at $(date -u +%Y-%m-%dT%H:%M:%SZ)" > .case/evidence/verified
     echo "Rubric: <category verdicts>" >> .case/evidence/verified
   fi
   ```

**Evidence gate**: All rubric categories must pass (or be legitimately NA). If any category fails:
- Record the specific failure
- Loop back to Phase 2 with the failure details as context
- Allow at most 2 revision loops

---

## Phase 4: Review

**Objective**: Review the diff against quality principles and conventions. You are a code reviewer — check for correctness, not just functionality.

**Rules**: Read-only. Never edit source code. Never commit.

### Steps

1. **Read the full diff against main/base**:
   ```bash
   git diff main --stat
   git diff main
   ```

2. **Check against quality principles**:
   - Tests pass and cover changed code paths
   - Conventional commit format
   - No secrets or credentials in the diff
   - Source files under 300 lines (warning) / 500 lines (critical)
   - Minimal scope — no unrelated changes
   - Follows existing repo patterns and conventions
   - Read project config files (CLAUDE.md, .editorconfig, etc.) for repo-specific rules

3. **Classify findings** with severity:
   - **critical** — blocks completion (failing tests, secrets in code, enforced principle violation)
   - **warning** — advisory (large files, missing docs, weak test coverage)
   - **info** — informational (suggested improvements, style notes)

4. **Record review result**:
   ```bash
   if command -v ca &>/dev/null; then
     ca mark-reviewed --critical <N> --warnings <N> --info <N>
   else
     mkdir -p .case/evidence
     echo "Review completed at $(date -u +%Y-%m-%dT%H:%M:%SZ)" > .case/evidence/reviewed
     echo "Findings: <N> critical, <N> warnings, <N> info" >> .case/evidence/reviewed
   fi
   ```

**Evidence gate**: Zero critical findings required. If critical findings exist:
- Do NOT create the reviewed marker
- Loop back to Phase 2 with the critical findings as context
- Allow at most 2 revision loops

---

## Revision Loops

When Phase 3 (verify) or Phase 4 (review) finds critical issues:

1. Collect the specific failure details
2. Return to Phase 2 (implement) with the feedback as additional context
3. Re-run the failing phase after implementation addresses the issues
4. **Maximum 2 revision loops** — if issues persist after 2 loops, report to the user for manual intervention

Track loop count internally. Do not loop indefinitely.

## Final Report

After all phases complete successfully, compile a summary:

- **Scout**: Key findings (relevant files, patterns, constraints)
- **Implement**: What changed, commit hash, test results
- **Verify**: Verification verdict and rubric scores
- **Review**: Finding counts (critical/warning/info)
- **Evidence**: List all evidence markers created

If all evidence gates passed, the task is complete and ready for PR creation.

## Notes

- This pipeline runs entirely within Claude Code — the `ca` CLI is optional
- Each phase maintains read/write discipline (only the implementer writes code)
- Evidence gates prevent advancing with failing quality criteria
- The `/goal` pattern works well with this command — set a goal and let the pipeline iterate
- All file-based evidence goes in `.case/evidence/` to avoid conflicts with `ca`-managed `.case/<slug>/` paths
