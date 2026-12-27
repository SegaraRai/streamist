import { randomUUIDv7 } from "node:crypto";

import type { CreditRole } from "@streamist/core/library";
import { RepairReportSchema } from "@streamist/core/maintenance";
import { LibraryCommandReceiptSchema } from "@streamist/core/management";
import { afterEach, expect, it, vi } from "vite-plus/test";

import { activeEntities } from "../src/library/entities.ts";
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
}));

afterEach(() => {
  vi.useRealTimers();
});

/** An album by `main` with two tracks, and a `guest` that nothing credits yet. */
async function openCredits() {
  const { db, library } = await openLibrary();
  const userId = randomUUIDv7();
  const caller: LibraryCaller = { userId, ownerName: "Owner", profileId: null, mediaOrigin: null };
  const apply = (command: unknown) => {
    const commandId = randomUUIDv7();
    const receipt = LibraryCommandReceiptSchema.parse(
      data(
        library.execute(caller, {
          commandId,
          userId,
          baseRevision: library.revision(),
          createdAt: new Date().toISOString(),
          command,
        }),
      ),
    );
    expect(receipt).toMatchObject({ outcome: "applied" });
    return commandId;
  };
  const createArtist = (name: string, extra: object = {}) => {
    const artistId = randomUUIDv7();
    apply({ type: "artist.create", artistId, name, ...extra });
    return artistId;
  };
  const main = createArtist("Main");
  const guest = createArtist("Guest");
  const albumId = randomUUIDv7();
  apply({
    type: "album.create",
    albumId,
    title: "Album",
    credits: [{ artistId: main, role: "primary" }],
  });
  const tracks = [randomUUIDv7(), randomUUIDv7()] as const;
  for (const id of tracks) {
    createTrack(library, {
      userId,
      revision: library.revision(),
      track: { id, albumId, artistId: main },
    });
  }
  const credit = (trackId: string, ...credits: [artistId: string, role: CreditRole][]) =>
    apply({
      type: "track.update",
      trackId,
      patch: {
        credits: credits.map(([artistId, role]) => ({
          artistId,
          role,
        })),
      },
    });
  const has = (artistId: string) => activeEntities(library).some(({ id }) => id === artistId);
  const repair = async (applied: boolean) =>
    RepairReportSchema.parse(data(await library.repair(applied, userId)));
  return {
    db,
    library,
    caller,
    apply,
    createArtist,
    credit,
    has,
    repair,
    main,
    guest,
    tracks,
  };
}

it("deletes an artist when an edit removes its last remaining credit", async () => {
  const { db, credit, has, main, guest, tracks } = await openCredits();
  try {
    credit(tracks[0], [main, "primary"], [guest, "composer"]);
    credit(tracks[1], [main, "primary"], [guest, "arranger"]);
    // Another role on the same track, and a credit elsewhere, keep the artist.
    credit(tracks[0], [main, "primary"], [guest, "lyricist"]);
    expect(has(guest)).toBe(true);
    credit(tracks[0], [main, "primary"]);
    expect(has(guest)).toBe(true);
    credit(tracks[1], [main, "primary"]);
    expect(has(guest)).toBe(false);
    expect(has(main)).toBe(true);
  } finally {
    db.close();
  }
});

it("preserves an artist with user-authored metadata when its last credit is removed", async () => {
  const { db, apply, credit, has, main, guest, tracks } = await openCredits();
  try {
    apply({
      type: "artist.update",
      artistId: guest,
      patch: { sortName: "Guest, The" },
    });
    credit(tracks[0], [main, "primary"], [guest, "composer"]);
    credit(tracks[0], [main, "primary"]);
    expect(has(guest)).toBe(true);
  } finally {
    db.close();
  }
});

it("preserves an artist still referenced by a track in the trash", async () => {
  const { db, library, caller, apply, credit, has, main, guest, tracks } = await openCredits();
  try {
    credit(tracks[0], [main, "primary"], [guest, "composer"]);
    credit(tracks[1], [main, "primary"], [guest, "composer"]);
    const trashId = apply({
      type: "track.delete",
      trackId: tracks[0],
    });
    credit(tracks[1], [main, "primary"]);
    expect(has(guest)).toBe(true);
    data(library.restoreTrash(caller, trashId));
    credit(tracks[0], [main, "primary"]);
    expect(has(guest)).toBe(false);
  } finally {
    db.close();
  }
});

it("reports long-unused artists during dry-run checks and deletes them only on repair", async () => {
  const { db, createArtist, has, repair, main, guest } = await openCredits();
  try {
    // Recently created artists are within the grace period.
    expect(await repair(true)).toMatchObject({ unusedArtists: 0 });
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 8 * 24 * 60 * 60 * 1000 });
    const recent = createArtist("Recent");
    expect(await repair(false)).toMatchObject({ unusedArtists: 1, applied: false });
    expect(has(guest)).toBe(true);
    expect(await repair(true)).toMatchObject({ unusedArtists: 1, applied: true });
    expect([guest, recent, main].map(has)).toEqual([false, true, true]);
    expect(await repair(false)).toMatchObject({ unusedArtists: 0 });
  } finally {
    db.close();
  }
});
