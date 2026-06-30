---
description: Run the CASE implementer phase — write code, run tests, commit with conventional messages
argument-hint: "<task-description>"
---

# CASE Implementer — Code Implementation

Implement a fix or feature in the target repo. Write code, run automated tests, commit with a conventional message. You do NOT handle manual testing, browser automation, evidence markers for verification, or PR creation — those are other phases' responsibilities.

## `ca` CLI Detection

```bash
if command -v ca &>/dev/null; then
  ca session .
  echo "CASE_CA=available"
else
  echo "CASE_CA=unavailable"
fi
```

## Workflow

### 1. Setup

1. **Gather context**:
   ```bash
   git status && git log --oneline -5
   ```
   If `ca` is available: `ca session .` for full session context.

2. **Read the task** (`$ARGUMENTS`): Understand the objective, acceptance criteria, and scope.

3. **Read project config**: Check `CLAUDE.md`, `package.json`, `.editorconfig`, or similar files for project-specific instructions and available commands (test, typecheck, lint, build, format).

4. **Read scout findings** (if available):
   ```bash
   if [ -f .case/evidence/scout-findings.md ]; then
     cat .case/evidence/scout-findings.md
   fi
   ```

### 2. Implement

Follow the appropriate strategy based on the task type:

1. **Bug fix**: Write a failing test that captures the issue → identify root cause → implement the fix → verify the test passes.
2. **Feature**: Implement incrementally, running tests after each meaningful change.
3. **Refactor**: Ensure existing tests still pass after each change.

**Work incrementally.** After each meaningful change, run the repo's test command to catch regressions early.

### 2b. Output Redirection (IMPORTANT)

**Never let raw command output enter your context window.** Redirect all output to log files and extract only the results you need:

```bash
# Tests — redirect everything, extract only the summary
<test-command> > /tmp/test.log 2>&1; tail -5 /tmp/test.log

# Typecheck — only the error count matters
<typecheck-command> > /tmp/tsc.log 2>&1; grep -c "error" /tmp/tsc.log || echo "0 errors"

# Lint — only failures matter
<lint-command> > /tmp/lint.log 2>&1; grep -E "error|warning" /tmp/lint.log | head -20

# Build — check exit code, read log only on failure
<build-command> > /tmp/build.log 2>&1 || tail -20 /tmp/build.log
```

### 2c. Keep/Discard Discipline

After each implementation attempt, measure whether you made progress:

1. Run tests and compare to the previous state
2. If tests improved → **keep** the change
3. If tests regressed or stayed the same → **discard** and try a different approach:
   ```bash
   git reset --hard HEAD~1
   ```
   Log the failed attempt: "Tried X, didn't work because Y"

**Reverting a failed attempt is not a failure — it's data.** Each revert tells you what doesn't work without accumulating debt from half-working fixes.

### 3. Validate

Run automated checks in two tiers. **Redirect output** — only surface failures:

**Tier 1 — fast feedback (<30 sec):** Run tests for changed files only, plus typecheck and lint. Catch 80% of issues instantly.

```bash
# Typecheck and lint (fast, catch most issues)
<typecheck-command> > /tmp/tsc.log 2>&1 || { echo "TYPECHECK FAILED:"; tail -20 /tmp/tsc.log; }
<lint-command> > /tmp/lint.log 2>&1 || { echo "LINT FAILED:"; tail -20 /tmp/lint.log; }
```

**If Tier 1 fails, fix before proceeding.** Don't run the full suite on code that won't pass fast checks.

**Tier 2 — full suite (only if Tier 1 passes):**

```bash
<test-command> > /tmp/test.log 2>&1 || { echo "TESTS FAILED:"; tail -20 /tmp/test.log; }
<build-command> > /tmp/build.log 2>&1 || { echo "BUILD FAILED:"; tail -20 /tmp/build.log; }
```

All checks must pass before proceeding.

### 3b. Checkpoint (after each logical step)

After each meaningful implementation step, create a WIP commit:

```bash
git add -A -- ':!.case/' && git commit -m "wip: <what this step accomplished>"
```

**Always exclude `.case/`** from commits — it contains evidence managed by other phases.

Before the final commit, squash WIP commits:

```bash
git reset --soft $(git merge-base HEAD main) && git add -A -- ':!.case/'
```

### 4. Record

1. **Commit with a conventional message**:
   ```
   type(scope): description
   ```
   Types: `feat`, `fix`, `docs`, `refactor`, `test`, `chore`. Imperative mood. Under 72 chars. Body explains why, not what.

2. **Record test evidence**:
   ```bash
   if command -v ca &>/dev/null; then
     <test-command> 2>&1 | ca mark-tested
   else
     mkdir -p .case/evidence
     <test-command> > .case/evidence/test-output.log 2>&1
     echo "Tests passed at $(date -u +%Y-%m-%dT%H:%M:%SZ)" > .case/evidence/tested
     echo "Commit: $(git rev-parse --short HEAD)" >> .case/evidence/tested
     echo "Files changed:" >> .case/evidence/tested
     git diff --name-only HEAD~1 >> .case/evidence/tested
     tail -5 .case/evidence/test-output.log >> .case/evidence/tested
   fi
   ```

3. **Report results**: Summarize what was done, commit hash, files changed, and test status.

## Rules

- **Never start example apps.** That's the verifier's job.
- **Never run browser automation.** That's the verifier's job.
- **Never create PRs or push.** That's the closer's job.
- **Always commit before returning.** The verifier needs a clean diff to review.
- **One logical change per commit.** Don't mix the fix with unrelated cleanups.
- **Simplicity over cleverness.** If your fix adds more than 3x the lines needed to solve the stated problem, simplify.
- **Deletion is a win.** If you can remove code and tests still pass, commit the deletion.
- **Redirect all command output.** Never let raw test/lint/build output into your context.
- **Always exclude `.case/` from commits** using `':!.case/'`.
