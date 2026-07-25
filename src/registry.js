import fs from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  canonicalProjectPath,
  dashboardHome,
  registryFilePath,
  SCHEMA_VERSION,
} from "./config.js";
import {
  readYamlFile,
  updateYamlFile,
  withFileLock,
  writeTextAtomic,
} from "./store.js";

const execFileAsync = promisify(execFile);

export async function registerProject({
  projectPath,
  name,
  home = dashboardHome(),
}) {
  const canonicalPath = await canonicalProjectPath(projectPath);
  const registryPath = registryFilePath(home);

  return updateYamlFile(
    registryPath,
    { schema_version: SCHEMA_VERSION, projects: [] },
    (registry) => {
      registry.schema_version = SCHEMA_VERSION;
      registry.projects = Array.isArray(registry.projects) ? registry.projects : [];
      const existing = registry.projects.find((item) => item.path === canonicalPath);
      if (existing) {
        existing.name = name || existing.name || path.basename(canonicalPath);
      } else {
        registry.projects.push({
          name: name || path.basename(canonicalPath),
          path: canonicalPath,
        });
      }
      registry.projects.sort((a, b) => a.name.localeCompare(b.name, "ja"));
      return registry;
    },
  );
}

export async function readRegistry(home = dashboardHome()) {
  return (
    (await readYamlFile(registryFilePath(home), { allowMissing: true })) ?? {
      schema_version: SCHEMA_VERSION,
      projects: [],
    }
  );
}

export async function ensureLocallyIgnored(projectPath) {
  let excludePath;
  try {
    const { stdout } = await execFileAsync(
      "git",
      ["-C", projectPath, "rev-parse", "--git-path", "info/exclude"],
      { encoding: "utf8" },
    );
    const candidate = stdout.trim();
    excludePath = path.isAbsolute(candidate)
      ? candidate
      : path.resolve(projectPath, candidate);
  } catch {
    return false;
  }

  await withFileLock(excludePath, async () => {
    const current = await fs.readFile(excludePath, "utf8").catch((error) => {
      if (error.code === "ENOENT") return "";
      throw error;
    });
    const lines = current.split(/\r?\n/).map((line) => line.trim());
    if (lines.includes(".agent-status/")) return;

    const prefix = current.length === 0 || current.endsWith("\n") ? current : `${current}\n`;
    await writeTextAtomic(excludePath, `${prefix}.agent-status/\n`);
  });
  return true;
}
