import fs from "node:fs/promises";
import path from "node:path";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  canonicalProjectPath,
  dashboardHome,
  DEFAULT_STALE_MINUTES,
  projectFilePath,
  projectStatusDir,
  requirementsFilePath,
  SCHEMA_VERSION,
  tasksDirPath,
} from "./config.js";
import { ensureLocallyIgnored, readRegistry, registerProject } from "./registry.js";
import {
  deriveRequirementsDashboard,
  lookupRequirement,
  readRequirementsRegistry,
  validateRequirementId,
  validateRequirementsData,
} from "./requirements.js";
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

const HISTORY_LIMIT = 100;
const HISTORY_DEDUPE_WINDOW_MS = 5 * 60_000;
const HIERARCHY_NODE_LIMIT = 200;
const HIERARCHY_DEPTH_LIMIT = 8;
const SUBTASK_DETAIL_FIELDS = [
  "purpose",
  "activity",
  "technical_area",
  "technologies",
  "deliverable",
  "result",
];
const INTERNAL_SNAKE_CASE_TOKEN = /[A-Za-z0-9]+_[A-Za-z0-9]+/;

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
  if (
    Object.prototype.hasOwnProperty.call(task, "requirement_id") &&
    !validateRequirementId(task.requirement_id)
  ) {
    errors.push("requirement_idはR1からR999の形式である必要があります");
  }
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
    if (
      Object.prototype.hasOwnProperty.call(subtask, "technologies") &&
      (
        !Array.isArray(subtask.technologies) ||
        subtask.technologies.some((item) => typeof item !== "string")
      )
    ) {
      errors.push(`subtask ${subtask.id} のtechnologiesは文字列の配列である必要があります`);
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
  for (const key of [
    "plain_theme",
    "plain_goal",
    "plain_progress_note",
    "plain_next_action",
    "plain_current_state",
    "plain_target_state",
    "plain_gap",
  ]) {
    if (!Object.prototype.hasOwnProperty.call(task, key)) continue;
    if (typeof task[key] !== "string" || !task[key].trim()) {
      errors.push(`${key}は空でない文字列である必要があります`);
    } else if (INTERNAL_SNAKE_CASE_TOKEN.test(task[key])) {
      errors.push(`${key}に内部識別子形式の語を含めることはできません`);
    }
  }
  if (
    Object.prototype.hasOwnProperty.call(task, "plain_gap") &&
    (!isNonEmptyString(task.plain_current_state) || !isNonEmptyString(task.plain_target_state))
  ) {
    errors.push("plain_gapにはplain_current_stateとplain_target_stateが必要です");
  }
  for (const subtask of task.subtasks) {
    if (!Object.prototype.hasOwnProperty.call(subtask, "plain_gap_step")) continue;
    if (!isNonEmptyString(subtask.plain_gap_step)) {
      errors.push(`subtask ${subtask.id} のplain_gap_stepは空でない文字列である必要があります`);
    } else if (INTERNAL_SNAKE_CASE_TOKEN.test(subtask.plain_gap_step)) {
      errors.push(`subtask ${subtask.id} のplain_gap_stepに内部識別子形式の語を含めることはできません`);
    }
  }
  if (task.stuck && typeof task.stuck === "object") {
    for (const key of ["plain_reason", "plain_needs_human"]) {
      if (!Object.prototype.hasOwnProperty.call(task.stuck, key)) continue;
      if (typeof task.stuck[key] !== "string" || !task.stuck[key].trim()) {
        errors.push(`stuck.${key}は空でない文字列である必要があります`);
      } else if (INTERNAL_SNAKE_CASE_TOKEN.test(task.stuck[key])) {
        errors.push(`stuck.${key}に内部識別子形式の語を含めることはできません`);
      }
    }
  }
  if (Array.isArray(task.history)) {
    for (const [index, event] of task.history.entries()) {
      if (!event || typeof event !== "object") continue;
      for (const key of ["plain_summary", "plain_reason", "plain_impact"]) {
        if (
          Object.prototype.hasOwnProperty.call(event, key) &&
          (typeof event[key] !== "string" || !event[key].trim())
        ) {
          errors.push(`history[${index}].${key}は空でない文字列である必要があります`);
        }
      }
    }
  }
  return errors;
}

