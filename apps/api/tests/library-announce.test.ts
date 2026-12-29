import { randomUUIDv7 } from "node:crypto";

import type { ChangeNotice } from "@streamist/core/playback";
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

it("tells the account's playback hubs once about the changes of a moment", async () => {
  vi.useFakeTimers();
  const notice = vi.fn(async (_notice: ChangeNotice) => {});
  const getByName = vi.fn((_name: string) => ({ notice }));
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
    expect(notice).not.toHaveBeenCalled();

    await vi.runAllTimersAsync();

    expect(getByName).toHaveBeenCalledWith("account-1");
    expect(notice).toHaveBeenCalledTimes(1);
    expect(notice).toHaveBeenCalledWith({ type: "library", revision: library.revision() });

    // Each profile has its own playback hub and receives change notifications there.
    const kids = data(
      library.createProfile(caller, {
        name: "Kids",
        defaultVisibility: "visible",
      }),
    ) as { id: string };
    await vi.runAllTimersAsync();
    getByName.mockClear();
    notice.mockClear();
    apply({
      type: "artist.update",
      artistId,
      patch: {
        name: "Again",
      },
    });
    await vi.runAllTimersAsync();
    expect(getByName.mock.calls.map(([name]) => name).toSorted()).toEqual([
      "account-1",
      `account-1/${kids.id}`,
    ]);
    expect(notice).toHaveBeenCalledTimes(2);
  } finally {
    db.close();
  }
});

it("debounces import job-update notifications sent to the playback hub", async () => {
  vi.useFakeTimers();
  const notice = vi.fn(async (_notice: ChangeNotice) => {});
  const { db, library } = await openLibrary({
    env: { PLAYBACK: { getByName: () => ({ notice }) } } as unknown as Partial<Env>,
    name: "account-1",
  });
  try {
    const jobId = randomUUIDv7();
    // Each file of an import that starts or finishes moves the job on.
    for (let index = 0; index < 20; index += 1) {
      recomputeJob(library, jobId);
    }
    await vi.advanceTimersByTimeAsync(4_999);
    expect(notice).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(notice).toHaveBeenCalledExactlyOnceWith({ type: "jobs" });

    recomputeJob(library, jobId);
    await vi.runAllTimersAsync();
    expect(notice).toHaveBeenCalledTimes(2);
  } finally {
    db.close();
  }
});

it("plays a profile in its own hub, and the owner in the account's, however a page names it", async () => {
  const { db, library } = await openLibrary({ name: "account-1" });
  try {
    const caller: LibraryCaller = {
      userId: randomUUIDv7(),
      ownerName: "Owner",
      profileId: null,
      mediaOrigin: null,
    };
    const { profiles } = data(library.profiles(caller)) as { profiles: { id: string }[] };
    const ownerId = profiles[0]!.id;
    const kids = data(
      library.createProfile(caller, {
        name: "Kids",
        defaultVisibility: "visible",
      }),
    ) as { id: string };

    expect(library.playbackProfile(caller)).toBeNull();
    expect(library.playbackProfile({ ...caller, profileId: ownerId })).toBeNull();
    expect(library.playbackProfile({ ...caller, profileId: kids.id })).toBe(kids.id);

    expect(library.hasManagedProfile(kids.id)).toBe(true);
    expect(library.hasManagedProfile(ownerId)).toBe(false);
    expect(library.hasManagedProfile(randomUUIDv7())).toBe(false);
  } finally {
    db.close();
  }
});
