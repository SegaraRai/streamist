import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { ClientContext } from "#lib/client-context.svelte.ts";
import { AppState } from "#lib/state.svelte.ts";

/** Shared IndexedDB sync state across browser tabs. */
let noted: { revision: number; updatedAt: string } | undefined;

// Mocked because its style modules are not resolved in cached test runs.
vi.mock("#lib/playback/full-player.ts", () => ({
  WIDE_PLAYER_QUERY: "",
}));
vi.mock("#lib/offline/db.ts", () => ({
  databaseFor: () => ({
    transaction: async (...args: unknown[]) => (args.at(-1) as () => Promise<unknown>)(),
    commands: {
      orderBy: () => ({
        toArray: async () => [],
      }),
    },
    state: {
      get: async () => noted,
      put: async (next: typeof noted) => {
        noted = next;
      },
    },
  }),
}));

/** Creates a simulated browser tab with an `AppState` and a spy tracking library invalidations. */
async function tab() {
  const app = new AppState(
    new ClientContext({
      account: null,
      profile: null,
      prefix: "",
    }),
  );
  app.user = {
    id: "user",
  } as AppState["user"];
  app.loaded = true;
  await app.library.reload();
  const outdate = vi.fn();
  app.library.follow({ outdate });
  return {
    app,
    outdate,
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  noted = {
    revision: 5,
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) =>
      Response.json(
        url.includes("/library/revision")
          ? { ok: true, data: { revision: 7 } }
          : { ok: true, data: { jobs: [], page: { nextCursor: null, hasMore: false } } },
      ),
    ),
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("propagates a library revision change to every tab regardless of which receives it first", async () => {
  const [first, second, late] = [await tab(), await tab(), await tab()];
  first.app.noticed({ type: "library", revision: 7 });
  second.app.noticed({ type: "library", revision: 7 });
  await vi.advanceTimersByTimeAsync(100);
  // Another tab has already persisted the revision by now.
  expect(noted?.revision).toBe(7);
  late.app.noticed({ type: "library", revision: 7 });
  await vi.advanceTimersByTimeAsync(100);
  for (const { app, outdate } of [first, second, late]) {
    expect(app.library.revision).toBe(7);
    expect(outdate).toHaveBeenCalledTimes(1);
  }

  // Do not re-fetch a revision that is already displayed.
  first.app.noticed({ type: "library", revision: 7 });
  await vi.advanceTimersByTimeAsync(5_000);
  expect(first.outdate).toHaveBeenCalledTimes(1);
});
