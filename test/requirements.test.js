import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { runCli } from "../src/cli.js";
import {
  completeTask,
  initProject,
  loadDashboardState,
  startTask,
  updateTask,
  validateTaskData,
} from "../src/model.js";
import {
  addRequirement,
  approveRequirement,
  readRequirementsRegistry,
  setProductGoal,
  updateRequirement,
  validateRequirementsData,
} from "../src/requirements.js";
import { readYamlFile, writeYamlAtomic } from "../src/store.js";

const repositoryRoot = path.resolve(import.meta.dirname, "..");

async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "asd-requirements-"));
  const home = path.join(root, "home");
  const project = path.join(root, "project");
  await fs.mkdir(project, { recursive: true });
  return { root, home, project };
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

test("要件registryはゴール・in/out・承認失効・未知フィールドを安全に保持する", async (t) => {
  const data = await fixture();
  t.after(() => fs.rm(data.root, { recursive: true, force: true }));
  await initProject({ projectPath: data.project, home: data.home });

  const goal = await setProductGoal({
    projectPath: data.project,
    statement: "利用者が製品全体と現在地を理解できる",
    origin: "human",
    approvedBy: "takumi",
    now: new Date("2026-07-30T00:00:00.000Z"),
  });
  assert.equal(goal.product_goal.approved_by, "takumi");

  const added = await addRequirement({
    projectPath: data.project,
    id: "R1",
    title: "全体ゴールから現在の作業まで確認できる",
    scope: "in",
    origin: "ai",
    now: new Date("2026-07-30T00:01:00.000Z"),
  });
  assert.equal(added.requirements[0].id, "R1");
  const approved = await approveRequirement({
    projectPath: data.project,
    id: "R1",
    by: "takumi",
    now: new Date("2026-07-30T00:02:00.000Z"),
  });
  assert.equal(approved.requirements[0].approved_by, "takumi");

  const descriptionOnly = await updateRequirement({
    projectPath: data.project,
    id: "R1",
    description: "製品ゴール、要件、タスク、現在の一歩を表示する",
    now: new Date("2026-07-30T00:03:00.000Z"),
  });
  assert.equal(descriptionOnly.requirements[0].approved_by, "takumi");
  const renamed = await updateRequirement({
    projectPath: data.project,
    id: "R1",
    title: "要件一覧から現在の作業まで確認できる",
    now: new Date("2026-07-30T00:04:00.000Z"),
  });
  assert.equal(renamed.requirements[0].approved_by, undefined);
  assert.equal(renamed.requirements[0].approved_at, undefined);

  await assert.rejects(
    addRequirement({
      projectPath: data.project,
      id: "R2",
      title: "別端末と同期する",
      scope: "out",
      origin: "human",
    }),
    /out_of_scope_reason/,
  );
  const out = await addRequirement({
    projectPath: data.project,
    id: "R2",
    title: "別端末と同期する",
    scope: "out",
    outOfScopeReason: "まず同じ端末で価値を確かめるため",
    origin: "human",
  });
  assert.equal(out.requirements[1].scope, "out");

  const sameRevision = (
    await addRequirement({
      projectPath: data.project,
      id: "R2",
      title: "別端末と同期する",
      scope: "out",
      outOfScopeReason: "まず同じ端末で価値を確かめるため",
      origin: "human",
    })
  ).revision;
  assert.equal(sameRevision, out.revision);
  await assert.rejects(
    addRequirement({
      projectPath: data.project,
      id: "R2",
      title: "異なる意味",
      scope: "out",
      outOfScopeReason: "理由",
      origin: "human",
    }),
    /競合/,
  );

  const registryPath = path.join(data.project, ".agent-status", "requirements.yaml");
  const withFuture = await readYamlFile(registryPath);
  withFuture.future_registry_field = { preserve: true };
  withFuture.requirements[0].future_requirement_field = ["preserve"];
  await writeYamlAtomic(registryPath, withFuture);
  await updateRequirement({
    projectPath: data.project,
    id: "R1",
    description: "更新後も未知フィールドを保持する",
  });
  const preserved = await readRequirementsRegistry(data.project);
  assert.deepEqual(preserved.future_registry_field, { preserve: true });
  assert.deepEqual(
    preserved.requirements[0].future_requirement_field,
    ["preserve"],
  );
  assert.deepEqual(validateRequirementsData(preserved), []);
});

