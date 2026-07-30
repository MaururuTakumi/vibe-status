---
name: vibe-status
description: Start and maintain the local Vibe Status dashboard for long-running vibe-coding work across multiple projects. Use when the user invokes Codex `$vibe-status` or Claude Code `/vibe-status`, asks to open the AI work-status dashboard, wants current task progress tracked, or needs an agent to record task transitions, blockers, decisions, handoffs, evidence, and GitHub Issue context.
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
want to add. Invoke this Skill as `$vibe-status` in Codex or `/vibe-status` in
Claude Code. When a non-default port was selected during installation, use the
local URL returned by the launcher instead of assuming port 7787.

## Start

Run once from the current project:

```bash
vibe_status_launcher="__VIBE_STATUS_LAUNCHER__"
if [ "$vibe_status_launcher" = "__VIBE_STATUS_""LAUNCHER__" ]; then
  vibe_status_launcher="$PWD/skills/vibe-status/scripts/vibe_status.py"
fi
python3 "$vibe_status_launcher" start \
  --project "$PWD"
```

The installer replaces the launcher placeholder with this agent's own Skill
path. The fallback supports running this source Skill directly from the
repository checkout root.

Read the returned JSON. Open `launch_url`. Preserve `dashboard_root` for later
CLI updates. If the user only asked to open the dashboard, stop after it is
visible.

Use `--port PORT` or `VIBE_STATUS_PORT` only when the default port is
unavailable. The same port must be used for later `status` and `stop` calls.

## How status reaches the dashboard

Installing this Skill or opening the dashboard does not continuously monitor
the conversation, code, or terminal. Status changes only when an AI that is
actively tracking the task runs `asd start`, `update`, `add-subtask`, or
`done`, which saves the change to local records on the same device. The
dashboard normally reads those local records again every 10 seconds.

Do not promise that every change appears within 10 seconds. A sleeping,
backgrounded, stopped, or errored AI may not have written a new record, and a
stopped server or failed read cannot refresh the screen. There is no
cross-device synchronization. A separate session that did not invoke this
Skill does not automatically continue tracking an earlier session; invoke the
Skill there and resume the existing task before recording further updates.

## Create and keep the product requirement map current

Every Skill invocation that tracks work must use the project-level product
requirement map in
`.agent-status/requirements.yaml`. It is the stable outer map around changing
tasks: one product goal, the capabilities that are in scope, and the things
that are explicitly out of scope. The dashboard derives requirement progress
from linked tasks; never store or invent a separate requirement completion
percentage. The only exception is an open-only invocation: if the user only
asked to open the dashboard and no work will be tracked, stop after opening it
without creating or changing the map.

Before starting a tracked task, run:

```bash
node "<dashboard_root>/bin/asd.js" req list --project "$PWD" --json
```

- If no requirement map exists, create an AI-draft product goal and at least
  one AI-draft `scope: in` capability before calling `asd start`.
- If the request does not match an existing requirement, add an AI draft
  first with `req add --origin ai`, then link the task to that returned ID.
  Do not invent an ID that is absent from the registry.
- Link every new task to exactly one primary in-scope capability with
  `--requirement <R-number>`. Do not start a new unlinked task. Existing
  unlinked task records remain readable for backward compatibility; their
  existence is not permission to create another one.
- Record a human approval only after an explicit human instruction:
  `req approve R2 --by "<name>"`. This is an approval claim, not independent
  verification. `origin: human` is authorship, not approval. Never infer
  approval from silence or from an AI-authored plan.
- If work would expand the agreed scope, do not silently start it. Add an AI
  draft requirement, record a `decision_requested` event explaining the
  choice and its impact, set the task to `waiting_human`, and wait for the
  human decision before doing that work.
- Do not delete requirements. Move an item to `scope: out` with a concrete
  reason. Changing an approved product-goal statement, a requirement title or
  scope, or an approved out-of-scope reason intentionally removes its approval
  so the changed meaning must be approved again.

Author the map as a user-value contract:

- `product_goal.statement`: one sentence saying who can achieve what useful
  outcome. Do not name files, frameworks, database choices, or implementation.
- `scope: in`: one independently understandable capability a user can use or
  observe that is necessary for the goal.
- `scope: out`: one plausible capability intentionally not delivered now,
  with a concrete reason expressed in user or product terms.

Put technical means, file changes, migrations, libraries, and implementation
steps on the linked task or its subtasks, never in place of goal/in/out
capabilities.

Example for a new map (AI draft first):

```bash
node "<dashboard_root>/bin/asd.js" req set-goal \
  --project "$PWD" \
  --statement "<what the product should make possible>" \
  --origin ai

node "<dashboard_root>/bin/asd.js" req add \
  --project "$PWD" \
  --title "<capability a person should have>" \
  --scope in \
  --origin ai
```

