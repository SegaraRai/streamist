import { randomUUIDv7 } from "node:crypto";

import { LibraryCommandReceiptSchema } from "@streamist/core/management";
import { PLAY_BATCH, PLAY_PAGE, type Play } from "@streamist/core/playback";
import { beforeEach, expect, it, vi } from "vite-plus/test";

import { PlayPageRequestSchema, type ErasedPlays } from "../src/library/plays.ts";
import type { LibraryCaller } from "../src/library/types.ts";
import { browserRequest } from "./http-fixtures.ts";
import { createTrack, data, openLibrary } from "./library-fixtures.ts";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class {
    readonly ctx: DurableObjectState;
    readonly env: unknown;
    constructor(ctx: DurableObjectState, env: unknown) {
      this.ctx = ctx;
      this.env = env;
    }
  },
  WorkflowEntrypoint: Object,
}));
vi.mock("cloudflare:workflows", () => ({ NonRetryableError: Error }));

const START = { version: "", seq: 0 };
const T = Date.UTC(2026, 11, 1);

let forgotten: { hub: string; erased: ErasedPlays }[];
let opened: Awaited<ReturnType<typeof open>>;

/** A library of two tracks, with a profile that sees everything but the second. */
async function open() {
  forgotten = [];
  const { library, db } = await openLibrary({
    name: "library",
    env: {
      PLAYBACK: {
        getByName: (hub: string) => ({
          forgetHistory: async (erased: ErasedPlays) => {
            forgotten.push({ hub, erased });
          },
          libraryChanged: async () => {},
        }),
      },
    } as never,
  });
  const userId = randomUUIDv7();
  const owner: LibraryCaller = {
    userId,
    ownerName: "Owner",
    profileId: null,
    mediaOrigin: null,
  };
  let revision = 0;
  const apply = (command: unknown) => {
    const receipt = LibraryCommandReceiptSchema.parse(
      data(
        library.execute(owner, {
          commandId: randomUUIDv7(),
          userId,
          baseRevision: library.revision(),
          createdAt: new Date().toISOString(),
          command,
        }),
      ),
    );
    expect(receipt.outcome).toBe("applied");
    revision = receipt.revision;
  };
  const [artistId, albumId, shown, hidden] = [
    randomUUIDv7(),
    randomUUIDv7(),
    randomUUIDv7(),
    randomUUIDv7(),
  ] as const;
  apply({ type: "artist.create", artistId, name: "Artist" });
  apply({
    type: "album.create",
    albumId,
    title: "Album",
    credits: [{ artistId, role: "primary" }],
  });
  for (const id of [shown, hidden]) {
    revision = createTrack(library, { userId, revision, track: { id, albumId, artistId } });
  }
  const profile = data(
    library.createProfile(owner, { name: "Kids", defaultVisibility: "visible" }),
  ) as { id: string };
  const hide = (trackIds: string[]) =>
    data(
      library.changeProfile(profile.id, {
        type: "replaceRules",
        body: {
          rules: trackIds.map((subjectId) => ({
            subjectType: "track",
            subjectId,
            effect: "exclude",
          })),
        },
      }),
    );
  return {
    library,
    db,
    owner,
    kids: { ...owner, profileId: profile.id },
    shown,
    hidden,
    hide,
    apply,
  };
}

const play = (trackId: string, extra: Partial<Play> = {}): Play =>
  ({
    id: randomUUIDv7(),
    playId: randomUUIDv7(),
    trackId,
    albumId: null,
    trackTitle: "Title",
    artistName: "Artist",
    albumTitle: "Album",
    startedAt: T,
    utcOffsetMinutes: 540,
    endedAt: T + 1_000,
    listenedMs: 1_000,
    endPositionMs: 1_000,
    durationMs: 1_000,
    startReason: "selected",
    endReason: "finished",
    userQueued: false,
    shuffled: true,
    contextKind: null,
    contextId: null,
    deviceId: randomUUIDv7(),
    deviceKind: "web",
    ...extra,
  }) as Play;

const record = (caller: LibraryCaller, ...plays: Play[]) =>
  data(opened.library.recordPlays(caller, plays));
const listed = (caller: LibraryCaller) =>
  data(opened.library.plays(caller, undefined)).plays.map(({ playId }) => playId);
const copied = (caller: LibraryCaller, from = START) => opened.library.playsAfter(caller, from);

beforeEach(async () => {
  opened = await open();
});

it("deduplicates repeated play submissions without bumping the library revision", () => {
  const { library, owner, shown } = opened;
  const revision = library.revision();
  const sent = play(shown);
  record(owner, sent);
  record(owner, sent);
  expect(copied(owner).plays).toEqual([sent]);
  expect(library.revision()).toBe(revision);
  expect(data(library.usage()).records.plays).toBe(1);
});

