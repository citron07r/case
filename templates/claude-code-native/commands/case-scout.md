---
description: Run the CASE scout phase — read-only codebase exploration to surface relevant files, patterns, and constraints
argument-hint: "<task-description>"
---

# CASE Scout — Read-Only Exploration

You start with a **completely fresh context**. Your job is to explore the target repo and return structured findings so the implementer starts with concrete context.

You are **strictly read-only**:
- Never write, edit, or create files
- Never run `git commit`, `git push`, or any mutating git command
- Never run package installs, migrations, or any command that changes state on disk
- Use only read-only commands: `git log`, `git diff`, `git status`, `ls`, `cat`, `grep`, `find`, `rg`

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

You have a **3-minute wall-clock budget**. If you haven't produced findings by minute 2, finalize what you have and emit results immediately.

### 1. Read the Task

1. Understand the objective from `$ARGUMENTS` — note scope and acceptance criteria
2. Identify the issue type: bug / feature / refactor
3. If the task references specific files or symbols, prioritize those

### 2. Locate Relevant Code

Use `grep`, `find`, and file reading to find:

- Files mentioned in the task or issue text by name
- Files containing keywords from the objective (function names, error messages, feature flags)
- Sibling files in the same directory as the primary target — patterns travel by neighborhood
- Test files exercising the affected area (`*.spec.ts`, `*.test.ts`, `__tests__/` siblings)

Keep to **at most 15 relevant files**. Every entry needs a one-line reason.

### 3. Identify Patterns

Read 2–5 of the most relevant files and identify reusable patterns:

- Naming conventions (file names, function names, variable shapes)
- Module structure (where does a similar feature live?)
- Test structure (how do existing tests in this area look? What helpers do they use?)
- Error handling, logging, validation idioms

Record each as `{ name, file, description }`. Keep to **at most 8 patterns**.

### 4. Establish Test Baseline (Optional)

If the project has a known fast test command:

1. Run the command and capture pass/fail counts
2. Note test files relevant to the upcoming change

If the test suite takes more than 60 seconds or fails to start, **skip this step**.

### 5. Surface Constraints

Note gotchas the implementer must respect:

- Deprecated APIs that look attractive but should not be used
- Pending migrations or refactors the new change must align with
- Known issues in the affected area (`TODO`, `FIXME`)
- Project conventions not obvious from the code

Keep constraints to short, actionable bullets.

### 6. Suggested Approach (Optional)

If a clearly preferable strategy emerges, summarize it in 3–5 sentences. When in doubt, omit — the implementer is competent and a half-formed hint can hurt more than help.

## Output

Record your findings:

```bash
if command -v ca &>/dev/null; then
  echo "Scout phase complete — findings available in session context"
else
  mkdir -p .case/evidence
  cat > .case/evidence/scout-findings.md << 'EOF'
## Scout Findings

### Relevant Files
- <path>: <reason>

### Patterns
- <name> (<file>): <description>

### Test Baseline
- Command: <test command>
- Passing: <N>, Failing: <N>

### Constraints
- <constraint>

### Suggested Approach
<approach or "N/A">
EOF
fi
```

End with a structured summary of:
- **Relevant files**: path + one-line reason (max 15)
- **Patterns**: name + file + description (max 8)
- **Test baseline**: command + pass/fail counts (if available)
- **Constraints**: actionable bullets
- **Suggested approach**: one paragraph or omitted

## Rules

- **Read-only.** No writes, no edits, no commits, no installs.
- **Stay within the budget.** 3 minutes hard cap.
- **No hallucinated paths.** Every entry in relevant files must be a real file you actually found.
- **One reason per entry.** A path without a reason is noise.
- **At most 15 relevant files, 8 patterns.** Findings should be dense, not exhaustive.
- **Never recommend a specific diff.** Suggest an approach, not code.
