import fs from "node:fs/promises";
import path from "node:path";
import { randomBytes } from "node:crypto";
import YAML from "yaml";

const LOCK_STALE_MS = 30_000;
const LOCK_TIMEOUT_MS = 5_000;

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function readYamlFile(filePath, { allowMissing = false } = {}) {
  try {
    const source = await fs.readFile(filePath, "utf8");
    const parsed = YAML.parse(source);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("YAMLのルートはオブジェクトである必要があります");
    }
    return parsed;
  } catch (error) {
    if (allowMissing && error.code === "ENOENT") {
      return null;
    }
    error.message = `${filePath}: ${error.message}`;
    throw error;
  }
}

export async function writeTextAtomic(filePath, contents) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const tempPath = path.join(
    path.dirname(filePath),
    `.${path.basename(filePath)}.tmp-${process.pid}-${randomBytes(4).toString("hex")}`,
  );

  try {
    await fs.writeFile(tempPath, contents, { encoding: "utf8", mode: 0o600 });
    await fs.rename(tempPath, filePath);
  } finally {
    await fs.rm(tempPath, { force: true }).catch(() => {});
  }
}

export async function writeYamlAtomic(filePath, data) {
  const source = YAML.stringify(data, {
    indent: 2,
    lineWidth: 0,
  });
  await writeTextAtomic(filePath, source);
}

export async function withFileLock(
  targetPath,
  callback,
  {
    staleMs = LOCK_STALE_MS,
    timeoutMs = LOCK_TIMEOUT_MS,
  } = {},
) {
  const lockPath = `${targetPath}.lock`;
  await fs.mkdir(path.dirname(lockPath), { recursive: true });
  const deadline = Date.now() + timeoutMs;
  let handle;

  while (!handle) {
    try {
      handle = await fs.open(lockPath, "wx", 0o600);
      await handle.writeFile(
        JSON.stringify({ pid: process.pid, created_at: new Date().toISOString() }),
      );
    } catch (error) {
      if (error.code !== "EEXIST") {
        throw error;
      }

      const stat = await fs.stat(lockPath).catch(() => null);
      if (stat && Date.now() - stat.mtimeMs > staleMs) {
        await fs.rm(lockPath, { force: true });
        continue;
      }

      if (Date.now() >= deadline) {
        throw new Error(`ロック取得がタイムアウトしました: ${lockPath}`);
      }
      await delay(25);
    }
  }

  try {
    return await callback();
  } finally {
    await handle.close().catch(() => {});
    await fs.rm(lockPath, { force: true }).catch(() => {});
  }
}

export async function updateYamlFile(filePath, initialValue, mutator) {
  return withFileLock(filePath, async () => {
    const current = (await readYamlFile(filePath, { allowMissing: true })) ?? initialValue;
    const updated = await mutator(structuredClone(current));
    await writeYamlAtomic(filePath, updated);
    return updated;
  });
}
