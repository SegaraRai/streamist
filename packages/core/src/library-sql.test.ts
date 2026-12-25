import { describe, expect, it } from "vite-plus/test";

import {
  LIBRARY_SQL_OWNED,
  LIBRARY_SQL_TABLES,
  PublicLibraryEntitySchema,
  libraryQueryError,
  libraryQueryIdColumns,
  librarySqlColumns,
  librarySqlFingerprint,
  librarySqlRows,
  librarySqlSchema,
  librarySqlSchemaDescription,
  librarySqlVersion,
  lyricsKind,
  type LibrarySqlTableName,
  type PublicLibraryEntity,
} from "./index.ts";

const record = {
  revision: 1,
  createdAt: "2026-07-31T00:00:00.000Z",
  updatedAt: "2026-07-31T00:00:00.000Z",
};
const id = (suffix: string) => `0198f4ec-7bb9-7000-8000-${suffix.padStart(12, "0")}`;
const parse = (value: unknown): PublicLibraryEntity => PublicLibraryEntitySchema.parse(value);

const artist = parse({
  entityType: "artist",
  id: id("1"),
  name: "Artist",
  aliases: ["Alias"],
  artwork: null,
  heroBackground: null,
  ...record,
});
const bgm = parse({ entityType: "tag", id: id("2"), name: "BGM", ...record });
const live = parse({ entityType: "tag", id: id("3"), name: "Live", ...record });
const album = parse({
  entityType: "album",
  id: id("10"),
  title: "Soundtrack",
  releaseDate: { value: "1998-01-01", precision: "year" },
  credits: [{ artistId: artist.id, role: "primary" }],
  tagIds: [bgm.id],
  artwork: null,
  analysis: { integratedLufs: -12, truePeakDbtp: -0.5, trackCount: 2 },
  discs: [{ discNumber: 2, title: "Bonus", catalog: "ABCD-2" }],
  ...record,
});
const track = (suffix: string, extra: Record<string, unknown> = {}) =>
  parse({
    entityType: "track",
    id: id(suffix),
    title: `Track ${suffix}`,
    albumId: album.id,
    credits: [
      { artistId: artist.id, role: "primary" },
      { artistId: artist.id, role: "composer", roleLabel: "Music" },
    ],
    trackNumber: Number(suffix),
    durationMs: 60_000,
    sourceFile: null,
    variants: [],
    analysis: {
      algorithm: "streamist-audio-analysis/1",
      integratedLufs: null,
      truePeakDbtp: null,
      loudnessRangeLu: null,
      audibleStartMs: null,
      audibleEndMs: null,
      mono: false,
    },
    ...record,
    ...extra,
  });
const opening = track("20");
const encore = track("21", {
  releaseDate: { value: "2001-05-01", precision: "month" },
  tagIds: [live.id, bgm.id],
});
const playlist = parse({
  entityType: "playlist",
  id: id("30"),
  title: "Mix",
  entries: [
    { id: id("31"), trackId: encore.id },
    { id: id("32"), trackId: opening.id },
  ],
  artwork: null,
  ...record,
});

const image = parse({
  entityType: "image",
  id: id("40"),
  name: "Cover",
  owner: { type: "album", id: album.id },
  role: "artwork",
  width: 600,
  height: 600,
  palette: {
    algorithm: "oklab-kmeans-v1",
    dominant: "#000000",
    accent: "#000000",
    swatches: [{ hex: "#000000", population: 1, x: 0, y: 0, lightness: 0, chroma: 0, hue: 0 }],
  },
  preview: {
    id: id("40"),
    sources: [{ src: "/media/image/x", width: 600, height: 600 }],
    width: 600,
    height: 600,
    palette: {
      algorithm: "oklab-kmeans-v1",
      dominant: "#000000",
      accent: "#000000",
      swatches: [{ hex: "#000000", population: 1, x: 0, y: 0, lightness: 0, chroma: 0, hue: 0 }],
    },
  },
  ...record,
});

