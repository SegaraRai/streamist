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

it("falls back to planned album metadata when track tags omit fields", () => {
  expect(album()).toEqual({ ...planned, releaseDate: null });
  expect(album(null, { title: "Song" })).toEqual({ ...planned, releaseDate: null });
});

it("selects the majority tag value regardless of track order", () => {
  expect(
    album(
      { album: "Typo", albumArtist: "Other" },
      { album: "Album", albumArtist: "Band", artist: "Guest" },
      { album: "Album", albumArtist: "Band" },
    ),
  ).toMatchObject({ title: "Album", artistNames: ["Band"] });
});

it("credits artists shared by all tracks, falling back to Various Artists", () => {
  expect(album({ artist: "Band" }, { artists: ["Guest", "BAND"] }).artistNames).toEqual(["Band"]);
  expect(album({ artist: "One" }, { artist: "Two" }).artistNames).toEqual(["Various Artists"]);
});
