import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import YAML from "yaml";
import { writeTextAtomic } from "../src/store.js";
import {
  addSubtask,
  appendHistoryEvent,
  completeTask,
  enrichHistoryEvent,
  initProject,
  loadDashboardState,
  startTask,
  updateTask,
  validateTaskData,
} from "../src/model.js";
import { runCli } from "../src/cli.js";

async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "asd-phase1-"));
  const home = path.join(root, "home");
  const projectA = path.join(root, "project-a");
  await fs.mkdir(projectA, { recursive: true });
  return { root, home, projectA };
}

function taskFilePath(projectPath, taskId) {
  return path.join(projectPath, ".agent-status", "tasks", `${taskId}.yaml`);
}

async function captureStdio(fn) {
  const originalOut = process.stdout.write.bind(process.stdout);
  const originalErr = process.stderr.write.bind(process.stderr);
  let stdout = "";
  let stderr = "";
  process.stdout.write = (chunk) => {
    stdout += chunk;
    return true;
  };
  process.stderr.write = (chunk) => {
    stderr += chunk;
    return true;
  };
  try {
    await fn();
  } finally {
    process.stdout.write = originalOut;
    process.stderr.write = originalErr;
  }
  return { stdout, stderr };
}

// --- Goal context -----------------------------------------------------

test("startTaskはgoal/why_now/user_impactを保存し、started historyイベントを記録する", async (t) => {
  const data = await fixture();
  t.after(() => fs.rm(data.root, { recursive: true, force: true }));

  const task = await startTask({
    projectPath: data.projectA,
    home: data.home,
    title: "Reservation DB",
    plainTitle: "予約DBを作る",
    goal: "予約情報を安全に保存し、後から読み出せるようにする",
    whyNow: "予約登録画面の実装を始める前に、保存先を決める必要がある",
    userImpact: "予約内容が消えず、確認・変更できる土台ができる",
    subtasks: [{ title: "Schema" }],
  });

  assert.equal(task.goal, "予約情報を安全に保存し、後から読み出せるようにする");
  assert.equal(task.why_now, "予約登録画面の実装を始める前に、保存先を決める必要がある");
  assert.equal(task.user_impact, "予約内容が消えず、確認・変更できる土台ができる");
  assert.equal(task.history.length, 1);
  const [event] = task.history;
  assert.ok(event.event_id);
  assert.ok(Number.isFinite(Date.parse(event.at)));
  assert.equal(event.type, "started");
  assert.ok(event.summary);
  assert.ok(event.actor);
  assert.equal(event.reason, "予約登録画面の実装を始める前に、保存先を決める必要がある");
  assert.equal(event.impact, "予約内容が消えず、確認・変更できる土台ができる");
});

test("goal contextを渡さなくても新規taskを開始できる", async (t) => {
  const data = await fixture();
  t.after(() => fs.rm(data.root, { recursive: true, force: true }));

  const task = await startTask({
    projectPath: data.projectA,
    home: data.home,
    title: "No context",
    subtasks: [{ title: "Work" }],
  });

  assert.equal(task.goal, undefined);
  assert.equal(task.why_now, undefined);
  assert.equal(task.user_impact, undefined);
  assert.equal(task.history.length, 1);
  assert.equal(task.history[0].type, "started");
});

test("task-level plain fieldsはschema v1のまま保存され、内部snake_caseを拒否する", async (t) => {
  const data = await fixture();
  t.after(() => fs.rm(data.root, { recursive: true, force: true }));
  const task = await startTask({
    projectPath: data.projectA,
    home: data.home,
    title: "Task plain context",
    plainTitle: "判断の見える画面",
    theme: "semantic-cards-v2",
    plainTheme: "判断を短時間で理解できる画面",
    goal: "raw technical goal",
    plainGoal: "迷わず次の行動を選べるようにする",
    subtasks: [{ title: "work", plain_title: "画面を整える" }],
  });
  assert.equal(task.schema_version, 1);
  assert.equal(task.plain_theme, "判断を短時間で理解できる画面");
  assert.equal(task.plain_goal, "迷わず次の行動を選べるようにする");
  assert.equal(task.plain_progress_note, "「画面を整える」に着手");
  assert.equal(task.plain_next_action, "画面を整える");
  assert.match(
    validateTaskData({ ...task, plain_goal: "needs_humanを確認する" }).join("\n"),
    /内部識別子/,
  );
  assert.match(
    validateTaskData({ ...task, stuck: { plain_reason: " " } }).join("\n"),
    /stuck\.plain_reason/,
  );
  assert.deepEqual(
    validateTaskData({
      ...task,
      plain_theme: "利用者に分かる reader-facing の説明",
    }),
    [],
  );
});

test("state gap fieldsは任意のschema v1拡張で、差分には現在と目標の両方が必要", async (t) => {
  const data = await fixture();
  t.after(() => fs.rm(data.root, { recursive: true, force: true }));
  const task = await startTask({
    projectPath: data.projectA,
    home: data.home,
    title: "State transition",
    plainCurrentState: "画面を更新しないと変化を確認できない",
    plainTargetState: "画面を開いたまま変化を確認できる",
    plainGap: "変更を画面へ届ける仕組みが不足している",
    subtasks: [{ title: "work", plain_gap_step: "届ける情報を決める" }],
  });
  assert.equal(task.schema_version, 1);
  assert.equal(task.subtasks[0].plain_gap_step, "届ける情報を決める");
  assert.equal(task.plain_next_action, "work。これで、届ける情報を決める");
  const { plain_current_state, plain_target_state, plain_gap, ...legacy } = task;
  assert.deepEqual(validateTaskData(legacy), []);
  assert.match(
    validateTaskData({ ...task, plain_gap: "needs_humanを追加する" }).join("\n"),
    /内部識別子/,
  );
  assert.match(
    validateTaskData({ ...task, plain_current_state: undefined, plain_gap: "不足" }).join("\n"),
    /plain_current_state/,
  );
  assert.match(
    validateTaskData({ ...task, subtasks: [{ ...task.subtasks[0], plain_gap_step: " " }] }).join("\n"),
    /plain_gap_step/,
  );
});