function isDetailedSubtask(subtask) {
  return Boolean(subtask.parent_id) ||
    SUBTASK_DETAIL_FIELDS.some((key) =>
      Object.prototype.hasOwnProperty.call(subtask, key),
    );
}

function validateHierarchyForWrite(task) {
  const errors = [];
  const subtasks = Array.isArray(task.subtasks) ? task.subtasks : [];
  if (subtasks.length > HIERARCHY_NODE_LIMIT) {
    errors.push(`subtaskは${HIERARCHY_NODE_LIMIT}件までです`);
  }

  const byId = new Map(subtasks.map((item) => [item.id, item]));
  for (const subtask of subtasks) {
    if (
      subtask.state === "done" &&
      isDetailedSubtask(subtask) &&
      !isNonEmptyString(subtask.result)
    ) {
      errors.push(`詳細subtask ${subtask.id} をdoneにするにはresultが必要です`);
    }
    const parentId = subtask.parent_id;
    if (!parentId) continue;
    if (parentId === subtask.id) {
      errors.push(`subtask ${subtask.id} は自分自身をparent_idにできません`);
      continue;
    }
    if (!byId.has(parentId)) {
      errors.push(`subtask ${subtask.id} のparent_idが見つかりません: ${parentId}`);
      continue;
    }
    const parent = byId.get(parentId);
    if (parent.state === "done" && subtask.state !== "done") {
      errors.push(`完了済みparent ${parentId} の配下には未完了subtaskを置けません`);
    }
  }

  for (const subtask of subtasks) {
    const seen = new Set();
    let current = subtask;
    let depth = 1;
    while (current?.parent_id && byId.has(current.parent_id)) {
      if (seen.has(current.id)) {
        errors.push(`subtask階層に循環があります: ${subtask.id}`);
        break;
      }
      seen.add(current.id);
      current = byId.get(current.parent_id);
      depth += 1;
      if (depth > HIERARCHY_DEPTH_LIMIT) {
        errors.push(`subtask階層は${HIERARCHY_DEPTH_LIMIT}階層までです: ${subtask.id}`);
        break;
      }
    }
  }
  return [...new Set(errors)];
}

function validateTaskForWrite(task) {
  return [...validateTaskData(task), ...validateHierarchyForWrite(task)];
}

function assertValid(errors) {
  if (errors.length > 0) {
    throw new Error(errors.join("\n"));
  }
}

function validateHistoryEvent(event) {
  const errors = [];
  if (!event || typeof event !== "object") {
    return ["historyイベントが必要です"];
  }
  const requiredStrings = ["event_id", "type", "summary", "actor"];
  for (const key of requiredStrings) {
    if (typeof event[key] !== "string" || !event[key].trim()) {
      errors.push(`${key}が必要です`);
    }
  }
  for (const key of ["plain_summary", "plain_reason", "plain_impact"]) {
    if (
      Object.prototype.hasOwnProperty.call(event, key) &&
      !isNonEmptyString(event[key])
    ) {
      errors.push(`${key}は空でない文字列である必要があります`);
    }
  }
  if (!event.at || !Number.isFinite(Date.parse(event.at))) errors.push("atが必要です");
  return errors;
}

function sameLogicalHistoryEvent(a, b) {
  return (
    a.type === b.type &&
    a.summary === b.summary &&
    a.actor === b.actor &&
    (a.reason || null) === (b.reason || null) &&
    (a.impact || null) === (b.impact || null) &&
    (a.plain_summary || null) === (b.plain_summary || null) &&
    (a.plain_reason || null) === (b.plain_reason || null) &&
    (a.plain_impact || null) === (b.plain_impact || null) &&
    JSON.stringify(a.refs || null) === JSON.stringify(b.refs || null) &&
    (a.claim_status || null) === (b.claim_status || null)
  );
}

/**
 * Appends a history event to task.history inside the caller's locked mutation.
 * - Same event_id with identical logical content is a no-op (idempotent retry).
 * - Same event_id with different logical content throws (conflict).
 * - A different event_id with the same type/summary/actor within the dedupe
 *   window is silently suppressed, so callers do not need to track timing.
 * Suppression only skips the history append; it never rejects the rest of
 * the caller's update.
 */
