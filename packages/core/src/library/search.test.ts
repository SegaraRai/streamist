import { describe, expect, it } from "vite-plus/test";

import { textPreparer } from "../search/matcher.ts";
import {
  collectionTrackIds,
  libraryMatcher,
  parseLibraryQuery,
  trackSearchTexts,
} from "./search.ts";

describe("parseLibraryQuery", () => {
  it("splits tag filters from free text", () => {
    expect(parseLibraryQuery('song tag:BGM -tag:"off  vocal" -tag:ＡＳＭＲ')).toEqual({
      text: "song",
      includeTags: ["bgm"],
      excludeTags: ["off  vocal", "asmr"],
    });
    expect(parseLibraryQuery("hashtag:x")).toEqual({
      text: "hashtag:x",
      includeTags: [],
      excludeTags: [],
    });
  });
});

describe("collectionTrackIds", () => {
  const ordered = (key: string, albumId: string, discNumber: number, trackNumber: number) =>
    ({
      entityType: "track",
      id: key,
      albumId,
      discNumber,
      trackNumber,
      credits: [{ artistId: "ar" }],
    }) as never;

  it("lists tracks in disc and track order", () => {
    const shuffled = [
      ordered("c", "b", 2, 1),
      ordered("a", "a", 1, 2),
      ordered("b", "b", 1, 9),
      ordered("d", "a", 1, 1),
    ];
    expect(collectionTrackIds(shuffled, "album", "b")).toEqual(["b", "c"]);
    expect(collectionTrackIds(shuffled, "artist", "ar")).toEqual(["d", "a", "b", "c"]);
  });
});

it("matches track search texts including all credit names and applies tag filters", () => {
  const texts = () =>
    textPreparer()(
      trackSearchTexts({
        title: "Night Drive",
        album: "Roads",
        credits: [
          { artistName: "Alice", creditedAs: "A.", role: "primary" },
          { artistName: "Bob", aliases: ["Robert"], role: "composer" },
        ],
      }),
    );
  const tags = () => new Set(["live"]);
  for (const query of ["night drive a. roads", "ALICE", "robert", "tag:Live roads", "-tag:demo"]) {
    expect(libraryMatcher(query, [])?.(texts, tags)).toBe(1);
  }
  expect(libraryMatcher("tag:demo roads", [])?.(texts, tags)).toBe(0);
  expect(libraryMatcher("tag:live", [])?.(texts)).toBe(0);
  expect(libraryMatcher("  ", [])).toBeNull();
});