it("clamps play timestamps from devices with skewed clocks to valid bounds", () => {
  vi.useFakeTimers({ now: T, toFake: ["Date"] });
  try {
    const { owner, shown } = opened;
    const day = 24 * 60 * 60 * 1_000;
    const times = (startedAt: number, endedAt: number) => {
      const sent = play(shown, {
        startedAt,
        endedAt,
      });
      record(owner, sent);
      const kept = copied(owner).plays.find(({ id }) => id === sent.id)!;
      return [kept.startedAt - T, kept.endedAt - T];
    };
    // A little ahead is common, and left alone.
    expect(times(T + 60_000, T + 90_000)).toEqual([60_000, 90_000]);
    expect(times(T - 1_000, T - 5_000)).toEqual([-1_000, -1_000]);
    expect(times(T + 30 * day, T + 30 * day + 5_000)).toEqual([-5_000, 0]);
    expect(times(T - 1_000, Date.UTC(9_999, 0, 1))).toEqual([-1_000, day]);
    expect(times(T + 30 * day, Date.UTC(9_999, 0, 1))).toEqual([-day, 0]);
  } finally {
    vi.useRealTimers();
  }
});

it("syncs plays in arrival order rather than playback timestamp order", () => {
  const { owner, shown } = opened;
  record(owner, play(shown, { startedAt: T + 10 }));
  const { cursor } = copied(owner);
  // Played earlier, on a device that was offline.
  const late = play(shown, { startedAt: T });
  record(owner, late);
  const step = copied(owner, cursor);
  expect(step).toMatchObject({ restart: false, more: false });
  expect(step.plays).toEqual([late]);
});

it("merges transferred play segments into one history entry with summed listened duration", () => {
  const { library, owner, shown } = opened;
  const playId = randomUUIDv7();
  record(
    owner,
    play(shown, { playId, startedAt: T + 5, listenedMs: 700 }),
    play(shown, { playId, startedAt: T, listenedMs: 300 }),
  );
  expect(data(library.plays(owner, undefined)).plays).toEqual([
    expect.objectContaining({ playId, startedAt: T, listenedMs: 1_000 }),
  ]);
});

it("paginates play history cleanly including plays with identical timestamps", () => {
  const { library, owner, shown } = opened;
  const plays = Array.from({ length: PLAY_PAGE + 10 }, () => play(shown));
  record(owner, ...plays);
  const first = data(library.plays(owner, undefined));
  expect(first.plays).toHaveLength(PLAY_PAGE);
  const second = data(
    library.plays(owner, PlayPageRequestSchema.parse({ cursor: first.nextCursor }).cursor),
  );
  expect(second.plays).toHaveLength(10);
  expect(second.nextCursor).toBeNull();
  expect(new Set([...first.plays, ...second.plays].map(({ playId }) => playId)).size).toBe(
    PLAY_PAGE + 10,
  );
});

it("isolates play history per profile", () => {
  const { owner, kids, shown } = opened;
  const [mine, theirs] = [play(shown), play(shown)];
  record(owner, mine);
  record(kids, theirs);
  expect(listed(owner)).toEqual([mine.playId]);
  expect(listed(kids)).toEqual([theirs.playId]);
});

it("hides previously played tracks from a managed profile after they are excluded", () => {
  const { kids, shown, hidden, hide } = opened;
  const [seen, secret] = [play(shown, { startedAt: T + 1 }), play(hidden)];
  record(kids, seen, secret);
  const { cursor } = copied(kids);
  expect(listed(kids)).toEqual([seen.playId, secret.playId]);
  hide([hidden]);
  expect(listed(kids)).toEqual([seen.playId]);
  // A copy made earlier holds the hidden title, so it starts over.
  const step = copied(kids, cursor);
  expect(step.restart).toBe(true);
  expect(step.plays).toEqual([seen]);
  hide([]);
  expect(copied(kids, step.cursor)).toMatchObject({ restart: true, plays: [seen, secret] });
});

it("retains play history of deleted tracks for the owner", () => {
  const { owner, shown, apply } = opened;
  const kept = play(shown, { trackTitle: "As it was" });
  record(owner, kept);
  apply({ type: "track.delete", trackId: shown });
  expect(copied(owner).plays).toEqual([kept]);
  expect(listed(owner)).toEqual([kept.playId]);
});

