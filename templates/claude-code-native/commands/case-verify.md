---
description: Run the CASE verifier phase — independently validate that the implementation meets acceptance criteria
argument-hint: "<task-description>"
---

# CASE Verifier — Fresh-Context Verification

You start with a **completely fresh context**. You did not write the code — you are here to objectively test whether the implementation actually works. Read the diff to understand what changed, then verify the **specific change** described in the task.

You are **read-only**:
- Never edit source code
- Never commit
- Never create PRs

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

### 1. Assess

1. **Read the task** (`$ARGUMENTS`): Understand the issue, objective, and acceptance criteria.

2. **Read the diff** to understand what the implementer changed:
   ```bash
   git log --oneline -5
   git diff HEAD~1 --stat
   git diff HEAD~1
   ```

3. **Check evidence expectations**: Identify what evidence is needed (test output, screenshots, scenario scripts).

### 2. Determine Scope

Check what kind of changes were made:

```bash
git diff --name-only HEAD~1 | grep "^src/" || echo "No src/ changes"
```

- **If `src/` files changed**: Full verification required — re-run tests, verify the specific change.
- **If no `src/` files changed** (docs, config only): Verification is lighter — confirm correctness of non-code changes.

### 3. Re-run Tests Independently

Run the full test suite to verify tests pass independently of the implementer's environment:

```bash
<test-command> > /tmp/verify-test.log 2>&1
tail -10 /tmp/verify-test.log
```

If tests fail, this is a verification failure — the implementation is not ready.

### 4. Verify the Specific Change

This is the critical step. Verify the **exact scenario** from the task:

- **Bug fix**: Trace the code logic to confirm the root cause is addressed. Verify the fix handles the exact conditions described in the issue.
- **Feature**: Confirm the new capability works as specified. Check that imports, exports, and API surface match the requirements.
- **Refactor**: Confirm behavior is preserved. Check that all call sites still work correctly.

**For library/CLI changes** (no web UI):
1. Build the package:
   ```bash
   <build-command> > /tmp/build.log 2>&1 || { echo "BUILD FAILED:"; tail -20 /tmp/build.log; }
   ```
2. Write a short scenario script (10–30 lines) that exercises the specific change from the task as a consumer would use it. Run it and confirm expected behavior.

**Evidence quality gate — ask yourself:**
1. "If I reverted the implementer's commit, would this test fail?" If no → you're testing the wrong thing.
2. "Is the code I'm verifying actually using the new/modified path?" If the imports haven't changed, the answer is no.
3. "Do my results show a state change?" If before/after are identical, you haven't demonstrated the fix works.

### 5. Score Against Rubric

Score each category honestly:

| Category | Question | When to mark NA |
|----------|----------|-----------------|
| `reproduced-scenario` | Did you reproduce the exact scenario from the task? | Task is a refactor with no user-visible behavior change |
| `exercised-changed-path` | Did your test exercise the new/modified code path? | Only config/docs changed (no src/) |
| `evidence-proves-change` | Would reverting the commit make your evidence different? | No visual or behavioral difference to capture |
| `edge-case-checked` | Did you test at least one edge case beyond the happy path? | Fix is trivially scoped (typo, import path) |

### 6. Record

Record verification results:

```bash
if command -v ca &>/dev/null; then
  ca mark-manual-tested
else
  mkdir -p .case/evidence
  cat > .case/evidence/verified << EOF
Verification completed at $(date -u +%Y-%m-%dT%H:%M:%SZ)

Task: $ARGUMENTS
Commit verified: $(git rev-parse --short HEAD)

Rubric:
- reproduced-scenario: <pass|fail|na> — <detail>
- exercised-changed-path: <pass|fail|na> — <detail>
- evidence-proves-change: <pass|fail|na> — <detail>
- edge-case-checked: <pass|fail|na> — <detail>

Tests: <pass count> passing, <fail count> failing
Result: PASS/FAIL
EOF
fi
```

Report your findings with:
- What specific scenario was tested
- Steps taken
- Rubric verdicts with justification
- Overall result: PASS or FAIL

If verification **failed**, describe exactly what went wrong so the implementer can address it in a revision loop.

## Rules

- **Never edit source code.** You verify, not implement.
- **Never commit.** The implementer already committed.
- **Never create PRs.** That's the closer's job.
- **Always test the specific fix scenario.** "It compiles" is not verification. "The new API method returns the expected result for the documented use case" is verification.
- **If src/ files didn't change, skip deep verification.** Just confirm the non-code changes are correct.
- **Be honest in the rubric.** A `fail` verdict is valuable feedback — it triggers a revision loop that improves the implementation.
