import assert from "node:assert/strict";
import { execFile } from "node:child_process";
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
