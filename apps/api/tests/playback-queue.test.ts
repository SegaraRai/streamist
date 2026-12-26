import { randomUUIDv7 } from "node:crypto";

import { LibraryCommandReceiptSchema } from "@streamist/core/management";
import {
  queuePage,
  referencedContextTrackIds,
  sharedQueueFromWire,
  startSharedQueue,
  type ContextResolver,
} from "@streamist/core/playback";
import type { TrackId } from "@streamist/core/primitives";
import { expect, it, vi } from "vite-plus/test";

import type { LibraryCaller } from "../src/library/types.ts";
import { createTrack, data, openLibrary } from "./library-fixtures.ts";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class {
    readonly ctx: DurableObjectState;
    constructor(ctx: DurableObjectState) {
      this.ctx = ctx;
    }
  },
}));

it("builds a library-wide queue on the server as the devices do, and pages it", async () => {
  const { db, library } = await openLibrary();
  try {
    const userId = randomUUIDv7();
    const caller: LibraryCaller = {
      userId,
      ownerName: "Owner",
      profileId: null,
      mediaOrigin: null,
    };
    let revision = 0;
    const apply = (command: unknown) => {
      const receipt = LibraryCommandReceiptSchema.parse(
        data(
          library.execute(caller, {
            commandId: randomUUIDv7(),
            userId,
            baseRevision: revision,
            createdAt: new Date().toISOString(),
            command,
          }),
        ),
      );
      revision = receipt.revision;
    };
    const artistId = randomUUIDv7();
    const albumId = randomUUIDv7();
    apply({ type: "artist.create", artistId, name: "Artist" });
    apply({
      type: "album.create",
      albumId,
      title: "Album",
      credits: [{ artistId, role: "primary" }],
    });
    const trackIds = Array.from({ length: 5 }, () => randomUUIDv7());
    for (const id of trackIds) {
      revision = createTrack(library, { userId, revision, track: { id, albumId, artistId } });
    }

    const tracks = library.contextTracks(caller);
    expect(tracks.map(({ id }) => id).toSorted()).toEqual(trackIds.toSorted());
    const resolve: ContextResolver = (context, startedAt) =>
      referencedContextTrackIds(tracks, context, startedAt);
    const order = resolve(
      { kind: "library", id: null },
      new Date(Date.now() + 60_000).toISOString(),
    );

    // A device starts the whole library at its third track; the server reads the same queue.
    const playing = startSharedQueue(
      { context: { kind: "library", id: null } },
      { index: 2, trackId: order[2] as TrackId },
      { shuffle: false, resolve, startedAt: new Date(Date.now() + 60_000).toISOString() },
    );
    const page = queuePage(sharedQueueFromWire(playing.wire, resolve), { limit: 2 });
    expect(page).toMatchObject({ total: 5, currentIndex: 2, offset: 2 });
    expect(page.entries.map(({ trackId }) => trackId)).toEqual(order.slice(2, 4));
    expect(
      queuePage(sharedQueueFromWire(playing.wire, resolve), { offset: 4, limit: 10 }).entries,
    ).toHaveLength(1);
  } finally {
    db.close();
  }
});
