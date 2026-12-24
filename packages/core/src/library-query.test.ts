import { describe, expect, it } from "vite-plus/test";

import {
  PublicLibraryEntitySchema,
  collectionTrackIds,
  libraryMatcher,
  parseLibraryQuery,
  searchLibrary,
  searchReadings,
  trackSearchTexts,
  type PublicLibraryEntity,
  type SearchReadings,
} from "./index.ts";

const record = {
  revision: 1,
  createdAt: "2026-07-31T00:00:00.000Z",
  updatedAt: "2026-07-31T00:00:00.000Z",
};
const albumAnalysis = {
  integratedLufs: null,
  truePeakDbtp: null,
  trackCount: 0,
};
const trackAnalysis = {
  algorithm: "streamist-audio-analysis/1",
  integratedLufs: -14,
  truePeakDbtp: -1,
  loudnessRangeLu: 5,
  audibleStartMs: 0,
  audibleEndMs: 1_000,
  mono: false,
};

const id = (suffix: string) => `0198f4ec-7bb9-7000-8000-${suffix.padStart(12, "0")}`;
const parse = (value: unknown): PublicLibraryEntity => PublicLibraryEntitySchema.parse(value);

const artist = parse({
  entityType: "artist",
  id: id("1"),
  name: "Artist",
  artwork: null,
  heroBackground: null,
  ...record,
});
const bgm = parse({ entityType: "tag", id: id("2"), name: "BGM", ...record });
const offVocal = parse({ entityType: "tag", id: id("3"), name: "Off Vocal", ...record });
const album = parse({
  entityType: "album",
  id: id("10"),
  title: "Soundtrack",
  credits: [{ artistId: artist.id, role: "primary" }],
  tagIds: [bgm.id],
  artwork: null,
  analysis: albumAnalysis,
  ...record,
});
const otherAlbum = parse({
  entityType: "album",
  id: id("11"),
  title: "Single",
  credits: [{ artistId: artist.id, role: "primary" }],
  artwork: null,
  analysis: albumAnalysis,
  ...record,
});
const track = (suffix: string, title: string, albumId: string, tagIds: string[] = []) =>
  parse({
    entityType: "track",
    id: id(suffix),
    title,
    albumId,
    credits: [{ artistId: artist.id, role: "primary" }],
    trackNumber: 1,
    durationMs: 1_000,
    tagIds,
    sourceFile: null,
    variants: [],
    analysis: trackAnalysis,
    ...record,
  });
const entities = [
  artist,
  bgm,
  offVocal,
  album,
  otherAlbum,
  track("20", "Opening", album.id),
  track("21", "Song", otherAlbum.id),
  track("22", "Song (Off Vocal)", otherAlbum.id, [offVocal.id]),
];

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

describe("searchLibrary", () => {
  const titles = (query: string) =>
    searchLibrary(entities, query, searchReadings).map(({ title }) => title);

  it("matches albums on their own tags and tracks on inherited tags", () => {
    expect(titles("tag:bgm")).toEqual(["Soundtrack", "Opening"]);
  });

  it("excludes tagged tracks and keeps free text matching", () => {
    expect(titles('song -tag:"off vocal"')).toEqual(["Song"]);
    expect(titles("tag:missing")).toEqual([]);
  });

  it("lists what is written like the query before what is only read like it", () => {
    const library = [
      track("30", "雪の音", album.id),
      track("31", "ユキ", album.id),
      track("32", "Ｓｎｏｗ　Ｆｌａｋｅｓ", album.id),
      track("33", "Snow-Flakes 2", album.id),
    ];
    const found = (query: string, readings: SearchReadings | null) =>
      searchLibrary(library, query, readings).map(({ title }) => title);
    expect(found("ゆき", searchReadings)).toEqual(["ユキ", "雪の音"]);
    expect(found("snow flakes", searchReadings)).toEqual([
      "Ｓｎｏｗ　Ｆｌａｋｅｓ",
      "Snow-Flakes 2",
    ]);
    // What is chosen to be changed must be written like the query.
    expect(found("ゆき", null)).toEqual(["ユキ"]);
    expect(found("snow flakes", null)).toEqual(["Ｓｎｏｗ　Ｆｌａｋｅｓ"]);
  });

  it("finds items by sort names, their artists' included", () => {
    const read = parse({
      ...artist,
      id: id("40"),
      name: "月見里 灯",
      sortName: "やまなし あかり",
    });
    const song = parse({
      ...track("41", "Song", album.id),
      credits: [{ artistId: read.id, role: "primary" }],
    });
    expect(
      searchLibrary([read, song], "ヤマナシアカリ", searchReadings).map(({ id: found }) => found),
    ).toEqual([read.id, song.id]);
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

it("matches the search page's texts with every name of a credit, narrowed by tags", () => {
  const texts = () =>
    trackSearchTexts({
      title: "Night Drive",
      album: "Roads",
      credits: [
        { artistName: "Alice", creditedAs: "A.", role: "primary" },
        { artistName: "Bob", aliases: ["Robert"], role: "composer" },
      ],
    });
  const tags = () => new Set(["live"]);
  for (const query of ["night drive a. roads", "ALICE", "robert", "tag:Live roads", "-tag:demo"]) {
    expect(libraryMatcher(query, null)?.(texts, tags)).toBe(1);
  }
  expect(libraryMatcher("tag:demo roads", null)?.(texts, tags)).toBe(0);
  expect(libraryMatcher("tag:live", null)?.(texts)).toBe(0);
  expect(libraryMatcher("  ", null)).toBeNull();
});