test("subtask変更はstate gapを失効し、同時更新と同値retryは保持する", async (t) => {
  const data = await fixture();
  t.after(() => fs.rm(data.root, { recursive: true, force: true }));
  const task = await startTask({
    projectPath: data.projectA,
    home: data.home,
    title: "State stale rules",
    plainCurrentState: "着手前である",
    plainTargetState: "利用者が確認できる",
    plainGap: "実装が不足している",
    subtasks: [
      { title: "first", activity: "first activity", plain_gap_step: "最初の不足を埋める" },
      { title: "second", activity: "second activity", plain_gap_step: "次の不足を埋める" },
    ],
  });
  const changed = await updateTask({
    projectPath: data.projectA, taskId: task.id, subtaskId: "s2", subtaskState: "doing",
  });
  assert.equal(changed.plain_current_state, undefined);
  assert.equal(changed.plain_gap, undefined);
  const restored = await updateTask({
    projectPath: data.projectA, taskId: task.id, subtaskId: "s2", subtaskState: "doing",
    plainCurrentState: "最初の作業を進めている", plainGap: "表示確認が不足している",
  });
  assert.equal(restored.plain_current_state, "最初の作業を進めている");
  assert.equal(restored.plain_gap, "表示確認が不足している");
  const retry = await updateTask({
    projectPath: data.projectA, taskId: task.id, subtaskId: "s2", subtaskState: "doing",
  });
  assert.equal(retry.plain_current_state, "最初の作業を進めている");
  assert.equal(retry.plain_gap, "表示確認が不足している");
  const activityChanged = await updateTask({
    projectPath: data.projectA, taskId: task.id, subtaskId: "s2", activity: "changed activity",
  });
  assert.equal(activityChanged.subtasks.find((item) => item.id === "s2").plain_gap_step, undefined);
  const added = await addSubtask({
    projectPath: data.projectA, taskId: task.id, title: "second", plainTitle: "二つ目の作業",
    plainGapStep: "残りを分ける",
  });
  assert.equal(added.plain_current_state, undefined);
  assert.equal(added.plain_gap, undefined);
  assert.equal(added.plain_target_state, "利用者が確認できる");
});

// --- History: required keys, idempotency, conflict, dedupe boundary, cap --

test("historyイベントは必須5キーが揃っていないとエラーになる", () => {
  const task = { history: [] };
  assert.throws(
    () =>
      appendHistoryEvent(task, {
        event_id: "e1",
        at: new Date().toISOString(),
        type: "started",
        // summary, actor missing
      }),
    /summary|actor/,
  );
  assert.equal(task.history.length, 0);
});

test("historyイベントの識別子・種別・要約・主体は非空文字列でなければならない", () => {
  const task = { history: [] };
  assert.throws(
    () =>
      appendHistoryEvent(task, {
        event_id: [],
        at: new Date().toISOString(),
        type: "started",
        summary: "開始",
        actor: "codex",
      }),
    /event_id/,
  );
  assert.equal(task.history.length, 0);
});

test("historyのplain_*は省略可能だが、存在する場合は非空文字列に限る", () => {
  const baseTask = {
    schema_version: 1,
    id: "plain-validation",
    revision: 1,
    title: "Plain validation",
    lifecycle: "active",
    subtasks: [
      { id: "s1", title: "Step", state: "doing", evidence: [] },
    ],
    current_subtask: "s1",
  };
  assert.deepEqual(validateTaskData({ ...baseTask, history: [] }), []);
  for (const key of ["plain_summary", "plain_reason", "plain_impact"]) {
    const errors = validateTaskData({
      ...baseTask,
      history: [{
        event_id: "e1",
        at: "2026-07-25T00:00:00.000Z",
        type: "decision_made",
        summary: "technical",
        actor: "codex",
        [key]: " ",
      }],
    });
    assert.match(errors.join("\n"), new RegExp(key));
  }
});

test("同一event_idの冪等性はplain_*も比較し、異なる平易文を競合にする", () => {
  const task = { history: [] };
  const event = {
    event_id: "plain-idempotency",
    at: "2026-07-25T00:00:00.000Z",
    type: "decision_made",
    summary: "Subject Registry方式",
    actor: "codex",
    plain_summary: "共通名簿を基準にする",
    plain_reason: "判定漏れを防ぐ",
    plain_impact: "未対応は失敗として見える",
  };
  appendHistoryEvent(task, event);
  appendHistoryEvent(task, { ...event });
  assert.equal(task.history.length, 1);
  assert.throws(
    () => appendHistoryEvent(task, { ...event, plain_impact: "別の影響" }),
    /event_idが競合/,
  );
});

test("同一event_idかつ同一内容の再送は1件だけ残る(冪等)", () => {
  const task = { history: [] };
  const base = {
    event_id: "retry-1",
    type: "started",
    summary: "作業を開始",
    actor: "codex",
  };
  appendHistoryEvent(task, { ...base, at: "2026-07-25T00:00:00.000Z" });
  appendHistoryEvent(task, { ...base, at: "2026-07-25T00:00:03.000Z" });
  assert.equal(task.history.length, 1);
});

test("同一event_idで内容が異なる場合はエラーになり、既存イベントは変わらない", () => {
  const task = { history: [] };
  const original = {
    event_id: "conflict-1",
    at: "2026-07-25T00:00:00.000Z",
    type: "progressed",
    summary: "A完了",
    actor: "codex",
  };
  appendHistoryEvent(task, original);
  assert.throws(
    () =>
      appendHistoryEvent(task, { ...original, summary: "B完了" }),
    /event_id/,
  );
  assert.equal(task.history.length, 1);
  assert.equal(task.history[0].summary, "A完了");
});

test("5分以内かつ同種の別IDイベントは抑制され、境界を過ぎると記録される", () => {
  const task = { history: [] };
  const base = {
    type: "blocked",
    summary: "スタック: 権限不足",
    actor: "codex",
  };
  appendHistoryEvent(task, { ...base, event_id: "a", at: "2026-07-25T00:00:00.000Z" });
  // Exactly 5 minutes later, same type/summary/actor -> suppressed.
  appendHistoryEvent(task, { ...base, event_id: "b", at: "2026-07-25T00:05:00.000Z" });
  assert.equal(task.history.length, 1);
  // 1ms past the boundary -> recorded as a new event.
  appendHistoryEvent(task, { ...base, event_id: "c", at: "2026-07-25T00:05:00.001Z" });
  assert.equal(task.history.length, 2);
  assert.deepEqual(
    task.history.map((item) => item.event_id),
    ["a", "c"],
  );
});

test("上限100件を超えると最古から切り捨てられ、保持イベントの内容と順序は変わらない", () => {
  const task = { history: [] };
  const startMs = Date.parse("2026-07-25T00:00:00.000Z");
  for (let index = 0; index < 105; index += 1) {
    appendHistoryEvent(task, {
      event_id: `e${index}`,
      at: new Date(startMs + index * 6 * 60_000).toISOString(),
      type: "progressed",
      summary: `進捗${index}`,
      actor: "codex",
    });
  }
  assert.equal(task.history.length, 100);
  assert.equal(task.history[0].event_id, "e5");
  assert.equal(task.history[99].event_id, "e104");
  assert.deepEqual(
    task.history.map((item) => item.event_id),
    Array.from({ length: 100 }, (_, index) => `e${index + 5}`),
  );
});