test("製品goalと承認済みout理由の意味変更は承認を失効させる", async (t) => {
  const data = await fixture();
  t.after(() => fs.rm(data.root, { recursive: true, force: true }));

  await setProductGoal({
    projectPath: data.project,
    statement: "利用者が作業の現在地を理解できる",
    origin: "human",
    approvedBy: "takumi",
    now: new Date("2026-07-30T01:00:00.000Z"),
  });
  const changedGoal = await setProductGoal({
    projectPath: data.project,
    statement: "利用者が製品全体と作業の現在地を理解できる",
    origin: "human",
    approvedBy: "takumi",
    now: new Date("2026-07-30T01:01:00.000Z"),
  });
  assert.equal(changedGoal.product_goal.approved_by, undefined);
  assert.equal(changedGoal.product_goal.approved_at, undefined);

  await addRequirement({
    projectPath: data.project,
    id: "R1",
    title: "別端末へ状態を同期できる",
    scope: "out",
    outOfScopeReason: "まず同じ端末で価値を確かめるため",
    origin: "human",
    now: new Date("2026-07-30T01:02:00.000Z"),
  });
  await approveRequirement({
    projectPath: data.project,
    id: "R1",
    by: "takumi",
    now: new Date("2026-07-30T01:03:00.000Z"),
  });
  const changedOutReason = await updateRequirement({
    projectPath: data.project,
    id: "R1",
    outOfScopeReason: "まず単一利用者で価値を確かめるため",
    now: new Date("2026-07-30T01:04:00.000Z"),
  });
  assert.equal(changedOutReason.requirements[0].approved_by, undefined);
  assert.equal(changedOutReason.requirements[0].approved_at, undefined);
});

test("要件状態といまここはリンク済みtaskから導出される", async (t) => {
  const data = await fixture();
  t.after(() => fs.rm(data.root, { recursive: true, force: true }));
  await initProject({ projectPath: data.project, home: data.home });
  await setProductGoal({
    projectPath: data.project,
    statement: "AI開発の全体像と現在地を理解できる",
    origin: "human",
    approvedBy: "takumi",
  });
  await addRequirement({
    projectPath: data.project,
    id: "R1",
    title: "製品ゴールを確認できる",
    scope: "in",
    origin: "human",
  });
  await approveRequirement({ projectPath: data.project, id: "R1", by: "takumi" });
  await addRequirement({
    projectPath: data.project,
    id: "R2",
    title: "現在作業中の要件を確認できる",
    scope: "in",
    origin: "ai",
  });
  await addRequirement({
    projectPath: data.project,
    id: "R3",
    title: "別端末で同期する",
    scope: "out",
    outOfScopeReason: "Phase 1は同じ端末に限定するため",
    origin: "human",
  });

  const doneTask = await startTask({
    projectPath: data.project,
    home: data.home,
    title: "Goal",
    requirementId: "R1",
    subtasks: [{ title: "goal", plain_title: "製品ゴールを表示する" }],
  });
  await updateTask({
    projectPath: data.project,
    taskId: doneTask.id,
    subtaskId: "s1",
    subtaskState: "done",
    evidence: ["test:goal"],
  });
  await completeTask({ projectPath: data.project, taskId: doneTask.id });

  const activeTask = await startTask({
    projectPath: data.project,
    home: data.home,
    title: "Current map",
    plainTitle: "現在地の地図を作る",
    requirementId: "R2",
    subtasks: [
      {
        title: "registry",
        plain_title: "要件とタスクを結び付ける",
      },
    ],
  });
  await startTask({
    projectPath: data.project,
    home: data.home,
    title: "Unlinked",
    plainTitle: "関連付け前の作業",
    subtasks: [{ title: "work" }],
  });

  const state = await loadDashboardState({ home: data.home });
  const project = state.projects[0];
  assert.equal(project.requirements.progress.done, 1);
  assert.equal(project.requirements.progress.total, 2);
  assert.equal(
    project.requirements.items.find((item) => item.id === "R1").derived_status,
    "done",
  );
  assert.equal(
    project.requirements.items.find((item) => item.id === "R2").derived_status,
    "active",
  );
  assert.equal(
    project.requirements.items.find((item) => item.id === "R2").approval,
    "ai_draft",
  );
  assert.equal(project.requirements.out_of_scope_count, 1);
  assert.equal(project.requirements.active_location.requirement.id, "R2");
  assert.equal(project.requirements.active_location.task.id, activeTask.id);
  assert.equal(
    project.requirements.active_location.subtask.title,
    "要件とタスクを結び付ける",
  );
  assert.equal(project.requirements.unlinked_active_tasks.length, 1);
  assert.equal(
    project.tasks.find((task) => task.id === activeTask.id).requirement.title,
    "現在作業中の要件を確認できる",
  );
});

