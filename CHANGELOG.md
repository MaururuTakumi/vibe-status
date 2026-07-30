# Changelog

## 0.5.0

- Added a product map that connects one product goal, in-scope capabilities,
  explicit out-of-scope boundaries, linked tasks, and the current subtask.
- Added requirement-derived progress and clear labels for AI drafts versus
  human approval claims.
- Added `asd req` commands and backward-compatible local requirement storage.
- Updated the Codex and Claude Code Skills to create a user-value-oriented
  AI-draft map before tracking work, link each new task to one primary
  requirement, and run a 30-second comprehension gate.
- Preserved existing task-only records and the local, read-only dashboard
  model.

## 0.4.0

- Added container-query layouts with three, two, or one column based on the
  available main width, plus full-width task detail views.
- Clarified that the UI polls same-device local records every 10 seconds after
  the tracking AI writes progress; it does not auto-monitor or sync devices.
- Updated Codex and Claude Code Skill guidance for accurate status tracking.
- Added responsive and local-polling regression tests.

## 0.3.0

- Added a reader-first UI for the current state, target state, remaining gap,
  and the process that closes it.
- Added per-subtask gap steps, validation, and stale-record invalidation when
  related state-transition or subtask data changes.
- Updated the Codex and Claude Code Skills to keep the state transition and
  each subtask's contribution understandable to non-engineers.

## 0.2.0

- Added first-class Skills for both Codex and Claude Code.
- Added a non-engineer-friendly semantic status layer for goals, progress,
  blockers, decisions, and user impact.
- Added hierarchical subtasks for work that needs more than a flat checklist.
- Preserved durable task history while making the local dashboard launcher
  safer to reuse and stop.