// --- updateTask integration: explicit events, auto-record, note-only ---

test("updateTaskの明示的event flagsはhistoryへ1件だけ追加し、reason/impactも保存する", async (t) => {
  const data = await fixture();
  t.after(() => fs.rm(data.root, { recursive: true, force: true }));

  const task = await startTask({
    projectPath: data.projectA,
    home: data.home,
    title: "Decision",
    subtasks: [{ title: "Work" }],
  });

  const updated = await updateTask({
    projectPath: data.projectA,
    taskId: task.id,
    eventId: "decision-1",
    eventType: "decision_made",
    eventSummary: "検証用DBで進める",
    eventActor: "takumi",
    eventReason: "本番データへ影響を与えず構造を確かめられる",
    eventImpact: "DB接続以降の作業を再開できる",
  });

  assert.equal(updated.history.length, 2); // started + decision_made
  const decision = updated.history.at(-1);
  assert.equal(decision.type, "decision_made");
  assert.equal(decision.summary, "検証用DBで進める");
  assert.equal(decision.actor, "takumi");
  assert.equal(decision.reason, "本番データへ影響を与えず構造を確かめられる");
  assert.equal(decision.impact, "DB接続以降の作業を再開できる");

  // Retry with same event id and identical content: no duplicate.
  const retried = await updateTask({
    projectPath: data.projectA,
    taskId: task.id,
    eventId: "decision-1",
    eventType: "decision_made",
    eventSummary: "検証用DBで進める",
    eventActor: "takumi",
    eventReason: "本番データへ影響を与えず構造を確かめられる",
    eventImpact: "DB接続以降の作業を再開できる",
  });
  assert.equal(retried.history.length, 2);
  assert.equal(retried.revision, 3);
});

test("updateTaskはplain3項目を保存し、plain flagsだけなら既存event検証で安全に失敗する", async (t) => {
  const data = await fixture();
  t.after(() => fs.rm(data.root, { recursive: true, force: true }));
  const task = await startTask({
    projectPath: data.projectA,
    home: data.home,
    title: "Plain event",
    subtasks: [{ title: "Work" }],
  });
  const updated = await updateTask({
    projectPath: data.projectA,
    taskId: task.id,
    eventId: "plain-event",
    eventType: "decision_made",
    eventSummary: "technical decision",
    eventActor: "codex",
    eventPlainSummary: "安全な基準を採用した",
    eventPlainReason: "見落としを防ぐ",
    eventPlainImpact: "未対応が赤く表示される",
  });
  assert.deepEqual(
    {
      plain_summary: updated.history.at(-1).plain_summary,
      plain_reason: updated.history.at(-1).plain_reason,
      plain_impact: updated.history.at(-1).plain_impact,
    },
    {
      plain_summary: "安全な基準を採用した",
      plain_reason: "見落としを防ぐ",
      plain_impact: "未対応が赤く表示される",
    },
  );
  await assert.rejects(
    () => updateTask({
      projectPath: data.projectA,
      taskId: task.id,
      eventPlainSummary: "平易文だけ",
    }),
    /typeが必要|summaryが必要/,
  );
  await assert.rejects(
    () => updateTask({
      projectPath: data.projectA,
      taskId: task.id,
      eventType: "handoff",
      eventSummary: "technical",
      eventPlainSummary: "",
    }),
    /plain_summary/,
  );
});

test("note/nextのみの更新はhistoryを追加しない", async (t) => {
  const data = await fixture();
  t.after(() => fs.rm(data.root, { recursive: true, force: true }));

  const task = await startTask({
    projectPath: data.projectA,
    home: data.home,
    title: "Note only",
    subtasks: [{ title: "Work" }],
  });
  assert.equal(task.history.length, 1);

  const updated = await updateTask({
    projectPath: data.projectA,
    taskId: task.id,
    note: "進捗メモを更新",
    nextAction: "次のステップ",
  });

  assert.equal(updated.history.length, 1);
  assert.equal(updated.revision, 2);
  assert.equal(updated.progress_note, "進捗メモを更新");
});

test("updateTaskはtask/stuckのplain fieldsだけを補完しtechnical原文を保持する", async (t) => {
  const data = await fixture();
  t.after(() => fs.rm(data.root, { recursive: true, force: true }));
  const task = await startTask({
    projectPath: data.projectA,
    home: data.home,
    title: "Plain backfill",
    theme: "technical-theme",
    goal: "technical goal",
    subtasks: [{ title: "work" }],
  });
  const updated = await updateTask({
    projectPath: data.projectA,
    taskId: task.id,
    lifecycle: "waiting_human",
    stuckReason: "technical blocked reason",
    needsHuman: "technical decision request",
    plainTheme: "安全な判断のための作業",
    plainGoal: "利用者が迷わず選べるようにする",
    plainNote: "判断カードを整えている",
    plainNextAction: "読みやすさを確認する",
    plainStuckReason: "確認する人の選択を待っている",
    plainNeedsHuman: "この説明で進めてよいか選んでください",
  });
  assert.equal(updated.theme, "technical-theme");
  assert.equal(updated.goal, "technical goal");
  assert.equal(updated.stuck.reason, "technical blocked reason");
  assert.equal(updated.stuck.needs_human, "technical decision request");
  assert.equal(updated.plain_theme, "安全な判断のための作業");
  assert.equal(updated.plain_goal, "利用者が迷わず選べるようにする");
  assert.equal(updated.plain_progress_note, "判断カードを整えている");
  assert.equal(updated.plain_next_action, "読みやすさを確認する");
  assert.equal(updated.stuck.plain_reason, "確認する人の選択を待っている");
  assert.equal(
    updated.stuck.plain_needs_human,
    "この説明で進めてよいか選んでください",
  );
});

