import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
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
  const appSource = await readFile(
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