export function appendHistoryEvent(task, event) {
  if (!event) return;
  assertValid(validateHistoryEvent(event));

  if (task.history !== undefined && !Array.isArray(task.history)) {
    throw new Error("historyは配列ではないためイベントを追加できません。既存値は変更されません");
  }
  const history = task.history || [];
  const existingById = history.find((item) => item?.event_id === event.event_id);
  if (existingById) {
    if (sameLogicalHistoryEvent(existingById, event)) {
      task.history = history;
      return;
    }
    throw new Error(`event_idが競合しています: ${event.event_id}`);
  }

  const eventTime = Date.parse(event.at);
  const duplicateInWindow = history.some((item) => {
    if (!item || item.type !== event.type || item.summary !== event.summary || item.actor !== event.actor) {
      return false;
    }
    const itemTime = Date.parse(item.at);
    return (
      Number.isFinite(itemTime) &&
      Math.abs(eventTime - itemTime) <= HISTORY_DEDUPE_WINDOW_MS
    );
  });
  if (duplicateInWindow) {
    task.history = history;
    return;
  }

  const next = [...history, event];
  task.history = next.length > HISTORY_LIMIT ? next.slice(next.length - HISTORY_LIMIT) : next;
}

function subtaskTransitionSummary(state, subtask) {
  const label = subtask.plain_title || subtask.title;
  if (state === "done") return `「${label}」の作業完了（AI報告）`;
  if (state === "doing") return `「${label}」に着手`;
  if (state === "skipped") return `「${label}」をスキップ`;
  return `「${label}」の状態を更新: ${state}`;
}

