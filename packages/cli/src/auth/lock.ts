import { randomUUID } from "node:crypto";
import { mkdir, open, rename, rm, stat } from "node:fs/promises";
import { dirname } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

/**
 * Runs `task` while holding the lock file at `path` to serialize access across processes.
 * A stale lock older than `staleMs` (e.g. from a crashed process) is reclaimed; tasks must
 * complete well within `staleMs`.
 */
export async function withFileLock<T>(
  path: string,
  task: () => Promise<T>,
  { staleMs = 60_000, timeoutMs = 90_000 } = {},
): Promise<T> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      await (await open(path, "wx", 0o600)).close();
      break;
    } catch (error) {
      // Windows refuses with EPERM while the holder is still deleting the file.
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "EEXIST" && !(code === "EPERM" && process.platform === "win32")) {
        throw error;
      }
    }
    const since = await stat(path).then(
      (info) => Date.now() - info.mtimeMs,
      () => 0,
    );
    if (since > staleMs) {
      // Atomically rename first so only one waiting process reclaims the stale lock file.
      const abandoned = path + "." + randomUUID() + ".stale";
      if (
        await rename(path, abandoned).then(
          () => true,
          () => false,
        )
      ) {
        await rm(abandoned, { force: true });
      }
      continue;
    }
    if (Date.now() >= deadline) {
      throw new Error("Another streamist process is still signing in. Try again.");
    }
    await sleep(25 + Math.random() * 75);
  }
  try {
    return await task();
  } finally {
    await rm(path, { force: true });
  }
}
