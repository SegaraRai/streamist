import { randomUUIDv7 } from "node:crypto";

import { TRASH_RESTORE_REQUIRES } from "@streamist/core/maintenance";
import { LibraryCommandReceiptSchema } from "@streamist/core/management";
import { expect, it, vi } from "vite-plus/test";

import { activeEntities } from "../src/library/entities.ts";
import { purgeTrash } from "../src/library/trash.ts";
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

/** A library with an album of `trackCount` tracks, a playlist of them and a tag on the first. */
async function openTrashLibrary(trackCount = 3) {
  const opened = await openLibrary();
  const { library } = opened;
  const userId = randomUUIDv7();
  const caller: LibraryCaller = {
    userId,
    ownerName: "Owner",
    profileId: null,
    mediaOrigin: null,
  };
  let revision = 0;
  const apply = (command: unknown, baseRevision = revision) => {
    const commandId = randomUUIDv7();
    const receipt = LibraryCommandReceiptSchema.parse(
      data(
        library.execute(caller, {
          commandId,
          userId,
          baseRevision,
          createdAt: new Date().toISOString(),
          command,
        }),
      ),
    );
    expect(receipt).toMatchObject({
      outcome: "applied",
    });
    revision = receipt.revision;
    return commandId;
  };
  const artistId = randomUUIDv7();
  const albumId = randomUUIDv7();
  const tagId = randomUUIDv7();
  const playlistId = randomUUIDv7();
  const tracks = Array.from({ length: trackCount }, () => randomUUIDv7()) as [
    string,
    string,
    string,
    ...string[],
  ];
  apply({ type: "artist.create", artistId, name: "Artist" });
  apply({ type: "tag.create", tagId, name: "Favourite" });
  apply({
    type: "album.create",
    albumId,
    title: "Album",
    credits: [{ artistId, role: "primary" }],
  });
  for (const [index, id] of tracks.entries()) {
    revision = createTrack(library, {
      userId,
      revision,
      track: { id, albumId, artistId, ...(index === 0 ? { tagIds: [tagId] } : {}) },
    });
  }
  apply({ type: "playlist.create", playlistId, title: "Mix", trackIds: [...tracks] });
  const live = () => activeEntities(library);
  const find = (entityType: string, id: string) =>
    live().find((entity) => entity.entityType === entityType && entity.id === id);
  const playlistTracks = () => {
    const playlist = find("playlist", playlistId);
    return playlist?.entityType === "playlist" ? playlist.entries.map((e) => e.trackId) : [];
  };
  const restore = (trashId: string) => {
    const result = library.restoreTrash(caller, trashId);
    if (result.ok) {
      revision = result.data.revision;
    }
    return result;
  };
  return {
    ...opened,
    caller,
    apply,
    restore,
    find,
    playlistTracks,
    ids: { artistId, albumId, tagId, playlistId, tracks },
  };
}

it("restores a deleted track to its original positions in surviving playlists", async () => {
  const { db, library, caller, apply, restore, find, playlistTracks, ids } =
    await openTrashLibrary();
  try {
    const trashId = apply({
      type: "track.delete",
      trackId: ids.tracks[1],
    });
    expect(find("track", ids.tracks[1])).toBeUndefined();
    expect(playlistTracks()).toEqual([ids.tracks[0], ids.tracks[2]]);
    expect(data(library.trash(caller)).entries).toEqual([
      expect.objectContaining({
        id: trashId,
        kind: "track",
        name: ids.tracks[1],
        trackCount: 1,
      }),
    ]);

    // The track and its original.
    expect(restore(trashId)).toMatchObject({
      ok: true,
      data: {
        restored: 2,
      },
    });
    expect(find("track", ids.tracks[1])).toBeDefined();
    expect(playlistTracks()).toEqual([...ids.tracks]);
    expect(data(library.trash(caller)).entries).toEqual([]);
    expect(restore(trashId)).toMatchObject({
      ok: false,
      status: 404,
    });
  } finally {
    db.close();
  }
});

it("requires restoring a deleted parent album before restoring its previously deleted track", async () => {
  const { db, apply, restore, find, playlistTracks, ids } = await openTrashLibrary();
  try {
    const trackDeletion = apply({ type: "track.delete", trackId: ids.tracks[0] });
    const albumDeletion = apply({ type: "album.delete", albumId: ids.albumId });
    expect(find("album", ids.albumId)).toBeUndefined();
    expect(playlistTracks()).toEqual([]);

    expect(restore(trackDeletion)).toMatchObject({
      ok: false,
      status: 409,
      code: TRASH_RESTORE_REQUIRES,
      requires: [albumDeletion],
    });
    expect(restore(albumDeletion)).toMatchObject({ ok: true });
    expect(playlistTracks()).toEqual([ids.tracks[1], ids.tracks[2]]);
    expect(restore(trackDeletion)).toMatchObject({ ok: true });
    expect(playlistTracks()).toEqual([...ids.tracks]);
    // The track keeps its tag.
    expect(find("track", ids.tracks[0])).toMatchObject({ tagIds: [ids.tagId] });
  } finally {
    db.close();
  }
});

