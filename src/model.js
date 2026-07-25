import fs from "node:fs/promises";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import {
  canonicalProjectPath,
  dashboardHome,
  DEFAULT_STALE_MINUTES,
  projectFilePath,
  projectStatusDir,
  SCHEMA_VERSION,
  tasksDirPath,
} from "./config.js";
import { ensureLocallyIgnored, readRegistry, registerProject } from "./registry.js";
import {
  readYamlFile,
  updateYamlFile,
  withFileLock,
  writeYamlAtomic,
} from "./store.js";

const LIFECYCLES = new Set([
  "planned",
  "active",
  "stuck",
  "waiting_human",
  "done",
  "abandoned",
]);
const SUBTASK_STATES = new Set(["todo", "doing", "done", "skipped"]);

function iso(now = new Date()) {
  return new Date(now).toISOString();
}

function pathId(projectPath) {
  return createHash("sha256").update(projectPath).digest("hex").slice(0, 12);
}

function slugify(value) {
  const slug = String(value)
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 36);
  return slug || "task";
}

function assertTaskId(taskId) {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(taskId)) {
    throw new Error(`不正なtask IDです: ${taskId}`);
  }
}

function taskFilePath(projectPath, taskId) {
  assertTaskId(taskId);
  return path.join(tasksDirPath(projectPath), `${taskId}.yaml`);
}

export function validateProjectData(project) {
  const errors = [];
  if (project.schema_version !== SCHEMA_VERSION) {
    errors.push(`schema_versionは${SCHEMA_VERSION}である必要があります`);
  }
  if (!project.id) errors.push("project.idが必要です");
  if (!project.name) errors.push("project.nameが必要です");
  if (!path.isAbsolute(project.path || "")) {
    errors.push("project.pathは絶対パスである必要があります");
  }
  return errors;
}

export function validateTaskData(task) {
  const errors = [];
  if (task.schema_version !== SCHEMA_VERSION) {
    errors.push(`schema_versionは${SCHEMA_VERSION}である必要があります`);
  }
  if (!task.id) errors.push("idが必要です");
  if (!Number.isInteger(task.revision) || task.revision < 1) {
    errors.push("revisionは1以上の整数である必要があります");
  }
  if (!task.title) errors.push("titleが必要です");
  if (!LIFECYCLES.has(task.lifecycle)) {
    errors.push(`lifecycleが不正です: ${task.lifecycle}`);
  }
  if (!Array.isArray(task.subtasks) || task.subtasks.length === 0) {
    errors.push("subtasksが1件以上必要です");
    return errors;
  }

  const ids = new Set();
  let doingCount = 0;
  for (const subtask of task.subtasks) {
    if (!subtask.id || ids.has(subtask.id)) {
      errors.push(`subtask IDが空または重複しています: ${subtask.id || "(empty)"}`);
    }
    ids.add(subtask.id);
    if (!SUBTASK_STATES.has(subtask.state)) {
      errors.push(`subtask ${subtask.id} のstateが不正です`);
    }
    if (subtask.state === "doing") doingCount += 1;
    if (subtask.state === "done" && (!subtask.evidence || subtask.evidence.length === 0)) {
      errors.push(`subtask ${subtask.id} をdoneにするにはevidenceが必要です`);
    }
  }

  if (doingCount > 1) errors.push("doingのsubtaskは1件までです");
  if (task.current_subtask && !ids.has(task.current_subtask)) {
    errors.push("current_subtaskがsubtasksに存在しません");
  }
  if (task.current_subtask) {
    const current = task.subtasks.find((item) => item.id === task.current_subtask);
    if (current?.state !== "doing") {
      errors.push("current_subtaskのstateはdoingである必要があります");
    }
  }
  if (task.lifecycle === "done" && task.subtasks.some((item) => item.state !== "done")) {
    errors.push("taskをdoneにするには全subtaskがdoneである必要があります");
  }
  if (
    (task.lifecycle === "stuck" || task.lifecycle === "waiting_human") &&
    !task.stuck?.reason
  ) {
    errors.push(`${task.lifecycle}にはstuck.reasonが必要です`);
  }
  return errors;
}

