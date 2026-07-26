import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import test from "node:test";
import { fileURLToPath } from "node:url";

const execFileAsync = promisify(execFile);
const repositoryRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const skillScript = path.join(
  repositoryRoot,
  "skills",
  "vibe-status",
  "scripts",
  "vibe_status.py",
);
const installer = path.join(repositoryRoot, "install.sh");

const pythonPrelude = [
  "import importlib.util, pathlib, sys",
  "spec = importlib.util.spec_from_file_location('vibe_status', sys.argv[1])",
  "module = importlib.util.module_from_spec(spec)",
  "spec.loader.exec_module(module)",
  "module.HEALTH_URL = sys.argv[2]",
  "module.CACHE_DIR = pathlib.Path(sys.argv[3])",
  "module.PID_FILE = module.CACHE_DIR / 'server.pid'",
  "module.LOG_FILE = module.CACHE_DIR / 'server.log'",
].join("\n");

async function runSkillPython(action, healthUrl, cacheDir, extraArgs = []) {
  const { stdout } = await execFileAsync(
    "python3",
    [
      "-c",
      `${pythonPrelude}\n${action}`,
      skillScript,
      healthUrl,
      cacheDir,
      ...extraArgs.map(String),
    ],
    { timeout: 5_000 },
  );
  return stdout.trim();
}

test("installerがCodexとClaude Codeへ独立したSkillを配置する", async (t) => {
  const temporaryHome = await fs.mkdtemp(
    path.join(os.tmpdir(), "vibe-status-install-"),
  );
  const codexHome = path.join(temporaryHome, "codex&home");
  const claudeHome = path.join(temporaryHome, "claude|home");
  t.after(() => fs.rm(temporaryHome, { recursive: true, force: true }));

  await execFileAsync("sh", [installer], {
    cwd: repositoryRoot,
    env: {
      ...process.env,
      HOME: temporaryHome,
      CODEX_HOME: codexHome,
      CLAUDE_HOME: claudeHome,
      VIBE_STATUS_SKIP_NPM_INSTALL: "1",
    },
  });

  const codexSkill = path.join(codexHome, "skills", "vibe-status");
  const claudeSkill = path.join(claudeHome, "skills", "vibe-status");
  const codexLauncher = path.join(codexSkill, "scripts", "vibe_status.py");
  const claudeLauncher = path.join(claudeSkill, "scripts", "vibe_status.py");

  assert.equal(path.isAbsolute(codexLauncher), true);
  assert.equal(path.isAbsolute(claudeLauncher), true);

  for (const requiredFile of [
    path.join(codexSkill, "SKILL.md"),
    codexLauncher,
    path.join(codexSkill, "scripts", "dashboard-root.txt"),
    path.join(codexSkill, "agents", "openai.yaml"),
    path.join(claudeSkill, "SKILL.md"),
    claudeLauncher,
    path.join(claudeSkill, "scripts", "dashboard-root.txt"),
  ]) {
    await fs.access(requiredFile);
  }
  await assert.rejects(
    fs.access(path.join(claudeSkill, "agents", "openai.yaml")),
  );

  const codexInstructions = await fs.readFile(
    path.join(codexSkill, "SKILL.md"),
    "utf8",
  );
  const claudeInstructions = await fs.readFile(
    path.join(claudeSkill, "SKILL.md"),
    "utf8",
  );
  assert.match(codexInstructions, /\$vibe-status/);
  assert.match(codexInstructions, /\/vibe-status/);
  assert.match(claudeInstructions, /\$vibe-status/);
  assert.match(claudeInstructions, /\/vibe-status/);
  assert.ok(codexInstructions.includes(codexLauncher));
  assert.ok(!codexInstructions.includes(claudeLauncher));
  assert.ok(claudeInstructions.includes(claudeLauncher));
  assert.ok(!claudeInstructions.includes(codexLauncher));
  assert.ok(!codexInstructions.includes("__VIBE_STATUS_LAUNCHER__"));
  assert.ok(!claudeInstructions.includes("__VIBE_STATUS_LAUNCHER__"));
  assert.ok(!codexInstructions.includes(".vibe-status.tmp."));
  assert.ok(!claudeInstructions.includes(".vibe-status.tmp."));
  for (const instructions of [codexInstructions, claudeInstructions]) {
    assert.match(instructions, /--event-plain-summary/);
    assert.match(instructions, /--event-plain-reason/);
    assert.match(instructions, /--event-plain-impact/);
    assert.match(instructions, /--plain-theme/);
    assert.match(instructions, /--plain-goal/);
    assert.match(instructions, /--plain-note/);
    assert.match(instructions, /--plain-next/);
    assert.match(instructions, /--plain-stuck-reason/);
    assert.match(instructions, /--plain-needs-human/);
    assert.match(instructions, /--plain-current-state/);
    assert.match(instructions, /--plain-target-state/);
    assert.match(instructions, /--plain-gap/);
    assert.match(instructions, /--subtask-gap-step/);
    assert.match(instructions, /independent reviewer/);
    assert.match(instructions, /AI self-checking is not evidence/);
    assert.match(instructions, /next action and the part of the gap it closes/);
    assert.match(instructions, /Do not infer that reason[\s\S]*from `current_subtask`/);
    assert.match(instructions, /enrich-history TASK_ID/);
    assert.match(instructions, /what this prevents/);
    assert.match(instructions, /do not guess or overstate/);
    assert.match(instructions, /snake_case/);
    assert.match(instructions, /meaning and user impact/);
    assert.match(instructions, /Never write secrets/);
    assert.match(instructions, /hidden[\s\S]*chain-of-thought/);
  }

  assert.equal(
    (
      await fs.readFile(
        path.join(codexSkill, "scripts", "dashboard-root.txt"),
        "utf8",
      )
    ).trim(),
    repositoryRoot,
  );
  assert.equal(
    (
      await fs.readFile(
        path.join(claudeSkill, "scripts", "dashboard-root.txt"),
        "utf8",
      )
    ).trim(),
    repositoryRoot,
  );
});

