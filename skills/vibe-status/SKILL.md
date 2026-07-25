---
name: vibe-status
description: Start and maintain the local Vibe Status dashboard for long-running vibe-coding work across multiple projects. Use when the user invokes $vibe-status, asks to open the AI work-status dashboard, wants current task progress tracked, or needs Codex to record task transitions, blockers, decisions, handoffs, evidence, and GitHub Issue context.
---

# Vibe Status

Keep project names, task details, Issue snapshots, progress notes, and YAML on
the user's machine.

## First-run onboarding

If the launcher reports that `dashboard root` is not configured, tell the user
to run `./install.sh` inside their Vibe Status checkout. Never invent an
absolute path.

GitHub Issue enrichment is optional. A missing or unauthenticated `gh` CLI must
not block local setup; explain that the user can continue and enable it later
with `gh auth login`. ChatGPT login is not required for the OSS workflow.

After installation, the default dashboard is local at
`http://127.0.0.1:7787/`. Tell the user to invoke
`$vibe-status このプロジェクトの作業を追跡して` from each Codex project they
want to add.

## Start

Run once from the current project:

```bash
python3 ~/.codex/skills/vibe-status/scripts/vibe_status.py start \
  --project "$PWD"
```

Read the returned JSON. Open `launch_url`. Preserve `dashboard_root` for later
CLI updates. If the user only asked to open the dashboard, stop after it is
visible.

Use `--port PORT` or `VIBE_STATUS_PORT` only when the default port is
unavailable. The same port must be used for later `status` and `stop` calls.

## Track the current task

When the invocation includes work to track:

1. Derive a short technical title, a plain-language title, one large theme,
   and two to eight verifiable subtasks.
2. If the user named a GitHub Issue, pass its exact number,
   `OWNER/REPO#NUMBER`, or URL to `--issue`. Do not guess an Issue.
3. Start one task using the `dashboard_root` returned by the start command:

```bash
node "<dashboard_root>/bin/asd.js" start \
  --project "$PWD" \
  --title "<technical title>" \
  --plain-title "<plain-language title>" \
  --theme "<feature or workstream>" \
  --subtask "<technical step>|<plain-language step>"
```

Repeat `--subtask` for each step. Preserve the returned task ID.

## Update protocol

Use the same CLI and task ID at these events:

- Start a subtask: `update TASK_ID --subtask sN --state doing`.
- Finish a subtask: set `done` and add `--evidence type:reference`.
- Become blocked: set `--lifecycle stuck --stuck-reason ...`.
- Need a decision: set `--lifecycle waiting_human --stuck-reason ...` and
  `--needs-human ...`.
- Resume: set `--lifecycle active`, the current subtask to `doing`, and update
  `--note` and `--next`.
- Hand off or end the session: update `--note` and `--next`.
- Finish: verify every subtask has evidence, then run `done TASK_ID`.

Do not invent completion percentages. The dashboard derives progress from
completed subtasks. Do not mark work complete without local evidence.

## Boundaries

- Never upload `.agent-status/` data to a hosted launcher.
- Never write secrets, credentials, patient data, private keys, raw logs, or
  unnecessary personal information into status YAML.
- Do not modify tracked `.gitignore`; the CLI uses the local Git exclude file.
- Reuse a healthy local server instead of starting duplicates.