function assertValid(errors) {
  if (errors.length > 0) {
    throw new Error(errors.join("\n"));
  }
}

export async function initProject({
  projectPath = process.cwd(),
  name,
  home = dashboardHome(),
  now = new Date(),
} = {}) {
  const canonicalPath = await canonicalProjectPath(projectPath);
  await fs.mkdir(tasksDirPath(canonicalPath), { recursive: true });
  const filePath = projectFilePath(canonicalPath);

  const project = await updateYamlFile(
    filePath,
    {
      schema_version: SCHEMA_VERSION,
      id: pathId(canonicalPath),
      name: name || path.basename(canonicalPath),
      path: canonicalPath,
      created_at: iso(now),
    },
    (current) => {
      current.schema_version = SCHEMA_VERSION;
      current.id ||= pathId(canonicalPath);
      current.name = name || current.name || path.basename(canonicalPath);
      current.path = canonicalPath;
      current.created_at ||= iso(now);
      assertValid(validateProjectData(current));
      return current;
    },
  );

  await registerProject({ projectPath: canonicalPath, name: project.name, home });
  await ensureLocallyIgnored(canonicalPath);
  return project;
}

export async function startTask({
  projectPath = process.cwd(),
  title,
  plainTitle,
  theme = "default",
  issue = null,
  subtasks,
  agent = "codex",
  session = process.env.ASD_SESSION_ID || null,
  home = dashboardHome(),
  now = new Date(),
} = {}) {
  if (!title) throw new Error("titleが必要です");
  if (!Array.isArray(subtasks) || subtasks.length === 0) {
    throw new Error("subtaskを1件以上指定してください");
  }

  const project = await initProject({ projectPath, home, now });
  const canonicalPath = project.path;
  const date = iso(now).slice(0, 10).replaceAll("-", "");
  const taskId = `${date}-${slugify(title)}-${randomBytes(2).toString("hex")}`;
  const filePath = taskFilePath(canonicalPath, taskId);

  const normalizedSubtasks = subtasks.map((subtask, index) => ({
    id: subtask.id || `s${index + 1}`,
    title: subtask.title,
    plain_title: subtask.plain_title || subtask.title,
    state: index === 0 ? "doing" : "todo",
    evidence: [],
    updated_at: iso(now),
  }));

  const task = {
    schema_version: SCHEMA_VERSION,
    id: taskId,
    revision: 1,
    theme,
    title,
    plain_title: plainTitle || title,
    issue,
    lifecycle: "active",
    agent: { name: agent, session },
    subtasks: normalizedSubtasks,
    current_subtask: normalizedSubtasks[0].id,
    progress_note: `「${normalizedSubtasks[0].plain_title}」に着手`,
    stuck: null,
    next_action: normalizedSubtasks[0].plain_title,
    created_at: iso(now),
    updated_at: iso(now),
    updated_by: session || agent,
  };
  assertValid(validateTaskData(task));

  await withFileLock(filePath, async () => {
    const existing = await readYamlFile(filePath, { allowMissing: true });
    if (existing) throw new Error(`taskが既に存在します: ${taskId}`);
    await writeYamlAtomic(filePath, task);
  });
  return task;
}

function normalizeEvidence(values = []) {
  return values.map((item) => {
    if (typeof item === "string") {
      const separator = item.indexOf(":");
      return separator === -1
        ? { type: "note", ref: item }
        : { type: item.slice(0, separator), ref: item.slice(separator + 1) };
    }
    return item;
  });
}

