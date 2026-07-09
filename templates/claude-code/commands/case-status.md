---
description: Show the current CASE pipeline task status
---

# CASE Pipeline Status

Check the current pipeline task status.

## Steps

1. Run `ca session .` and display the output. This prints the current git state, active task, and evidence markers (tested, manual-tested, reviewed).
2. Summarize the current branch, whether a CASE task is active, and which evidence gates have been met.
3. If no active task exists (`.case/active` is missing), report that cleanly.
4. If the user needs to read or update a specific field in the task JSON, use `ca status <task.json> <field> [value]` instead.

## Notes

- `ca session .` is the quick way to get an overview without knowing the task file path.
- `ca status <task.json> <field>` is the low-level command for reading/writing individual task fields (status, prUrl, tested, etc.).
