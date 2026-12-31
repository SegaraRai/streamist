import type { AlbumMergePreview, ArtistSplitPreview } from "@streamist/core/management";
import { expect, it } from "vite-plus/test";

import { albumMergeLines, artistSplitLines, trackChange } from "../src/library/previews.ts";

const names = new Map([
  ["live", "Live"],
  ["demo", "Demo"],
  ["a", "Alice"],
  ["b", "Bob"],
]);
const year = (value: string) => ({
  value: `${value}-01-01`,
  precision: "year" as const,
});

it("summarizes track field changes concisely", () => {
  const change = (before: object, after: object) =>
    trackChange(
      {
        before,
        after,
      },
      names,
    );
  expect(change({}, {})).toBe("no change");
  expect(
    change(
      { tagIds: ["demo"] },
      {
        tagIds: ["live"],
      },
    ),
  ).toBe("+Live, -Demo");
  expect(
    change(
      {
        genre: null,
        releaseDate: year("1999"),
      },
      {
        genre: "Jazz",
        releaseDate: null,
      },
    ),
  ).toBe("genre none → Jazz, released 1999 → none");
  const credits = (...ids: string[]) =>
    ids.map((artistId) => ({
      artistId,
      role: "primary",
    }));
  expect(
    change(
      {
        credits: credits("a"),
      },
      {
        credits: credits("b"),
      },
    ),
  ).toBe("credits Alice → Bob");
  expect(
    change(
      {
        credits: credits("a"),
      },
      {
        credits: [
          ...credits("a"),
          {
            artistId: "b",
            role: "composer",
          },
        ],
      },
    ),
  ).toBe("other credits");
});

it("lists all changes and losses from an album merge and omits unchanged fields", () => {
  const fields = {
    tagIds: ["demo"],
    releaseDate: year("2001"),
    description: "Mine",
    discs: [],
  };
  const preview = {
    revision: 1,
    removedAlbum: {
      ...fields,
      title: "Old",
      description: "Theirs",
      releaseDate: year("1999"),
    },
    retainedAlbum: {
      title: "New",
      trackCount: 3,
      before: fields,
      after: {
        ...fields,
        tagIds: ["demo", "live"],
      },
    },
    lostDiscs: [
      {
        discNumber: 1,
        title: "Bonus",
        catalog: null,
      },
    ],
    tracks: [
      {
        previousDiscNumber: 1,
        discNumber: 2,
        previousReleaseDate: null,
        releaseDate: year("1999"),
      },
      {
        previousDiscNumber: 3,
        discNumber: 3,
        previousReleaseDate: year("1998"),
        releaseDate: year("1998"),
      },
    ],
    images: [
      {
        name: "Front",
        previousRole: "artwork",
        role: null,
      },
      {
        name: "Back",
        previousRole: null,
        role: null,
      },
    ],
    deletedArtists: [{ name: "Guest" }],
  } as unknown as AlbumMergePreview;
  expect(albumMergeLines(preview, names)).toEqual([
    "Merge Old into New, with 2 tracks and 2 images.",
    "Disc 1 becomes disc 2, with 1 track.",
    "Tags become Demo, Live, also for the 3 tracks already there.",
    "Release date 1999 is kept on 1 track.",
    "The description of Old is lost.",
    "Dropped disc metadata (target already defines conflicting values): disc 1 Bonus.",
    "Images that lose their role: Front (artwork).",
    "Deleted, as nothing credits them any more: Guest.",
  ]);
  const plain = {
    ...preview,
    removedAlbum: {
      ...preview.removedAlbum,
      description: "",
    },
    retainedAlbum: {
      ...preview.retainedAlbum,
      after: preview.retainedAlbum.before,
    },
    lostDiscs: [],
    tracks: [],
    images: [],
    deletedArtists: [],
  };
  expect(albumMergeLines(plain, names)).toHaveLength(1);
});

it("lists changed artist lines, name conflicts, and unsplit credits in an artist split preview", () => {
  const lines = (before: string, after: string) => ({
    before: { artistLine: before },
    after: { artistLine: after },
  });
  const preview = {
    sourceArtist: { name: "A & B", deleted: false },
    artists: [
      {
        name: "A",
        created: false,
        addedAliases: ["A & B"],
        conflicts: [],
        leftOutOf: [],
      },
      {
        name: "B",
        created: true,
        addedAliases: [],
        conflicts: [{ id: "b", name: "b" }],
        leftOutOf: [{ role: "composer", albums: 0, tracks: 1 }],
      },
    ],
    creditedAs: [
      { creditedAs: null, albums: 1, tracks: 2, split: true },
      { creditedAs: "A and B", albums: 0, tracks: 1, split: false },
    ],
    albums: [{ title: "Same", ...lines("A & B", "A & B") }],
    tracks: [{ title: "Song", ...lines("A & B", "A, B") }],
  } as unknown as ArtistSplitPreview;
  expect(artistSplitLines(preview)).toEqual([
    "Split A & B into A, B (new), on 1 album and 1 track.",
    "A gets the aliases A & B.",
    "B shares a name or alias with b (b).",
    "B is not added to these credits: composer (0 albums, 1 track).",
    "Song: A & B → A, B",
    'Not split: "A and B" (0 albums, 1 track).',
    "A & B will be kept (still referenced).",
  ]);
});
