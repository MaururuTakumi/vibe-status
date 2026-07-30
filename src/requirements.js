import {
  canonicalProjectPath,
  requirementsFilePath,
  SCHEMA_VERSION,
} from "./config.js";
import { readYamlFile, updateYamlFile } from "./store.js";

const REQUIREMENT_ID_PATTERN = /^R[1-9][0-9]{0,2}$/;
const REQUIREMENT_SCOPES = new Set(["in", "out"]);
const REQUIREMENT_ORIGINS = new Set(["human", "ai"]);
const INTERNAL_SNAKE_CASE_TOKEN = /[A-Za-z0-9]+_[A-Za-z0-9]+/;

export const REQUIREMENTS_LIMIT = 50;
export const REQUIREMENT_TITLE_LIMIT = 120;
export const REQUIREMENT_DESCRIPTION_LIMIT = 500;
export const OUT_OF_SCOPE_REASON_LIMIT = 300;
export const PRODUCT_GOAL_LIMIT = 500;

function iso(now = new Date()) {
  return new Date(now).toISOString();
}

function isNonEmptyString(value) {
  return typeof value === "string" && Boolean(value.trim());
}

function isValidTimestamp(value) {
  return isNonEmptyString(value) && Number.isFinite(Date.parse(value));
}

function isPlainRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function validateReaderText(errors, value, label, limit, { required = false } = {}) {
  if (value === undefined || value === null) {
    if (required) errors.push(`${label}が必要です`);
    return;
  }
  if (!isNonEmptyString(value)) {
    errors.push(`${label}は空でない文字列である必要があります`);
    return;
  }
  if (value.length > limit) {
    errors.push(`${label}は${limit}文字以内である必要があります`);
  }
  if (INTERNAL_SNAKE_CASE_TOKEN.test(value)) {
    errors.push(`${label}に内部識別子形式の語を含めることはできません`);
  }
}

function validateApproval(errors, value, label) {
  const hasBy = Object.prototype.hasOwnProperty.call(value, "approved_by");
  const hasAt = Object.prototype.hasOwnProperty.call(value, "approved_at");
  if (hasBy !== hasAt) {
    errors.push(`${label}のapproved_byとapproved_atは同時に必要です`);
    return;
  }
  if (hasBy && !isNonEmptyString(value.approved_by)) {
    errors.push(`${label}.approved_byは空でない文字列である必要があります`);
  }
  if (hasAt && !isValidTimestamp(value.approved_at)) {
    errors.push(`${label}.approved_atはISO日時である必要があります`);
  }
}

export function validateRequirementId(requirementId) {
  return REQUIREMENT_ID_PATTERN.test(String(requirementId || ""));
}

export function validateRequirementsData(data) {
  const errors = [];
  if (!isPlainRecord(data)) return ["requirementsのルートはオブジェクトである必要があります"];
  if (data.schema_version !== SCHEMA_VERSION) {
    errors.push(`schema_versionは${SCHEMA_VERSION}である必要があります`);
  }
  if (!Number.isInteger(data.revision) || data.revision < 1) {
    errors.push("revisionは1以上の整数である必要があります");
  }
  if (
    data.product_goal !== undefined &&
    data.product_goal !== null &&
    !isPlainRecord(data.product_goal)
  ) {
    errors.push("product_goalはオブジェクトまたはnullである必要があります");
  }
  if (isPlainRecord(data.product_goal)) {
    validateReaderText(
      errors,
      data.product_goal.statement,
      "product_goal.statement",
      PRODUCT_GOAL_LIMIT,
      { required: true },
    );
    if (!REQUIREMENT_ORIGINS.has(data.product_goal.origin)) {
      errors.push("product_goal.originはhumanまたはaiである必要があります");
    }
    validateApproval(errors, data.product_goal, "product_goal");
    if (!isValidTimestamp(data.product_goal.updated_at)) {
      errors.push("product_goal.updated_atはISO日時である必要があります");
    }
  }
  if (!Array.isArray(data.requirements)) {
    errors.push("requirementsは配列である必要があります");
    return errors;
  }
  if (data.requirements.length > REQUIREMENTS_LIMIT) {
    errors.push(`requirementsは${REQUIREMENTS_LIMIT}件までです`);
  }

  const ids = new Set();
  for (const [index, requirement] of data.requirements.entries()) {
    const label = `requirements[${index}]`;
    if (!isPlainRecord(requirement)) {
      errors.push(`${label}はオブジェクトである必要があります`);
      continue;
    }
    if (!validateRequirementId(requirement.id)) {
      errors.push(`${label}.idはR1からR999の形式である必要があります`);
    } else if (ids.has(requirement.id)) {
      errors.push(`requirement IDが重複しています: ${requirement.id}`);
    }
    ids.add(requirement.id);
    validateReaderText(
      errors,
      requirement.title,
      `${label}.title`,
      REQUIREMENT_TITLE_LIMIT,
      { required: true },
    );
    if (!REQUIREMENT_SCOPES.has(requirement.scope)) {
      errors.push(`${label}.scopeはinまたはoutである必要があります`);
    }
    if (!REQUIREMENT_ORIGINS.has(requirement.origin)) {
      errors.push(`${label}.originはhumanまたはaiである必要があります`);
    }
    if (requirement.description !== undefined) {
      validateReaderText(
        errors,
        requirement.description,
        `${label}.description`,
        REQUIREMENT_DESCRIPTION_LIMIT,
      );
    }
    if (requirement.scope === "out") {
      validateReaderText(
        errors,
        requirement.out_of_scope_reason,
        `${label}.out_of_scope_reason`,
        OUT_OF_SCOPE_REASON_LIMIT,
        { required: true },
      );
    } else if (requirement.out_of_scope_reason !== undefined) {
      errors.push(`${label}.out_of_scope_reasonはscopeがoutのときだけ指定できます`);
    }
    validateApproval(errors, requirement, label);
    if (!isValidTimestamp(requirement.updated_at)) {
      errors.push(`${label}.updated_atはISO日時である必要があります`);
    }
    if (!isNonEmptyString(requirement.updated_by)) {
      errors.push(`${label}.updated_byが必要です`);
    }
  }
  return errors;
}

