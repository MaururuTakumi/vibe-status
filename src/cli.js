import path from "node:path";
import {
  dashboardHome,
  DEFAULT_PORT,
  DEFAULT_STALE_MINUTES,
} from "./config.js";
import { resolveGithubIssue } from "./github.js";
import {
  addSubtask,
  completeTask,
  enrichHistoryEvent,
  initProject,
  loadDashboardState,
  startTask,
  updateTask,
  validateProject,
} from "./model.js";
import {
  addRequirement,
  approveRequirement,
  readRequirementsRegistry,
  setProductGoal,
  updateRequirement,
} from "./requirements.js";
import { startDashboardServer } from "./server.js";

const BOOLEAN_FLAGS = new Set(["help", "json", "claim"]);

function addFlag(flags, key, value) {
  if (flags[key] === undefined) {
    flags[key] = value;
  } else if (Array.isArray(flags[key])) {
    flags[key].push(value);
  } else {
    flags[key] = [flags[key], value];
  }
}

export function parseArgs(argv) {
  const command = argv[0] || "help";
  const flags = {};
  const positional = [];

  for (let index = 1; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith("--")) {
      positional.push(token);
      continue;
    }
    const [rawKey, inlineValue] = token.slice(2).split("=", 2);
    if (BOOLEAN_FLAGS.has(rawKey)) {
      addFlag(flags, rawKey, inlineValue === undefined ? true : inlineValue !== "false");
      continue;
    }
    const value = inlineValue ?? argv[index + 1];
    if (value === undefined || value.startsWith("--")) {
      throw new Error(`--${rawKey}には値が必要です`);
    }
    if (inlineValue === undefined) index += 1;
    addFlag(flags, rawKey, value);
  }
  return { command, flags, positional };
}

function arrayFlag(value) {
  if (value === undefined) return [];
  return Array.isArray(value) ? value : [value];
}

function parseSubtasks(value, gapSteps) {
  const entries = arrayFlag(value);
  const steps = arrayFlag(gapSteps);
  if (steps.length > 0 && steps.length !== entries.length) {
    throw new Error("--subtask-gap-stepは--subtaskと同じ件数で指定してください");
  }
  return entries.map((entry, index) => {
    const [title, plainTitle] = String(entry).split("|", 2);
    return {
      id: `s${index + 1}`,
      title,
      plain_title: plainTitle || title,
      ...(steps.length > 0 ? { plain_gap_step: steps[index] } : {}),
    };
  });
}

function projectPath(flags) {
  return path.resolve(flags.project || process.cwd());
}

function print(value, json = false) {
  if (json) {
    process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
  } else {
    process.stdout.write(`${value}\n`);
  }
}

