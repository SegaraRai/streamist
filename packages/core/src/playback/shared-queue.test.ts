import { describe, expect, it } from "vite-plus/test";

import type { ContextTrack } from "../library/track-order.ts";
import type { TrackId } from "../primitives.ts";
import { currentEntry, type PlayQueue } from "./play-queue.ts";
import {
  contextStartTime,
  editSharedQueue,
  MAX_QUEUE_OPS,
  nextSharedQueue,
  previousSharedQueue,
  referencedContextTrackIds,
  removeFromSharedQueue,
  sharedQueueFromWire,
  skipSharedQueue,
  startSharedQueue,
  upcomingEntries,
  type ContextResolver,
  type SharedQueue,
} from "./shared-queue.ts";

const tracks = (queue: PlayQueue) => queue.entries.map(({ trackId }) => trackId);
const now = (shared: SharedQueue) => currentEntry(shared.queue)?.trackId;

function library(count: number): ContextTrack[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `t${String(index).padStart(5, "0")}`,
    albumId: `a${String(Math.floor(index / 10)).padStart(4, "0")}`,
    discNumber: 1,
    trackNumber: (index % 10) + 1,
    createdAt: "2026-01-01T00:00:00.000Z",
    credits: [{ artistId: index % 2 === 0 ? "even" : "odd" }],
  }));
}

function resolverFor(items: readonly ContextTrack[]): ContextResolver {
  return (context, startedAt) => referencedContextTrackIds(items, context, startedAt);
}

const at = new Date("2026-06-01T00:00:00.000Z");
const library20 = library(20);
const resolve = resolverFor(library20);
const fixed = () => 0.42;

/** Reconstructs a `SharedQueue` from a JSON round-tripped wire payload as another device would. */
const elsewhere = (shared: SharedQueue, by: ContextResolver = resolve) =>
  sharedQueueFromWire(JSON.parse(JSON.stringify(shared.wire)) as SharedQueue["wire"], by);

describe("referenced contexts", () => {
  it("share no tracks, and play from the clicked track on", () => {
    const shared = startSharedQueue(
      { context: { kind: "library", id: null } },
      { index: 3, trackId: "t00003" as TrackId },
      { shuffle: false, resolve, now: at },
    );
    expect(shared.wire.trackIds).toBeNull();
    expect(now(shared)).toBe("t00003");
    const next = nextSharedQueue(shared, { repeat: "off", shuffle: false, resolve }).shared;
    expect(now(next)).toBe("t00004");
  });

  it("hold a library of tens of thousands of tracks in a small state", () => {
    const big = library(23_000);
    const shared = startSharedQueue(
      { context: { kind: "library", id: null } },
      { index: 22_000 },
      { shuffle: true, resolve: resolverFor(big), now: at },
    );
    expect(shared.queue.entries).toHaveLength(23_000);
    expect(JSON.stringify(shared.wire).length).toBeLessThan(500);
    expect(tracks(elsewhere(shared, resolverFor(big)).queue)).toEqual(tracks(shared.queue));
  });

  it("build an artist's tracks", () => {
    expect(
      referencedContextTrackIds(library20, { kind: "artist", id: "odd" }, at.toISOString()),
    ).toEqual(library20.filter((_, index) => index % 2 === 1).map(({ id }) => id));
  });

  it("include album primary tracks and performing credits for an artist, but not non-performing credits", () => {
    const tracksWithRoles: ContextTrack[] = [
      {
        id: "t-album",
        albumId: "a1",
        discNumber: 1,
        trackNumber: 1,
        albumPrimaryArtistIds: ["artist-a"],
        credits: [{ artistId: "artist-b", role: "primary" }],
      },
      {
        id: "t-featured",
        albumId: "a2",
        discNumber: 1,
        trackNumber: 1,
        albumPrimaryArtistIds: ["artist-b"],
        credits: [
          { artistId: "artist-b", role: "primary" },
          { artistId: "artist-a", role: "featured" },
        ],
      },
      {
        id: "t-composed",
        albumId: "a2",
        discNumber: 1,
        trackNumber: 2,
        albumPrimaryArtistIds: ["artist-b"],
        credits: [
          { artistId: "artist-b", role: "primary" },
          { artistId: "artist-a", role: "composer" },
        ],
      },
    ];
    expect(
      referencedContextTrackIds(
        tracksWithRoles,
        { kind: "artist", id: "artist-a" },
        at.toISOString(),
      ),
    ).toEqual(["t-album", "t-featured"]);
  });

  it("leave out tracks added after they started", () => {
    const later = [...library20, { ...library20[0], id: "new", createdAt: "2026-07-01T00:00:00Z" }];
    expect(
      referencedContextTrackIds(later, { kind: "library", id: null }, at.toISOString()),
    ).not.toContain("new");
  });

  it("start no earlier than the newest track, and keep tracks without a date", () => {
    const ahead = [
      ...library20,
      { ...library20[0], id: "ahead", createdAt: "2026-07-01T00:00:00Z" },
    ];
    const undated = [...library20, { ...library20[0], id: "undated", createdAt: "Just now" }];
    const context = { kind: "library", id: null } as const;
    expect(referencedContextTrackIds(ahead, context, contextStartTime(ahead, at))).toContain(
      "ahead",
    );
    expect(referencedContextTrackIds(undated, context, at.toISOString())).toContain("undated");
  });

  it("order tracks the same whatever order the library lists them in", () => {
    const context = { kind: "library", id: null } as const;
    expect(referencedContextTrackIds(library20.toReversed(), context, at.toISOString())).toEqual(
      referencedContextTrackIds(library20, context, at.toISOString()),
    );
  });

  it("keep the current track when the library lost an earlier one", () => {
    const shared = startSharedQueue(
      { context: { kind: "library", id: null } },
      { index: 5 },
      { shuffle: false, resolve, now: at },
    );
    const smaller = resolverFor(library20.filter(({ id }) => id !== "t00001"));
    expect(now(elsewhere(shared, smaller))).toBe("t00005");
  });
});