export async function updateTask({
  projectPath = process.cwd(),
  taskId,
  subtaskId,
  subtaskState,
  evidence = [],
  note,
  nextAction,
  lifecycle,
  stuckReason,
  needsHuman,
  agent,
  session,
  claim = false,
  now = new Date(),
} = {}) {
  const canonicalPath = await canonicalProjectPath(projectPath);
  const filePath = taskFilePath(canonicalPath, taskId);

  return updateYamlFile(filePath, null, (task) => {
    if (!task) throw new Error(`taskが見つかりません: ${taskId}`);
    if (
      session &&
      task.agent?.session &&
      task.agent.session !== session &&
      !claim
    ) {
      throw new Error(
        `別セッションが所有しています (${task.agent.session})。引き継ぐ場合は--claimを指定してください`,
      );
    }

    if (agent || session || claim) {
      task.agent = {
        name: agent || task.agent?.name || "codex",
        session: session || task.agent?.session || null,
      };
    }

    const normalizedEvidence = normalizeEvidence(evidence);
    if (subtaskId) {
      const target = task.subtasks.find((item) => item.id === subtaskId);
      if (!target) throw new Error(`subtaskが見つかりません: ${subtaskId}`);

      if (subtaskState) {
        if (!SUBTASK_STATES.has(subtaskState)) {
          throw new Error(`subtask stateが不正です: ${subtaskState}`);
        }
        if (subtaskState === "doing") {
          for (const item of task.subtasks) {
            if (item.id !== subtaskId && item.state === "doing") item.state = "todo";
          }
          task.current_subtask = subtaskId;
        }
        target.state = subtaskState;
      }

      if (normalizedEvidence.length > 0) {
        target.evidence = [...(target.evidence || []), ...normalizedEvidence];
      }
      if (target.state === "done" && target.evidence.length === 0) {
        throw new Error("subtaskをdoneにするには--evidenceが必要です");
      }
      if (
        (target.state === "done" || target.state === "skipped") &&
        task.current_subtask === subtaskId
      ) {
        task.current_subtask = null;
      }
      target.updated_at = iso(now);
    } else if (normalizedEvidence.length > 0) {
      throw new Error("--evidenceを追加するには--subtaskを指定してください");
    }

    if (lifecycle) {
      if (!LIFECYCLES.has(lifecycle)) {
        throw new Error(`lifecycleが不正です: ${lifecycle}`);
      }
      if (lifecycle === "done") {
        throw new Error("taskの完了にはasd doneを使用してください");
      }
      task.lifecycle = lifecycle;
      if (lifecycle === "stuck" || lifecycle === "waiting_human") {
        const reason = stuckReason || task.stuck?.reason;
        if (!reason) throw new Error(`${lifecycle}には--stuck-reasonが必要です`);
        task.stuck = {
          reason,
          since: task.stuck?.since || iso(now),
          needs_human: needsHuman || task.stuck?.needs_human || null,
        };
      } else {
        task.stuck = null;
      }
    }

    if (note !== undefined) task.progress_note = note;
    if (nextAction !== undefined) task.next_action = nextAction;
    task.revision += 1;
    task.updated_at = iso(now);
    task.updated_by = session || agent || task.agent?.session || task.agent?.name || "unknown";
    assertValid(validateTaskData(task));
    return task;
  });
}

export async function completeTask({
  projectPath = process.cwd(),
  taskId,
  agent,
  session,
  now = new Date(),
} = {}) {
  const canonicalPath = await canonicalProjectPath(projectPath);
  const filePath = taskFilePath(canonicalPath, taskId);
  return updateYamlFile(filePath, null, (task) => {
    if (!task) throw new Error(`taskが見つかりません: ${taskId}`);
    const unfinished = task.subtasks.filter((item) => item.state !== "done");
    if (unfinished.length > 0) {
      throw new Error(
        `未完了subtaskがあります: ${unfinished.map((item) => item.id).join(", ")}`,
      );
    }
    task.lifecycle = "done";
    task.current_subtask = null;
    task.stuck = null;
    task.next_action = null;
    task.revision += 1;
    task.updated_at = iso(now);
    task.updated_by = session || agent || task.agent?.session || task.agent?.name || "unknown";
    assertValid(validateTaskData(task));
    return task;
  });
}

function taskPriority(task) {
  if (task.parse_error) return 0;
  if (task.lifecycle === "waiting_human") return 1;
  if (task.lifecycle === "stuck") return 2;
  if (task.lifecycle === "active" && task.stale) return 3;
  if (task.lifecycle === "active") return 4;
  if (task.lifecycle === "planned") return 5;
  if (task.lifecycle === "done") return 6;
  return 7;
}