test("installerは既存Skillを退避してから両方を置き換える", async (t) => {
  const temporaryHome = await fs.mkdtemp(
    path.join(os.tmpdir(), "vibe-status-backup-"),
  );
  const cacheHome = path.join(temporaryHome, "cache");
  const codexHome = path.join(temporaryHome, "codex");
  const claudeHome = path.join(temporaryHome, "claude");
  const codexSkill = path.join(codexHome, "skills", "vibe-status");
  const claudeSkill = path.join(claudeHome, "skills", "vibe-status");
  t.after(() => fs.rm(temporaryHome, { recursive: true, force: true }));

  await fs.mkdir(codexSkill, { recursive: true });
  await fs.mkdir(claudeSkill, { recursive: true });
  await fs.writeFile(path.join(codexSkill, "previous.txt"), "codex old\n");
  await fs.writeFile(path.join(claudeSkill, "previous.txt"), "claude old\n");

  const { stdout } = await execFileAsync("sh", [installer], {
    cwd: repositoryRoot,
    env: {
      ...process.env,
      HOME: temporaryHome,
      XDG_CACHE_HOME: cacheHome,
      CODEX_HOME: codexHome,
      CLAUDE_HOME: claudeHome,
      VIBE_STATUS_SKIP_NPM_INSTALL: "1",
    },
  });

  for (const [kind, expected] of [
    ["codex", "codex old\n"],
    ["claude", "claude old\n"],
  ]) {
    const backupDirectory = path.join(
      cacheHome,
      "vibe-status",
      "skill-backups",
      kind,
    );
    const backups = await fs.readdir(backupDirectory);
    assert.equal(backups.length, 1);
    assert.equal(
      await fs.readFile(path.join(backupDirectory, backups[0], "previous.txt"), "utf8"),
      expected,
    );
  }
  assert.match(stdout, /Codex Skill backup:/);
  assert.match(stdout, /Claude Code Skill backup:/);
  await fs.access(path.join(codexSkill, "scripts", "vibe_status.py"));
  await fs.access(path.join(claudeSkill, "scripts", "vibe_status.py"));
});