test("技術値の意味が変わると対応plainを失効し、同値再送と同時更新では保持する", async (t) => {
  const data = await fixture();
  t.after(() => fs.rm(data.root, { recursive: true, force: true }));
  const task = await startTask({
    projectPath: data.projectA,
    home: data.home,
    title: "Plain invalidation",
    subtasks: [{ title: "work", plain_title: "画面を整える" }],
  });
  assert.ok(task.plain_progress_note);

  const noteOnly = await updateTask({
    projectPath: data.projectA,
    taskId: task.id,
    note: "technical note v2",
  });
  assert.equal(noteOnly.progress_note, "technical note v2");
  assert.equal(noteOnly.plain_progress_note, undefined);

  const noteAndPlain = await updateTask({
    projectPath: data.projectA,
    taskId: task.id,
    note: "technical note v3",
    plainNote: "利用者向けの現在地",
  });
  assert.equal(noteAndPlain.progress_note, "technical note v3");
  assert.equal(noteAndPlain.plain_progress_note, "利用者向けの現在地");

  const idempotentNote = await updateTask({
    projectPath: data.projectA,
    taskId: task.id,
    note: "technical note v3",
  });
  assert.equal(idempotentNote.plain_progress_note, "利用者向けの現在地");

  await updateTask({
    projectPath: data.projectA,
    taskId: task.id,
    lifecycle: "stuck",
    stuckReason: "technical reason v1",
    plainStuckReason: "確認待ちのため止まっている",
  });
  const changedReason = await updateTask({
    projectPath: data.projectA,
    taskId: task.id,
    lifecycle: "stuck",
    stuckReason: "technical reason v2",
  });
  assert.equal(changedReason.stuck.reason, "technical reason v2");
  assert.equal(changedReason.stuck.plain_reason, undefined);
});

test("next_actionとstuck.needs_humanも技術値変更時だけ対応plainを失効する", async (t) => {
  const data = await fixture();
  t.after(() => fs.rm(data.root, { recursive: true, force: true }));
  const task = await startTask({
    projectPath: data.projectA,
    home: data.home,
    title: "Plain invalidation pairs",
    subtasks: [{ title: "work", plain_title: "作業する" }],
  });
  const waiting = await updateTask({
    projectPath: data.projectA,
    taskId: task.id,
    lifecycle: "waiting_human",
    stuckReason: "technical reason",
    needsHuman: "technical choice v1",
    plainNeedsHuman: "進め方を選んでください",
    nextAction: "technical next v1",
    plainNextAction: "選択後に再開する",
  });
  assert.equal(waiting.plain_next_action, "選択後に再開する");
  assert.equal(waiting.stuck.plain_needs_human, "進め方を選んでください");

  const same = await updateTask({
    projectPath: data.projectA,
    taskId: task.id,
    lifecycle: "waiting_human",
    stuckReason: "technical reason",
    needsHuman: "technical choice v1",
    nextAction: "technical next v1",
  });
  assert.equal(same.plain_next_action, "選択後に再開する");
  assert.equal(same.stuck.plain_needs_human, "進め方を選んでください");

  const changed = await updateTask({
    projectPath: data.projectA,
    taskId: task.id,
    lifecycle: "waiting_human",
    stuckReason: "technical reason",
    needsHuman: "technical choice v2",
    nextAction: "technical next v2",
  });
  assert.equal(changed.plain_next_action, undefined);
  assert.equal(changed.stuck.plain_needs_human, undefined);
});

test("非配列のforward historyにはイベントを追記せず、既存値を変更しない", async (t) => {
  const data = await fixture();
  t.after(() => fs.rm(data.root, { recursive: true, force: true }));

  const task = await startTask({
    projectPath: data.projectA,
    home: data.home,
    title: "Forward history",
    subtasks: [{ title: "Work" }],
  });
  const filePath = taskFilePath(data.projectA, task.id);
  const stored = YAML.parse(await fs.readFile(filePath, "utf8"));
  stored.history = { future_format: true, events: ["preserve-me"] };
  await writeTextAtomic(filePath, YAML.stringify(stored));
  const before = await fs.readFile(filePath, "utf8");

  await assert.rejects(
    () =>
      updateTask({
        projectPath: data.projectA,
        taskId: task.id,
        subtaskId: "s1",
        subtaskState: "done",
        evidence: ["test:passed"],
      }),
    /historyは配列ではない/,
  );
  assert.equal(await fs.readFile(filePath, "utf8"), before);
});

test("状態遷移と異なる明示eventを同じ更新で送ると両方を記録する", async (t) => {
  const data = await fixture();
  t.after(() => fs.rm(data.root, { recursive: true, force: true }));

  const task = await startTask({
    projectPath: data.projectA,
    home: data.home,
    title: "Transition and handoff",
    subtasks: [{ title: "Work" }],
  });
  const updated = await updateTask({
    projectPath: data.projectA,
    taskId: task.id,
    subtaskId: "s1",
    subtaskState: "done",
    evidence: ["test:passed"],
    eventId: "handoff-after-done",
    eventType: "handoff",
    eventSummary: "次の担当へ引き継ぐ",
    eventActor: "codex",
  });

  assert.deepEqual(
    updated.history.map((event) => event.type),
    ["started", "progressed", "handoff"],
  );
});

test("自動eventと同内容の明示eventは安定IDを保持し、5分後のretryでも二重化しない", async (t) => {
  const data = await fixture();
  t.after(() => fs.rm(data.root, { recursive: true, force: true }));

  const task = await startTask({
    projectPath: data.projectA,
    home: data.home,
    title: "Stable transition event",
    subtasks: [{ title: "Work" }],
    now: new Date("2026-07-25T00:00:00.000Z"),
  });
  const event = {
    projectPath: data.projectA,
    taskId: task.id,
    subtaskId: "s1",
    subtaskState: "done",
    eventId: "work-done",
    eventType: "progressed",
    eventSummary: "「Work」の作業完了（AI報告）",
    eventActor: "codex",
  };

  const updated = await updateTask({
    ...event,
    evidence: ["test:passed"],
    now: new Date("2026-07-25T00:01:00.000Z"),
  });
  assert.equal(updated.history.length, 2);
  assert.equal(updated.history.at(-1).event_id, "work-done");

  const retried = await updateTask({
    ...event,
    now: new Date("2026-07-25T00:07:00.000Z"),
  });
  assert.equal(retried.history.length, 2);
  assert.equal(retried.history.at(-1).event_id, "work-done");
});

