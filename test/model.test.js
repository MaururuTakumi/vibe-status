import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { readYamlFile, writeTextAtomic } from "../src/store.js";
import { resolveGithubIssue } from "../src/github.js";
import {
  completeTask,
  initProject,
  loadDashboardState,
  startTask,
  updateTask,
  validateProject,
} from "../src/model.js";
import { createDashboardServer } from "../src/server.js";

async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "asd-test-"));
  const home = path.join(root, "home");
  const projectA = path.join(root, "project-a");
  const projectB = path.join(root, "project-b");
  await fs.mkdir(projectA, { recursive: true });
  await fs.mkdir(projectB, { recursive: true });
  return { root, home, projectA, projectB };
}

test("複数プロジェクトを登録して一覧化できる", async (t) => {
  const data = await fixture();
  t.after(() => fs.rm(data.root, { recursive: true, force: true }));

  await Promise.all([
    initProject({ projectPath: data.projectA, name: "Project A", home: data.home }),
    initProject({ projectPath: data.projectB, name: "Project B", home: data.home }),
  ]);

  await startTask({
    projectPath: data.projectA,
    home: data.home,
    title: "Dashboard",
    plainTitle: "AIの作業を見えるようにする",
    subtasks: [{ title: "Schema" }, { title: "UI" }],
  });
  await startTask({
    projectPath: data.projectB,
    home: data.home,
    title: "Other work",
    subtasks: [{ title: "Check" }],
  });

  const state = await loadDashboardState({ home: data.home });
  assert.equal(state.projects.length, 2);
  assert.deepEqual(
    state.projects.map((project) => project.name),
    ["Project A", "Project B"],
  );
  assert.equal(state.projects[0].tasks.length, 1);
});

test("doneにはevidenceが必要で、全subtask完了後のみtaskを完了できる", async (t) => {
  const data = await fixture();
  t.after(() => fs.rm(data.root, { recursive: true, force: true }));

  const task = await startTask({
    projectPath: data.projectA,
    home: data.home,
    title: "Evidence rule",
    subtasks: [{ title: "First" }, { title: "Second" }],
  });

  await assert.rejects(
    updateTask({
      projectPath: data.projectA,
      taskId: task.id,
      subtaskId: "s1",
      subtaskState: "done",
    }),
    /evidence/,
  );

  await updateTask({
    projectPath: data.projectA,
    taskId: task.id,
    subtaskId: "s1",
    subtaskState: "done",
    evidence: ["test:1 passed"],
  });
  await assert.rejects(
    completeTask({ projectPath: data.projectA, taskId: task.id }),
    /未完了subtask/,
  );
  await updateTask({
    projectPath: data.projectA,
    taskId: task.id,
    subtaskId: "s2",
    subtaskState: "done",
    evidence: ["file:public/index.html"],
  });
  const completed = await completeTask({
    projectPath: data.projectA,
    taskId: task.id,
  });
  assert.equal(completed.lifecycle, "done");
});

test("並行更新でもYAMLが壊れずrevisionが欠けない", async (t) => {
  const data = await fixture();
  t.after(() => fs.rm(data.root, { recursive: true, force: true }));

  const task = await startTask({
    projectPath: data.projectA,
    home: data.home,
    title: "Concurrent",
    subtasks: [{ title: "Work" }],
  });

  await Promise.all(
    Array.from({ length: 20 }, (_, index) =>
      updateTask({
        projectPath: data.projectA,
        taskId: task.id,
        note: `update-${index}`,
      }),
    ),
  );

  const filePath = path.join(
    data.projectA,
    ".agent-status",
    "tasks",
    `${task.id}.yaml`,
  );
  const updated = await readYamlFile(filePath);
  assert.equal(updated.revision, 21);
  assert.match(updated.progress_note, /^update-\d+$/);
});

test("stale・stuck・YAMLエラーを他のプロジェクトを落とさず返す", async (t) => {
  const data = await fixture();
  t.after(() => fs.rm(data.root, { recursive: true, force: true }));
  const old = new Date("2026-07-25T00:00:00.000Z");
  const now = new Date("2026-07-25T02:00:00.000Z");

  const task = await startTask({
    projectPath: data.projectA,
    home: data.home,
    title: "Stale",
    subtasks: [{ title: "Work" }],
    now: old,
  });
  await updateTask({
    projectPath: data.projectA,
    taskId: task.id,
    lifecycle: "stuck",
    stuckReason: "確認待ち",
    now: old,
  });

  const brokenPath = path.join(
    data.projectA,
    ".agent-status",
    "tasks",
    "broken.yaml",
  );
  await writeTextAtomic(brokenPath, ":\n  invalid");

  const state = await loadDashboardState({
    home: data.home,
    now,
    staleMinutes: 60,
  });
  assert.equal(state.projects[0].summary.stuck, 1);
  assert.equal(state.projects[0].summary.stale, 1);
  assert.equal(state.projects[0].summary.errors, 1);
  const broken = state.projects[0].tasks.find((item) => item.parse_error);
  assert.ok(broken);
  assert.match(broken.parse_error, /スキーマエラー|YAML/);

  const validation = await validateProject(data.projectA);
  assert.equal(validation.some((item) => item.errors.length > 0), true);
});

test("read-onlyサーバーが状態APIと画面を返し、POSTを拒否する", async (t) => {
  const data = await fixture();
  t.after(() => fs.rm(data.root, { recursive: true, force: true }));
  await initProject({ projectPath: data.projectA, name: "Web Project", home: data.home });

  const server = createDashboardServer({ home: data.home });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const port = server.address().port;

  const healthResponse = await fetch(`http://127.0.0.1:${port}/api/health`);
  assert.equal(healthResponse.status, 200);
  assert.deepEqual(await healthResponse.json(), {
    status: "ok",
    service: "vibe-status",
    pid: process.pid,
  });

  const stateResponse = await fetch(`http://127.0.0.1:${port}/api/state`);
  assert.equal(stateResponse.status, 200);
  const state = await stateResponse.json();
  assert.equal(state.projects[0].name, "Web Project");

  const pageResponse = await fetch(`http://127.0.0.1:${port}/`);
  assert.equal(pageResponse.status, 200);
  assert.match(await pageResponse.text(), /Vibe Status/);

  const postResponse = await fetch(`http://127.0.0.1:${port}/api/state`, {
    method: "POST",
  });
  assert.equal(postResponse.status, 405);
});

test("認証済みgh CLIのIssue番号・タイトル・URLを取り込める", async (t) => {
  const data = await fixture();
  t.after(() => fs.rm(data.root, { recursive: true, force: true }));
  const binDir = path.join(data.root, "bin");
  const fakeGh = path.join(binDir, "gh");
  await fs.mkdir(binDir, { recursive: true });
  await fs.writeFile(
    fakeGh,
    "#!/bin/sh\nprintf '%s' '{\"number\":79,\"title\":\"Scheduling quality\",\"url\":\"https://github.com/example/reply/issues/79\"}'\n",
    { mode: 0o755 },
  );

  const issue = await resolveGithubIssue(data.projectA, "example/reply#79", {
    env: { ...process.env, PATH: `${binDir}:${process.env.PATH}` },
  });
  assert.deepEqual(issue, {
    number: 79,
    title: "Scheduling quality",
    url: "https://github.com/example/reply/issues/79",
  });
});
