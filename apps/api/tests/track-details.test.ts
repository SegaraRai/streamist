import { randomUUIDv7 } from "node:crypto";

import {
  PullChangesResponseSchema,
  TrackDetailsResponseSchema,
  TrackFileTagsResponseSchema,
} from "@streamist/core/api";
import { LibraryCommandReceiptSchema } from "@streamist/core/management";
import { expect, it, vi } from "vite-plus/test";

import { libraryEntity } from "../src/library/entities.ts";
import { storeSourceFileTags } from "../src/library/ingest.ts";
import { readSqlExtras } from "../src/library/public-library.ts";
import type { LibraryCaller } from "../src/library/types.ts";
import { audioAnalysis, createTrack, data, openLibrary } from "./library-fixtures.ts";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class {
    readonly ctx: DurableObjectState;
    constructor(ctx: DurableObjectState) {
      this.ctx = ctx;
    }
  },
}));

it("serves lyrics and comments per track instead of in the snapshot", async () => {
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
    async function apply(command: unknown) {
      const response = library.execute(caller, {
        commandId: randomUUIDv7(),
        userId,
        baseRevision: revision,
        createdAt: new Date().toISOString(),
        command,
      });
      const receipt = LibraryCommandReceiptSchema.parse(data(response));
      revision = receipt.revision;
      expect(receipt).toMatchObject({ outcome: "applied" });
    }

    const artistId = randomUUIDv7();
    const albumId = randomUUIDv7();
    const trackId = randomUUIDv7();
    await apply({ type: "artist.create", artistId, name: "Artist" });
    await apply({
      type: "album.create",
      albumId,
      title: "Album",
      credits: [{ artistId, role: "primary" }],
    });
    revision = createTrack(library, {
      userId,
      revision,
      track: { id: trackId, albumId, artistId },
    });
    await apply({
      type: "track.update",
      trackId,
      patch: { comment: "Live take", lyrics: "First line\nSecond line" },
    });

    const snapshot = PullChangesResponseSchema.parse(
      library.sync(caller, {
        after: 0,
      }),
    );
    if (!snapshot.ok) {
      throw new Error(snapshot.error.message);
    }
    const track = snapshot.data.entities.find((entity) => entity.id === trackId);
    expect(track).toBeDefined();
    expect(track).not.toHaveProperty("lyrics");
    expect(track).not.toHaveProperty("comment");
    expect(track).not.toHaveProperty("sourceTags");

    const details = TrackDetailsResponseSchema.parse(library.trackDetails(caller, trackId));
    expect(details).toMatchObject({
      ok: true,
      data: { id: trackId, comment: "Live take", lyrics: "First line\nSecond line" },
    });

    const { signal } = audioAnalysis();
    expect(readSqlExtras(library, [trackId, randomUUIDv7()])).toEqual({
      [trackId]: {
        sha256: null,
        crc32: null,
        track: {
          lyricsKind: "plain",
          hasComment: true,
          sourceTags: null,
          signal,
        },
      },
    });
    await apply({
      type: "track.update",
      trackId,
      patch: { comment: null, lyrics: "[00:01.00]First line\n[00:02.00]Second line" },
    });
    expect(readSqlExtras(library, [trackId])[trackId]?.track).toEqual({
      lyricsKind: "lrc",
      hasComment: false,
      sourceTags: null,
      signal,
    });

    const fileTags = () =>
      TrackFileTagsResponseSchema.parse(library.trackFileTags(caller, trackId));
    expect(fileTags()).toEqual({ ok: true, data: { trackId, tags: [] } });
    const tags = [{ format: "vorbis", key: "ENCODER", value: "Lavf" }];
    storeSourceFileTags(library, libraryEntity(library, "track", trackId)!.sourceFileId, tags);
    expect(fileTags()).toEqual({ ok: true, data: { trackId, tags } });
    expect(library.trackFileTags(caller, randomUUIDv7())).toMatchObject({ ok: false, status: 404 });

    const missing = library.trackDetails(caller, randomUUIDv7());
    expect(missing).toMatchObject({ ok: false, status: 404 });
  } finally {
    db.close();
  }
});
