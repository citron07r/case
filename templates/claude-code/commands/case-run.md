---
description: Run the CASE agent pipeline on a GitHub/Linear issue
argument-hint: "<issue-number-or-url>"
---

# CASE Pipeline Run

Run the CASE agent pipeline for the given issue.

## Steps

1. Run `ca run $ARGUMENTS` and stream the output.
2. Report the pipeline result (which phases completed, any failures).
3. If the pipeline created a PR, report the PR URL.

## Notes

- The pipeline runs: scout → implementer → verifier → reviewer → closer → retrospective.
- Each phase is gated — the pipeline stops if a phase fails and reports the failure reason.
- Use `ca session .` to check progress if the run is long-running.
- Use `ca watch <taskSlug>` to live-tail the event log in another terminal (get the slug from `.case/active`).