function taskForDashboard(task, filePath, now, staleMinutes) {
  const validation_errors = validateTaskData(task);
  if (validation_errors.length > 0) {
    return {
      id: task.id || path.basename(filePath, ".yaml"),
      title: task.title || path.basename(filePath),
      file_path: filePath,
      parse_error: `スキーマエラー: ${validation_errors.join(" / ")}`,
      stale: false,
      progress: { done: 0, total: 0 },
    };
  }
  const updatedAt = Date.parse(task.updated_at);
  const stale =
    !["done", "abandoned"].includes(task.lifecycle) &&
    Number.isFinite(updatedAt) &&
    new Date(now).getTime() - updatedAt > staleMinutes * 60_000;
  const done = task.subtasks.filter((item) => item.state === "done").length;
  return {
    ...task,
    file_path: filePath,
    validation_errors: [],
    stale,
    progress: { done, total: task.subtasks.length },
  };
}

export async function loadDashboardState({
  home = dashboardHome(),
  now = new Date(),
  staleMinutes = DEFAULT_STALE_MINUTES,
} = {}) {
  const registry = await readRegistry(home);
  const projects = [];

  for (const entry of registry.projects || []) {
    const projectPath = path.resolve(entry.path);
    let project;
    try {
      project = await readYamlFile(projectFilePath(projectPath));
    } catch (error) {
      projects.push({
        id: pathId(projectPath),
        name: entry.name || path.basename(projectPath),
        path: projectPath,
        error: error.message,
        tasks: [],
        summary: {
          active: 0,
          stuck: 0,
          waiting_human: 0,
          stale: 0,
          errors: 1,
          done: 0,
        },
      });
      continue;
    }

    const tasks = [];
    const entries = await fs.readdir(tasksDirPath(projectPath), {
      withFileTypes: true,
    }).catch(() => []);
    for (const file of entries) {
      if (!file.isFile() || !file.name.endsWith(".yaml")) continue;
      const filePath = path.join(tasksDirPath(projectPath), file.name);
      try {
        const task = await readYamlFile(filePath);
        tasks.push(taskForDashboard(task, filePath, now, staleMinutes));
      } catch (error) {
        tasks.push({
          id: file.name.replace(/\.yaml$/, ""),
          title: file.name,
          file_path: filePath,
          parse_error: error.message,
          stale: false,
          progress: { done: 0, total: 0 },
        });
      }
    }
    tasks.sort((a, b) => taskPriority(a) - taskPriority(b));

    const summary = {
      active: tasks.filter((task) => task.lifecycle === "active").length,
      stuck: tasks.filter((task) => task.lifecycle === "stuck").length,
      waiting_human: tasks.filter((task) => task.lifecycle === "waiting_human").length,
      stale: tasks.filter((task) => task.stale).length,
      errors: tasks.filter((task) => task.parse_error).length,
      done: tasks.filter((task) => task.lifecycle === "done").length,
    };
    projects.push({
      ...project,
      path: projectPath,
      validation_errors: validateProjectData(project),
      tasks,
      summary,
    });
  }

  projects.sort((a, b) => a.name.localeCompare(b.name, "ja"));
  return {
    schema_version: SCHEMA_VERSION,
    generated_at: iso(now),
    stale_after_minutes: staleMinutes,
    projects,
  };
}

export async function validateProject(projectPath = process.cwd()) {
  const canonicalPath = await canonicalProjectPath(projectPath);
  const results = [];
  const project = await readYamlFile(projectFilePath(canonicalPath));
  results.push({
    file: projectFilePath(canonicalPath),
    errors: validateProjectData(project),
  });

  const entries = await fs.readdir(tasksDirPath(canonicalPath), {
    withFileTypes: true,
  }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".yaml")) continue;
    const filePath = path.join(tasksDirPath(canonicalPath), entry.name);
    try {
      const task = await readYamlFile(filePath);
      results.push({ file: filePath, errors: validateTaskData(task) });
    } catch (error) {
      results.push({ file: filePath, errors: [error.message] });
    }
  }
  return results;
}
