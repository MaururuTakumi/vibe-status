import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import YAML from "yaml";
import { runCli } from "../src/cli.js";
import {
  addSubtask,
  completeTask,
  initProject,
  loadDashboardState,
  startTask,
  updateTask,
  validateTaskData,
} from "../src/model.js";
import { writeTextAtomic } from "../src/store.js";

async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "asd-hierarchy-"));
  const home = path.join(root, "home");
  const project = path.join(root, "project");
  await fs.mkdir(project, { recursive: true });
  return { root, home, project };
}

function taskPath(project, taskId) {
  return path.join(project, ".agent-status", "tasks", `${taskId}.yaml`);
}

async function rewriteTask(project, taskId, mutate) {
  const filePath = taskPath(project, taskId);
  const task = YAML.parse(await fs.readFile(filePath, "utf8"));
  mutate(task);
  await writeTextAtomic(filePath, YAML.stringify(task));
}

async function captureStdout(fn) {
  const original = process.stdout.write;
  let stdout = "";
  process.stdout.write = (chunk) => {
    stdout += chunk;
    return true;
  };
  try {
    await fn();
  } finally {
    process.stdout.write = original;
  }
  return stdout;
}

test("legacy flat YAML remains valid and hierarchy corruption stays dashboard-readable", async (t) => {
  const data = await fixture();
  t.after(() => fs.rm(data.root, { recursive: true, force: true }));
  const task = await startTask({
    projectPath: data.project,
    home: data.home,
    title: "Legacy hierarchy read",
    subtasks: [{ title: "A" }, { title: "B" }, { title: "C" }],
  });
  assert.deepEqual(validateTaskData(task), []);
  assert.equal(task.schema_version, 1);

  await rewriteTask(data.project, task.id, (stored) => {
    stored.subtasks[1].parent_id = "missing";
    stored.subtasks[2].parent_id = stored.subtasks[2].id;
  });
  const state = await loadDashboardState({ home: data.home });
  const dashboardTask = state.projects[0].tasks[0];
  assert.equal(dashboardTask.parse_error, undefined);
  assert.equal(dashboardTask.progress.total, 1);
  assert.equal(dashboardTask.breakdown_progress.total, 3);
  await assert.rejects(
    updateTask({ projectPath: data.project, taskId: task.id, note: "write" }),
    /parent_id|自分自身|循環/,
  );
});

test("addSubtask creates a flat root-child-grandchild hierarchy with stable unique ids", async (t) => {
  const data = await fixture();
  t.after(() => fs.rm(data.root, { recursive: true, force: true }));
  const task = await startTask({
    projectPath: data.project,
    home: data.home,
    title: "Nested additions",
    subtasks: [{ title: "Root one" }],
  });
  await rewriteTask(data.project, task.id, (stored) => {
    stored.future_field = { preserve: true };
  });

  const rootAdded = await addSubtask({
    projectPath: data.project,
    taskId: task.id,
    title: "Root two",
    plainTitle: "root artifact",
  });
  assert.equal(rootAdded.subtasks.at(-1).id, "s2");

  const childAdded = await addSubtask({
    projectPath: data.project,
    taskId: task.id,
    parentId: "s1",
    title: "Child implementation",
    plainTitle: "src/model.js",
    purpose: "validate hierarchy",
    activity: "add validation helpers",
    technicalArea: "data model",
    technologies: ["Node.js", "YAML"],
    deliverable: "src/model.js",
  });
  assert.equal(childAdded.subtasks.at(-1).id, "s1-c1");
  const nested = await addSubtask({
    projectPath: data.project,
    taskId: task.id,
    parentId: "s1-c1",
    title: "Grandchild tests",
    plainTitle: "test/hierarchy.test.js",
  });
  assert.equal(nested.subtasks.at(-1).id, "s1-c1-c1");
  assert.equal(nested.future_field.preserve, true);
  assert.equal(nested.subtasks.length, 4);
  assert.equal(nested.history.at(-1).type, "progressed");

  const state = await loadDashboardState({ home: data.home });
  const dashboardTask = state.projects[0].tasks[0];
  assert.deepEqual(dashboardTask.progress, { done: 0, total: 2 });
  assert.deepEqual(dashboardTask.breakdown_progress, { done: 0, total: 4 });
});