test("subtask完了やlifecycle遷移は明示eventがなくても自動でhistoryへ記録される", async (t) => {
  const data = await fixture();
  t.after(() => fs.rm(data.root, { recursive: true, force: true }));

  const task = await startTask({
    projectPath: data.projectA,
    home: data.home,
    title: "Auto events",
    subtasks: [{ title: "First" }, { title: "Second" }],
  });

  const done = await updateTask({
    projectPath: data.projectA,
    taskId: task.id,
    subtaskId: "s1",
    subtaskState: "done",
    evidence: ["test:passed"],
  });
  assert.equal(done.history.length, 2);
  assert.equal(done.history.at(-1).type, "progressed");

  const stuck = await updateTask({
    projectPath: data.projectA,
    taskId: task.id,
    lifecycle: "stuck",
    stuckReason: "権限不足",
  });
  assert.equal(stuck.history.length, 3);
  assert.equal(stuck.history.at(-1).type, "blocked");

  const waiting = await updateTask({
    projectPath: data.projectA,
    taskId: task.id,
    lifecycle: "waiting_human",
    stuckReason: "本番か検証か",
    needsHuman: "検証用DBで進めるか判断してください",
  });
  assert.equal(waiting.history.length, 4);
  assert.equal(waiting.history.at(-1).type, "decision_requested");

  const resumed = await updateTask({
    projectPath: data.projectA,
    taskId: task.id,
    lifecycle: "active",
  });
  assert.equal(resumed.history.length, 5);
  assert.equal(resumed.history.at(-1).type, "resumed");

  await updateTask({
    projectPath: data.projectA,
    taskId: task.id,
    subtaskId: "s2",
    subtaskState: "done",
    evidence: ["test:passed"],
  });
  const completed = await completeTask({ projectPath: data.projectA, taskId: task.id });
  assert.equal(completed.history.at(-1).type, "completed");
  assert.match(completed.history.at(-1).summary, /作業完了（AI報告）/);
});

// --- Legacy/unknown-field roundtrip -------------------------------------

test("historyや新フィールドを持たない既存v1 taskはエラーなく読め、更新後も壊れない", async (t) => {
  const data = await fixture();
  t.after(() => fs.rm(data.root, { recursive: true, force: true }));

  await initProject({ projectPath: data.projectA, name: "Legacy", home: data.home });
  const legacyTask = {
    schema_version: 1,
    id: "legacy-task",
    revision: 1,
    theme: "default",
    title: "Legacy task",
    plain_title: "Legacy task",
    issue: null,
    lifecycle: "active",
    agent: { name: "codex", session: null },
    subtasks: [
      { id: "s1", title: "Step", plain_title: "Step", state: "doing", evidence: [], updated_at: new Date().toISOString() },
    ],
    current_subtask: "s1",
    progress_note: "作業中",
    stuck: null,
    next_action: "続行",
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    updated_by: "codex",
  };
  const filePath = taskFilePath(data.projectA, "legacy-task");
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await writeTextAtomic(filePath, YAML.stringify(legacyTask));

  const errors = validateTaskData(legacyTask);
  assert.deepEqual(errors, []);

  const state = await loadDashboardState({ home: data.home });
  const loadedTask = state.projects[0].tasks.find((item) => item.id === "legacy-task");
  assert.ok(loadedTask);
  assert.equal(loadedTask.parse_error, undefined);
  assert.equal(loadedTask.goal, undefined);
  assert.equal(loadedTask.history, undefined);

  const updated = await updateTask({
    projectPath: data.projectA,
    taskId: "legacy-task",
    note: "更新テスト",
  });
  assert.equal(updated.revision, 2);
  assert.equal(updated.history, undefined);
});

test("未知フィールドや不正なhistory要素を持つtaskはschema-errorにならず往復できる", async (t) => {
  const data = await fixture();
  t.after(() => fs.rm(data.root, { recursive: true, force: true }));

  await initProject({ projectPath: data.projectA, name: "Weird", home: data.home });
  const weirdTask = {
    schema_version: 1,
    id: "weird-task",
    revision: 1,
    theme: "default",
    title: "Weird task",
    plain_title: "Weird task",
    issue: null,
    lifecycle: "active",
    agent: { name: "codex", session: null },
    subtasks: [
      { id: "s1", title: "Step", plain_title: "Step", state: "doing", evidence: [], updated_at: new Date().toISOString() },
    ],
    current_subtask: "s1",
    progress_note: "作業中",
    stuck: null,
    next_action: "続行",
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    updated_by: "codex",
    future_field_from_core: { anything: "goes here" },
    history: [
      { event_id: "malformed-1" }, // missing at/type/summary/actor
      "not-even-an-object",
      { event_id: "ok-1", at: new Date().toISOString(), type: "started", summary: "開始", actor: "codex" },
    ],
  };
  const filePath = taskFilePath(data.projectA, "weird-task");
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await writeTextAtomic(filePath, YAML.stringify(weirdTask));

  const state = await loadDashboardState({ home: data.home });
  const loadedTask = state.projects[0].tasks.find((item) => item.id === "weird-task");
  assert.ok(loadedTask);
  assert.equal(loadedTask.parse_error, undefined);

  const updated = await updateTask({
    projectPath: data.projectA,
    taskId: "weird-task",
    note: "往復確認",
  });
  assert.equal(updated.revision, 2);
  assert.deepEqual(updated.future_field_from_core, { anything: "goes here" });
  assert.equal(updated.history.length, 3);
  assert.equal(updated.history[2].event_id, "ok-1");
});

test("enrichHistoryEventは欠損plainだけを原子的に補完し、同値再実行はrevisionを増やさない", async (t) => {
  const data = await fixture();
  t.after(() => fs.rm(data.root, { recursive: true, force: true }));
  const task = await startTask({
    projectPath: data.projectA,
    home: data.home,
    title: "Enrich history",
    subtasks: [{ title: "Work" }],
  });
  const created = await updateTask({
    projectPath: data.projectA,
    taskId: task.id,
    eventId: "old-decision",
    eventType: "decision_made",
    eventSummary: "technical source",
    eventActor: "codex",
    eventReason: "technical reason",
    eventImpact: "technical impact",
  });
  const filePath = taskFilePath(data.projectA, task.id);
  const stored = YAML.parse(await fs.readFile(filePath, "utf8"));
  stored.future_task_field = { preserve: true };
  stored.history.at(-1).future_event_field = ["preserve"];
  await writeTextAtomic(filePath, YAML.stringify(stored));

  const enriched = await enrichHistoryEvent({
    projectPath: data.projectA,
    taskId: task.id,
    eventId: "old-decision",
    eventPlainSummary: "利用者向けの決定",
    eventPlainReason: "やり直しを防ぐ",
    eventPlainImpact: "未対応が赤く見える",
    session: "backfill-session",
    now: new Date("2026-07-26T00:00:00.000Z"),
  });
  assert.equal(enriched.revision, created.revision + 1);
  assert.equal(enriched.updated_by, "backfill-session");
  assert.deepEqual(enriched.future_task_field, { preserve: true });
  assert.deepEqual(enriched.history.at(-1).future_event_field, ["preserve"]);
  assert.equal(enriched.history.length, created.history.length);
  assert.equal(enriched.history.at(-1).summary, "technical source");
  assert.equal(enriched.history.at(-1).reason, "technical reason");
  assert.equal(enriched.history.at(-1).impact, "technical impact");

  const beforeRetry = await fs.readFile(filePath, "utf8");
  const retried = await enrichHistoryEvent({
    projectPath: data.projectA,
    taskId: task.id,
    eventId: "old-decision",
    eventPlainSummary: "利用者向けの決定",
    eventPlainReason: "やり直しを防ぐ",
    eventPlainImpact: "未対応が赤く見える",
  });
  assert.equal(retried.revision, enriched.revision);
  assert.equal(await fs.readFile(filePath, "utf8"), beforeRetry);

  await assert.rejects(
    () => enrichHistoryEvent({
      projectPath: data.projectA,
      taskId: task.id,
      eventId: "old-decision",
      eventPlainSummary: "異なる決定",
    }),
    /event_idが競合/,
  );
  assert.equal(await fs.readFile(filePath, "utf8"), beforeRetry);
});