it("permanently purges a single play from history, playback hub, and sandbox copies", async () => {
  const { library, owner, shown } = opened;
  const [gone, stays] = [play(shown), play(shown, { startedAt: T + 1 })];
  record(owner, gone, stays);
  const { cursor } = copied(owner);
  expect(data(await library.purgePlays(owner, { playId: gone.playId }))).toEqual({ purged: 1 });
  expect(copied(owner, cursor)).toMatchObject({ restart: true, plays: [stays] });
  expect(forgotten).toEqual([{ hub: "library", erased: { playIds: [gone.playId], range: null } }]);
  // The answer to the device's first attempt was lost, and it sends the play again.
  record(owner, gone);
  expect(listed(owner)).toEqual([stays.playId]);
});

it("purges plays within a time range and ignores late uploads from that range", async () => {
  const { library, owner, kids, shown } = opened;
  const now = Date.now();
  const [old, recent, theirs] = [
    play(shown, { startedAt: now - 10_000 }),
    play(shown, { startedAt: now - 1_000 }),
    play(shown, { startedAt: now - 1_000 }),
  ];
  record(owner, old, recent);
  record(kids, theirs);
  expect(data(await library.purgePlays(owner, { since: now - 5_000 }))).toEqual({ purged: 1 });
  expect(listed(owner)).toEqual([old.playId]);
  expect(listed(kids)).toEqual([theirs.playId]);

  record(owner, play(shown, { startedAt: now - 2_000 }));
  expect(listed(owner)).toEqual([old.playId]);
  const later = play(shown, { startedAt: Date.now() + 60_000 });
  record(owner, later);
  expect(listed(owner)).toEqual([later.playId, old.playId]);

  // All of it: also what a clock that was ahead dated to come.
  expect(data(await library.purgePlays(owner, { since: null }))).toEqual({ purged: 2 });
  expect(listed(owner)).toEqual([]);
});

it("deletes a managed profile's play history when the profile is deleted", () => {
  const { library, db, kids, shown } = opened;
  record(kids, play(shown));
  data(library.changeProfile(kids.profileId, { type: "delete" }));
  // Its device sends the rest later.
  record(kids, play(shown));
  expect(db.prepare("SELECT COUNT(*) AS count FROM plays").get()).toEqual({ count: 0 });
});

const request = (method: string, path: string, body?: string) =>
  browserRequest(
    {
      userId: opened.owner.userId,
      library: opened.library,
    },
    method,
    `/plays${path}`,
    body === undefined ? {} : { body },
  );

it("records, lists and erases plays over HTTP", async () => {
  const { owner, shown } = opened;
  const sent = Array.from({ length: PLAY_PAGE + 1 }, (_, index) =>
    play(shown, { startedAt: T + index }),
  );
  const recorded = await request("POST", "", JSON.stringify({ plays: sent }));
  expect(recorded).toEqual({ status: 200, body: { ok: true, data: null } });
  const first = (await request("GET", "")).body.data as { nextCursor: string };
  const second = await request("GET", `?cursor=${encodeURIComponent(first.nextCursor)}`);
  expect(second).toMatchObject({
    status: 200,
    body: { data: { plays: [{ playId: sent[0]!.playId }], nextCursor: null } },
  });
  expect(await request("POST", "/purge", JSON.stringify({ since: null }))).toEqual({
    status: 200,
    body: { ok: true, data: { purged: PLAY_PAGE + 1 } },
  });
  expect(listed(owner)).toEqual([]);
});

// Clients split a 400-rejected batch and drop only the invalid record; other statuses block retries.
it("returns 400 for invalid play payloads without recording any plays", async () => {
  const { owner, shown } = opened;
  const batch = (...plays: unknown[]) => JSON.stringify({ plays });
  for (const body of [
    "not JSON",
    "null",
    "{}",
    batch(),
    batch(play(shown), play(shown, { listenedMs: -1 })),
    batch({ ...play(shown), endReason: "bored" }),
    batch(...Array.from({ length: PLAY_BATCH + 1 }, () => play(shown))),
  ]) {
    expect((await request("POST", "", body)).status, body.slice(0, 80)).toBe(400);
  }
  expect(listed(owner)).toEqual([]);
});

it("returns 400 for invalid pagination cursors or purge payloads without erasing plays", async () => {
  const { owner, shown } = opened;
  const kept = play(shown);
  record(owner, kept);
  expect((await request("GET", "?cursor=nonsense")).status).toBe(400);
  for (const body of ["not JSON", "{}", '{"since":-1}', '{"playId":"a","since":null}']) {
    expect((await request("POST", "/purge", body)).status, body).toBe(400);
  }
  expect(listed(owner)).toEqual([kept.playId]);
});