test("nested doing, detailed done, parent completion, and task completion constraints apply to all nodes", async (t) => {
  const data = await fixture();
  t.after(() => fs.rm(data.root, { recursive: true, force: true }));
  const task = await startTask({
    projectPath: data.project,
    home: data.home,
    title: "Nested completion",
    subtasks: [{ title: "Parent" }],
  });
  await addSubtask({
    projectPath: data.project,
    taskId: task.id,
    parentId: "s1",
    title: "Detailed child",
    plainTitle: "artifact.txt",
    purpose: "ship an artifact",
    deliverable: "artifact.txt",
  });

  const doing = await updateTask({
    projectPath: data.project,
    taskId: task.id,
    subtaskId: "s1-c1",
    subtaskState: "doing",
    activity: "write artifact.txt",
    technologies: ["Node.js"],
  });
  assert.equal(doing.current_subtask, "s1-c1");
  assert.equal(doing.subtasks.find((item) => item.id === "s1").state, "todo");
  await assert.rejects(
    updateTask({
      projectPath: data.project,
      taskId: task.id,
      subtaskId: "s1",
      subtaskState: "done",
      evidence: ["file:artifact.txt"],
    }),
    /完了済みparent/,
  );
  await assert.rejects(
    updateTask({
      projectPath: data.project,
      taskId: task.id,
      subtaskId: "s1-c1",
      subtaskState: "done",
      evidence: ["test:passed"],
    }),
    /result/,
  );
  await updateTask({
    projectPath: data.project,
    taskId: task.id,
    subtaskId: "s1-c1",
    subtaskState: "done",
    result: "artifact.txt was created",
    evidence: ["file:artifact.txt"],
  });
  await updateTask({
    projectPath: data.project,
    taskId: task.id,
    subtaskId: "s1",
    subtaskState: "done",
    evidence: ["test:parent passed"],
  });
  const completed = await completeTask({
    projectPath: data.project,
    taskId: task.id,
  });
  assert.equal(completed.lifecycle, "done");
  await assert.rejects(
    addSubtask({
      projectPath: data.project,
      taskId: task.id,
      title: "Late unfinished work",
      plainTitle: "late artifact",
    }),
    /完了済みtask/,
  );
});

test("write path rejects a stored detailed done node without its own result", async (t) => {
  const data = await fixture();
  t.after(() => fs.rm(data.root, { recursive: true, force: true }));
  const task = await startTask({
    projectPath: data.project,
    home: data.home,
    title: "Strict detailed result",
    subtasks: [{ title: "Parent" }],
  });
  await addSubtask({
    projectPath: data.project,
    taskId: task.id,
    parentId: "s1",
    title: "Detailed child",
    plainTitle: "public/app.js",
    activity: "render work details",
  });
  await rewriteTask(data.project, task.id, (stored) => {
    const child = stored.subtasks.find((item) => item.parent_id === "s1");
    child.state = "done";
    child.evidence = [{ type: "file", ref: "public/app.js" }];
  });

  await assert.rejects(
    updateTask({
      projectPath: data.project,
      taskId: task.id,
      note: "must not rewrite an incomplete report",
    }),
    /result/,
  );
});

test("hierarchy write limits reject missing parents, excessive depth, and more than 200 nodes", async (t) => {
  const data = await fixture();
  t.after(() => fs.rm(data.root, { recursive: true, force: true }));
  const depthTask = await startTask({
    projectPath: data.project,
    home: data.home,
    title: "Depth limit",
    subtasks: [{ title: "Depth 1" }],
  });
  await assert.rejects(
    addSubtask({
      projectPath: data.project,
      taskId: depthTask.id,
      parentId: "absent",
      title: "Orphan",
      plainTitle: "orphan artifact",
    }),
    /parent subtask/,
  );

  let parentId = "s1";
  for (let depth = 2; depth <= 8; depth += 1) {
    const added = await addSubtask({
      projectPath: data.project,
      taskId: depthTask.id,
      parentId,
      id: `depth-${depth}`,
      title: `Depth ${depth}`,
      plainTitle: `depth-${depth}.txt`,
    });
    parentId = added.subtasks.at(-1).id;
  }
  await assert.rejects(
    addSubtask({
      projectPath: data.project,
      taskId: depthTask.id,
      parentId,
      title: "Depth 9",
      plainTitle: "depth-9.txt",
    }),
    /8階層/,
  );

  const manyTask = await startTask({
    projectPath: data.project,
    home: data.home,
    title: "Node limit",
    subtasks: Array.from({ length: 200 }, (_, index) => ({
      id: `n${index + 1}`,
      title: `Node ${index + 1}`,
    })),
  });
  await assert.rejects(
    addSubtask({
      projectPath: data.project,
      taskId: manyTask.id,
      title: "Node 201",
      plainTitle: "node-201.txt",
    }),
    /200件/,
  );
});