test("registryなしと未知requirement参照は既存schema v1を壊さない", async (t) => {
  const data = await fixture();
  t.after(() => fs.rm(data.root, { recursive: true, force: true }));

  const legacy = await startTask({
    projectPath: data.project,
    home: data.home,
    title: "Legacy",
    subtasks: [{ title: "work" }],
  });
  assert.equal(legacy.requirement_id, undefined);
  assert.deepEqual(validateTaskData(legacy), []);

  const unknown = await startTask({
    projectPath: data.project,
    home: data.home,
    title: "Unknown requirement",
    requirementId: "R9",
    subtasks: [{ title: "work" }],
  });
  assert.equal(unknown.requirement_id, "R9");
  assert.equal(unknown.requirement_lookup.status, "unknown");
  assert.deepEqual(validateTaskData(unknown), []);

  const state = await loadDashboardState({ home: data.home });
  assert.equal(state.projects[0].requirements.configured, false);
  assert.equal(
    state.projects[0].tasks.find((task) => task.id === unknown.id).requirement,
    null,
  );
});

test("CLIはreq操作とtaskのrequirement linkを配線する", async (t) => {
  const data = await fixture();
  t.after(() => fs.rm(data.root, { recursive: true, force: true }));
  const previousHome = process.env.ASD_HOME;
  process.env.ASD_HOME = data.home;
  t.after(() => {
    if (previousHome === undefined) delete process.env.ASD_HOME;
    else process.env.ASD_HOME = previousHome;
  });

  await captureStdio(() =>
    runCli([
      "req",
      "set-goal",
      "--project",
      data.project,
      "--statement",
      "製品全体と現在地を理解できる",
      "--origin",
      "human",
      "--approved-by",
      "takumi",
    ]),
  );
  const { stdout: addOutput } = await captureStdio(() =>
    runCli([
      "req",
      "add",
      "--project",
      data.project,
      "--id",
      "R1",
      "--title",
      "要件一覧を確認できる",
      "--scope",
      "in",
      "--origin",
      "ai",
      "--json",
    ]),
  );
  assert.equal(JSON.parse(addOutput).requirements[0].id, "R1");
  await captureStdio(() =>
    runCli([
      "req",
      "approve",
      "R1",
      "--project",
      data.project,
      "--by",
      "takumi",
    ]),
  );
  const { stdout: startOutput } = await captureStdio(() =>
    runCli([
      "start",
      "--project",
      data.project,
      "--title",
      "Linked",
      "--requirement",
      "R1",
      "--subtask",
      "work|要件地図を表示する",
      "--json",
    ]),
  );
  assert.equal(JSON.parse(startOutput).requirement_id, "R1");
  const { stdout: listOutput } = await captureStdio(() =>
    runCli(["req", "list", "--project", data.project, "--json"]),
  );
  assert.equal(JSON.parse(listOutput).requirements[0].approved_by, "takumi");
});