function assertValid(errors) {
  if (errors.length > 0) throw new Error(errors.join("\n"));
}

function initialRegistry() {
  return {
    schema_version: SCHEMA_VERSION,
    revision: 0,
    product_goal: null,
    requirements: [],
  };
}

function touchRegistry(registry, now, actor) {
  registry.schema_version = SCHEMA_VERSION;
  registry.revision = Number.isInteger(registry.revision)
    ? registry.revision + 1
    : 1;
  registry.updated_at = iso(now);
  registry.updated_by = actor;
}

function sameOptionalText(left, right) {
  return (left ?? null) === (right ?? null);
}

function nextRequirementId(requirements) {
  const used = new Set(
    requirements
      .map((requirement) => Number(String(requirement.id || "").slice(1)))
      .filter(Number.isInteger),
  );
  for (let index = 1; index <= 999; index += 1) {
    if (!used.has(index)) return `R${index}`;
  }
  throw new Error("利用可能なrequirement IDがありません");
}

async function canonicalRequirementsPath(projectPath) {
  const canonicalPath = await canonicalProjectPath(projectPath);
  return {
    canonicalPath,
    filePath: requirementsFilePath(canonicalPath),
  };
}

export async function readRequirementsRegistry(projectPath = process.cwd()) {
  const { filePath } = await canonicalRequirementsPath(projectPath);
  return readYamlFile(filePath, { allowMissing: true });
}

export async function setProductGoal({
  projectPath = process.cwd(),
  statement,
  origin = "ai",
  approvedBy,
  actor = "codex",
  now = new Date(),
} = {}) {
  const { filePath } = await canonicalRequirementsPath(projectPath);
  if (!isNonEmptyString(statement)) throw new Error("statementが必要です");
  if (!REQUIREMENT_ORIGINS.has(origin)) {
    throw new Error("originはhumanまたはaiである必要があります");
  }
  if (approvedBy !== undefined && !isNonEmptyString(approvedBy)) {
    throw new Error("approvedByは空にできません");
  }
  return updateYamlFile(filePath, initialRegistry(), (registry) => {
    const previous = isPlainRecord(registry.product_goal)
      ? registry.product_goal
      : null;
    const meaningChanged =
      previous !== null &&
      (previous.statement !== statement || previous.origin !== origin);
    const unchanged =
      previous?.statement === statement &&
      previous?.origin === origin &&
      (approvedBy === undefined || previous?.approved_by === approvedBy);
    if (unchanged) {
      assertValid(validateRequirementsData(registry));
      return registry;
    }
    const goal = {
      ...(previous || {}),
      statement,
      origin,
      updated_at: iso(now),
      updated_by: actor,
    };
    if (approvedBy !== undefined && !meaningChanged) {
      goal.approved_by = approvedBy;
      goal.approved_at = iso(now);
    } else if (meaningChanged) {
      delete goal.approved_by;
      delete goal.approved_at;
    }
    registry.product_goal = goal;
    touchRegistry(registry, now, actor);
    assertValid(validateRequirementsData(registry));
    return registry;
  });
}