test("enrichHistoryEventは対象なし・plain指定なしを拒否する", async (t) => {
  const data = await fixture();
  t.after(() => fs.rm(data.root, { recursive: true, force: true }));
  const task = await startTask({
    projectPath: data.projectA,
    home: data.home,
    title: "Enrich errors",
    subtasks: [{ title: "Work" }],
  });
  await assert.rejects(
    () => enrichHistoryEvent({
      projectPath: data.projectA,
      taskId: task.id,
      eventId: task.history[0].event_id,
    }),
    /少なくとも1つ/,
  );
  await assert.rejects(
    () => enrichHistoryEvent({
      projectPath: data.projectA,
      taskId: task.id,
      eventId: "missing",
      eventPlainSummary: "説明",
    }),
    /見つかりません/,
  );
});

// --- CLI wiring: goal context flags, event flags, GitHub failure -------

test("CLIのasd startは--goal/--why-now/--user-impactをtaskへ渡す", async (t) => {
  const data = await fixture();
  t.after(() => fs.rm(data.root, { recursive: true, force: true }));
  const previousHome = process.env.ASD_HOME;
  process.env.ASD_HOME = data.home;
  t.after(() => {
    if (previousHome === undefined) delete process.env.ASD_HOME;
    else process.env.ASD_HOME = previousHome;
  });

  const { stdout } = await captureStdio(() =>
    runCli([
      "start",
      "--project",
      data.projectA,
      "--title",
      "CLI goal context",
      "--subtask",
      "step one",
      "--goal",
      "CLI経由でゴールを記録する",
      "--why-now",
      "テストのため今すぐ必要",
      "--user-impact",
      "CLI利用者に変化なし",
      "--json",
    ]),
  );

  const task = JSON.parse(stdout);
  assert.equal(task.goal, "CLI経由でゴールを記録する");
  assert.equal(task.why_now, "テストのため今すぐ必要");
  assert.equal(task.user_impact, "CLI利用者に変化なし");
  assert.equal(task.history.length, 1);
});

test("CLIはtask-level plain flagsをstart/updateへ渡す", async (t) => {
  const data = await fixture();
  t.after(() => fs.rm(data.root, { recursive: true, force: true }));
  const previousHome = process.env.ASD_HOME;
  process.env.ASD_HOME = data.home;
  t.after(() => {
    if (previousHome === undefined) delete process.env.ASD_HOME;
    else process.env.ASD_HOME = previousHome;
  });
  const { stdout: startOut } = await captureStdio(() =>
    runCli([
      "start", "--project", data.projectA, "--title", "CLI task plain",
      "--subtask", "technical|利用者向け作業",
      "--theme", "internal-theme", "--goal", "technical goal",
      "--plain-theme", "判断を分かりやすくする作業",
      "--plain-goal", "利用者が次の行動を選べるようにする",
      "--json",
    ]),
  );
  const started = JSON.parse(startOut);
  assert.equal(started.plain_theme, "判断を分かりやすくする作業");
  assert.equal(started.plain_goal, "利用者が次の行動を選べるようにする");

  const { stdout: updateOut } = await captureStdio(() =>
    runCli([
      "update", started.id, "--project", data.projectA,
      "--lifecycle", "waiting_human",
      "--stuck-reason", "technical reason",
      "--needs-human", "technical request",
      "--plain-note", "判断を待っている",
      "--plain-next", "選択後に作業を再開する",
      "--plain-stuck-reason", "利用者の選択が必要なため止まっている",
      "--plain-needs-human", "どちらで進めるか選んでください",
      "--json",
    ]),
  );
  const updated = JSON.parse(updateOut);
  assert.equal(updated.progress_note, started.progress_note);
  assert.equal(updated.next_action, started.next_action);
  assert.equal(updated.plain_progress_note, "判断を待っている");
  assert.equal(updated.plain_next_action, "選択後に作業を再開する");
  assert.equal(
    updated.stuck.plain_needs_human,
    "どちらで進めるか選んでください",
  );
});

test("CLIはstate gap flagsと順序対応するsubtask gap stepを渡す", async (t) => {
  const data = await fixture();
  t.after(() => fs.rm(data.root, { recursive: true, force: true }));
  const previousHome = process.env.ASD_HOME;
  process.env.ASD_HOME = data.home;
  t.after(() => {
    if (previousHome === undefined) delete process.env.ASD_HOME;
    else process.env.ASD_HOME = previousHome;
  });
  const { stdout } = await captureStdio(() => runCli([
    "start", "--project", data.projectA, "--title", "CLI state gap",
    "--plain-current-state", "現在は手動更新が必要", "--plain-target-state", "自動で変化が見える",
    "--plain-gap", "通知の処理がない", "--subtask", "model|形式を決める",
    "--subtask-gap-step", "必要な情報を決める", "--subtask", "ui|画面に出す",
    "--subtask-gap-step", "情報を表示する", "--json",
  ]));
  const task = JSON.parse(stdout);
  assert.equal(task.plain_gap, "通知の処理がない");
  assert.deepEqual(task.subtasks.map((item) => item.plain_gap_step), ["必要な情報を決める", "情報を表示する"]);
  const { stdout: updateStdout } = await captureStdio(() => runCli([
    "update", task.id, "--project", data.projectA, "--subtask", "s1",
    "--plain-current-state", "情報の形式を決めている",
    "--plain-target-state", "自動で変化が見える",
    "--plain-gap", "画面への表示がまだ必要",
    "--plain-gap-step", "表示に必要な情報が決まる", "--json",
  ]));
  const updated = JSON.parse(updateStdout);
  assert.equal(updated.plain_current_state, "情報の形式を決めている");
  assert.equal(updated.plain_target_state, "自動で変化が見える");
  assert.equal(updated.plain_gap, "画面への表示がまだ必要");
  assert.equal(updated.subtasks.find((item) => item.id === "s1").plain_gap_step, "表示に必要な情報が決まる");
  const { stdout: addStdout } = await captureStdio(() => runCli([
    "add-subtask", task.id, "--project", data.projectA, "--title", "verify",
    "--plain-title", "表示を確認する", "--plain-gap-step", "正しく見えると確認する", "--json",
  ]));
  const added = JSON.parse(addStdout);
  assert.equal(added.subtasks.find((item) => item.title === "verify").plain_gap_step, "正しく見えると確認する");
  await assert.rejects(() => runCli([
    "start", "--project", data.projectA, "--title", "Bad gap count", "--subtask", "only",
    "--subtask-gap-step", "one", "--subtask-gap-step", "two",
  ]), /同じ件数/);
});

