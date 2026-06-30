---
name: case-workflow
description: CASE multi-agent pipeline for producing reliable PRs using native Junie capabilities. Orchestrates scout → implementer → verifier → reviewer phases with evidence gates between each phase.
---

# CASE Workflow — Native Junie Pipeline

Use this skill when the user asks to run the CASE pipeline, work on an issue through structured phases, or produce a high-quality PR with evidence-backed verification.

This skill orchestrates the full CASE pipeline **natively inside Junie** using subagents with per-phase model selection. The `ca` CLI is used opportunistically for status tracking when available, but the workflow completes successfully without it.

## Pipeline Phases

The CASE pipeline runs four phases sequentially:

1. **Scout** → Read-only exploration. Surfaces relevant files, patterns, and constraints.
2. **Implementer** → Writes code, runs tests, commits with conventional messages.
3. **Verifier** → Validates the implementation meets acceptance criteria and evidence requirements.
4. **Reviewer** → Reviews the diff for quality, correctness, and adherence to conventions.

Each phase is delegated to a dedicated subagent with appropriate tools and model selection.

## `ca` CLI Detection

Before starting the pipeline, check if the `ca` CLI is available:

```bash
if command -v ca &>/dev/null; then
  echo "ca CLI available — will use for status tracking"
  CA_AVAILABLE=true
else
  echo "ca CLI not found — using file-based evidence tracking"
  CA_AVAILABLE=false
fi
```

When `ca` **is available**, use it for:
- `ca session .` — gather repo context (git state, task state, evidence markers)
- `ca mark-tested` — create tested evidence markers after piping test output
- `ca mark-reviewed` — create reviewed evidence markers after review
- `ca status <task.json> <field> [value]` — read/update task JSON fields

When `ca` **is not available**, the workflow still works:
- Use `git log`, `git status`, `git diff` for repo context
- Track evidence via structured output in the `<<<AGENT_RESULT` blocks
- Record test results in the subagent's summary output
- Use file-based markers in `.case/` directory when needed

## Workflow Execution

### Step 1: Initialize

Gather context about the repository and the task:

```bash
# If ca is available, use session context
if command -v ca &>/dev/null; then
  ca session .
fi

# Always gather git context
git status
git log --oneline -5
```

### Step 2: Delegate to Scout

Delegate to the `case-native-scout` subagent with the task description. The scout is **read-only** and uses a fast model for efficient exploration.

**Evidence gate**: Scout must return a structured `<<<AGENT_RESULT` block with status `completed` or `failed`. A failed scout is non-blocking — proceed to implementation with whatever context is available.

### Step 3: Delegate to Implementer

Pass the scout's findings to the `case-native-implementer` subagent. The implementer uses a strong model and has write access to make code changes.

**Evidence gate**: Implementer must return `<<<AGENT_RESULT` with:
- `status: "completed"` — code changes committed, tests passing
- A valid commit hash in `artifacts.commit`
- `artifacts.testsPassed: true`

If the implementer fails, **do not proceed**. Report the failure to the user.

### Step 4: Delegate to Verifier

Pass the implementer's results to the `case-native-verifier` subagent. The verifier is **read-only** and independently validates the implementation.

**Evidence gate**: Verifier must return `<<<AGENT_RESULT` with:
- A rubric with verdicts for each verification category
- No `fail` verdicts on critical categories

If verification fails, consider re-dispatching the implementer with the verifier's feedback.

### Step 5: Delegate to Reviewer

Pass the full context to the `case-native-reviewer` subagent. The reviewer is **read-only** and checks the diff against quality principles.

**Evidence gate**: Reviewer must return `<<<AGENT_RESULT` with:
- `findings.critical: 0` — no critical findings
- If critical findings exist, consider re-dispatching the implementer

### Step 6: Report Results

Compile results from all phases and report to the user:
- Scout findings summary
- Implementation changes and commit hash
- Verification verdict
- Review findings count (critical/warning/info)

## Evidence Requirements

Each phase produces evidence that gates the next phase:

| Phase | Evidence Produced | Gate Condition |
|-------|------------------|----------------|
| Scout | Structured findings (files, patterns, constraints) | Non-blocking — proceed even if scout fails |
| Implementer | Commit hash, test results, files changed | Must have passing tests and a commit |
| Verifier | Rubric verdicts, screenshots (if applicable) | No critical failures in rubric |
| Reviewer | Findings with severity classification | No critical findings |

## Revision Loops

If a downstream phase (verifier or reviewer) finds critical issues:

1. Collect the failure details from the `<<<AGENT_RESULT` block
2. Re-delegate to the implementer with the feedback as additional context
3. Re-run the failing phase after the implementer addresses the issues
4. Allow at most **2 revision loops** before reporting to the user for manual intervention

## Subagent Reference

| Subagent | Model | Tools | Role |
|----------|-------|-------|------|
| `case-native-scout` | `sonnet` | Read, Grep, Glob, Bash | Read-only exploration |
| `case-native-implementer` | `sonnet` | Read, Grep, Glob, Bash, Write, Edit | Code changes |
| `case-native-verifier` | `sonnet` | Read, Grep, Glob, Bash | Read-only verification |
| `case-native-reviewer` | `sonnet` | Read, Grep, Glob, Bash | Read-only review |

## When to Use

- **User asks to work on an issue**: Trigger the full pipeline (scout → implement → verify → review)
- **User asks to explore/analyze**: Delegate only to the scout subagent
- **User asks to review changes**: Delegate only to the reviewer subagent
- **User asks to verify**: Delegate only to the verifier subagent