export async function addRequirement({
  projectPath = process.cwd(),
  id,
  title,
  scope,
  outOfScopeReason,
  description,
  origin = "ai",
  actor = "codex",
  now = new Date(),
} = {}) {
  const { filePath } = await canonicalRequirementsPath(projectPath);
  if (!isNonEmptyString(title)) throw new Error("titleが必要です");
  if (!REQUIREMENT_SCOPES.has(scope)) throw new Error("scopeはinまたはoutである必要があります");
  if (!REQUIREMENT_ORIGINS.has(origin)) throw new Error("originはhumanまたはaiである必要があります");
  return updateYamlFile(filePath, initialRegistry(), (registry) => {
    registry.requirements ||= [];
    const requirementId = id === undefined ? nextRequirementId(registry.requirements) : String(id);
    if (!validateRequirementId(requirementId)) {
      throw new Error("idはR1からR999の形式で指定してください");
    }
    const candidate = {
      id: requirementId,
      title,
      scope,
      origin,
      ...(description !== undefined ? { description } : {}),
      ...(scope === "out" ? { out_of_scope_reason: outOfScopeReason } : {}),
      updated_at: iso(now),
      updated_by: actor,
    };
    const existing = registry.requirements.find((item) => item.id === requirementId);
    if (existing) {
      const same =
        existing.title === candidate.title &&
        existing.scope === candidate.scope &&
        existing.origin === candidate.origin &&
        sameOptionalText(existing.description, candidate.description) &&
        sameOptionalText(existing.out_of_scope_reason, candidate.out_of_scope_reason);
      if (!same) throw new Error(`requirement IDが競合しています: ${requirementId}`);
      assertValid(validateRequirementsData(registry));
      return registry;
    }
    if (registry.requirements.length >= REQUIREMENTS_LIMIT) {
      throw new Error(`requirementsは${REQUIREMENTS_LIMIT}件までです`);
    }
    registry.requirements.push(candidate);
    touchRegistry(registry, now, actor);
    assertValid(validateRequirementsData(registry));
    return registry;
  });
}

export async function updateRequirement({
  projectPath = process.cwd(),
  id,
  title,
  scope,
  outOfScopeReason,
  description,
  actor = "codex",
  now = new Date(),
} = {}) {
  const { filePath } = await canonicalRequirementsPath(projectPath);
  if (!validateRequirementId(id)) throw new Error("requirement IDが不正です");
  return updateYamlFile(filePath, initialRegistry(), (registry) => {
    const requirement = registry.requirements?.find((item) => item.id === id);
    if (!requirement) throw new Error(`requirementが見つかりません: ${id}`);
    const previousTitle = requirement.title;
    const previousScope = requirement.scope;
    const previousOutOfScopeReason = requirement.out_of_scope_reason;
    let changed = false;
    for (const [key, value] of [
      ["title", title],
      ["scope", scope],
      ["description", description],
    ]) {
      if (value !== undefined && requirement[key] !== value) {
        requirement[key] = value;
        changed = true;
      }
    }
    if (scope !== undefined && !REQUIREMENT_SCOPES.has(scope)) {
      throw new Error("scopeはinまたはoutである必要があります");
    }
    if (requirement.scope === "out") {
      if (
        outOfScopeReason !== undefined &&
        requirement.out_of_scope_reason !== outOfScopeReason
      ) {
        requirement.out_of_scope_reason = outOfScopeReason;
        changed = true;
      }
    } else if (requirement.out_of_scope_reason !== undefined) {
      delete requirement.out_of_scope_reason;
      changed = true;
    }
    if (!changed) {
      assertValid(validateRequirementsData(registry));
      return registry;
    }
    if (
      requirement.title !== previousTitle ||
      requirement.scope !== previousScope ||
      (requirement.scope === "out" &&
        requirement.out_of_scope_reason !== previousOutOfScopeReason)
    ) {
      delete requirement.approved_by;
      delete requirement.approved_at;
    }
    requirement.updated_at = iso(now);
    requirement.updated_by = actor;
    touchRegistry(registry, now, actor);
    assertValid(validateRequirementsData(registry));
    return registry;
  });
}

export async function approveRequirement({
  projectPath = process.cwd(),
  id,
  by,
  actor = "codex",
  now = new Date(),
} = {}) {
  const { filePath } = await canonicalRequirementsPath(projectPath);
  if (!validateRequirementId(id)) throw new Error("requirement IDが不正です");
  if (!isNonEmptyString(by)) throw new Error("byが必要です");
  return updateYamlFile(filePath, initialRegistry(), (registry) => {
    const requirement = registry.requirements?.find((item) => item.id === id);
    if (!requirement) throw new Error(`requirementが見つかりません: ${id}`);
    if (requirement.approved_by === by && isValidTimestamp(requirement.approved_at)) {
      assertValid(validateRequirementsData(registry));
      return registry;
    }
    requirement.approved_by = by;
    requirement.approved_at = iso(now);
    requirement.updated_at = iso(now);
    requirement.updated_by = actor;
    touchRegistry(registry, now, actor);
    assertValid(validateRequirementsData(registry));
    return registry;
  });
}