test("installerの切替失敗は既存の両Skillを復元して半端なSkillを残さない", async (t) => {
  const temporaryHome = await fs.mkdtemp(
    path.join(os.tmpdir(), "vibe-status-rollback-"),
  );
  const cacheHome = path.join(temporaryHome, "cache");
  const codexHome = path.join(temporaryHome, "codex");
  const claudeHome = path.join(temporaryHome, "claude");
  const codexSkill = path.join(codexHome, "skills", "vibe-status");
  const claudeSkill = path.join(claudeHome, "skills", "vibe-status");
  t.after(() => fs.rm(temporaryHome, { recursive: true, force: true }));

  await fs.mkdir(codexSkill, { recursive: true });
  await fs.mkdir(claudeSkill, { recursive: true });
  await fs.writeFile(path.join(codexSkill, "previous.txt"), "codex old\n");
  await fs.writeFile(path.join(claudeSkill, "previous.txt"), "claude old\n");

  await assert.rejects(
    execFileAsync("sh", [installer], {
      cwd: repositoryRoot,
      env: {
        ...process.env,
        HOME: temporaryHome,
        XDG_CACHE_HOME: cacheHome,
        CODEX_HOME: codexHome,
        CLAUDE_HOME: claudeHome,
        VIBE_STATUS_SKIP_NPM_INSTALL: "1",
        VIBE_STATUS_TEST_FAIL_AFTER_BACKUP: "claude",
      },
    }),
  );

  assert.equal(
    await fs.readFile(path.join(codexSkill, "previous.txt"), "utf8"),
    "codex old\n",
  );
  assert.equal(
    await fs.readFile(path.join(claudeSkill, "previous.txt"), "utf8"),
    "claude old\n",
  );
  await assert.rejects(fs.access(path.join(codexSkill, "scripts", "vibe_status.py")));
  await assert.rejects(fs.access(path.join(claudeSkill, "scripts", "vibe_status.py")));
  for (const skillsRoot of [
    path.join(codexHome, "skills"),
    path.join(claudeHome, "skills"),
  ]) {
    const entries = await fs.readdir(skillsRoot);
    assert.equal(entries.some((entry) => entry.startsWith(".vibe-status.tmp.")), false);
  }
});

test("source Skillはcheckout内のlauncherへフォールバックする", async () => {
  const sourceInstructions = await fs.readFile(
    path.join(repositoryRoot, "skills", "vibe-status", "SKILL.md"),
    "utf8",
  );
  const launcherSetup = sourceInstructions.match(
    /```bash\n([\s\S]*?\nfi)\npython3/,
  );
  assert.ok(launcherSetup);

  const { stdout } = await execFileAsync(
    "sh",
    ["-c", `${launcherSetup[1]}\nprintf '%s\\n' "$vibe_status_launcher"`],
    { cwd: repositoryRoot },
  );
  assert.equal(stdout.trim(), skillScript);
});

async function spawnHealthServer(kind = "valid") {
  const source = `
    const http = require("node:http");
    const kind = process.argv[1];
    const server = http.createServer((_request, response) => {
      let payload = { status: "ok", service: "vibe-status", pid: process.pid };
      if (kind === "generic") payload = { status: "ok" };
      if (kind === "mismatch") payload.pid = process.pid + 1000000;
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify(payload));
    });
    server.listen(0, "127.0.0.1", () => {
      console.log(JSON.stringify({ port: server.address().port, pid: process.pid }));
    });
  `;
  const child = spawn(process.execPath, ["-e", source, kind], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  let output = "";
  const startup = new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code) => {
      reject(new Error(`health server exited before startup: ${code}`));
    });
    child.stdout.on("data", (chunk) => {
      output += chunk;
      const newline = output.indexOf("\n");
      if (newline !== -1) {
        resolve(JSON.parse(output.slice(0, newline)));
      }
    });
  });
  const address = await startup;
  return {
    child,
    pid: address.pid,
    url: `http://127.0.0.1:${address.port}/api/health`,
  };
}

async function terminateChild(child) {
  if (child.exitCode === null && child.signalCode === null) {
    child.kill("SIGTERM");
    await once(child, "exit");
  }
}

function processIsAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

test("同梱Skillがcheckout位置からdashboard rootを解決できる", async () => {
  const code = [
    "import importlib.util, sys",
    "spec = importlib.util.spec_from_file_location('vibe_status', sys.argv[1])",
    "module = importlib.util.module_from_spec(spec)",
    "spec.loader.exec_module(module)",
    "print(module.dashboard_root())",
  ].join("; ");

  const { stdout } = await execFileAsync("python3", ["-c", code, skillScript]);
  assert.equal(stdout.trim(), repositoryRoot);
});

