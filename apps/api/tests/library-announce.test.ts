import { randomUUIDv7 } from "node:crypto";

import { afterEach, expect, it, vi } from "vite-plus/test";

import type { Env } from "../src/env.ts";
import { recomputeJob } from "../src/library/jobs.ts";
import type { LibraryCaller } from "../src/library/types.ts";
import { data, openLibrary } from "./library-fixtures.ts";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class {
    readonly ctx: DurableObjectState;
    readonly env: Env;
    constructor(ctx: DurableObjectState, env: Env) {
      this.ctx = ctx;
      this.env = env;
    }
  },
}));

afterEach(() => {
  vi.useRealTimers();
});

it("tells the account's playback hub once about the changes of a moment", async () => {
  vi.useFakeTimers();
  const libraryChanged = vi.fn(async (_revision: number) => {});
  const getByName = vi.fn((_name: string) => ({ libraryChanged }));
  const { db, library } = await openLibrary({
    env: { PLAYBACK: { getByName } } as unknown as Partial<Env>,
    name: "account-1",
  });
  try {
    const userId = randomUUIDv7();
    const caller: LibraryCaller = {
      userId,
      ownerName: "Owner",
      profileId: null,
      mediaOrigin: null,
    };
    const artistId = randomUUIDv7();
    const apply = (command: unknown) =>
      data(
        library.execute(caller, {
          commandId: randomUUIDv7(),
          userId,
          baseRevision: library.revision(),
          createdAt: new Date().toISOString(),
          command,
        }),
      );
    apply({ type: "artist.create", artistId, name: "Artist" });
    apply({ type: "artist.update", artistId, patch: { name: "Renamed" } });
    expect(libraryChanged).not.toHaveBeenCalled();

    await vi.runAllTimersAsync();

    expect(getByName).toHaveBeenCalledWith("account-1");
    expect(libraryChanged).toHaveBeenCalledTimes(1);
    expect(libraryChanged).toHaveBeenCalledWith(library.revision());
  } finally {
    db.close();
  }
});

it("tells the playback hub once in a while that the imports moved on", async () => {
  vi.useFakeTimers();
  const jobsChanged = vi.fn(async () => {});
  const { db, library } = await openLibrary({
    env: { PLAYBACK: { getByName: () => ({ jobsChanged }) } } as unknown as Partial<Env>,
    name: "account-1",
  });
  try {
    const jobId = randomUUIDv7();
    // Each file of an import that starts or finishes moves the job on.
    for (let index = 0; index < 20; index += 1) {
      recomputeJob(library, jobId);
    }
    await vi.advanceTimersByTimeAsync(4_999);
    expect(jobsChanged).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(jobsChanged).toHaveBeenCalledTimes(1);

    recomputeJob(library, jobId);
    await vi.runAllTimersAsync();
    expect(jobsChanged).toHaveBeenCalledTimes(2);
  } finally {
    db.close();
  }
});