export async function lookupRequirement(
  projectPath,
  requirementId,
  now = new Date(),
) {
  if (!validateRequirementId(requirementId)) {
    throw new Error("requirement IDはR1からR999の形式で指定してください");
  }
  let registry;
  try {
    registry = await readRequirementsRegistry(projectPath);
  } catch {
    return {
      status: "unknown",
      reference: requirementId,
      checked_at: iso(now),
    };
  }
  const validationErrors = registry ? validateRequirementsData(registry) : [];
  const requirement = validationErrors.length === 0
    ? registry?.requirements?.find((item) => item.id === requirementId)
    : null;
  return requirement
    ? { status: "found", requirement }
    : {
        status: "unknown",
        reference: requirementId,
        checked_at: iso(now),
      };
}

function requirementApproval(requirement) {
  if (
    isNonEmptyString(requirement.approved_by) &&
    isValidTimestamp(requirement.approved_at)
  ) {
    return "human_approved";
  }
  return requirement.origin === "ai" ? "ai_draft" : "human_unapproved";
}

function requirementStatus(requirement, linkedTasks) {
  if (requirement.scope === "out") return "out_of_scope";
  if (linkedTasks.length > 0 && linkedTasks.every((task) => task.lifecycle === "done")) {
    return "done";
  }
  if (
    linkedTasks.some((task) =>
      ["active", "stuck", "waiting_human"].includes(task.lifecycle),
    )
  ) {
    return "active";
  }
  return "not_started";
}

function activeTaskPriority(task) {
  if (task.lifecycle === "waiting_human") return 0;
  if (task.lifecycle === "stuck") return 1;
  if (task.lifecycle === "active") return 2;
  return 3;
}

export function deriveRequirementsDashboard(registry, tasks) {
  const safeTasks = Array.isArray(tasks)
    ? tasks.filter((task) => !task.parse_error)
    : [];
  if (!registry) {
    return {
      configured: false,
      product_goal: null,
      items: [],
      progress: { done: 0, total: 0 },
      out_of_scope_count: 0,
      active_location: null,
      unlinked_active_tasks: safeTasks.filter(
        (task) =>
          !task.requirement_id &&
          ["active", "stuck", "waiting_human"].includes(task.lifecycle),
      ),
    };
  }
  const errors = validateRequirementsData(registry);
  if (errors.length > 0) {
    return {
      configured: true,
      error: errors.join(" / "),
      product_goal: null,
      items: [],
      progress: { done: 0, total: 0 },
      out_of_scope_count: 0,
      active_location: null,
      unlinked_active_tasks: [],
    };
  }

  const byId = new Map(registry.requirements.map((item) => [item.id, item]));
  const items = registry.requirements.map((requirement) => {
    const linkedTasks = safeTasks.filter(
      (task) => task.requirement_id === requirement.id,
    );
    return {
      ...requirement,
      approval: requirementApproval(requirement),
      derived_status: requirementStatus(requirement, linkedTasks),
      linked_task_count: linkedTasks.length,
      done_task_count: linkedTasks.filter((task) => task.lifecycle === "done").length,
    };
  });
  const activeTasks = safeTasks
    .filter((task) =>
      task.requirement_id &&
      ["active", "stuck", "waiting_human"].includes(task.lifecycle),
    )
    .sort((left, right) => activeTaskPriority(left) - activeTaskPriority(right));
  const activeTask = activeTasks[0] || null;
  const activeRequirement = activeTask
    ? byId.get(activeTask.requirement_id)
    : null;
  const currentSubtask = activeTask?.subtasks?.find(
    (subtask) => subtask.id === activeTask.current_subtask,
  );
  const inScope = items.filter((item) => item.scope === "in");

  return {
    configured: true,
    product_goal: registry.product_goal
      ? {
          ...registry.product_goal,
          approval: requirementApproval(registry.product_goal),
        }
      : null,
    items,
    progress: {
      done: inScope.filter((item) => item.derived_status === "done").length,
      total: inScope.length,
    },
    out_of_scope_count: items.filter((item) => item.scope === "out").length,
    active_location: activeTask
      ? {
          requirement: activeRequirement
            ? {
                id: activeRequirement.id,
                title: activeRequirement.title,
                scope: activeRequirement.scope,
              }
            : null,
          task: {
            id: activeTask.id,
            title: activeTask.plain_title || activeTask.title,
            lifecycle: activeTask.lifecycle,
          },
          subtask: currentSubtask
            ? {
                id: currentSubtask.id,
                title: currentSubtask.plain_title || currentSubtask.title,
              }
            : null,
          scope_warning: activeRequirement?.scope === "out",
        }
      : null,
    unlinked_active_tasks: safeTasks.filter(
      (task) =>
        !task.requirement_id &&
        ["active", "stuck", "waiting_human"].includes(task.lifecycle),
    ),
  };
}