Only after the human explicitly approves, record product-goal and capability
approval separately from their AI-draft creation:

```bash
node "<dashboard_root>/bin/asd.js" req set-goal \
  --project "$PWD" \
  --statement "<the exact unchanged AI-draft product goal>" \
  --origin ai \
  --approved-by "<name>"

node "<dashboard_root>/bin/asd.js" req approve R1 \
  --project "$PWD" \
  --by "<name>"
```

## Track the current task

When the invocation includes work to track:

1. Derive a short technical title, a plain-language title, one large theme,
   and two to eight verifiable subtasks. Use concrete artifact names in each
   `plain_title`, `activity`, and `deliverable`; avoid vague labels such as
   "implementation" or "investigation".
2. Derive `goal` (what becomes possible once this is done), `why_now` (why
   this is needed right now), and `user_impact` (what changes for people
   using the result), each as one plain Japanese sentence from the request. Write
   them as short, honest assumptions rather than confirmed facts when
   inferred; only ask the user when a goal-changing detail is genuinely
   unclear.
   Also derive `plain_theme` and `plain_goal` for the dashboard's first
   reading layer. These must explain the work's meaning, not repeat an
   internal identifier.
   Also record the state transition in reader-facing Japanese as a rule:
   `--plain-current-state` is the observable situation now,
   `--plain-target-state` is the concrete state at completion, and
   `--plain-gap` is the condition still missing between them. For every new
   top-level `--subtask`, pass a matching `--subtask-gap-step` that says which
   part of that difference the step closes. `--subtask-gap-step` repeats in
   the same order as `--subtask` and must have the same count when used.
3. If the user named a GitHub Issue, pass its exact number,
   `OWNER/REPO#NUMBER`, or URL to `--issue`. Do not guess an Issue.
4. Resolve exactly one primary in-scope requirement as described above. If the
   map is absent, create the AI-draft goal and capability first. Never call
   `asd start` without `--requirement` for newly tracked work.
5. Start one task using the `dashboard_root` returned by the start command:

```bash
node "<dashboard_root>/bin/asd.js" start \
  --project "$PWD" \
  --title "<technical title>" \
  --plain-title "<plain-language title>" \
  --theme "<feature or workstream>" \
  --plain-theme "<reader-facing work theme>" \
  --goal "<plain Japanese goal>" \
  --plain-goal "<reader-facing outcome>" \
  --why-now "<plain Japanese reason>" \
  --user-impact "<plain Japanese impact>" \
  --plain-current-state "<observable situation now>" \
  --plain-target-state "<concrete completed situation>" \
  --plain-gap "<condition still missing>" \
  --requirement "<primary in-scope R-number>" \
  --subtask "<technical step>|<plain-language step>" \
  --subtask-gap-step "<which part of the gap this step closes>"
```

Repeat `--subtask` for each step. Preserve the returned task ID.

## Break down work when useful

Keep the flat top-level subtasks readable. Add child subtasks only when one
piece of work has split into at least two independently verifiable pieces.
Hierarchy may be as deep as the work requires within the CLI limit, but prefer
two to four readable levels.

```bash
node "<dashboard_root>/bin/asd.js" add-subtask TASK_ID \
  --parent s1 \
  --title "src/model.js hierarchy validation" \
  --plain-title "src/model.jsの階層検証を追加" \
  --purpose "壊れた親参照を安全に拒否する" \
  --activity "親・循環・深さ・件数の書き込み検証を実装" \
  --technical-area "local YAML model" \
  --technology "Node.js" \
  --deliverable "src/model.js"
```

Record technologies only when repository files, configuration, or direct
evidence confirm they were actually used. Technology, activity, deliverable,
and result fields are AI reports; do not present them as independent
verification.

## Update protocol

Use the same CLI and task ID at these events. At each one, also pass
`--event-type`, `--event-summary`, and `--event-actor` describing what
changed; add `--event-reason` and `--event-impact` for decisions. For
`decision_made`, `decision_requested`, `blocked`, `handoff`, and `completed`,
also record these three reader-facing fields in plain Japanese in principle:

- `--event-plain-summary`: what was decided, requested, blocked, handed off,
  or completed.
- `--event-plain-reason`: what risk, failure, confusion, or wasted work this
  prevents.
- `--event-plain-impact`: who will see what concrete change.

These are not terminology substitutions for the technical fields. State the
consequence in terms a non-engineer can act on: what this prevents and who
experiences a change. Label them as AI records, not independent verification.
If the meaning is unclear, do not guess or overstate it; omit the uncertain
plain fields so the dashboard explicitly shows that the explanation has not
yet been recorded.