function lifecycleTransitionEvent(lifecycle, previousLifecycle, stuck) {
  if (lifecycle === previousLifecycle) return null;
  if (lifecycle === "stuck") {
    return {
      type: "blocked",
      summary: stuck?.reason ? `スタック: ${stuck.reason}` : "スタックしました",
    };
  }
  if (lifecycle === "waiting_human") {
    return {
      type: "decision_requested",
      summary: stuck?.needs_human || stuck?.reason || "人間の判断が必要です",
    };
  }
  if (lifecycle === "active" && (previousLifecycle === "stuck" || previousLifecycle === "waiting_human")) {
    return { type: "resumed", summary: "作業を再開" };
  }
  return null;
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
  plainTheme,
  issue = null,
  issueLookup = null,
  goal,
  plainGoal,
  plainCurrentState,
  plainTargetState,
  plainGap,
  requirementId,
  whyNow,
  userImpact,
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
  const requirementLookup = requirementId
    ? await lookupRequirement(canonicalPath, requirementId, now)
    : null;
  const date = iso(now).slice(0, 10).replaceAll("-", "");
  const taskId = `${date}-${slugify(title)}-${randomBytes(2).toString("hex")}`;
  const filePath = taskFilePath(canonicalPath, taskId);

  const normalizedSubtasks = subtasks.map((subtask, index) => {
    const normalized = {
      id: subtask.id || `s${index + 1}`,
      title: subtask.title,
      plain_title: subtask.plain_title || subtask.title,
      ...(subtask.parent_id ? { parent_id: subtask.parent_id } : {}),
      state: index === 0 ? "doing" : "todo",
      evidence: [],
      updated_at: iso(now),
    };
    applySubtaskDetails(normalized, {
      purpose: subtask.purpose,
      activity: subtask.activity,
      technicalArea: subtask.technical_area,
      technologies: subtask.technologies,
      deliverable: subtask.deliverable,
      result: subtask.result,
    });
    if (subtask.plain_gap_step !== undefined) {
      normalized.plain_gap_step = subtask.plain_gap_step;
    }
    return normalized;
  });

  const task = {
    schema_version: SCHEMA_VERSION,
    id: taskId,
    revision: 1,
    theme,
    ...(plainTheme !== undefined ? { plain_theme: plainTheme } : {}),
    title,
    plain_title: plainTitle || title,
    issue,
    ...(issueLookup ? { issue_lookup: issueLookup } : {}),
    ...(requirementId ? { requirement_id: requirementId } : {}),
    ...(requirementLookup?.status === "unknown"
      ? {
          requirement_lookup: {
            status: "unknown",
            reference: requirementLookup.reference,
            checked_at: requirementLookup.checked_at,
          },
        }
      : {}),
    ...(goal ? { goal } : {}),
    ...(plainGoal !== undefined ? { plain_goal: plainGoal } : {}),
    ...(plainCurrentState !== undefined ? { plain_current_state: plainCurrentState } : {}),
    ...(plainTargetState !== undefined ? { plain_target_state: plainTargetState } : {}),
    ...(plainGap !== undefined ? { plain_gap: plainGap } : {}),
    ...(whyNow ? { why_now: whyNow } : {}),
    ...(userImpact ? { user_impact: userImpact } : {}),
    lifecycle: "active",
    agent: { name: agent, session },
    subtasks: normalizedSubtasks,
    current_subtask: normalizedSubtasks[0].id,
    progress_note: `「${normalizedSubtasks[0].plain_title}」に着手`,
    plain_progress_note: `「${normalizedSubtasks[0].plain_title}」に着手`,
    stuck: null,
    next_action: normalizedSubtasks[0].plain_title,
    plain_next_action: normalizedSubtasks[0].plain_gap_step
      ? `${normalizedSubtasks[0].plain_title}。これで、${normalizedSubtasks[0].plain_gap_step}`
      : normalizedSubtasks[0].plain_title,
    created_at: iso(now),
    updated_at: iso(now),
    updated_by: session || agent,
    history: [],
  };
  appendHistoryEvent(task, {
    event_id: randomUUID(),
    at: iso(now),
    type: "started",
    summary: `作業を開始: ${task.plain_title}`,
    actor: session || agent,
    ...(whyNow ? { reason: whyNow } : {}),
    ...(userImpact ? { impact: userImpact } : {}),
  });
  assertValid(validateTaskForWrite(task));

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

function normalizeTechnologies(values) {
  if (values === undefined) return undefined;
  if (!Array.isArray(values)) {
    throw new Error("technologiesは文字列の配列である必要があります");
  }
  return values.map((value) => {
    if (typeof value !== "string" || !value.trim()) {
      throw new Error("technologyには空でない文字列を指定してください");
    }
    return value.trim();
  });
}

function applySubtaskDetails(
  subtask,
  { purpose, activity, technicalArea, technologies, deliverable, result },
) {
  if (purpose !== undefined) subtask.purpose = purpose;
  if (activity !== undefined) subtask.activity = activity;
  if (technicalArea !== undefined) subtask.technical_area = technicalArea;
  if (technologies !== undefined) {
    subtask.technologies = normalizeTechnologies(technologies);
  }
  if (deliverable !== undefined) subtask.deliverable = deliverable;
  if (result !== undefined) subtask.result = result;
}

function generatedSubtaskId(subtasks, parentId) {
  const ids = new Set(subtasks.map((item) => item.id));
  const prefix = parentId ? `${parentId}-c` : "s";
  let index = 1;
  while (ids.has(`${prefix}${index}`)) index += 1;
  return `${prefix}${index}`;
}

export async function addSubtask({
  projectPath = process.cwd(),
  taskId,
  parentId,
  id,
  title,
  plainTitle,
  purpose,
  activity,
  technicalArea,
  technologies,
  deliverable,
  result,
  plainGapStep,
  state = "todo",
  evidence = [],
  agent,
  session,
  claim = false,
  now = new Date(),
} = {}) {
  if (!title) throw new Error("titleが必要です");
  if (!plainTitle) throw new Error("plainTitleが必要です");
  if (!SUBTASK_STATES.has(state)) {
    throw new Error(`subtask stateが不正です: ${state}`);
  }

  const canonicalPath = await canonicalProjectPath(projectPath);
  const filePath = taskFilePath(canonicalPath, taskId);
  return updateYamlFile(filePath, null, (task) => {
    if (!task) throw new Error(`taskが見つかりません: ${taskId}`);
    assertValid(validateTaskForWrite(task));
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
    if (task.lifecycle === "done" && state !== "done") {
      throw new Error("完了済みtaskには未完了subtaskを追加できません");
    }

    const byId = new Map(task.subtasks.map((item) => [item.id, item]));
    if (parentId && !byId.has(parentId)) {
      throw new Error(`parent subtaskが見つかりません: ${parentId}`);
    }
    const subtaskId = id === undefined
      ? generatedSubtaskId(task.subtasks, parentId)
      : String(id).trim();
    if (!subtaskId) throw new Error("subtask IDは空にできません");
    if (byId.has(subtaskId)) {
      throw new Error(`subtask IDが重複しています: ${subtaskId}`);
    }

    const normalizedEvidence = normalizeEvidence(evidence);
    const subtask = {
      id: subtaskId,
      title,
      plain_title: plainTitle,
      ...(parentId ? { parent_id: parentId } : {}),
      state,
      evidence: normalizedEvidence,
      updated_at: iso(now),
    };
    applySubtaskDetails(subtask, {
      purpose,
      activity,
      technicalArea,
      technologies,
      deliverable,
      result,
    });
    if (plainGapStep !== undefined) subtask.plain_gap_step = plainGapStep;
    if (state === "done" && normalizedEvidence.length === 0) {
      throw new Error("subtaskをdoneにするには--evidenceが必要です");
    }
    if (state === "done" && isDetailedSubtask(subtask) && !isNonEmptyString(subtask.result)) {
      throw new Error("詳細subtaskをdoneにするには--resultが必要です");
    }

    if (state === "doing") {
      for (const item of task.subtasks) {
        if (item.state === "doing") item.state = "todo";
      }
      task.current_subtask = subtaskId;
    }
    task.subtasks.push(subtask);
    // A new step changes what is currently known and what remains to close.
    // The target is still valid, but the current state and gap need a fresh
    // reader-facing record.
    delete task.plain_current_state;
    delete task.plain_gap;

    if (agent || session || claim) {
      task.agent = {
        name: agent || task.agent?.name || "codex",
        session: session || task.agent?.session || null,
      };
    }
    const actor = session || agent || task.agent?.session || task.agent?.name || "unknown";
    appendHistoryEvent(task, {
      event_id: randomUUID(),
      at: iso(now),
      type: "progressed",
      summary: `サブタスクを追加: 「${subtask.plain_title || subtask.title}」${parentId ? `（親: ${parentId}）` : ""}`,
      actor,
    });
    task.revision += 1;
    task.updated_at = iso(now);
    task.updated_by = actor;
    assertValid(validateTaskForWrite(task));
    return task;
  });
}

function isNonEmptyString(value) {
  return typeof value === "string" && Boolean(value.trim());
}

export async function updateTask({
  projectPath = process.cwd(),
  taskId,
  subtaskId,
  subtaskState,
  evidence = [],
  note,
  nextAction,
  plainTheme,
  plainGoal,
  plainCurrentState,
  plainTargetState,
  plainGap,
  requirementId,
  plainNote,
  plainNextAction,
  lifecycle,
  stuckReason,
  needsHuman,
  plainStuckReason,
  plainNeedsHuman,
  agent,
  session,
  claim = false,
  eventId,
  eventType,
  eventSummary,
  eventActor,
  eventReason,
  eventImpact,
  eventPlainSummary,
  eventPlainReason,
  eventPlainImpact,
  purpose,
  activity,
  technicalArea,
  technologies,
  deliverable,
  result,
  subtaskTitle,
  subtaskPlainTitle,
  plainGapStep,
  now = new Date(),
} = {}) {
  const canonicalPath = await canonicalProjectPath(projectPath);
  const filePath = taskFilePath(canonicalPath, taskId);
  const requirementLookup = requirementId !== undefined
    ? await lookupRequirement(canonicalPath, requirementId, now)
    : null;

  return updateYamlFile(filePath, null, (task) => {
    if (!task) throw new Error(`taskが見つかりません: ${taskId}`);
    assertValid(validateTaskForWrite(task));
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

    if (requirementId !== undefined) {
      task.requirement_id = requirementId;
      if (requirementLookup?.status === "unknown") {
        task.requirement_lookup = {
          status: "unknown",
          reference: requirementLookup.reference,
          checked_at: requirementLookup.checked_at,
        };
      } else {
        delete task.requirement_lookup;
      }
    }

    const actorFallback = () =>
      session || agent || task.agent?.session || task.agent?.name || "unknown";
    const autoEvents = [];

    const normalizedEvidence = normalizeEvidence(evidence);
    const hasSubtaskDetails = [
      purpose,
      activity,
      technicalArea,
      technologies,
      deliverable,
      result,
      subtaskTitle,
      subtaskPlainTitle,
      plainGapStep,
    ].some((value) => value !== undefined);
    if (subtaskId) {
      const target = task.subtasks.find((item) => item.id === subtaskId);
      if (!target) throw new Error(`subtaskが見つかりません: ${subtaskId}`);
      const previousState = target.state;
      const titleChanged =
        (subtaskTitle !== undefined && subtaskTitle !== target.title) ||
        (subtaskPlainTitle !== undefined && subtaskPlainTitle !== target.plain_title);
      const activityChanged = activity !== undefined && activity !== target.activity;
      if (subtaskTitle !== undefined) target.title = subtaskTitle;
      if (subtaskPlainTitle !== undefined) target.plain_title = subtaskPlainTitle;
      applySubtaskDetails(target, {
        purpose,
        activity,
        technicalArea,
        technologies,
        deliverable,
        result,
      });
      if (plainGapStep !== undefined) target.plain_gap_step = plainGapStep;
      if ((titleChanged || activityChanged) && plainGapStep === undefined) {
        delete target.plain_gap_step;
      }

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
        if (subtaskState !== previousState) {
          autoEvents.push({
            type: "progressed",
            summary: subtaskTransitionSummary(subtaskState, target),
          });
        }
      }

      if (
        subtaskState !== undefined &&
        subtaskState !== previousState
      ) {
        if (plainCurrentState === undefined) delete task.plain_current_state;
        if (plainGap === undefined) delete task.plain_gap;
      }

      if (normalizedEvidence.length > 0) {
        target.evidence = [...(target.evidence || []), ...normalizedEvidence];
      }
      if (target.state === "done" && target.evidence.length === 0) {
        throw new Error("subtaskをdoneにするには--evidenceが必要です");
      }
      if (
        subtaskState === "done" &&
        isDetailedSubtask(target) &&
        !isNonEmptyString(target.result)
      ) {
        throw new Error("詳細subtaskをdoneにするには--resultが必要です");
      }
      if (
        (target.state === "done" || target.state === "skipped") &&
        task.current_subtask === subtaskId
      ) {
        task.current_subtask = null;
      }
      target.updated_at = iso(now);
    } else if (
      normalizedEvidence.length > 0 ||
      hasSubtaskDetails ||
      subtaskTitle !== undefined ||
      subtaskPlainTitle !== undefined ||
      plainGapStep !== undefined
    ) {
      throw new Error("--evidenceや詳細情報を追加するには--subtaskを指定してください");
    }

    if (lifecycle) {
      if (!LIFECYCLES.has(lifecycle)) {
        throw new Error(`lifecycleが不正です: ${lifecycle}`);
      }
      if (lifecycle === "done") {
        throw new Error("taskの完了にはasd doneを使用してください");
      }
      const previousLifecycle = task.lifecycle;
      task.lifecycle = lifecycle;
      if (lifecycle === "stuck" || lifecycle === "waiting_human") {
        const previousReason = task.stuck?.reason;
        const previousNeedsHuman = task.stuck?.needs_human;
        const reason = stuckReason !== undefined ? stuckReason : previousReason;
        if (!reason) throw new Error(`${lifecycle}には--stuck-reasonが必要です`);
        task.stuck = {
          ...(task.stuck || {}),
          reason,
          since: task.stuck?.since || iso(now),
          needs_human: needsHuman !== undefined
            ? needsHuman
            : previousNeedsHuman || null,
        };
        if (
          stuckReason !== undefined &&
          stuckReason !== previousReason &&
          plainStuckReason === undefined
        ) {
          delete task.stuck.plain_reason;
        }
        if (
          needsHuman !== undefined &&
          needsHuman !== previousNeedsHuman &&
          plainNeedsHuman === undefined
        ) {
          delete task.stuck.plain_needs_human;
        }
      } else {
        task.stuck = null;
      }
      const transitionEvent = lifecycleTransitionEvent(lifecycle, previousLifecycle, task.stuck);
      if (transitionEvent) autoEvents.push(transitionEvent);
    }

    if (note !== undefined) {
      if (note !== task.progress_note && plainNote === undefined) {
        delete task.plain_progress_note;
      }
      task.progress_note = note;
    }
    if (nextAction !== undefined) {
      if (nextAction !== task.next_action && plainNextAction === undefined) {
        delete task.plain_next_action;
      }
      task.next_action = nextAction;
    }
    if (plainTheme !== undefined) task.plain_theme = plainTheme;
    if (plainGoal !== undefined) task.plain_goal = plainGoal;
    if (plainCurrentState !== undefined) {
      if (plainCurrentState !== task.plain_current_state && plainGap === undefined) {
        delete task.plain_gap;
      }
      task.plain_current_state = plainCurrentState;
    }
    if (plainTargetState !== undefined) {
      if (plainTargetState !== task.plain_target_state && plainGap === undefined) {
        delete task.plain_gap;
      }
      task.plain_target_state = plainTargetState;
    }
    if (plainGap !== undefined) task.plain_gap = plainGap;
    if (plainNote !== undefined) task.plain_progress_note = plainNote;
    if (plainNextAction !== undefined) task.plain_next_action = plainNextAction;
    if (plainStuckReason !== undefined || plainNeedsHuman !== undefined) {
      task.stuck ||= {};
      if (plainStuckReason !== undefined) task.stuck.plain_reason = plainStuckReason;
      if (plainNeedsHuman !== undefined) task.stuck.plain_needs_human = plainNeedsHuman;
    }

    const hasExplicitEvent = [
      eventId,
      eventType,
      eventSummary,
      eventActor,
      eventReason,
      eventImpact,
      eventPlainSummary,
      eventPlainReason,
      eventPlainImpact,
    ].some((value) => value !== undefined);
    const explicitEvent = hasExplicitEvent
      ? {
          event_id: eventId || randomUUID(),
          at: iso(now),
          type: eventType,
          summary: eventSummary,
          actor: eventActor || actorFallback(),
          ...(eventReason ? { reason: eventReason } : {}),
          ...(eventImpact ? { impact: eventImpact } : {}),
          ...(eventPlainSummary !== undefined ? { plain_summary: eventPlainSummary } : {}),
          ...(eventPlainReason !== undefined ? { plain_reason: eventPlainReason } : {}),
          ...(eventPlainImpact !== undefined ? { plain_impact: eventPlainImpact } : {}),
        }
      : null;
    let explicitEventAppended = false;
    for (const auto of autoEvents) {
      const autoEvent = {
        event_id: randomUUID(),
        at: iso(now),
        type: auto.type,
        summary: auto.summary,
        actor: actorFallback(),
      };
      if (
        explicitEvent &&
        autoEvent.type === explicitEvent.type &&
        autoEvent.summary === explicitEvent.summary &&
        autoEvent.actor === explicitEvent.actor
      ) {
        appendHistoryEvent(task, explicitEvent);
        explicitEventAppended = true;
      } else {
        appendHistoryEvent(task, autoEvent);
      }
    }
    if (explicitEvent && !explicitEventAppended) {
      appendHistoryEvent(task, explicitEvent);
    }

    task.revision += 1;
    task.updated_at = iso(now);
    task.updated_by = actorFallback();
    assertValid(validateTaskForWrite(task));
    return task;
  });
}

