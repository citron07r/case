---
description: Run the CASE agent pipeline natively using Junie subagents (scout → implement → verify → review)
---

# CASE Native Pipeline

Run the full CASE agent pipeline for the given task using native Junie subagents. Each phase runs as a dedicated subagent with appropriate tools and model selection.

## Steps

### 1. Initialize

Gather context about the repository and task:

```bash
# Check if ca CLI is available for enhanced tracking
if command -v ca &>/dev/null; then
  echo "ca CLI detected — using for status tracking"
  ca session .
else
  echo "ca CLI not found — running without status tracking"
fi

# Always gather git context
git status
git log --oneline -5
```

### 2. Scout Phase

Delegate to the `case-native-scout` subagent to explore the codebase and surface relevant files, patterns, and constraints.

- Pass the task description as the prompt argument: `$arguments`
- The scout is **read-only** and uses a fast model
- Collect the `<<<AGENT_RESULT` output for the next phase

**Evidence gate**: Scout returns structured findings. A failed scout is non-blocking — proceed to implementation with available context.

### 3. Implementer Phase

Delegate to the `case-native-implementer` subagent with:
- The original task description
- The scout's findings (relevant files, patterns, constraints, suggested approach)

The implementer has write access and makes code changes, runs tests, and commits.

**Evidence gate**: Implementer must return `<<<AGENT_RESULT` with:
- `status: "completed"` and a commit hash
- `testsPassed: true`

If the implementer fails, **stop and report** the failure to the user.

### 4. Verifier Phase

Delegate to the `case-native-verifier` subagent with:
- The original task description
- The implementer's result (commit hash, files changed)

The verifier is **read-only** and independently validates the implementation.

**Evidence gate**: Verifier must return `<<<AGENT_RESULT` with passing rubric verdicts. If verification fails:
1. Pass verifier feedback back to the implementer
2. Re-run the implementer to address the issues
3. Re-verify (allow at most 2 revision loops)

### 5. Reviewer Phase

Delegate to the `case-native-reviewer` subagent with:
- The original task description
- All prior phase results

The reviewer is **read-only** and checks the diff against quality principles.

**Evidence gate**: Reviewer must return `<<<AGENT_RESULT` with `findings.critical: 0`. If critical findings exist:
1. Pass reviewer feedback back to the implementer
2. Re-run the implementer to address the findings
3. Re-review (allow at most 2 revision loops)

### 6. Report

Compile results from all phases and report to the user:

- **Scout**: Summary of findings (relevant files, patterns, constraints)
- **Implementer**: What was changed, commit hash, test results
- **Verifier**: Verification verdict and rubric scores
- **Reviewer**: Finding counts (critical/warning/info) and any details

If all phases completed successfully, the task is ready for PR creation.

## Notes

- The pipeline runs: scout → implementer → verifier → reviewer
- Each phase is gated — downstream phases check upstream evidence before proceeding
- Revision loops are allowed when verifier or reviewer find critical issues (max 2 loops)
- The `ca` CLI is optional — if available, it provides enhanced status tracking and evidence markers
- All subagents produce `<<<AGENT_RESULT` blocks for structured inter-phase communication
