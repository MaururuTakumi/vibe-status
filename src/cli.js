import path from "node:path";
import {
  dashboardHome,
  DEFAULT_PORT,
  DEFAULT_STALE_MINUTES,
} from "./config.js";
import { resolveGithubIssue } from "./github.js";
import {
  completeTask,
  initProject,
  loadDashboardState,
  startTask,
  updateTask,
  validateProject,
} from "./model.js";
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

function parseSubtasks(value) {
  return arrayFlag(value).map((entry, index) => {
    const [title, plainTitle] = String(entry).split("|", 2);
    return {
      id: `s${index + 1}`,
      title,
      plain_title: plainTitle || title,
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
  asd start --title TITLE --subtask "作業名|平易な説明" [--subtask ...]
            [--theme THEME] [--issue OWNER/REPO#123] [--project PATH]
  asd update TASK_ID [--subtask s1 --state todo|doing|done|skipped]
            [--evidence TYPE:REF] [--note TEXT] [--next TEXT]
            [--lifecycle active|stuck|waiting_human|abandoned]
            [--stuck-reason TEXT] [--needs-human TEXT] [--claim]
  asd done TASK_ID [--project PATH]
  asd list [--json]
  asd validate [--project PATH]
  asd serve [--port 7787] [--stale-minutes 60]

環境変数:
  ASD_HOME       レジストリ保存先 (既定: ~/.codex/agent-dashboard)
  ASD_SESSION_ID エージェントセッション識別子
`;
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
    if (flags.issue) {
      issue = await resolveGithubIssue(projectPath(flags), flags.issue);
    }
    const task = await startTask({
      projectPath: projectPath(flags),
      title: flags.title,
      plainTitle: flags["plain-title"],
      theme: flags.theme || "default",
      issue,
      subtasks: parseSubtasks(flags.subtask),
      agent: flags.agent || "codex",
      session: flags.session || process.env.ASD_SESSION_ID || null,
      home,
    });
    print(flags.json ? task : `開始しました: ${task.id}`, flags.json);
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
      lifecycle: flags.lifecycle,
      stuckReason: flags["stuck-reason"],
      needsHuman: flags["needs-human"],
      agent: flags.agent,
      session: flags.session || process.env.ASD_SESSION_ID,
      claim: Boolean(flags.claim),
    });
    print(flags.json ? task : `更新しました: ${task.id} (revision ${task.revision})`, flags.json);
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