/**
 * Adds missing plain-language fields to one existing history event.
 *
 * This intentionally cannot edit technical source fields. Existing plain
 * fields are immutable: an identical retry is accepted, while a different
 * value is treated as an event-id conflict. Unknown event/task fields and the
 * history array shape are preserved.
 */
export async function enrichHistoryEvent({
  projectPath = process.cwd(),
  taskId,
  eventId,
  eventPlainSummary,
  eventPlainReason,
  eventPlainImpact,
  agent,
  session,
  now = new Date(),
} = {}) {
  if (!taskId) throw new Error("TASK_IDが必要です");
  if (!isNonEmptyString(eventId)) throw new Error("--event-idが必要です");

  const additions = [
    ["plain_summary", eventPlainSummary],
    ["plain_reason", eventPlainReason],
    ["plain_impact", eventPlainImpact],
  ].filter(([, value]) => value !== undefined);
  if (additions.length === 0) {
    throw new Error("少なくとも1つの--event-plain-*を指定してください");
  }
  for (const [key, value] of additions) {
    if (!isNonEmptyString(value)) {
      throw new Error(`${key}は空でない文字列である必要があります`);
    }
  }

  const canonicalPath = await canonicalProjectPath(projectPath);
  const filePath = taskFilePath(canonicalPath, taskId);
  return withFileLock(filePath, async () => {
    const task = await readYamlFile(filePath, { allowMissing: true });
    if (!task) throw new Error(`taskが見つかりません: ${taskId}`);
    if (!Array.isArray(task.history)) {
      throw new Error("historyは配列ではないためイベントを補完できません");
    }
    const event = task.history.find((item) => item?.event_id === eventId);
    if (!event) throw new Error(`historyイベントが見つかりません: ${eventId}`);

    let changed = false;
    for (const [key, value] of additions) {
      if (Object.prototype.hasOwnProperty.call(event, key)) {
        if (event[key] !== value) {
          throw new Error(`event_idが競合しています: ${eventId} (${key})`);
        }
        continue;
      }
      event[key] = value;
      changed = true;
    }
    assertValid(validateHistoryEvent(event));
    if (!changed) return task;

    const actor = session || agent || "enrich-history";
    task.revision += 1;
    task.updated_at = iso(now);
    task.updated_by = actor;
    assertValid(validateTaskForWrite(task));
    await writeYamlAtomic(filePath, task);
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
    const actor = session || agent || task.agent?.session || task.agent?.name || "unknown";
    appendHistoryEvent(task, {
      event_id: randomUUID(),
      at: iso(now),
      type: "completed",
      summary: `作業完了（AI報告）: ${task.plain_title || task.title}`,
      actor,
    });
    task.revision += 1;
    task.updated_at = iso(now);
    task.updated_by = actor;
    assertValid(validateTaskForWrite(task));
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
      breakdown_progress: { done: 0, total: 0 },
    };
  }
  const updatedAt = Date.parse(task.updated_at);
  const stale =
    !["done", "abandoned"].includes(task.lifecycle) &&
    Number.isFinite(updatedAt) &&
    new Date(now).getTime() - updatedAt > staleMinutes * 60_000;
  const rootSubtasks = task.subtasks.filter((item) => !item.parent_id);
  const done = rootSubtasks.filter((item) => item.state === "done").length;
  const breakdownDone = task.subtasks.filter((item) => item.state === "done").length;
  return {
    ...task,
    file_path: filePath,
    validation_errors: [],
    stale,
    progress: { done, total: rootSubtasks.length },
    breakdown_progress: { done: breakdownDone, total: task.subtasks.length },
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
          breakdown_progress: { done: 0, total: 0 },
        });
      }
    }
    tasks.sort((a, b) => taskPriority(a) - taskPriority(b));

    let requirements;
    try {
      const registry = await readRequirementsRegistry(projectPath);
      requirements = deriveRequirementsDashboard(registry, tasks);
    } catch (error) {
      requirements = {
        configured: true,
        error: error.message,
        product_goal: null,
        items: [],
        progress: { done: 0, total: 0 },
        out_of_scope_count: 0,
        active_location: null,
        unlinked_active_tasks: [],
      };
    }
    const requirementById = new Map(
      requirements.items.map((item) => [item.id, item]),
    );
    for (const task of tasks) {
      task.requirement = task.requirement_id
        ? requirementById.get(task.requirement_id) || null
        : null;
    }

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
      requirements,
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

  const requirementsPath = requirementsFilePath(canonicalPath);
  try {
    const requirements = await readYamlFile(requirementsPath, { allowMissing: true });
    if (requirements) {
      results.push({
        file: requirementsPath,
        errors: validateRequirementsData(requirements),
      });
    }
  } catch (error) {
    results.push({ file: requirementsPath, errors: [error.message] });
  }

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
