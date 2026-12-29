import { expect, it } from "vite-plus/test";

import type { CreditRole } from "../library/credits.ts";
import type { LibraryIndex } from "./library-index.ts";
import { selectLibraryPart } from "./views.ts";

const credit = (artistId: string, role: CreditRole) => ({
  artistId,
  role,
});

function album(id: string, credits: ReturnType<typeof credit>[]): LibraryIndex["albums"][number] {
  return {
    id,
    title: id,
    credits,
    tagIds: [],
    createdAt: "2024-01-01T00:00:00.000Z",
  };
}

function track(
  id: string,
  albumId: string,
  credits: ReturnType<typeof credit>[],
): LibraryIndex["tracks"][number] {
  return {
    id,
    title: id,
    albumId,
    credits,
    tagIds: [],
    discNumber: 1,
    trackNumber: 1,
  };
}

const artists = ["singer", "composer", "producer", "nobody"];

const library: LibraryIndex = {
  albums: [
    album("produced", [credit("singer", "primary"), credit("producer", "producer")]),
    album("other", [credit("singer", "primary")]),
  ],
  artists: artists.map((id) => ({
    id,
    name: id,
  })),
  playlists: [],
  tracks: [
    // Credited twice on the track and once on the album, but counted once.
    track("t1", "produced", [
      credit("singer", "primary"),
      credit("producer", "composer"),
      credit("producer", "arranger"),
    ]),
    track("t2", "produced", [credit("singer", "primary"), credit("composer", "composer")]),
    track("t3", "other", [credit("singer", "primary"), credit("composer", "lyricist")]),
  ],
  tags: [],
};

it("counts each track crediting an artist in any role (directly or via album) once", () => {
  const { part } = selectLibraryPart(library, "artists");
  expect(part.creditedTrackCounts).toEqual({
    singer: 3,
    composer: 2,
    producer: 2,
    nobody: 0,
  });
  // Playable track counts exclude non-performing credits.
  expect(part.trackCounts).toEqual({
    singer: 3,
    composer: 0,
    producer: 0,
    nobody: 0,
  });
});

it("counts the tracks and albums of artists that are only named", () => {
  const { part } = selectLibraryPart(library, "tracks");
  expect(part.trackCounts).toEqual({ singer: 3, composer: 0, producer: 0 });
  expect(part.creditedTrackCounts).toEqual({ singer: 3, composer: 2, producer: 2 });
  expect(part.albumCounts).toEqual({
    singer: 2,
    composer: 0,
    producer: 0,
  });
});

it("includes all albums crediting an artist in any role on the artist view with matching counts", () => {
  for (const id of artists) {
    const { part } = selectLibraryPart(library, `collection:${id}`);
    const listed = selectLibraryPart(library, "artists").part;
    expect(part.creditedTrackCounts[id]).toBe(listed.creditedTrackCounts[id]);
    expect(part.trackCounts[id]).toBe(listed.trackCounts[id]);
  }
  const { selection } = selectLibraryPart(library, "collection:producer");
  expect(selection.ids.has("produced")).toBe(true);
  expect(selection.ids.has("t2")).toBe(true);
  expect(selection.ids.has("other")).toBe(false);
});