Keep the task-level first reading layer current with `--plain-theme`,
`--plain-goal`, `--plain-note`, `--plain-next`, `--plain-stuck-reason`, and
`--plain-needs-human`. These flags supplement their technical counterparts;
they never replace `theme`, `goal`, `note`, `next`, `stuck-reason`, or
`needs-human`. Write meaning and user impact, not field names, code symbols,
snake_case tokens such as `needs_human`, or opaque internal IDs. A hyphenated
ordinary phrase is acceptable when it is genuinely reader-facing. If you
cannot explain the meaning without guessing, omit the plain field and leave
the dashboard's not-recorded message visible.

Keep `--plain-current-state`, `--plain-target-state`, and `--plain-gap`
current too. Before work proceeds beyond setup, run a 30-second five-question
gate with a human or an independent reviewer: “What useful outcome is the
product goal?”, “Which primary requirement is this task advancing, and is it
human-approved or an AI draft?”, “What is explicitly out of scope, why, and
is that boundary human-approved or an AI draft?”, “What is true now and what
is still missing?”, and “Why does the next step close that gap?”. If any
answer cannot be found from the map and task record, fix the authoring first.
AI self-checking is not evidence that a person can understand it.

Write `--plain-next` as one complete reader-facing statement containing both
the next action and the part of the gap it closes. Do not infer that reason
from `current_subtask`: work can continue in parallel and the current step can
differ from the next action.

When a subtask state changes, update the current situation and gap in the
same command with `--plain-current-state` and `--plain-gap`; otherwise the
dashboard intentionally clears those stale records. When a subtask's title
or activity changes, update its `--plain-gap-step` in the same command.
Adding a subtask also clears the task-level current situation and gap until
they are recorded again. Use meaning and impact, not a vocabulary swap for
technical terms.

When a technical `--note`, `--next`, `--stuck-reason`, or `--needs-human`
value changes, its corresponding plain explanation becomes stale and the
dashboard returns it to "not recorded" unless the matching plain flag is
included in the same update. Therefore, whenever the meaning changes, update
the technical and plain values together. An idempotent retry with the same
technical value keeps the existing plain explanation.

Reuse the same `--event-id` when retrying an identical update so it is not
recorded twice. You do not need to track a five-minute window yourself — the
dashboard suppresses duplicate events with the same type/summary/actor sent
close together.

- Start a subtask: `update TASK_ID --subtask sN --state doing`.
- Finish a detailed or child subtask: set a concrete `--result` describing
  the observed outcome and add at least one direct `--evidence type:reference`
  in the same update before setting `done`, for example:
  `update TASK_ID --subtask s1-c1 --result "model tests pass"
  --state done --evidence test:"npm test hierarchy"`.
- Become blocked: set `--lifecycle stuck --stuck-reason ...` and add
  `--plain-stuck-reason "<what is preventing progress in reader-facing terms>"`.
- Need a decision: set `--lifecycle waiting_human --stuck-reason ...` and
  `--needs-human ...`; add `--plain-needs-human "<the choice a person needs
  to make>"`.
- Resume: set `--lifecycle active`, the current subtask to `doing`, and update
  `--note` and `--next`, plus their reader-facing `--plain-note` and
  `--plain-next` values.
- Record a decision: `update TASK_ID --event-type decision_made
  --event-summary "<what was decided>" --event-actor "<who decided>"
  --event-reason "<technical reason>" --event-impact "<technical effect>"
  --event-plain-summary "<what was decided in reader-facing terms>"
  --event-plain-reason "<what this prevents>"
  --event-plain-impact "<who experiences what change>"`.
- Hand off or end the session: update `--note`, `--next`, and
  `--event-type handoff --event-summary "<what the next agent needs>"`.
- Finish: ensure every subtask has evidence, then run `done TASK_ID`.

To add missing reader-facing context to one older event without changing its
technical record, use its existing ID:

```bash
node "<dashboard_root>/bin/asd.js" enrich-history TASK_ID \
  --project "$PWD" \
  --event-id "<existing event ID>" \
  --event-plain-summary "<what was decided>" \
  --event-plain-reason "<what this prevents>" \
  --event-plain-impact "<who experiences what change>"
```

This command only fills missing plain fields. Repeating the same values is a
no-op; trying to replace an existing value is a conflict.

Do not invent completion percentages. The dashboard derives progress from
completed subtasks. A `done` state and legacy `type:reference` evidence mean
the agent reported the work complete; they do not mean the result was
independently verified. Do not mark work complete without local evidence.

## Boundaries

- Never upload `.agent-status/` data to a hosted launcher.
- Never write secrets, credentials, patient data, private keys, raw logs, or
  unnecessary personal information into task or requirement YAML. Do not
  record hidden thought process or chain-of-thought.
- Do not modify tracked `.gitignore`; the CLI uses the local Git exclude file.
- Reuse a healthy local server instead of starting duplicates.