test("製品地図UIとSkillに30秒理解契約がある", async () => {
  const [app, css, skill, agents, readme] = await Promise.all([
    fs.readFile(path.join(repositoryRoot, "public/app.js"), "utf8"),
    fs.readFile(path.join(repositoryRoot, "public/styles.css"), "utf8"),
    fs.readFile(path.join(repositoryRoot, "skills/vibe-status/SKILL.md"), "utf8"),
    fs.readFile(path.join(repositoryRoot, "templates/AGENTS-snippet.md"), "utf8"),
    fs.readFile(path.join(repositoryRoot, "README.md"), "utf8"),
  ]);
  assert.match(app, /function requirementMap\(project\)/);
  assert.match(app, /製品の地図/);
  assert.match(app, /できるようにすること/);
  assert.match(app, /今回はやらないこと/);
  assert.match(app, /◀ いまここ/);
  assert.match(app, /人間が承認（申告）/);
  assert.match(app, /AI下書き・未承認/);
  assert.match(app, /要件に対応づけられていない作業/);
  assert.doesNotMatch(app, /要件.*確認済み/);
  assert.match(css, /\.requirement-map/);
  assert.match(css, /\.requirement-location-chain/);
  assert.match(
    css,
    /@container main \(max-width: 800px\)[\s\S]*?\.requirement-location-chain[\s\S]*?grid-template-columns: minmax\(0, 1fr\)/,
  );
  for (const document of [skill, agents]) {
    assert.match(document, /req list/);
    assert.match(document, /--requirement/);
    assert.match(document, /req add/);
    assert.match(document, /decision_requested/);
    assert.match(document, /req approve/);
    assert.match(document, /承認|approval/);
    assert.match(document, /削除しない|Do not delete/);
    assert.match(document, /open-only|開くだけ/);
    assert.match(document, /primary/);
    assert.match(document, /waiting_human/);
    assert.match(document, /30-second five-question|30秒5問/);
    assert.match(document, /task.*subtask|task\/subtask/is);
    assert.match(document, /unlinked task|unlinked task/is);
  }
  assert.match(skill, /AI-draft product goal/);
  assert.match(skill, /one AI-draft `scope: in` capability/);
  assert.match(skill, /Never call[\s\S]*asd start[\s\S]*without `--requirement`/);
  assert.match(skill, /Before work proceeds beyond setup/);
  assert.match(skill, /useful outcome is the[\s\S]*product goal/);
  assert.match(skill, /primary requirement[\s\S]*human-approved or an AI draft/);
  assert.match(skill, /explicitly out of scope[\s\S]*why[\s\S]*human-approved or an AI draft/);
  assert.match(skill, /true now[\s\S]*still missing/);
  assert.match(skill, /next step close that gap/);
  assert.ok(
    skill.indexOf("Example for a new map (AI draft first)") <
      skill.indexOf("Only after the human explicitly approves"),
  );
  assert.ok(
    skill.indexOf("Only after the human explicitly approves") <
      skill.indexOf("--approved-by"),
  );
  assert.match(agents, /作業開始前の30秒5問gate/);
  assert.match(agents, /製品goalの利用者価値/);
  assert.match(agents, /primary requirementと承認・AI下書き状態/);
  assert.match(agents, /scope外[\s\S]*理由と承認・AI下書き状態/);
  assert.match(agents, /今は何が真実で何が不足か/);
  assert.match(agents, /次の一歩はなぜ不足を埋めるか/);
  assert.match(readme, /製品地図は必須/);
  assert.match(readme, /新しい未関連taskは\s*作りません/);
  assert.match(readme, /明示承認した後[\s\S]*--approved-by/);
  assert.match(readme, /30秒5問gate/);
  assert.match(readme, /作業前の30秒5問gate/);
  assert.match(readme, /製品ゴールの利用者価値/);
  assert.match(readme, /primary requirementと承認・AI下書き状態/);
  assert.match(readme, /今回はやらないこと、その理由と承認・AI下書き状態/);
  assert.match(readme, /現在と不足/);
  assert.match(readme, /次の一歩が不足を埋める理由/);
  assert.match(readme, /decision_requested/);
  assert.match(readme, /waiting_human/);
});