test("CLIのasd updateは--event-*フラグをhistoryイベントへ渡す", async (t) => {
  const data = await fixture();
  t.after(() => fs.rm(data.root, { recursive: true, force: true }));
  const previousHome = process.env.ASD_HOME;
  process.env.ASD_HOME = data.home;
  t.after(() => {
    if (previousHome === undefined) delete process.env.ASD_HOME;
    else process.env.ASD_HOME = previousHome;
  });

  const { stdout: startOut } = await captureStdio(() =>
    runCli([
      "start",
      "--project",
      data.projectA,
      "--title",
      "CLI event flags",
      "--subtask",
      "step one",
      "--json",
    ]),
  );
  const started = JSON.parse(startOut);

  const { stdout: updateOut } = await captureStdio(() =>
    runCli([
      "update",
      started.id,
      "--project",
      data.projectA,
      "--event-type",
      "handoff",
      "--event-summary",
      "次のagentへ引き継ぎ",
      "--event-actor",
      "codex",
      "--json",
    ]),
  );
  const updated = JSON.parse(updateOut);
  assert.equal(updated.history.length, 2);
  assert.equal(updated.history.at(-1).type, "handoff");
  assert.equal(updated.history.at(-1).summary, "次のagentへ引き継ぎ");
});

test("CLIのupdate plain flagsとenrich-historyがmodelへ値を渡す", async (t) => {
  const data = await fixture();
  t.after(() => fs.rm(data.root, { recursive: true, force: true }));
  const previousHome = process.env.ASD_HOME;
  process.env.ASD_HOME = data.home;
  t.after(() => {
    if (previousHome === undefined) delete process.env.ASD_HOME;
    else process.env.ASD_HOME = previousHome;
  });
  const { stdout: startOut } = await captureStdio(() =>
    runCli([
      "start", "--project", data.projectA, "--title", "CLI plain",
      "--subtask", "step", "--json",
    ]),
  );
  const started = JSON.parse(startOut);
  const { stdout: updateOut } = await captureStdio(() =>
    runCli([
      "update", started.id, "--project", data.projectA,
      "--event-id", "cli-plain", "--event-type", "handoff",
      "--event-summary", "technical", "--event-actor", "codex",
      "--event-plain-summary", "次の人へ渡した",
      "--event-plain-reason", "作業の重複を防ぐ",
      "--event-plain-impact", "次の人が続きから始められる",
      "--json",
    ]),
  );
  const updated = JSON.parse(updateOut);
  assert.equal(updated.history.at(-1).plain_reason, "作業の重複を防ぐ");

  const startedEventId = updated.history[0].event_id;
  const { stdout: enrichOut } = await captureStdio(() =>
    runCli([
      "enrich-history", started.id, "--project", data.projectA,
      "--event-id", startedEventId,
      "--event-plain-summary", "作業を始めた",
      "--json",
    ]),
  );
  const enriched = JSON.parse(enrichOut);
  assert.equal(enriched.history[0].plain_summary, "作業を始めた");
});

test("GitHub Issue取得に失敗してもexit 0で継続し、issueはnull、issue_lookupはunknownで生のstderrを保存しない", async (t) => {
  const data = await fixture();
  t.after(() => fs.rm(data.root, { recursive: true, force: true }));
  const previousHome = process.env.ASD_HOME;
  process.env.ASD_HOME = data.home;
  t.after(() => {
    if (previousHome === undefined) delete process.env.ASD_HOME;
    else process.env.ASD_HOME = previousHome;
  });

  const binDir = path.join(data.root, "bin");
  await fs.mkdir(binDir, { recursive: true });
  const secretStderrText = "SECRET-TOKEN-LEAK-MARKER-12345";
  await fs.writeFile(
    path.join(binDir, "gh"),
    `#!/bin/sh\nprintf '%s' '${secretStderrText}' 1>&2\nexit 1\n`,
    { mode: 0o755 },
  );
  const previousPath = process.env.PATH;
  process.env.PATH = `${binDir}:${previousPath}`;
  t.after(() => {
    process.env.PATH = previousPath;
  });

  const { stdout, stderr } = await captureStdio(() =>
    runCli([
      "start",
      "--project",
      data.projectA,
      "--title",
      "Issue lookup failure",
      "--subtask",
      "step one",
      "--issue",
      "example/repo#42",
      "--json",
    ]),
  );

  assert.match(stderr, /GitHub Issue/);
  assert.doesNotMatch(stderr, new RegExp(secretStderrText));

  const task = JSON.parse(stdout);
  assert.equal(task.issue, null);
  assert.deepEqual(task.issue_lookup.status, "unknown");
  assert.equal(task.issue_lookup.reference, "example/repo#42");
  assert.ok(Number.isFinite(Date.parse(task.issue_lookup.checked_at)));

  const filePath = taskFilePath(data.projectA, task.id);
  const raw = await fs.readFile(filePath, "utf8");
  assert.doesNotMatch(raw, new RegExp(secretStderrText));
});

// --- Truth labels: reported vs observed vs verified ---------------------

