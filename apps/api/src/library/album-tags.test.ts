import { SourceTagsSchema } from "@streamist/core/library";
import { expect, it } from "vite-plus/test";
import type { z } from "zod";

import { albumFromTags, type TaggedTrack } from "./album-tags.ts";

const planned = {
  title: "Planned",
  artistNames: ["Unknown Artist"],
};

const album = (...tags: Array<z.input<typeof SourceTagsSchema> | null>) =>
  albumFromTags(
    tags
      .map(
        (sourceTags, index) =>
          ({
            id: String(index),
            discNumber: 1,
            trackNumber: index + 1,
            sourceTags: sourceTags && SourceTagsSchema.parse(sourceTags),
          }) as TaggedTrack,
      )
      .toReversed(),
    planned,
  );

it("keeps what was planned where the tags say nothing", () => {
  expect(album()).toEqual({ ...planned, releaseDate: null });
  expect(album(null, { title: "Song" })).toEqual({ ...planned, releaseDate: null });
});

it("takes what most tracks say, whatever order they come in", () => {
  expect(
    album(
      { album: "Typo", albumArtist: "Other" },
      { album: "Album", albumArtist: "Band", artist: "Guest" },
      { album: "Album", albumArtist: "Band" },
    ),
  ).toMatchObject({ title: "Album", artistNames: ["Band"] });
});

it("credits the artists every track shares, or Various Artists", () => {
  expect(album({ artist: "Band" }, { artists: ["Guest", "BAND"] }).artistNames).toEqual(["Band"]);
  expect(album({ artist: "One" }, { artist: "Two" }).artistNames).toEqual(["Various Artists"]);
});