it("restores a track to the album and the artist its own were merged into", async () => {
  const { db, apply, restore, find, ids } = await openTrashLibrary();
  try {
    const [artistId, finalArtistId, albumId] = [randomUUIDv7(), randomUUIDv7(), randomUUIDv7()];
    apply({
      type: "artist.create",
      artistId,
      name: "Other",
    });
    apply({
      type: "artist.create",
      artistId: finalArtistId,
      name: "Final",
    });
    apply({
      type: "album.create",
      albumId,
      title: "Edition",
      credits: [{ artistId, role: "primary" }],
    });
    // Both artists end up as one, which is then credited once.
    apply({
      type: "track.update",
      trackId: ids.tracks[0],
      patch: { credits: [{ artistId: ids.artistId }, { artistId }] },
    });
    const track = apply({ type: "track.delete", trackId: ids.tracks[0] });
    const album = apply({ type: "album.delete", albumId: ids.albumId });
    expect(restore(track)).toMatchObject({ ok: false, code: TRASH_RESTORE_REQUIRES });

    // The artist left with the album, so the album comes back before it is merged away.
    expect(restore(album)).toMatchObject({ ok: true });
    apply({ type: "artist.merge", sourceArtistId: ids.artistId, targetArtistId: artistId });
    apply({ type: "artist.merge", sourceArtistId: artistId, targetArtistId: finalArtistId });
    apply({
      type: "album.merge",
      sourceAlbumId: ids.albumId,
      targetAlbumId: albumId,
      discNumbers: [{ from: 1, to: 3 }],
    });
    expect(restore(track)).toMatchObject({ ok: true });
    expect(find("track", ids.tracks[0])).toMatchObject({
      albumId,
      discNumber: 3,
      credits: [{ artistId: finalArtistId, role: "primary" }],
    });
  } finally {
    db.close();
  }
});

it("restores an album whose artist was merged", async () => {
  const { db, apply, restore, find, ids } = await openTrashLibrary();
  try {
    const targetArtistId = randomUUIDv7();
    apply({ type: "artist.create", artistId: targetArtistId, name: "Target" });
    apply({ type: "artist.update", artistId: ids.artistId, patch: { description: "Kept" } });
    const trashId = apply({ type: "album.delete", albumId: ids.albumId });
    apply({ type: "artist.merge", sourceArtistId: ids.artistId, targetArtistId });
    expect(restore(trashId)).toMatchObject({ ok: true });
    for (const [type, id] of [
      ["album", ids.albumId],
      ["track", ids.tracks[0]],
    ] as const) {
      expect(find(type, id)).toMatchObject({ credits: [{ artistId: targetArtistId }] });
    }
  } finally {
    db.close();
  }
});

it("restores a deleted tag and re-attaches it to previously tagged entities", async () => {
  const { db, apply, restore, find, ids } = await openTrashLibrary();
  try {
    const trashId = apply({
      type: "tag.delete",
      tagId: ids.tagId,
    });
    expect(find("track", ids.tracks[0])).toMatchObject({ tagIds: [] });
    expect(restore(trashId)).toMatchObject({ ok: true });
    expect(find("tag", ids.tagId)).toBeDefined();
    expect(find("track", ids.tracks[0])).toMatchObject({ tagIds: [ids.tagId] });
  } finally {
    db.close();
  }
});

it("restores a playlist excluding tracks deleted after the playlist was trashed", async () => {
  const { db, apply, restore, playlistTracks, ids } = await openTrashLibrary();
  try {
    const trashId = apply({
      type: "playlist.delete",
      playlistId: ids.playlistId,
    });
    apply({
      type: "track.delete",
      trackId: ids.tracks[2],
    });
    expect(restore(trashId)).toMatchObject({ ok: true });
    expect(playlistTracks()).toEqual([ids.tracks[0], ids.tracks[1]]);
  } finally {
    db.close();
  }
});

