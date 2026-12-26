import type { AlbumMergePreview } from "@streamist/core/management";
import { expect, it } from "vite-plus/test";

import { albumMergeLines, trackChange } from "../src/library/previews.ts";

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

it("says in a few words what an edit changes in a track", () => {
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

it("names everything an album merge changes or loses, and nothing it does not", () => {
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
        previousReleaseDate: null,
        releaseDate: year("1999"),
      },
      {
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
    "Tags become Demo, Live, also for the 3 tracks already there.",
    "Release date 1999 is kept on 1 track.",
    "The description of Old is lost.",
    "Lost, as the disc numbers are taken: disc 1 Bonus.",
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