export function helpText() {
  return `Vibe Status (asd)

使い方:
  asd init [--project PATH] [--name NAME]
  asd req set-goal --statement TEXT [--origin human|ai]
            [--approved-by NAME] [--project PATH]
  asd req add --title TEXT --scope in|out [--out-reason TEXT]
            [--origin human|ai] [--id R1] [--description TEXT] [--project PATH]
  asd req update R1 [--title TEXT] [--scope in|out]
            [--out-reason TEXT] [--description TEXT] [--project PATH]
  asd req approve R1 --by NAME [--project PATH]
  asd req list [--json] [--project PATH]
  asd start --title TITLE --subtask "作業名|平易な説明" [--subtask ...]
            [--theme THEME] [--issue OWNER/REPO#123] [--project PATH]
            [--requirement R1]
            [--goal TEXT] [--why-now TEXT] [--user-impact TEXT]
            [--plain-theme TEXT] [--plain-goal TEXT]
            [--plain-current-state TEXT] [--plain-target-state TEXT] [--plain-gap TEXT]
            [--subtask-gap-step TEXT ...]
  asd add-subtask TASK_ID --title TITLE --plain-title TEXT [--parent ID]
            [--id ID] [--purpose TEXT] [--activity TEXT]
            [--technical-area TEXT] [--technology NAME] [--deliverable TEXT]
            [--result TEXT] [--plain-gap-step TEXT] [--state todo|doing|done|skipped]
            [--evidence TYPE:REF] [--project PATH] [--claim]
  asd update TASK_ID [--subtask s1 --state todo|doing|done|skipped]
            [--requirement R1]
            [--evidence TYPE:REF] [--note TEXT] [--next TEXT]
            [--purpose TEXT] [--activity TEXT] [--technical-area TEXT]
            [--technology NAME] [--deliverable TEXT] [--result TEXT]
            [--title TEXT] [--plain-title TEXT] [--plain-gap-step TEXT]
            [--lifecycle active|stuck|waiting_human|abandoned]
            [--stuck-reason TEXT] [--needs-human TEXT] [--claim]
            [--plain-theme TEXT] [--plain-goal TEXT] [--plain-note TEXT]
            [--plain-next TEXT] [--plain-stuck-reason TEXT]
            [--plain-needs-human TEXT]
            [--plain-current-state TEXT] [--plain-target-state TEXT] [--plain-gap TEXT]
            [--event-id ID] [--event-type TYPE] [--event-summary TEXT]
            [--event-actor NAME] [--event-reason TEXT] [--event-impact TEXT]
            [--event-plain-summary TEXT] [--event-plain-reason TEXT]
            [--event-plain-impact TEXT]
  asd enrich-history TASK_ID --event-id ID
            [--event-plain-summary TEXT] [--event-plain-reason TEXT]
            [--event-plain-impact TEXT] [--project PATH]
  asd done TASK_ID [--project PATH]
  asd list [--json]
  asd validate [--project PATH]
  asd serve [--port 7787] [--stale-minutes 60]

環境変数:
  ASD_HOME       レジストリ保存先 (既定: ~/.codex/agent-dashboard)
  ASD_SESSION_ID エージェントセッション識別子
`;
}

function formatRequirements(registry) {
  if (!registry) return "製品ゴールと要件はまだ記録されていません";
  const lines = [
    `製品ゴール: ${registry.product_goal?.statement || "まだ記録されていません"}`,
  ];
  for (const requirement of registry.requirements || []) {
    const scope = requirement.scope === "out" ? "今回はやらない" : "できるようにする";
    const approval = requirement.approved_by
      ? `人間が承認（申告: ${requirement.approved_by}）`
      : requirement.origin === "ai"
        ? "AI下書き・未承認"
        : "人間の言葉として記録・未承認";
    lines.push(`- ${requirement.id} [${scope}] ${requirement.title} / ${approval}`);
    if (requirement.out_of_scope_reason) {
      lines.push(`  理由: ${requirement.out_of_scope_reason}`);
    }
  }
  return lines.join("\n");
}

function formatList(state) {
  if (state.projects.length === 0) return "登録済みプロジェクトはありません";
  const lines = [];
  for (const project of state.projects) {
    lines.push(`${project.name} (${project.path})`);
    if (project.error) {
      lines.push(`  ERROR ${project.error}`);
      continue;
    }
    if (project.tasks.length === 0) {
      lines.push("  タスクはありません");
      continue;
    }
    for (const task of project.tasks) {
      if (task.parse_error) {
        lines.push(`  ! ${task.id}: YAML parse error`);
        continue;
      }
      const stale = task.stale ? " / stale" : "";
      lines.push(
        `  - ${task.title} [${task.lifecycle}${stale}] ${task.progress.done}/${task.progress.total}`,
      );
      if (task.progress_note) lines.push(`    ${task.progress_note}`);
    }
  }
  return lines.join("\n");
}