describe("library SQL rows", () => {
  it("writes a track's own release date and tags, leaving the album's to the views", () => {
    const rows = librarySqlRows(encore);
    expect(rows.track_rows).toEqual([
      expect.objectContaining({
        id: encore.id,
        album_id: album.id,
        artist_id: artist.id,
        own_release_date: "2001-05-01",
        own_release_precision: "month",
        mono: 0,
      }),
    ]);
    expect(rows.track_tag_rows).toEqual([
      { track_id: encore.id, tag_id: live.id, position: 0 },
      { track_id: encore.id, tag_id: bgm.id, position: 1 },
    ]);
    expect(librarySqlRows(opening).track_rows?.[0]?.own_release_date).toBeNull();
  });

  it("keeps credits, aliases, album years and playlist order", () => {
    expect(librarySqlRows(opening).credits).toEqual([
      expect.objectContaining({ position: 0, role: "primary", role_label: null }),
      expect.objectContaining({ position: 1, role: "composer", role_label: "Music" }),
    ]);
    expect(librarySqlRows(artist).artists?.[0]?.aliases).toBe('["Alias"]');
    expect(librarySqlRows(album).album_rows?.[0]).toMatchObject({
      release_year: 1998,
      integrated_lufs: -12,
    });
    expect(librarySqlRows(playlist).playlist_entries?.map((row) => row.track_id)).toEqual([
      encore.id,
      opening.id,
    ]);
  });

  it("tells the file of a track by its ID, wherever its media is served from", () => {
    const file = {
      filename: "disc.flac",
      mediaType: "audio/flac",
      byteSize: 400,
      kind: "audio",
      audio: { codec: "flac", lossless: true, sampleRate: 96_000, bitDepth: 24, channels: 2 },
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    };
    for (const downloadPath of [
      `/media/source/${id("50")}`,
      `https://music.example/media/source/${id("50")}`,
    ]) {
      const cut = track("22", {
        sourceFile: { ...file, downloadPath },
        cueRange: { trackNumber: 1, startFrame: 0, endFrame: 75 },
      });
      expect(librarySqlRows(cut).track_rows?.[0]).toMatchObject({
        file_id: id("50"),
        codec: "flac",
        lossless: 1,
        sample_rate: 96_000,
        bit_depth: 24,
        cue_split: 1,
        playable: 0,
      });
    }
    expect(librarySqlRows(opening).track_rows?.[0]).toMatchObject({
      file_id: null,
      lossless: null,
      cue_split: 0,
    });
  });

  it("calls lyrics LRC only where the player can follow them", () => {
    expect(lyricsKind(null)).toBeNull();
    expect(lyricsKind(" \n")).toBeNull();
    expect(lyricsKind("First\nSecond")).toBe("plain");
    expect(lyricsKind("[00:01.00]First\n[00:02.00]Second")).toBe("lrc");
    expect(lyricsKind("[00:00.00]First\n[00:00.00]Second")).toBe("plain");
  });

  it("writes every column of a table and only tables the record owns", () => {
    for (const entity of [artist, bgm, album, opening, playlist, image]) {
      const owned = LIBRARY_SQL_OWNED[entity.entityType]!.map(({ table }) => table);
      for (const [table, rows] of Object.entries(librarySqlRows(entity))) {
        expect(owned).toContain(table);
        for (const row of rows) {
          expect(Object.keys(row).toSorted()).toEqual(
            librarySqlColumns(table as LibrarySqlTableName).toSorted(),
          );
        }
      }
    }
  });

  it("describes the views instead of the tables behind them", () => {
    const description = librarySqlSchemaDescription();
    expect(description).toContain("tracks(id,");
    expect(description).toContain("track_tags(track_id");
    expect(description).not.toContain("track_rows");
    expect(librarySqlSchema().at(-1)).toMatch(/^CREATE VIEW track_tags/u);
  });

  it("names the version of the tables by the statements that create them", () => {
    const version = librarySqlVersion();
    expect(librarySqlVersion()).toBe(version);
    const [artists] = LIBRARY_SQL_TABLES;
    const columns = artists.columns as unknown as { name: string; type: string }[];
    columns.push({ name: "added", type: "TEXT" });
    try {
      expect(librarySqlVersion()).not.toBe(version);
    } finally {
      columns.pop();
    }
    expect(librarySqlVersion()).toBe(version);
  });

  it("fingerprints rows by their content", () => {
    expect(librarySqlFingerprint(librarySqlRows(opening))).toBe(
      librarySqlFingerprint(librarySqlRows(track("20"))),
    );
    expect(librarySqlFingerprint(librarySqlRows(opening))).not.toBe(
      librarySqlFingerprint(librarySqlRows(track("20", { title: "Renamed" }))),
    );
  });
});

describe("libraryQueryError", () => {
  it("accepts one SELECT or WITH statement", () => {
    expect(libraryQueryError("SELECT 1")).toBeNull();
    expect(libraryQueryError("  -- note\n with x as (select 1) select * from x;  ")).toBeNull();
    expect(libraryQueryError("SELECT ';' AS semicolon, \"a;b\" FROM [x;y] /* ; */")).toBeNull();
    expect(libraryQueryError("SELECT 'it''s; fine'")).toBeNull();
  });

  it("refuses other statements and more than one", () => {
    expect(libraryQueryError("DELETE FROM tracks")).toMatch(/SELECT or WITH/u);
    expect(libraryQueryError("PRAGMA table_list")).toMatch(/SELECT or WITH/u);
    expect(libraryQueryError("SELECT 1; DROP TABLE tracks")).toMatch(/one statement/u);
    expect(libraryQueryError("SELECT 1;;")).toMatch(/one statement/u);
    expect(libraryQueryError("  ")).toMatch(/empty/u);
    expect(libraryQueryError("SELECT 'open")).toMatch(/not closed/u);
  });

  it("refuses a WITH statement that writes, however it is written", () => {
    expect(libraryQueryError("WITH x AS (SELECT 1) DELETE FROM tracks")).toMatch(/only read/u);
    expect(libraryQueryError("/* a */ wItH x AS (SELECT 1) UPDATE tags SET name = 'x'")).toMatch(
      /only read/u,
    );
    expect(
      libraryQueryError("WITH x AS (SELECT 1) INSERT INTO tags SELECT 'x', 'x', 0, 0"),
    ).toMatch(/only read/u);
    expect(libraryQueryError("WITH x AS (SELECT 1) REPLACE /* c */ INTO tags VALUES (1)")).toMatch(
      /only read/u,
    );
    expect(libraryQueryError("WITH x AS (SELECT 1) SELECT * FROM x; ")).toBeNull();
  });

  it("lets words that only look like writes read", () => {
    expect(libraryQueryError("SELECT replace(title, 'a', 'b') FROM tracks")).toBeNull();
    expect(libraryQueryError("SELECT updated_at, 'DELETE FROM x' AS d FROM tracks")).toBeNull();
    expect(libraryQueryError('SELECT "update" FROM (SELECT 1 AS "update") -- DROP')).toBeNull();
  });
});

it("names the ID columns a result can pass on", () => {
  expect(libraryQueryIdColumns(["track_id", "title", "ALBUM_ID", "id"])).toEqual([
    { column: "track_id", kind: "track" },
    { column: "ALBUM_ID", kind: "album" },
  ]);
});