test("CLI add-subtask and update forward hierarchy detail flags", async (t) => {
  const data = await fixture();
  t.after(() => fs.rm(data.root, { recursive: true, force: true }));
  const previousHome = process.env.ASD_HOME;
  process.env.ASD_HOME = data.home;
  t.after(() => {
    if (previousHome === undefined) delete process.env.ASD_HOME;
    else process.env.ASD_HOME = previousHome;
  });
  const started = await startTask({
    projectPath: data.project,
    home: data.home,
    title: "CLI hierarchy",
    subtasks: [{ title: "Parent" }],
  });
  const addOutput = await captureStdout(() =>
    runCli([
      "add-subtask",
      started.id,
      "--project", data.project,
      "--parent", "s1",
      "--id", "cli-child",
      "--title", "CLI child",
      "--plain-title", "public/app.js",
      "--purpose", "render hierarchy",
      "--activity", "add recursive renderer",
      "--technical-area", "UI",
      "--technology", "JavaScript",
      "--technology", "DOM",
      "--deliverable", "public/app.js",
      "--json",
    ]),
  );
  const added = JSON.parse(addOutput);
  const child = added.subtasks.find((item) => item.id === "cli-child");
  assert.deepEqual(child.technologies, ["JavaScript", "DOM"]);
  assert.equal(child.technical_area, "UI");

  const updateOutput = await captureStdout(() =>
    runCli([
      "update",
      started.id,
      "--project", data.project,
      "--subtask", "cli-child",
      "--state", "done",
      "--result", "nested cards render",
      "--evidence", "test:UI source contract",
      "--json",
    ]),
  );
  const updated = JSON.parse(updateOutput);
  assert.equal(updated.subtasks.find((item) => item.id === "cli-child").result, "nested cards render");
});

test("UI source and CSS retain one safe recursive renderer and responsive hierarchy contracts", async () => {
  const app = await fs.readFile(
    path.resolve(import.meta.dirname, "../public/app.js"),
    "utf8",
  );
  const css = await fs.readFile(
    path.resolve(import.meta.dirname, "../public/styles.css"),
    "utf8",
  );
  assert.match(app, /openSubtaskKeys: new Set\(\)/);
  assert.match(app, /function buildSubtaskForest\(subtasks\)/);
  assert.match(app, /function renderSubtaskNode\(/);
  assert.match(app, /rendered\.has\(subtask\.id\)/);
  assert.match(app, /循環する親参照を検出したため、安全に最上位へ表示しています/);
  assert.match(app, /サブタスクと証拠を表示/);
  assert.match(app, /詳細な作業 \$\{task\.breakdown_progress\.done\}/);
  assert.match(app, /結果（AI報告）/);
  assert.match(app, /配下を作業中/);
  assert.match(app, /作業内容・使用技術・結果はAIの報告です/);
  assert.match(app, /describeEvidence\(item\)/);
  assert.match(app, /function processSection\(task\)/);
  assert.match(app, /buildSubtaskForest\(task\.subtasks\)/);
  assert.match(app, /この一歩で埋まるもの/);
  assert.match(app, /いまここ/);
  assert.match(app, /作業完了（AI報告）/);
  assert.match(app, /現在の状況（AIの記録）/);
  assert.match(app, /更新後の理想状況（AIの記録）/);
  assert.match(app, /その差分・まだ足りないこと（AIの記録）/);
  assert.match(app, /hasStatePair \? task\.plain_gap : undefined/);
  assert.match(css, /\.subtask-details-summary\s*{[\s\S]*min-height: 44px;[\s\S]*font-size: 16px;/);
  assert.match(css, /@media \(max-width: 360px\)/);
  assert.match(css, /\.subtask-node-deep/);
  assert.match(css, /overflow-wrap: anywhere/);
  assert.match(css, /\.state-transition-flow/);
  assert.match(css, /\.process-list/);
});