test("初回セットアップが非対話オプションと別ポートを案内する", async () => {
  await execFileAsync("sh", ["-n", path.join(repositoryRoot, "install.sh")]);
  const { stdout: installHelp } = await execFileAsync(
    path.join(repositoryRoot, "install.sh"),
    ["--help"],
  );
  assert.match(installHelp, /--yes/);
  assert.match(installHelp, /--no-open/);
  assert.match(installHelp, /--no-gh/);
  assert.match(installHelp, /--port PORT/);

  const { stdout: launchHelp } = await execFileAsync(
    "python3",
    [skillScript, "launch", "--help"],
  );
  assert.match(launchHelp, /--port PORT/);

  await assert.rejects(
    execFileAsync(path.join(repositoryRoot, "install.sh"), [
      "--yes",
      "--port",
      "0",
    ]),
    (error) => {
      assert.match(error.stderr, /port must be a number between 1 and 65535/);
      return true;
    },
  );
});

test("プロジェクト未登録画面に最初のCodexコマンドを表示する", async () => {
  const appSource = await fs.readFile(
    path.join(repositoryRoot, "public", "app.js"),
    "utf8",
  );
  assert.match(appSource, /Vibe Statusの準備ができました/);
  assert.match(
    appSource,
    /\$vibe-status このプロジェクトの作業を追跡して/,
  );
  assert.match(appSource, /GitHub Issue連携は任意です/);
});

test("古いPIDファイルが指す無関係なプロセスをstopしない", async (t) => {
  const cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), "vibe-status-stale-"));
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
    stdio: "ignore",
  });
  t.after(() => fs.rm(cacheDir, { recursive: true, force: true }));
  t.after(() => terminateChild(child));

  const output = await runSkillPython(
    [
      "module.CACHE_DIR.mkdir(parents=True, exist_ok=True)",
      "module.PID_FILE.write_text(sys.argv[4])",
      "print(__import__('json').dumps(module.stop_server_result()))",
    ].join("\n"),
    "http://127.0.0.1:1/api/health",
    cacheDir,
    [child.pid],
  );

  assert.deepEqual(JSON.parse(output), {
    stopped: false,
    reason: "health_unavailable",
    pid: child.pid,
  });
  assert.equal(processIsAlive(child.pid), true);
  await assert.rejects(fs.access(path.join(cacheDir, "server.pid")));
});

test("本人確認できたVibe Statusサーバーだけをstopする", async (t) => {
  const cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), "vibe-status-valid-"));
  const server = await spawnHealthServer();
  t.after(() => fs.rm(cacheDir, { recursive: true, force: true }));
  t.after(() => terminateChild(server.child));
  await fs.writeFile(path.join(cacheDir, "server.pid"), `${server.pid}\n`);

  const output = await runSkillPython(
    "print(__import__('json').dumps(module.stop_server_result()))",
    server.url,
    cacheDir,
  );

  assert.deepEqual(JSON.parse(output), {
    stopped: true,
    reason: "terminated",
    pid: server.pid,
  });
  if (server.child.exitCode === null && server.child.signalCode === null) {
    await once(server.child, "exit");
  }
  assert.equal(processIsAlive(server.pid), false);
  await assert.rejects(fs.access(path.join(cacheDir, "server.pid")));
});