describe("replaying edits", () => {
  function edited(): SharedQueue {
    let shared = startSharedQueue(
      { context: { kind: "artist", id: "even" } },
      { index: 2 },
      { shuffle: false, resolve, now: at },
    );
    const step = (next: SharedQueue | null) => {
      expect(next).not.toBeNull();
      shared = next as SharedQueue;
    };
    step(editSharedQueue(shared, { type: "enqueue", trackIds: ["x" as TrackId], next: true }));
    step(editSharedQueue(shared, { type: "shuffle", on: true }, fixed));
    step(editSharedQueue(shared, { type: "move", entryId: 9, to: 4 }));
    step(removeFromSharedQueue(shared, [7])?.shared ?? null);
    shared = nextSharedQueue(shared, { repeat: "all", shuffle: true, resolve }).shared;
    step(editSharedQueue(shared, { type: "shuffle", on: false }, fixed));
    return shared;
  }

  it("builds the same queue, with the same entry ids, on another device", () => {
    const shared = edited();
    const rebuilt = elsewhere(shared);
    expect(rebuilt.queue.entries).toEqual(shared.queue.entries);
    expect(rebuilt.queue.current).toBe(shared.queue.current);
  });

  it("replays only new edits when it has the earlier queue", () => {
    const shared = edited();
    const before = elsewhere(shared);
    const after = editSharedQueue(shared, { type: "clear" }) as SharedQueue;
    const incremental = sharedQueueFromWire(after.wire, resolve, before);
    expect(incremental.queue.entries).toEqual(elsewhere(after).queue.entries);
  });

  it("follows the current entry as playback moves", () => {
    const shared = startSharedQueue(
      { context: null, trackIds: ["a", "b", "c"] as TrackId[] },
      { index: 0 },
      { shuffle: false, resolve, now: at },
    );
    const skipped = skipSharedQueue(shared, 2) as SharedQueue;
    expect(now(elsewhere(skipped))).toBe("c");
    expect(now(elsewhere(previousSharedQueue(skipped) as SharedQueue))).toBe("b");
  });

  it("starts over when the edits fill up", () => {
    let shared = startSharedQueue(
      { context: null, trackIds: ["a", "b"] as TrackId[] },
      { index: 1 },
      { shuffle: false, resolve, now: at },
    );
    shared = {
      ...shared,
      wire: {
        ...shared.wire,
        ops: Array.from({ length: MAX_QUEUE_OPS }, () => ({ type: "clear", at: null }) as const),
      },
    };
    expect(editSharedQueue(shared, { type: "clear" })).toBeNull();
    const { shared: next, ended } = nextSharedQueue(shared, {
      repeat: "off",
      shuffle: false,
      resolve,
    });
    expect(ended).toBe(true);
    expect(next.wire.ops).toEqual([]);
    expect(now(elsewhere(next))).toBe("a");
  });

  it("produces the same shuffled next pass on every device", () => {
    const shared = startSharedQueue(
      { context: null, trackIds: ["a", "b", "c", "d"] as TrackId[] },
      { index: 3 },
      { shuffle: false, resolve, now: at },
    );
    const local = nextSharedQueue(shared, {
      repeat: "all",
      shuffle: true,
      resolve,
    }).shared;
    const mirror = nextSharedQueue(elsewhere(shared), {
      repeat: "all",
      shuffle: true,
      resolve,
    }).shared;
    expect(tracks(mirror.queue)).toEqual(tracks(local.queue));
  });
});

describe("upcomingEntries", () => {
  it("returns the same prefix with limit as slicing the full upcoming list", () => {
    const missing = new Set(["t00004", "t00005", "t00019"]);
    const has = (trackId: string) => !missing.has(trackId);
    for (const shuffle of [false, true]) {
      for (const repeat of ["off", "all", "one"] as const) {
        const options = {
          repeat,
          shuffle,
          resolve,
          has,
        };
        let shared = startSharedQueue(
          {
            context: {
              kind: "library",
              id: null,
            },
          },
          {
            index: 0,
          },
          {
            shuffle,
            resolve,
            now: at,
            random: fixed,
          },
        );
        shared = editSharedQueue(shared, {
          type: "enqueue",
          trackIds: ["t00007" as TrackId],
          next: true,
        })!;
        for (let step = 0; step < shared.queue.entries.length; step++) {
          const all = upcomingEntries(shared, options);
          for (const limit of [0, 1, 3, 30]) {
            expect(
              upcomingEntries(shared, {
                ...options,
                limit,
              }),
            ).toEqual(all.slice(0, limit));
          }
          shared = nextSharedQueue(shared, options).shared;
        }
      }
    }
  });

  it("stops scanning early when limit is satisfied in a large queue", () => {
    const items = library(20_000);
    const by = resolverFor(items);
    const shared = startSharedQueue(
      {
        context: {
          kind: "library",
          id: null,
        },
      },
      {
        index: 0,
      },
      {
        shuffle: false,
        resolve: by,
        now: at,
      },
    );
    let asked = 0;
    const has = () => {
      asked++;
      return true;
    };
    upcomingEntries(shared, {
      repeat: "all",
      shuffle: false,
      resolve: by,
      has,
      limit: 3,
    });
    expect(asked).toBe(3);
  });
});
