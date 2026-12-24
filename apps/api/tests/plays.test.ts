import { randomUUIDv7 } from "node:crypto";

import { LibraryCommandReceiptSchema, PLAY_BATCH, PLAY_PAGE, type Play } from "@streamist/core";
import { beforeEach, expect, it, vi } from "vite-plus/test";

import type { Env } from "../src/env.ts";
import { app } from "../src/index.ts";
import { PlayPageRequestSchema, type ErasedPlays } from "../src/library/plays.ts";
import type { LibraryCaller } from "../src/library/types.ts";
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

it("keeps a play once however often it is sent, without a new library revision", () => {
  const { library, owner, shown } = opened;
  const revision = library.revision();
  const sent = play(shown);
  record(owner, sent);
  record(owner, sent);
  expect(copied(owner).plays).toEqual([sent]);
  expect(library.revision()).toBe(revision);
  expect(data(library.usage()).records.plays).toBe(1);
});

it("copies plays in the order they arrive, not in the order they were played", () => {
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

it("lists a play that moved between devices once, with all it sounded", () => {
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

it("pages through the history, also where plays began at the same time", () => {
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

it("keeps each profile's history apart", () => {
  const { owner, kids, shown } = opened;
  const [mine, theirs] = [play(shown), play(shown)];
  record(owner, mine);
  record(kids, theirs);
  expect(listed(owner)).toEqual([mine.playId]);
  expect(listed(kids)).toEqual([theirs.playId]);
});

it("hides from a managed profile what it played before the track was hidden from it", () => {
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

it("keeps the plays of a deleted track for the owner", () => {
  const { owner, shown, apply } = opened;
  const kept = play(shown, { trackTitle: "As it was" });
  record(owner, kept);
  apply({ type: "track.delete", trackId: shown });
  expect(copied(owner).plays).toEqual([kept]);
  expect(listed(owner)).toEqual([kept.playId]);
});

it("erases one play for good, on the hub and in copies too", async () => {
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

it("erases a period, and drops what a device sends of it later", async () => {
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

it("erases a managed profile's plays with it", () => {
  const { library, db, kids, shown } = opened;
  record(kids, play(shown));
  data(library.changeProfile(kids.profileId, { type: "delete" }));
  // Its device sends the rest later.
  record(kids, play(shown));
  expect(db.prepare("SELECT COUNT(*) AS count FROM plays").get()).toEqual({ count: 0 });
});

/** A request of a browser that is signed in to the opened library's account. */
async function request(method: string, path: string, body?: string) {
  const now = Date.now();
  const row = {
    id: opened.owner.userId,
    username: "owner",
    display_name: "Owner",
    locale: "en",
    created_at: now,
    updated_at: now,
    durable_object_name: "library",
    is_owner: 1,
    session_id: "session",
    last_seen_at: now,
  };
  const statement = {
    bind: () => statement,
    first: async () => row,
    all: async () => ({ results: [row] }),
    run: async () => ({}),
  };
  const bindings = {
    APP_ORIGIN: "https://streamist.example",
    ACCOUNTS: { batch: async () => [], prepare: () => statement },
    LIBRARIES: { getByName: () => opened.library },
  } as unknown as Env;
  const response = await app.request(
    `https://streamist.example/api/plays${path}`,
    {
      method,
      headers: {
        cookie: "streamist_session=token",
        origin: "https://streamist.example",
        "content-type": "application/json",
      },
      ...(body === undefined ? {} : { body }),
    },
    bindings,
  );
  return { status: response.status, body: await response.json<{ data?: unknown }>() };
}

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

// A device sends a refused batch again in parts, and drops the one record that is refused alone,
// only for this status: with another one, a bad record would hold up the rest for good.
it("answers 400 to what is no play, and records nothing of it", async () => {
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

it("answers 400 to an unreadable cursor or purge, and erases nothing", async () => {
  const { owner, shown } = opened;
  const kept = play(shown);
  record(owner, kept);
  expect((await request("GET", "?cursor=nonsense")).status).toBe(400);
  for (const body of ["not JSON", "{}", '{"since":-1}', '{"playId":"a","since":null}']) {
    expect((await request("POST", "/purge", body)).status, body).toBe(400);
  }
  expect(listed(owner)).toEqual([kept.playId]);
});
