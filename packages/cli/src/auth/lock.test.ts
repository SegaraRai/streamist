import { mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { expect, it } from "vite-plus/test";

import { withFileLock } from "./lock.ts";

it("runs tasks on one lock one at a time and takes over an abandoned lock", async () => {
  const dir = await mkdtemp(join(tmpdir(), "streamist-lock-"));
  try {
    const path = join(dir, "locks", "a.lock");
    let running = 0;
    let most = 0;
    const results = await Promise.all(
      [1, 2, 3].map((n) =>
        withFileLock(path, async () => {
          running += 1;
          most = Math.max(most, running);
          await sleep(20);
          running -= 1;
          return n;
        }),
      ),
    );
    expect(results).toEqual([1, 2, 3]);
    expect(most).toBe(1);

    await writeFile(path, "");
    const old = new Date(Date.now() - 120_000);
    await utimes(path, old, old);
    expect(await withFileLock(path, async () => "taken")).toBe("taken");

    await writeFile(path, "");
    await expect(withFileLock(path, async () => "never", { timeoutMs: 100 })).rejects.toThrow(
      "Another streamist process",
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it("takes the lock while another holder is still deleting it", async () => {
  const dir = await mkdtemp(join(tmpdir(), "streamist-lock-"));
  try {
    const path = join(dir, "locks", "a.lock");
    let taken = 0;
    await Promise.all(
      Array.from({ length: 20 }, async () => {
        for (let i = 0; i < 20; i++) {
          await withFileLock(path, async () => {
            taken += 1;
          });
        }
      }),
    );
    expect(taken).toBe(400);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  // Four hundred turns on the file system outlast the default timeout beside parallel builds.
}, 30_000);