test("legacy/note evidenceは常にreported扱いで、機械可読なobserved/verifiedのみ昇格する", async (t) => {
  const data = await fixture();
  t.after(() => fs.rm(data.root, { recursive: true, force: true }));

  const task = await startTask({
    projectPath: data.projectA,
    home: data.home,
    title: "Evidence truth",
    subtasks: [{ title: "First" }],
  });

  const updated = await updateTask({
    projectPath: data.projectA,
    taskId: task.id,
    subtaskId: "s1",
    subtaskState: "done",
    evidence: ["test:passed", "note:manually checked"],
  });

  const subtask = updated.subtasks.find((item) => item.id === "s1");
  assert.equal(subtask.state, "done");
  for (const item of subtask.evidence) {
    assert.notEqual(item.type, "observed");
    assert.notEqual(item.type, "verified");
  }

  const completed = await completeTask({ projectPath: data.projectA, taskId: task.id });
  assert.equal(completed.lifecycle, "done");
  // lifecycle done is a workflow state; the completed history event is
  // explicitly labelled as an AI report, never as verified.
  assert.match(completed.history.at(-1).summary, /作業完了（AI報告）/);
});

test("UIはcanonical observation/checkだけを昇格し、overviewからtaskを選択できる", async () => {
  const appSource = await fs.readFile(
    path.resolve(import.meta.dirname, "../public/app.js"),
    "utf8",
  );
  const styleSource = await fs.readFile(
    path.resolve(import.meta.dirname, "../public/styles.css"),
    "utf8",
  );
  assert.match(appSource, /evidence\.type === "observation"/);
  assert.match(appSource, /evidence\.type === "check"/);
  assert.doesNotMatch(appSource, /evidence\.type === "verified"/);
  assert.doesNotMatch(appSource, /evidence\.type === "observed"/);
  assert.match(appSource, /isValidTimestamp\(evidence\.observed_at\)/);
  assert.match(appSource, /isValidTimestamp\(evidence\.checked_at\)/);
  assert.match(appSource, /function selectTask\(project, task\)/);
  assert.match(appSource, /selectedTaskId: null/);
  assert.match(appSource, /task\.plain_current_state/);
  assert.match(appSource, /差分を埋めるプロセス（AIの作業計画）/);
  assert.doesNotMatch(appSource, /currentStep\?\.plain_gap_step/);
  assert.match(styleSource, /@media \(max-width: 700px\)/);
  assert.match(styleSource, /\.app-shell\s*{\s*display: block;/);
  assert.match(styleSource, /\.sidebar\s*{[\s\S]*position: static;/);
});

test("UIの判断カードは平易文を先に示し、技術記録とopen stateを安全に扱う", async () => {
  const appSource = await fs.readFile(
    path.resolve(import.meta.dirname, "../public/app.js"),
    "utf8",
  );
  const styleSource = await fs.readFile(
    path.resolve(import.meta.dirname, "../public/styles.css"),
    "utf8",
  );
  assert.match(appSource, /function validHistory\(task\)/);
  assert.match(appSource, /平易な説明（AIの記録）/);
  assert.match(appSource, /これで防げること/);
  assert.match(appSource, /あなたに起きる変化/);
  assert.match(appSource, /平易な説明はまだ記録されていません/);
  assert.match(appSource, /技術記録を開く/);
  assert.match(appSource, /技術記録（AIの記録・確認済みではありません）/);
  assert.match(appSource, /openHistoryEventIds: new Set\(\)/);
  assert.match(appSource, /state\.openHistoryEventIds\.has\(eventId\)/);
  assert.match(appSource, /details\.addEventListener\("toggle"/);
  assert.doesNotMatch(appSource, /innerHTML/);
  assert.match(
    appSource,
    /task\.lifecycle === "waiting_human" \|\| Boolean\(task\.stuck\?\.needs_human\)/,
  );
  assert.match(appSource, /task\.stuck\?\.plain_reason/);
  assert.match(styleSource, /overflow-wrap: anywhere/);
  assert.match(styleSource, /min-width: 0/);
  assert.match(styleSource, /\.history-technical-toggle\s*{[\s\S]*min-height: 44px/);
  assert.match(styleSource, /\.history-technical-toggle:focus-visible/);
  assert.match(styleSource, /\.history-plain-value\s*{[\s\S]*font-size: 15px/);
});

test("UI V2は重要決定を後続進捗から独立保持し、task技術原文を初期層から隠す", async () => {
  const appSource = await fs.readFile(
    path.resolve(import.meta.dirname, "../public/app.js"),
    "utf8",
  );
  const styleSource = await fs.readFile(
    path.resolve(import.meta.dirname, "../public/styles.css"),
    "utf8",
  );
  const selector = appSource.match(
    /function selectHistorySections\(task\) \{([\s\S]*?)\n\}/,
  )?.[1];
  assert.ok(selector);
  assert.match(selector, /IMPORTANT_HISTORY_TYPES\.has\(event\.type\)/);
  assert.match(selector, /hasPlainHistory\(event\)/);
  assert.match(selector, /\.slice\(-2\)/);
  assert.match(selector, /!importantIds\.has\(event\.event_id\)/);
  assert.match(selector, /\.slice\(-3\)/);

  const historyCardSource = appSource.match(
    /function historyCard\(event, compact = false\) \{([\s\S]*?)\n\}/,
  )?.[1];
  assert.ok(historyCardSource);
  assert.equal(
    (historyCardSource.match(/text: PLAIN_NOT_RECORDED/g) || []).length,
    1,
  );
  assert.match(historyCardSource, /\.filter\(\(\[, value\]\) => isNonEmptyText\(value\)\)/);
  assert.doesNotMatch(historyCardSource, /event\.summary[^]*text:/);

  const catchupSource = appSource.match(
    /function catchupSection\(task\) \{([\s\S]*?)\n\}/,
  )?.[1];
  assert.ok(catchupSource);
  for (const rawField of [
    "task.theme",
    "task.goal",
    "task.why_now",
    "task.user_impact",
    "task.progress_note",
    "task.next_action",
    "task.stuck?.reason",
  ]) {
    assert.ok(!catchupSource.includes(rawField), `${rawField}を初期層へ出さない`);
  }
  assert.match(catchupSource, /historySection\("重要な決定"/);
  assert.match(catchupSource, /historySection\("最近の動き"/);
  assert.ok(
    catchupSource.indexOf('stateTransitionBlock("現在の状況（AIの記録）"') <
      catchupSource.indexOf('text: "人間の判断"'),
  );
  assert.match(appSource, /text: "背景と技術記録を開く"/);
  assert.match(appSource, /openTaskContextIds: new Set\(\)/);
  assert.match(appSource, /state\.openTaskContextIds\.has\(task\.id\)/);
  assert.match(appSource, /task\.plain_theme \|\| "作業テーマの平易な説明は未記録"/);
  assert.match(styleSource, /\.task-context-toggle\s*{[\s\S]*min-height: 44px/);
  assert.match(styleSource, /\.task-context-toggle:focus-visible/);
});