it("cannot restore a deletion once it is purged", async () => {
  const { db, library, caller, apply, restore, ids } = await openTrashLibrary();
  try {
    const kept = apply({
      type: "track.delete",
      trackId: ids.tracks[0],
    });
    const due = apply({
      type: "track.delete",
      trackId: ids.tracks[1],
    });
    db.prepare("UPDATE trash SET purge_at = ? WHERE trash_id = ?").run(Date.now() - 1, due);
    expect(data(library.trash(caller)).entries.map(({ id }) => id)).toEqual([kept]);
    expect(restore(due)).toMatchObject({ ok: false, status: 404 });
    expect(purgeTrash(library, { dueBy: Date.now() })).toBe(1);

    expect(await library.purgeTrash(caller, kept)).toMatchObject({ ok: true, data: { purged: 1 } });
    expect(restore(kept)).toMatchObject({ ok: false, status: 404 });
    expect(await library.purgeTrash(caller, kept)).toMatchObject({ ok: false, status: 404 });
  } finally {
    db.close();
  }
});

it("blocks managed profiles from listing, creating, or purging trash entries", async () => {
  const { db, library, caller, apply, ids } = await openTrashLibrary();
  try {
    apply({ type: "track.delete", trackId: ids.tracks[0] });
    const profile = data(
      library.createProfile(caller, { name: "Kids", defaultVisibility: "hidden" }),
    );
    const managed = { ...caller, profileId: profile.id };
    expect(library.trash(managed)).toMatchObject({ ok: false, status: 403 });
    expect(
      library.execute(managed, {
        commandId: randomUUIDv7(),
        userId: caller.userId,
        baseRevision: library.revision(),
        createdAt: new Date().toISOString(),
        command: {
          type: "track.delete",
          trackId: ids.tracks[1],
        },
      }),
    ).toMatchObject({ ok: false, status: 403 });
    expect(await library.purgeTrash(managed, null)).toMatchObject({ ok: false, status: 403 });
  } finally {
    db.close();
  }
});

it("deletes and restores an album with more tracks than the SQLite parameter limit", async () => {
  const { db, apply, restore, find, playlistTracks, ids } = await openTrashLibrary(120);
  try {
    const trashId = apply({
      type: "album.delete",
      albumId: ids.albumId,
    });
    expect(find("track", ids.tracks[119]!)).toBeUndefined();
    expect(playlistTracks()).toEqual([]);
    data(restore(trashId));
    expect(find("track", ids.tracks[119]!)).toBeDefined();
    expect(playlistTracks()).toEqual(ids.tracks);
  } finally {
    db.close();
  }
});

/** An album of two tracks from two audio files that one CUE sheet cuts, each deleted on its own. */
async function deleteDiscs() {
  const opened = await openTrashLibrary();
  const { library, caller, apply, ids } = opened;
  const cueSheetFileId = randomUUIDv7();
  const [first, second] = [randomUUIDv7(), randomUUIDv7()];
  for (const id of [first, second]) {
    createTrack(library, {
      userId: caller.userId,
      revision: library.revision(),
      track: {
        id,
        albumId: ids.albumId,
        artistId: ids.artistId,
        cueSheetFileId,
      },
    });
  }
  // The library revision advanced outside `apply`, so pass the current revision for subsequent commands.
  const remove = (trackId: string) =>
    apply(
      {
        type: "track.delete",
        trackId,
      },
      library.revision(),
    );
  const deletions = [remove(first), remove(second)] as const;
  expect(opened.find("sourceFile", cueSheetFileId)).toBeUndefined();
  const sheetOf = (trackId: string) => {
    const track = opened.find("track", trackId);
    const file =
      track?.entityType === "track" ? opened.find("sourceFile", track.sourceFileId) : undefined;
    return file?.entityType === "sourceFile" ? file.cueSheetFileId : undefined;
  };
  return {
    ...opened,
    cueSheetFileId,
    first,
    second,
    deletions,
    sheetOf,
  };
}

it("restores a shared CUE sheet when restoring an earlier track deletion first", async () => {
  const { db, restore, find, cueSheetFileId, first, second, deletions, sheetOf } =
    await deleteDiscs();
  try {
    data(restore(deletions[0]));
    expect(sheetOf(first)).toBe(cueSheetFileId);
    expect(find("sourceFile", cueSheetFileId)).toBeDefined();
    data(restore(deletions[1]));
    expect(sheetOf(second)).toBe(cueSheetFileId);
    expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  } finally {
    db.close();
  }
});

it("restores a track with null cueSheetFileId after its shared CUE sheet was purged", async () => {
  const { db, library, restore, first, deletions, sheetOf } = await deleteDiscs();
  try {
    expect(
      purgeTrash(library, {
        ids: [deletions[1]],
      }),
    ).toBe(1);
    data(restore(deletions[0]));
    expect(sheetOf(first)).toBeNull();
    expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  } finally {
    db.close();
  }
});