for (const kind of ["generic", "mismatch"]) {
  test(`${kind} health応答を本人確認として受け入れない`, async (t) => {
    const cacheDir = await fs.mkdtemp(
      path.join(os.tmpdir(), `vibe-status-${kind}-`),
    );
    const server = await spawnHealthServer(kind);
    t.after(() => fs.rm(cacheDir, { recursive: true, force: true }));
    t.after(() => terminateChild(server.child));
    await fs.writeFile(path.join(cacheDir, "server.pid"), `${server.pid}\n`);

    const output = await runSkillPython(
      [
        "health = module.verified_health()",
        "result = {'health': health, 'stop': module.stop_server_result(), 'status': module.server_status()}",
        "print(__import__('json').dumps(result))",
      ].join("\n"),
      server.url,
      cacheDir,
    );

    const result = JSON.parse(output);
    assert.equal(result.stop.stopped, false);
    if (kind === "generic") {
      assert.equal(result.stop.reason, "unverified_server");
      assert.equal(result.health, null);
      assert.equal(result.status.healthy, true);
      assert.equal(result.status.verified, false);
      assert.equal(result.status.pid_matches, false);
      assert.equal(
        await fs.readFile(path.join(cacheDir, "server.pid"), "utf8"),
        `${server.pid}\n`,
      );
    } else {
      assert.equal(result.stop.reason, "pid_mismatch");
      assert.equal(result.health.service, "vibe-status");
      assert.notEqual(result.health.pid, server.pid);
      assert.equal(result.status.healthy, true);
      assert.equal(result.status.verified, true);
      assert.equal(result.status.pid_matches, false);
      await assert.rejects(fs.access(path.join(cacheDir, "server.pid")));
    }
    assert.equal(processIsAlive(server.pid), true);
  });
}

test("startは検証済みサーバーを再利用してPIDファイルを補修する", async (t) => {
  const cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), "vibe-status-reuse-"));
  const server = await spawnHealthServer();
  t.after(() => fs.rm(cacheDir, { recursive: true, force: true }));
  t.after(() => terminateChild(server.child));
  await fs.writeFile(path.join(cacheDir, "server.pid"), "999999\n");

  const output = await runSkillPython(
    [
      "result = module.start_server(pathlib.Path(sys.argv[4]))",
      "print(__import__('json').dumps({'result': result, 'status': module.server_status(), 'file_pid': module.read_pid()}))",
    ].join("\n"),
    server.url,
    cacheDir,
    [repositoryRoot],
  );

  assert.deepEqual(JSON.parse(output), {
    result: [server.pid, true],
    status: {
      healthy: true,
      verified: true,
      pid_matches: true,
      pid: server.pid,
      health_pid: server.pid,
      service: "vibe-status",
      local_url: "http://127.0.0.1:7787/",
    },
    file_pid: server.pid,
  });
});

test("旧healthサーバーは未検証のまま再利用しPIDを保持する", async (t) => {
  const cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), "vibe-status-legacy-"));
  const server = await spawnHealthServer("generic");
  t.after(() => fs.rm(cacheDir, { recursive: true, force: true }));
  t.after(() => terminateChild(server.child));
  await fs.writeFile(path.join(cacheDir, "server.pid"), `${server.pid}\n`);

  const output = await runSkillPython(
    [
      "result = module.start_server(pathlib.Path(sys.argv[4]))",
      "print(__import__('json').dumps({'result': result, 'status': module.server_status(), 'file_pid': module.read_pid()}))",
    ].join("\n"),
    server.url,
    cacheDir,
    [repositoryRoot],
  );

  assert.deepEqual(JSON.parse(output), {
    result: [server.pid, true],
    status: {
      healthy: true,
      verified: false,
      pid_matches: false,
      pid: server.pid,
      health_pid: null,
      service: null,
      local_url: "http://127.0.0.1:7787/",
    },
    file_pid: server.pid,
  });
  assert.equal(processIsAlive(server.pid), true);
});

test("start失敗時は既存PIDファイルを上書きも削除もしない", async (t) => {
  const cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), "vibe-status-fail-"));
  t.after(() => fs.rm(cacheDir, { recursive: true, force: true }));
  await fs.writeFile(path.join(cacheDir, "server.pid"), "424242\n");

  const output = await runSkillPython(
    [
      "class FakeProcess:",
      "    pid = 777777",
      "    def poll(self): return 1",
      "module.subprocess.Popen = lambda *args, **kwargs: FakeProcess()",
      "try:",
      "    module.start_server(pathlib.Path(sys.argv[4]))",
      "except RuntimeError as error:",
      "    print(__import__('json').dumps({'error': str(error), 'file_pid': module.read_pid()}))",
    ].join("\n"),
    "http://127.0.0.1:1/api/health",
    cacheDir,
    [repositoryRoot],
  );

  const result = JSON.parse(output);
  assert.match(result.error, /dashboard could not start/);
  assert.equal(result.file_pid, 424242);
  assert.equal(
    await fs.readFile(path.join(cacheDir, "server.pid"), "utf8"),
    "424242\n",
  );
});
