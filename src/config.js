import os from "node:os";
import path from "node:path";
import fs from "node:fs/promises";

export const SCHEMA_VERSION = 1;
export const DEFAULT_PORT = 7787;
export const DEFAULT_STALE_MINUTES = 60;

export function dashboardHome(env = process.env) {
  return path.resolve(
    env.ASD_HOME || path.join(os.homedir(), ".codex", "agent-dashboard"),
  );
}

export async function canonicalProjectPath(projectPath) {
  const resolved = path.resolve(projectPath || process.cwd());
  try {
    return await fs.realpath(resolved);
  } catch {
    return resolved;
  }
}

export function projectStatusDir(projectPath) {
  return path.join(projectPath, ".agent-status");
}

export function projectFilePath(projectPath) {
  return path.join(projectStatusDir(projectPath), "project.yaml");
}

export function requirementsFilePath(projectPath) {
  return path.join(projectStatusDir(projectPath), "requirements.yaml");
}

export function tasksDirPath(projectPath) {
  return path.join(projectStatusDir(projectPath), "tasks");
}

export function registryFilePath(home = dashboardHome()) {
  return path.join(home, "projects.yaml");
}