export async function runCli(argv = process.argv.slice(2)) {
  const { command, flags, positional } = parseArgs(argv);
  if (command === "help" || flags.help) {
    print(helpText());
    return;
  }

  const home = dashboardHome();
  if (command === "req") {
    const action = positional[0];
    const targetProject = projectPath(flags);
    if (action === "list") {
      const registry = await readRequirementsRegistry(targetProject);
      print(flags.json ? registry : formatRequirements(registry), flags.json);
      return;
    }
    await initProject({
      projectPath: targetProject,
      name: flags.name,
      home,
    });
    if (action === "set-goal") {
      const registry = await setProductGoal({
        projectPath: targetProject,
        statement: flags.statement,
        origin: flags.origin || "ai",
        approvedBy: flags["approved-by"],
        actor: flags.actor || flags.agent || "codex",
      });
      print(
        flags.json ? registry : "製品ゴールを更新しました",
        flags.json,
      );
      return;
    }
    if (action === "add") {
      const registry = await addRequirement({
        projectPath: targetProject,
        id: flags.id,
        title: flags.title,
        scope: flags.scope,
        outOfScopeReason: flags["out-reason"],
        description: flags.description,
        origin: flags.origin || "ai",
        actor: flags.actor || flags.agent || "codex",
      });
      const added = flags.id
        ? registry.requirements.find((item) => item.id === flags.id)
        : registry.requirements.at(-1);
      print(
        flags.json ? registry : `要件を追加しました: ${added.id}`,
        flags.json,
      );
      return;
    }
    if (action === "update") {
      const requirementId = positional[1];
      if (!requirementId) throw new Error("REQUIREMENT_IDが必要です");
      const registry = await updateRequirement({
        projectPath: targetProject,
        id: requirementId,
        title: flags.title,
        scope: flags.scope,
        outOfScopeReason: flags["out-reason"],
        description: flags.description,
        actor: flags.actor || flags.agent || "codex",
      });
      print(
        flags.json ? registry : `要件を更新しました: ${requirementId}`,
        flags.json,
      );
      return;
    }
    if (action === "approve") {
      const requirementId = positional[1];
      if (!requirementId) throw new Error("REQUIREMENT_IDが必要です");
      const registry = await approveRequirement({
        projectPath: targetProject,
        id: requirementId,
        by: flags.by,
        actor: flags.actor || flags.agent || "codex",
      });
      print(
        flags.json ? registry : `人間の承認を申告記録しました: ${requirementId}`,
        flags.json,
      );
      return;
    }
    throw new Error(`不明なreqコマンドです: ${action || "(empty)"}\n\n${helpText()}`);
  }

  if (command === "init") {
    const project = await initProject({
      projectPath: projectPath(flags),
      name: flags.name,
      home,
    });
    print(flags.json ? project : `初期化しました: ${project.name}`, flags.json);
    return;
  }

  if (command === "start") {
    let issue = null;
    let issueLookup = null;
    if (flags.issue) {
      try {
        issue = await resolveGithubIssue(projectPath(flags), flags.issue);
      } catch {
        process.stderr.write(
          "警告: GitHub Issueを取得できませんでした。issue参照なしで続行します。\n",
        );
        issueLookup = {
          status: "unknown",
          reference: flags.issue,
          checked_at: new Date().toISOString(),
        };
      }
    }
    const task = await startTask({
      projectPath: projectPath(flags),
      title: flags.title,
      plainTitle: flags["plain-title"],
      theme: flags.theme || "default",
      plainTheme: flags["plain-theme"],
      issue,
      issueLookup,
      goal: flags.goal,
      plainGoal: flags["plain-goal"],
      plainCurrentState: flags["plain-current-state"],
      plainTargetState: flags["plain-target-state"],
      plainGap: flags["plain-gap"],
      requirementId: flags.requirement,
      whyNow: flags["why-now"],
      userImpact: flags["user-impact"],
      subtasks: parseSubtasks(flags.subtask, flags["subtask-gap-step"]),
      agent: flags.agent || "codex",
      session: flags.session || process.env.ASD_SESSION_ID || null,
      home,
    });
    print(flags.json ? task : `開始しました: ${task.id}`, flags.json);
    return;
  }

  if (command === "add-subtask") {
    const taskId = positional[0];
    if (!taskId) throw new Error("TASK_IDが必要です");
    const task = await addSubtask({
      projectPath: projectPath(flags),
      taskId,
      parentId: flags.parent,
      id: flags.id,
      title: flags.title,
      plainTitle: flags["plain-title"],
      purpose: flags.purpose,
      activity: flags.activity,
      technicalArea: flags["technical-area"],
      technologies: flags.technology === undefined
        ? undefined
        : arrayFlag(flags.technology),
      deliverable: flags.deliverable,
      result: flags.result,
      plainGapStep: flags["plain-gap-step"],
      state: flags.state || "todo",
      evidence: arrayFlag(flags.evidence),
      agent: flags.agent,
      session: flags.session || process.env.ASD_SESSION_ID,
      claim: Boolean(flags.claim),
    });
    print(flags.json ? task : `追加しました: ${task.id} / ${task.subtasks.at(-1).id}`, flags.json);
    return;
  }

  if (command === "update") {
    const taskId = positional[0];
    if (!taskId) throw new Error("TASK_IDが必要です");
    const task = await updateTask({
      projectPath: projectPath(flags),
      taskId,
      subtaskId: flags.subtask,
      subtaskState: flags.state,
      evidence: arrayFlag(flags.evidence),
      note: flags.note,
      nextAction: flags.next,
      plainTheme: flags["plain-theme"],
      plainGoal: flags["plain-goal"],
      plainCurrentState: flags["plain-current-state"],
      plainTargetState: flags["plain-target-state"],
      plainGap: flags["plain-gap"],
      requirementId: flags.requirement,
      plainNote: flags["plain-note"],
      plainNextAction: flags["plain-next"],
      lifecycle: flags.lifecycle,
      stuckReason: flags["stuck-reason"],
      needsHuman: flags["needs-human"],
      plainStuckReason: flags["plain-stuck-reason"],
      plainNeedsHuman: flags["plain-needs-human"],
      agent: flags.agent,
      session: flags.session || process.env.ASD_SESSION_ID,
      claim: Boolean(flags.claim),
      eventId: flags["event-id"],
      eventType: flags["event-type"],
      eventSummary: flags["event-summary"],
      eventActor: flags["event-actor"],
      eventReason: flags["event-reason"],
      eventImpact: flags["event-impact"],
      eventPlainSummary: flags["event-plain-summary"],
      eventPlainReason: flags["event-plain-reason"],
      eventPlainImpact: flags["event-plain-impact"],
      purpose: flags.purpose,
      activity: flags.activity,
      technicalArea: flags["technical-area"],
      technologies: flags.technology === undefined
        ? undefined
        : arrayFlag(flags.technology),
      deliverable: flags.deliverable,
      result: flags.result,
      subtaskTitle: flags.title,
      subtaskPlainTitle: flags["plain-title"],
      plainGapStep: flags["plain-gap-step"],
    });
    print(flags.json ? task : `更新しました: ${task.id} (revision ${task.revision})`, flags.json);
    return;
  }

  if (command === "enrich-history") {
    const taskId = positional[0];
    if (!taskId) throw new Error("TASK_IDが必要です");
    const task = await enrichHistoryEvent({
      projectPath: projectPath(flags),
      taskId,
      eventId: flags["event-id"],
      eventPlainSummary: flags["event-plain-summary"],
      eventPlainReason: flags["event-plain-reason"],
      eventPlainImpact: flags["event-plain-impact"],
      agent: flags.agent,
      session: flags.session || process.env.ASD_SESSION_ID,
    });
    print(flags.json ? task : `履歴を補完しました: ${task.id} (revision ${task.revision})`, flags.json);
    return;
  }

  if (command === "done") {
    const taskId = positional[0];
    if (!taskId) throw new Error("TASK_IDが必要です");
    const task = await completeTask({
      projectPath: projectPath(flags),
      taskId,
      agent: flags.agent,
      session: flags.session || process.env.ASD_SESSION_ID,
    });
    print(flags.json ? task : `完了しました: ${task.id}`, flags.json);
    return;
  }

  if (command === "list") {
    const state = await loadDashboardState({ home });
    print(flags.json ? state : formatList(state), flags.json);
    return;
  }

  if (command === "validate") {
    const results = await validateProject(projectPath(flags));
    const errors = results.flatMap((result) =>
      result.errors.map((error) => `${result.file}: ${error}`),
    );
    if (flags.json) {
      print({ valid: errors.length === 0, results }, true);
    } else if (errors.length === 0) {
      print(`検証OK: ${results.length}ファイル`);
    } else {
      throw new Error(errors.join("\n"));
    }
    return;
  }

  if (command === "serve") {
    const port = Number(flags.port || DEFAULT_PORT);
    const staleMinutes = Number(flags["stale-minutes"] || DEFAULT_STALE_MINUTES);
    const server = await startDashboardServer({ home, port, staleMinutes });
    const address = server.address();
    print(`Vibe Status: http://127.0.0.1:${address.port}`);
    return;
  }

  throw new Error(`不明なコマンドです: ${command}\n\n${helpText()}`);
}
