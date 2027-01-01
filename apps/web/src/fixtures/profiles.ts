import type { ArtworkSource, Collection, LibrarySnapshot, Track } from "@streamist/client";
import { PublicJobDetailSchema, type PublicJobDetail } from "@streamist/core/ingest";
import type { PublicLibraryEntity } from "@streamist/core/library";
import { LIMITS } from "@streamist/core/limits";
import type { BackupStatus } from "@streamist/core/maintenance";

import type { UploadIntent } from "#lib/offline/db.ts";

const previewTitles = [
  "Signal Bloom",
  "Afterimage",
  "Half-light",
  "Still Water",
  "Elsewhere, Again",
  "Low Orbit",
  "Open Window",
  "Parallel Lines",
] as const;

const previewArtists = ["Nacre", "Mira Vale", "June Archive", "Color Index"] as const;

const previewAlbums = ["Soft Circuits", "Glass Hours", "Field Notes", "Shapes at Night"] as const;

type FixtureSwatch = [
  hex: string,
  population: number,
  x: number,
  y: number,
  lightness: number,
  chroma: number,
  hue: number,
];

const fixtureArtwork = (
  filename: string,
  dominant: string,
  accent: string,
  swatches: FixtureSwatch[],
): ArtworkSource => ({
  id: `fixture:${filename}`,
  sources: [
    {
      src: `/media/fixtures/${filename}`,
      width: 768,
      height: 768,
    },
  ],
  width: 768,
  height: 768,
  palette: {
    algorithm: "oklab-kmeans-v1",
    dominant,
    accent,
    swatches: swatches.map(([hex, population, x, y, lightness, chroma, hue]) => ({
      hex,
      population,
      x,
      y,
      lightness,
      chroma,
      hue,
    })),
  },
});

const fixtureArtworks = {
  anime: fixtureArtwork("blue-hour-anime.webp", "#0c335b", "#ff786f", [
    ["#0c335b", 0.34, 0.54, 0.31, 0.32, 0.1, 251],
    ["#105895", 0.29, 0.44, 0.36, 0.48, 0.14, 250],
    ["#ff786f", 0.16, 0.73, 0.48, 0.71, 0.17, 28],
    ["#071c32", 0.21, 0.46, 0.71, 0.22, 0.06, 248],
  ]),
  editorial: fixtureArtwork("lemon-pop-editorial.webp", "#fcc506", "#0444a7", [
    ["#fcc506", 0.45, 0.55, 0.21, 0.83, 0.2, 91],
    ["#0444a7", 0.3, 0.43, 0.7, 0.39, 0.19, 258],
    ["#ed4a28", 0.08, 0.82, 0.18, 0.65, 0.2, 35],
    ["#d4a05c", 0.17, 0.58, 0.39, 0.72, 0.1, 67],
  ]),
  stillLife: fixtureArtwork("field-notes-still-life.webp", "#cbbba8", "#7d8b89", [
    ["#cbbba8", 0.38, 0.53, 0.39, 0.79, 0.04, 76],
    ["#897459", 0.24, 0.26, 0.61, 0.56, 0.07, 70],
    ["#7d8b89", 0.16, 0.58, 0.54, 0.62, 0.03, 184],
    ["#574336", 0.22, 0.42, 0.83, 0.37, 0.05, 56],
  ]),
  abstract: fixtureArtwork("glass-orbit-abstract.webp", "#030408", "#31a7d2", [
    ["#030408", 0.62, 0.5, 0.23, 0.12, 0.02, 258],
    ["#3446ac", 0.16, 0.36, 0.46, 0.42, 0.16, 275],
    ["#31a7d2", 0.13, 0.62, 0.43, 0.68, 0.14, 219],
    ["#9ce329", 0.09, 0.61, 0.72, 0.82, 0.2, 128],
  ]),
  photo: fixtureArtwork("rain-window-photo.webp", "#0b1415", "#c65c66", [
    ["#0b1415", 0.55, 0.48, 0.49, 0.2, 0.03, 203],
    ["#275351", 0.2, 0.3, 0.43, 0.42, 0.06, 188],
    ["#c65c66", 0.1, 0.69, 0.23, 0.62, 0.14, 20],
    ["#cab4ad", 0.15, 0.58, 0.39, 0.78, 0.04, 38],
  ]),
} as const;
const previewArtworks = [
  fixtureArtworks.anime,
  fixtureArtworks.editorial,
  fixtureArtworks.stillLife,
  fixtureArtworks.abstract,
] as const;

const fixtureTags = {
  bgm: { id: "g1", name: "BGM" },
  vocal: { id: "g2", name: "Vocal" },
  instrumental: { id: "g3", name: "Instrumental" },
  asmr: { id: "g4", name: "ASMR" },
};

const baseFixtureLibrary: LibrarySnapshot = {
  updatedAt: new Date().toISOString(),
  tags: Object.values(fixtureTags).toSorted((left, right) => left.name.localeCompare(right.name)),
  tracks: [
    {
      id: "t1",
      title: "Signal Bloom",
      artist: "Nacre",
      primaryArtistId: "r1",
      album: "Soft Circuits",
      albumId: "a1",
      credits: [
        { artistId: "r1", artistName: "Nacre", role: "primary" },
        { artistId: "r2", artistName: "Mira Vale", role: "composer" },
        { artistId: "r2", artistName: "Mira Vale", role: "arranger", roleLabel: "Strings" },
      ],
      tags: [fixtureTags.vocal],
      albumTags: [fixtureTags.bgm],
      duration: 254,
      accent: fixtureArtworks.anime.palette.accent,
      artwork: fixtureArtworks.anime,
    },
    {
      id: "t2",
      title: "Afterimage",
      artist: "Mira Vale feat. Nacre",
      primaryArtistId: "r2",
      album: "Glass Hours",
      albumId: "a2",
      credits: [
        { artistId: "r2", artistName: "Mira Vale", role: "primary" },
        { artistId: "r1", artistName: "Nacre", role: "featured" },
      ],
      duration: 218,
      accent: fixtureArtworks.editorial.palette.accent,
      artwork: fixtureArtworks.editorial,
    },
    {
      id: "t3",
      title: "Half-light",
      artist: "Nacre",
      primaryArtistId: "r1",
      album: "Soft Circuits",
      albumId: "a1",
      tags: [fixtureTags.instrumental],
      albumTags: [fixtureTags.bgm],
      duration: 301,
      accent: fixtureArtworks.anime.palette.accent,
      artwork: fixtureArtworks.anime,
    },
    {
      id: "t4",
      title: "Still Water",
      artist: "June Archive",
      primaryArtistId: "r3",
      album: "Field Notes",
      albumId: "a3",
      duration: 192,
      accent: fixtureArtworks.stillLife.palette.accent,
      artwork: fixtureArtworks.stillLife,
    },
    {
      id: "t5",
      title: "Elsewhere, Again",
      artist: "Mira Vale",
      primaryArtistId: "r2",
      album: "Glass Hours",
      albumId: "a2",
      duration: 266,
      accent: fixtureArtworks.editorial.palette.accent,
      artwork: fixtureArtworks.editorial,
    },
    {
      id: "t6",
      title: "Low Orbit",
      artist: "Color Index",
      primaryArtistId: "r4",
      album: "Shapes at Night",
      albumId: "a4",
      duration: 235,
      accent: fixtureArtworks.abstract.palette.accent,
      artwork: fixtureArtworks.abstract,
    },
    {
      id: "t7",
      title: "Open Window",
      artist: "June Archive",
      primaryArtistId: "r3",
      album: "Field Notes",
      albumId: "a3",
      duration: 209,
      accent: fixtureArtworks.stillLife.palette.accent,
      artwork: fixtureArtworks.stillLife,
    },
    {
      id: "t8",
      title: "Parallel Lines",
      artist: "Color Index",
      primaryArtistId: "r4",
      album: "Shapes at Night",
      albumId: "a4",
      duration: 283,
      accent: fixtureArtworks.abstract.palette.accent,
      artwork: fixtureArtworks.abstract,
    },
    ...Array.from({ length: 56 }, (_, offset) => {
      const index = offset + 8;
      const group = index % previewArtists.length;
      return {
        id: `t${index + 1}`,
        title: `${previewTitles[index % previewTitles.length]} ${Math.floor(index / 8) + 1}`,
        artist: previewArtists[group]!,
        primaryArtistId: `r${group + 1}`,
        album: previewAlbums[group]!,
        albumId: `a${group + 1}`,
        duration: 180 + ((index * 17) % 180),
        accent: previewArtworks[group]!.palette.accent,
        artwork: previewArtworks[group]!,
      };
    }),
    {
      id: "t65",
      title: "Rain Index",
      artist: "Night Census",
      primaryArtistId: "r5",
      album: "Window Weather",
      albumId: "a5",
      duration: 247,
      accent: fixtureArtworks.photo.palette.accent,
      artwork: fixtureArtworks.photo,
    },
    {
      id: "t66",
      title: "Unwritten Map",
      artist: "Paper Harbor",
      primaryArtistId: "r6",
      album: "No Cover Yet",
      albumId: "a6",
      duration: 221,
      accent: "#e78ba6",
    },
  ],
  collections: [
    {
      id: "a1",
      kind: "album",
      title: "Soft Circuits",
      artist: "Nacre",
      year: "2026",
      primaryArtistId: "r1",
      credits: [
        { artistId: "r1", artistName: "Nacre", role: "primary" },
        { artistId: "r2", artistName: "Mira Vale", role: "producer" },
      ],
      accent: fixtureArtworks.anime.palette.accent,
      artwork: fixtureArtworks.anime,
      trackIds: ["t1", "t3"],
      tags: [fixtureTags.bgm],
      description: "Quiet electronics built from field recordings and worn-out synths.",
    },
    {
      id: "a2",
      kind: "album",
      title: "Glass Hours",
      artist: "Mira Vale",
      primaryArtistId: "r2",
      year: "2025",
      accent: fixtureArtworks.editorial.palette.accent,
      artwork: fixtureArtworks.editorial,
      trackIds: ["t2", "t5"],
    },
    {
      id: "a3",
      kind: "album",
      title: "Field Notes",
      artist: "June Archive",
      year: "2026",
      accent: fixtureArtworks.stillLife.palette.accent,
      artwork: fixtureArtworks.stillLife,
      discs: [{ discNumber: 1, title: null, catalog: "JA-0007" }],
      trackIds: ["t4", "t7"],
    },
    {
      id: "a4",
      kind: "album",
      title: "Shapes at Night",
      artist: "Color Index",
      year: "2024",
      accent: fixtureArtworks.abstract.palette.accent,
      artwork: fixtureArtworks.abstract,
      trackIds: ["t6", "t8"],
    },
    {
      id: "a5",
      kind: "album",
      title: "Window Weather",
      artist: "Night Census",
      year: "2026",
      primaryArtistId: "r5",
      accent: fixtureArtworks.photo.palette.accent,
      artwork: fixtureArtworks.photo,
      trackIds: ["t65"],
    },
    {
      id: "a6",
      kind: "album",
      title: "No Cover Yet",
      artist: "Paper Harbor",
      year: "2026",
      primaryArtistId: "r6",
      accent: "#e78ba6",
      trackIds: ["t66"],
    },
    {
      id: "r1",
      kind: "artist",
      title: "Nacre",
      accent: fixtureArtworks.anime.palette.accent,
      artwork: fixtureArtworks.anime,
      backgroundArtwork: fixtureArtworks.photo,
      trackIds: ["t1", "t3"],
    },
    {
      id: "r2",
      kind: "artist",
      title: "Mira Vale",
      accent: "#8093d8",
      trackIds: ["t2", "t5"],
    },
    {
      id: "r3",
      kind: "artist",
      title: "June Archive",
      accent: "#d68d72",
      trackIds: ["t4", "t7"],
    },
    {
      id: "r5",
      kind: "artist",
      title: "Night Census",
      accent: "#c65c66",
      trackIds: ["t65"],
    },
    {
      id: "r6",
      kind: "artist",
      title: "Paper Harbor",
      accent: "#e78ba6",
      trackIds: ["t66"],
    },
    {
      id: "p1",
      kind: "playlist",
      title: "Night drive",
      accent: "#e9c46a",
      trackIds: ["t2", "t6", "t1", "t8"],
    },
    {
      id: "p2",
      kind: "playlist",
      title: "Kept close",
      accent: "#e78ba6",
      trackIds: ["t1", "t4"],
    },
  ],
  jobs: [
    {
      id: "019fb700-0000-7000-8000-000000000001",
      filename: "field-recording-12.flac",
      status: "running",
      progress: 64,
      createdAt: "Just now",
      detail: "Generating stream variants",
    },
    {
      id: "019fb700-0000-7000-8000-000000000004",
      filename: "01 Opening.flac",
      otherFiles: 4,
      status: "running",
      progress: 40,
      createdAt: "5 min ago",
    },
    {
      id: "019fb700-0000-7000-8000-000000000007",
      filename: "live-recording.wav",
      status: "queued",
      convertsLocally: true,
      progress: 0,
      createdAt: "8 min ago",
    },
    {
      id: "019fb700-0000-7000-8000-000000000005",
      filename: "disc.flac",
      otherFiles: 2,
      status: "partially_succeeded",
      progress: 100,
      createdAt: "12 min ago",
    },
    {
      id: "019fb700-0000-7000-8000-000000000006",
      filename: "01 Morning.flac",
      otherFiles: 3,
      status: "succeeded",
      progress: 100,
      createdAt: "1 hour ago",
    },
    {
      id: "019fb700-0000-7000-8000-000000000002",
      filename: "soft-circuits-side-a.flac",
      status: "succeeded",
      progress: 100,
      createdAt: "18 min ago",
      detail: "8 tracks imported",
    },
    {
      id: "019fb700-0000-7000-8000-000000000003",
      filename: "untitled-demo.wav",
      status: "failed",
      progress: 18,
      createdAt: "Yesterday",
      detail: "Unsupported channel layout",
    },
  ],
};

export type FixtureProfileId = "standard" | "empty" | "large";

const dated = (offset: number) =>
  new Date(Date.UTC(2026, 6, 31, 12, 0, 0) - offset * 60_000).toISOString();

const fixtureTrack = ({
  id,
  title,
  artist,
  artistId,
  album,
  albumId,
  index,
  discNumber = 1,
  artwork = previewArtworks[index % previewArtworks.length]!,
}: {
  id: string;
  title: string;
  artist: string;
  artistId: string;
  album: string;
  albumId: string;
  index: number;
  discNumber?: number;
  artwork?: ArtworkSource;
}): Track => ({
  id,
  title,
  artist,
  primaryArtistId: artistId,
  // Matches server invariant: every track has at least one primary artist credit.
  credits: [{ artistId, artistName: artist, role: "primary" }],
  album,
  albumId,
  duration: 142 + ((index * 37) % 246),
  discNumber,
  trackNumber: index + 1,
  createdAt: dated(index),
  accent: artwork.palette.accent,
  artwork,
});

const longTitleArtist = "Northbound Library & The Midnight Field Recording Ensemble";
const longTitleAlbum =
  "The Long Index of Half-Remembered Places, Distant Signals, and Rooms We Left Behind";
const longTitlePlaylist =
  "雨の日に窓辺で一日中聴くための、静かな曲と少しだけ騒がしい曲を集めた長いプレイリスト";
const longTitleTracks = [
  "星降る夜の交差点で、まだ名前のない季節を待ちながら聴いた長い長いイントロダクション",
  "A Map of Every Window We Passed on the Last Train Home (Extended Blue Hour Version)",
] as const;

const longAlbumTracks = Array.from({ length: 84 }, (_, index) =>
  fixtureTrack({
    id: `standard-long-${String(index + 1).padStart(3, "0")}`,
    title: longTitleTracks[index] ?? `Longform Study ${String(index + 1).padStart(2, "0")}`,
    artist: longTitleArtist,
    artistId: "r7",
    album: longTitleAlbum,
    albumId: "a-long",
    index,
    artwork: fixtureArtworks.abstract,
  }),
);

const multiDiscTracks = Array.from({ length: 42 }, (_, index) => {
  const discNumber = Math.floor(index / 14) + 1;
  return fixtureTrack({
    id: `standard-multi-${discNumber}-${String((index % 14) + 1).padStart(2, "0")}`,
    title: `Archive ${discNumber}.${String((index % 14) + 1).padStart(2, "0")}`,
    artist: "Blue Meridian Ensemble",
    artistId: "r8",
    album: "Meridian Archives",
    albumId: "a-multi",
    index: index % 14,
    discNumber,
    artwork: fixtureArtworks.stillLife,
  });
}).map((track, index) =>
  index === 0
    ? {
        ...track,
        // Fixture track exercising full player metadata: multiple credits and a CUE-split source.
        credits: [
          ...(track.credits ?? []),
          { artistId: "r6", artistName: "Paper Harbor", role: "featured" as const },
          { artistId: "r5", artistName: "Night Census", role: "composer" as const },
          { artistId: "r7", artistName: "Northbound Library", role: "producer" as const },
        ],
        sourceFile: {
          filename: "Meridian Archives (Disc 1).flac",
          kind: "audio" as const,
          mediaType: "audio/flac",
          byteSize: 284_311_552,
          downloadPath: null,
          audio: null,
          cueSheet: {
            filename: "Meridian Archives (Disc 1).cue",
            byteSize: 2_048,
            downloadPath: null,
          },
          createdAt: dated(0),
          updatedAt: dated(0),
        },
      }
    : track,
);

const baseTracks = [...baseFixtureLibrary.tracks, ...longAlbumTracks, ...multiDiscTracks];
const tracksForAlbum = (albumId: string) =>
  baseTracks.filter((track) => track.albumId === albumId).map(({ id }) => id);
const tracksForArtist = (artistId: string) =>
  baseTracks.filter((track) => track.primaryArtistId === artistId).map(({ id }) => id);

const standardCollections: Collection[] = [
  ...baseFixtureLibrary.collections.map((collection) => {
    if (collection.kind === "album") {
      return { ...collection, trackIds: tracksForAlbum(collection.id) };
    }
    if (collection.kind === "artist") {
      return { ...collection, trackIds: tracksForArtist(collection.id) };
    }
    return collection;
  }),
  {
    id: "r4",
    kind: "artist",
    title: "Color Index",
    accent: fixtureArtworks.abstract.palette.accent,
    artwork: fixtureArtworks.abstract,
    trackIds: tracksForArtist("r4"),
  },
  {
    id: "r7",
    kind: "artist",
    title: longTitleArtist,
    accent: fixtureArtworks.abstract.palette.accent,
    artwork: fixtureArtworks.abstract,
    trackIds: longAlbumTracks.map(({ id }) => id),
  },
  {
    id: "r8",
    kind: "artist",
    title: "Blue Meridian Ensemble",
    accent: fixtureArtworks.stillLife.palette.accent,
    artwork: fixtureArtworks.stillLife,
    trackIds: multiDiscTracks.map(({ id }) => id),
  },
  {
    id: "a-long",
    kind: "album",
    title: longTitleAlbum,
    artist: longTitleArtist,
    year: "2026",
    primaryArtistId: "r7",
    description: "An intentionally long album for scrolling and virtualization checks.",
    accent: fixtureArtworks.abstract.palette.accent,
    artwork: fixtureArtworks.abstract,
    trackIds: longAlbumTracks.map(({ id }) => id),
    createdAt: dated(1),
  },
  {
    id: "a-multi",
    kind: "album",
    title: "Meridian Archives",
    artist: "Blue Meridian Ensemble",
    year: "2026",
    primaryArtistId: "r8",
    description: "Three discs with fourteen tracks each for multi-disc layout checks.",
    accent: fixtureArtworks.stillLife.palette.accent,
    artwork: fixtureArtworks.stillLife,
    trackIds: multiDiscTracks.map(({ id }) => id),
    // The second disc has neither a title nor a catalog number.
    discs: [
      { discNumber: 1, title: "Northern Transit", catalog: "BME-1101" },
      { discNumber: 3, title: "Live at Harbor Hall", catalog: null },
    ],
    createdAt: dated(2),
  },
  {
    id: "p-long",
    kind: "playlist",
    title: longTitlePlaylist,
    description: "A long mixed playlist for scrolling, reordering, and action-menu checks.",
    accent: fixtureArtworks.editorial.palette.accent,
    artwork: fixtureArtworks.editorial,
    trackIds: baseTracks.slice(0, 160).map(({ id }) => id),
    createdAt: dated(0),
  },
];

const standardFixtureLibrary: LibrarySnapshot = {
  ...baseFixtureLibrary,
  tracks: baseTracks,
  collections: standardCollections,
};

const emptyFixtureLibrary: LibrarySnapshot = {
  tracks: [],
  collections: [],
  tags: [],
  jobs: [],
  updatedAt: "2026-07-31T12:00:00.000Z",
};

const largeArtistCount = 180;
const largeAlbumCount = 360;
const largeTracksPerAlbum = 18;
const largePlaylistCount = 140;
const largeArtistTitle = (index: number) =>
  index === 0 ? longTitleArtist : `Archive Artist ${String(index + 1).padStart(3, "0")}`;
/** Produces a mix of single-line and two-line card titles to exercise variable grid row heights. */
const largeAlbumTitle = (index: number) => {
  const title = `Archive Volume ${String(index + 1).padStart(3, "0")}`;
  if (index === 0) {
    return longTitleAlbum;
  }
  return index % 7 === 3 ? `${title}: Recordings from the Northern Coast` : title;
};

const largeTracks = Array.from({ length: largeAlbumCount * largeTracksPerAlbum }, (_, index) => {
  const albumIndex = Math.floor(index / largeTracksPerAlbum);
  const artistIndex = albumIndex % largeArtistCount;
  const artwork = previewArtworks[albumIndex % previewArtworks.length]!;
  return fixtureTrack({
    id: `large-track-${String(index + 1).padStart(5, "0")}`,
    title: longTitleTracks[index] ?? `Catalog Track ${String(index + 1).padStart(5, "0")}`,
    artist: largeArtistTitle(artistIndex),
    artistId: `large-artist-${String(artistIndex + 1).padStart(3, "0")}`,
    album: largeAlbumTitle(albumIndex),
    albumId: `large-album-${String(albumIndex + 1).padStart(3, "0")}`,
    index: index % largeTracksPerAlbum,
    discNumber: albumIndex % 24 === 0 ? Math.floor((index % largeTracksPerAlbum) / 6) + 1 : 1,
    artwork,
  });
});

const largeAlbumCollections: Collection[] = Array.from({ length: largeAlbumCount }, (_, index) => {
  const artistIndex = index % largeArtistCount;
  const firstTrack = index * largeTracksPerAlbum;
  const artwork = previewArtworks[index % previewArtworks.length]!;
  return {
    id: `large-album-${String(index + 1).padStart(3, "0")}`,
    kind: "album",
    title: largeAlbumTitle(index),
    artist: largeArtistTitle(artistIndex),
    year: String(2026 - (index % 20)),
    primaryArtistId: `large-artist-${String(artistIndex + 1).padStart(3, "0")}`,
    accent: artwork.palette.accent,
    artwork: index % 9 === 0 ? undefined : artwork,
    trackIds: largeTracks.slice(firstTrack, firstTrack + largeTracksPerAlbum).map(({ id }) => id),
    createdAt: dated(index),
  };
});

const largeArtistCollections: Collection[] = Array.from(
  { length: largeArtistCount },
  (_, index) => {
    const artwork = previewArtworks[index % previewArtworks.length]!;
    const id = `large-artist-${String(index + 1).padStart(3, "0")}`;
    const trackIds = largeTracks
      .filter((track) => track.primaryArtistId === id)
      .map((track) => track.id);
    return {
      id,
      kind: "artist",
      title: largeArtistTitle(index),
      accent: artwork.palette.accent,
      artwork: index % 8 === 0 ? undefined : artwork,
      trackIds,
      createdAt: dated(index),
    };
  },
);

const largePlaylistCollections: Collection[] = Array.from(
  { length: largePlaylistCount },
  (_, index) => {
    const artwork = previewArtworks[index % previewArtworks.length]!;
    const start = (index * 47) % largeTracks.length;
    const trackIds = Array.from(
      { length: 240 },
      (_track, offset) => largeTracks[(start + offset * 13) % largeTracks.length]?.id,
    ).filter((id): id is string => Boolean(id));
    return {
      id: `large-playlist-${String(index + 1).padStart(3, "0")}`,
      kind: "playlist",
      title:
        index === 0 ? longTitlePlaylist : `Listening Set ${String(index + 1).padStart(3, "0")}`,
      accent: artwork.palette.accent,
      artwork: index % 6 === 0 ? undefined : artwork,
      trackIds,
      createdAt: dated(index),
    };
  },
);

const largeFixtureLibrary: LibrarySnapshot = {
  tracks: largeTracks,
  collections: [...largeAlbumCollections, ...largeArtistCollections, ...largePlaylistCollections],
  tags: [],
  jobs: [],
  updatedAt: "2026-07-31T12:00:00.000Z",
};

/** Populates each fixture playlist with entry records matching its track list. */
const withPlaylistEntries = (library: LibrarySnapshot): LibrarySnapshot => ({
  ...library,
  collections: library.collections.map((collection) =>
    collection.kind === "playlist"
      ? {
          ...collection,
          entries: collection.trackIds.map((trackId, index) => ({
            id: `${collection.id}-entry-${String(index)}`,
            trackId,
          })),
        }
      : collection,
  ),
});

const fixtureLibraries: Record<FixtureProfileId, LibrarySnapshot> = {
  standard: withPlaylistEntries(standardFixtureLibrary),
  empty: withPlaylistEntries(emptyFixtureLibrary),
  large: withPlaylistEntries(largeFixtureLibrary),
};

export const fixtureProfileIds = ["standard", "empty", "large"] as const;
export const isFixtureProfileId = (value: string | null): value is FixtureProfileId =>
  fixtureProfileIds.some((profile) => profile === value);
export const fixtureLibraryFor = (profile: FixtureProfileId): LibrarySnapshot =>
  structuredClone(fixtureLibraries[profile]);
export const fixtureProfileCounts = Object.fromEntries(
  fixtureProfileIds.map((profile) => {
    const library = fixtureLibraries[profile];
    return [
      profile,
      {
        tracks: library.tracks.length,
        albums: library.collections.filter(({ kind }) => kind === "album").length,
        artists: library.collections.filter(({ kind }) => kind === "artist").length,
        playlists: library.collections.filter(({ kind }) => kind === "playlist").length,
      },
    ];
  }),
) as Record<
  FixtureProfileId,
  { tracks: number; albums: number; artists: number; playlists: number }
>;

export const fixtureLibrary = fixtureLibraryFor("standard");

/**
 * Gallery images attached to fixture collections beyond cover artwork and header backgrounds:
 * booklet scans, artist photos, and in the large library one album at `LIMITS.albumImages` to
 * exercise lazy loading and the full image manager state.
 */
const fixtureGalleries: Record<string, { total: number; name: string }> = {
  a1: { total: 13, name: "Booklet page" },
  r1: { total: 5, name: "Photo" },
  p1: { total: 3, name: "Cover idea" },
  "large-album-001": { total: LIMITS.albumImages, name: "Scan" },
};

/** Fixture album attachments, including standard files, long filenames, and extensionless names. */
export const fixtureAttachments: Record<
  string,
  {
    name: string;
    mediaType: string;
    byteSize: number;
  }[]
> = {
  a1: [
    {
      name: "Booklet.pdf",
      mediaType: "application/pdf",
      byteSize: 48_312_004,
    },
    {
      name: "Signal Bloom.log",
      mediaType: "text/plain",
      byteSize: 14_220,
    },
    {
      name: "Liner notes and production credits, transcribed from the first pressing (2024).md",
      mediaType: "text/markdown",
      byteSize: 5_931,
    },
    {
      name: "CHECKSUMS",
      mediaType: "application/octet-stream",
      byteSize: 812,
    },
  ],
};

const galleryArtworks = Object.values(fixtureArtworks);

function fixtureImage(
  collection: Collection,
  id: string,
  name: string,
  role: "artwork" | "heroBackground" | null,
  artwork: ArtworkSource,
  createdAt: string,
): PublicLibraryEntity {
  const palette = artwork.palette ?? {
    algorithm: "oklab-kmeans-v1" as const,
    dominant: collection.accent,
    accent: collection.accent,
    swatches: [
      {
        hex: collection.accent,
        population: 1,
        x: 0.5,
        y: 0.5,
        lightness: 0.5,
        chroma: 0,
        hue: 0,
      },
    ],
  };
  const width = artwork.width ?? 1_024;
  const height = artwork.height ?? 1_024;
  return {
    entityType: "image",
    id,
    name,
    owner: {
      type: collection.kind,
      id: collection.id,
    },
    role,
    width,
    height,
    palette,
    preview: {
      id,
      sources: artwork.sources.map((source) => ({
        src: source.src,
        width: source.width,
        height: source.height,
      })),
      width,
      height,
      palette,
    },
    revision: 0,
    createdAt,
    updatedAt: createdAt,
  } as unknown as PublicLibraryEntity;
}

export function fixtureImageEntities(library: LibrarySnapshot): PublicLibraryEntity[] {
  return library.collections.flatMap((collection) => {
    const createdAt = collection.createdAt ?? new Date(0).toISOString();
    const at = (index: number) =>
      new Date(Date.parse(createdAt) + (index + 1) * 60_000).toISOString();
    const images: PublicLibraryEntity[] = [];
    if (collection.artwork) {
      images.push(
        fixtureImage(
          collection,
          `${collection.id}-fixture-artwork`,
          `${collection.title} artwork`,
          "artwork",
          collection.artwork,
          createdAt,
        ),
      );
    }
    if (collection.backgroundArtwork && collection.kind === "artist") {
      images.push(
        fixtureImage(
          collection,
          `${collection.id}-fixture-background`,
          `${collection.title} header`,
          "heroBackground",
          collection.backgroundArtwork,
          at(0),
        ),
      );
    }
    const gallery = fixtureGalleries[collection.id];
    if (!gallery) {
      return images;
    }
    const count = gallery.total - images.length;
    for (let index = 0; index < count; index += 1) {
      images.push(
        fixtureImage(
          collection,
          `${collection.id}-fixture-image-${String(index + 1).padStart(3, "0")}`,
          `${gallery.name} ${String(index + 1)}`,
          null,
          galleryArtworks[index % galleryArtworks.length]!,
          at(index + 1),
        ),
      );
    }
    return images;
  });
}

const fixtureJob = (
  candidate: Record<string, unknown> & {
    files: (Record<string, unknown> & { filename: string })[];
  },
): PublicJobDetail =>
  PublicJobDetailSchema.parse({
    firstFilename: candidate.files[0]?.filename ?? null,
    fileCount: candidate.files.length,
    executor: "cloud",
    importedTracks: [],
    ...candidate,
  });

export const fixtureTrackText: Record<
  string,
  {
    comment: string | null;
    lyrics: string | null;
  }
> = {
  t1: {
    comment: null,
    lyrics:
      "[ti:Signal Bloom]\n[00:04.00]Light through the wires\n[00:04.00]電線を抜ける光\n[00:08.00]A signal starts to bloom\n[00:08.00]信号が咲きはじめる\n[00:12.00]We follow every echo\n[00:16.00]Until the room turns blue\n[00:20.00]\n[00:28.00]Every window hums the same refrain in a different key tonight\n[00:32.00]Every shadow keeps the time\n[00:36.00]Leave the lamp on, leave the line open\n[00:40.00]Somebody will answer\n[00:44.00]\n[00:48.00][01:52.00][03:12.00]Bloom, little signal, bloom\n[00:52.00][01:56.00][03:16.00]Over the rooftops, under the moon\n[00:56.00][02:00.00][03:20.00]Carry a word to the end of the wire\n[01:00.00][02:04.00][03:24.00]Carry it home to me soon\n[01:04.00]\n[01:12.00]Rain on the platform\n[01:12.00]ホームに落ちる雨\n[01:16.00]Writes in a code of its own\n[01:16.00]雨だけの暗号で綴る\n[01:20.00]I read it back to the river\n[01:24.00]The river pretends not to know\n[01:28.00]\n[01:32.00]Paper boats and radio towers\n[01:36.00]Trading their names in the dark\n[01:40.00]Turn the dial another hour\n[01:44.00]Wait for the smallest spark\n[01:48.00]\n[02:08.00]\n[02:20.00]Hush now, the static is sleeping\n[02:20.00]静かに、ノイズが眠っている\n[02:25.00]Hush now, the city is slow\n[02:30.00]All of the secrets we're keeping\n[02:35.00]Gather like dust in the glow\n[02:40.00]\n[02:48.00]And if the morning finds us\n[02:52.00]Tangled in yesterday's tune\n[02:56.00]Let every antenna remind us\n[03:00.00]Something was here in the room\n[03:04.00]Something is still in the room\n[03:08.00]\n[03:28.00]\n[03:36.00]Light through the wires\n[03:41.00]A signal starts to fade\n[03:46.00]We gather every echo\n[03:51.00]And carry them away",
  },
  "standard-multi-1-01": {
    comment: null,
    lyrics:
      "The lamps along the harbour hum a note I almost know\nA tape left in the window warms and slowly starts to glow\nWe count the ferries leaving like the pages of a book\nAnd every one says later, every one says look\n\nHold the signal, hold it steady\nKeep the static in your hands\nWhen the morning finds us ready\nWe will learn to understand\n\nDust is drifting in the sunbeam where the table meets the wall\nThe stones we brought from summer are the heaviest of all\nI write your name in pencil on the margin of the map\nSo the rain can never take it, so the tide can't wash it back\n\nHold the signal, hold it steady\nKeep the static in your hands\nWhen the morning finds us ready\nWe will learn to understand\n\n窓辺のテープが回るたび\n知らない季節が近づいてくる\n遠くの汽笛を数えながら\nほどけた言葉を結び直す\n\nAnd if the archive closes and the lights go out at nine\nI'll keep a copy of the evening folded up in mine\nHold the signal, hold it steady\nUntil the blue turns into gold",
  },
};

export const fixtureJobDetails: Record<string, PublicJobDetail> = {
  "019fb700-0000-7000-8000-000000000004": fixtureJob({
    id: "019fb700-0000-7000-8000-000000000004",
    label: "01 Opening.flac + 4 more",
    kind: "ingest",
    status: "running",
    progress: { processed: 2, total: 5, percent: 40 },
    requestedAt: "2026-07-31T06:50:00.000Z",
    startedAt: "2026-07-31T06:50:02.000Z",
    finishedAt: null,
    updatedAt: "2026-07-31T06:52:00.000Z",
    files: [
      {
        filename: "01 Opening.flac",
        kind: "audio",
        status: "succeeded",
        attempt: 1,
        failure: null,
        updatedAt: "2026-07-31T07:00:00.000Z",
      },
      {
        filename: "02 Crossing.flac",
        kind: "audio",
        status: "succeeded",
        attempt: 1,
        failure: null,
        updatedAt: "2026-07-31T07:00:00.000Z",
      },
      {
        filename: "03 Harbor Lights.flac",
        kind: "audio",
        status: "running",
        attempt: 1,
        failure: null,
        updatedAt: "2026-07-31T07:00:00.000Z",
      },
      {
        filename: "04 Long Way Home.flac",
        kind: "audio",
        status: "pending",
        attempt: 0,
        failure: null,
        updatedAt: "2026-07-31T07:00:00.000Z",
      },
      {
        filename: "cover.jpg",
        kind: "image",
        status: "pending",
        attempt: 0,
        failure: null,
        updatedAt: "2026-07-31T07:00:00.000Z",
      },
    ],
  }),
  "019fb700-0000-7000-8000-000000000005": fixtureJob({
    id: "019fb700-0000-7000-8000-000000000005",
    label: "disc.flac + 2 more",
    kind: "ingest",
    status: "partially_succeeded",
    progress: { processed: 3, total: 3, percent: 100 },
    requestedAt: "2026-07-31T06:50:00.000Z",
    startedAt: "2026-07-31T06:50:02.000Z",
    finishedAt: "2026-07-31T06:52:00.000Z",
    updatedAt: "2026-07-31T06:52:00.000Z",
    files: [
      {
        filename: "disc.flac",
        kind: "audio",
        status: "succeeded",
        attempt: 1,
        failure: null,
        updatedAt: "2026-07-31T07:00:00.000Z",
      },
      {
        filename: "bonus-track.flac",
        kind: "audio",
        status: "failed",
        attempt: 1,
        failure: { code: "transform_failed", retryable: false },
        updatedAt: "2026-07-31T07:00:00.000Z",
      },
      {
        filename: "cover.png",
        kind: "image",
        status: "succeeded",
        attempt: 1,
        failure: null,
        updatedAt: "2026-07-31T07:00:00.000Z",
      },
    ],
  }),
  "019fb700-0000-7000-8000-000000000006": fixtureJob({
    id: "019fb700-0000-7000-8000-000000000006",
    label: "01 Morning.flac + 3 more",
    kind: "ingest",
    status: "succeeded",
    progress: { processed: 4, total: 4, percent: 100 },
    requestedAt: "2026-07-31T06:50:00.000Z",
    startedAt: "2026-07-31T06:50:02.000Z",
    finishedAt: "2026-07-31T06:52:00.000Z",
    updatedAt: "2026-07-31T06:52:00.000Z",
    files: [
      {
        filename: "01 Morning.flac",
        kind: "audio",
        status: "succeeded",
        attempt: 1,
        failure: null,
        skippedPictures: 2,
        updatedAt: "2026-07-31T07:00:00.000Z",
      },
      {
        filename: "02 Noon.flac",
        kind: "audio",
        status: "succeeded",
        attempt: 1,
        failure: null,
        updatedAt: "2026-07-31T07:00:00.000Z",
      },
      {
        filename: "03 Evening.flac",
        kind: "audio",
        status: "succeeded",
        attempt: 1,
        failure: null,
        updatedAt: "2026-07-31T07:00:00.000Z",
      },
      {
        filename: "cover.jpg",
        kind: "image",
        status: "succeeded",
        attempt: 1,
        failure: null,
        updatedAt: "2026-07-31T07:00:00.000Z",
      },
    ],
  }),
  "019fb700-0000-7000-8000-000000000001": fixtureJob({
    id: "019fb700-0000-7000-8000-000000000001",
    label: "field-recording-12.flac",
    kind: "ingest",
    status: "running",
    progress: { processed: 0, total: 1, percent: 64 },
    requestedAt: "2026-07-31T07:00:00.000Z",
    startedAt: "2026-07-31T07:00:02.000Z",
    finishedAt: null,
    updatedAt: "2026-07-31T07:00:08.000Z",
    files: [
      {
        filename: "field-recording-12.flac",
        kind: "audio",
        status: "running",
        attempt: 1,
        failure: null,
        updatedAt: "2026-07-31T07:00:08.000Z",
      },
    ],
  }),
  "019fb700-0000-7000-8000-000000000002": fixtureJob({
    id: "019fb700-0000-7000-8000-000000000002",
    label: "soft-circuits-side-a.flac",
    kind: "ingest",
    status: "succeeded",
    progress: { processed: 1, total: 1, percent: 100 },
    requestedAt: "2026-07-31T06:42:00.000Z",
    startedAt: "2026-07-31T06:42:02.000Z",
    finishedAt: "2026-07-31T06:43:14.000Z",
    updatedAt: "2026-07-31T06:43:14.000Z",
    files: [
      {
        filename: "soft-circuits-side-a.flac",
        kind: "audio",
        status: "succeeded",
        attempt: 1,
        failure: null,
        updatedAt: "2026-07-31T06:43:14.000Z",
      },
    ],
  }),
  // Queued for local transcoding on the importing device.
  "019fb700-0000-7000-8000-000000000007": fixtureJob({
    id: "019fb700-0000-7000-8000-000000000007",
    label: "live-recording.wav",
    kind: "ingest",
    executor: "local",
    status: "queued",
    progress: { processed: 0, total: 1, percent: 0 },
    requestedAt: "2026-07-31T06:47:00.000Z",
    startedAt: null,
    finishedAt: null,
    updatedAt: "2026-07-31T06:47:00.000Z",
    files: [
      {
        filename: "live-recording.wav",
        kind: "audio",
        status: "pending",
        attempt: 0,
        failure: null,
        updatedAt: "2026-07-31T06:47:00.000Z",
      },
    ],
  }),
  "019fb700-0000-7000-8000-000000000003": fixtureJob({
    id: "019fb700-0000-7000-8000-000000000003",
    label: "untitled-demo.wav",
    kind: "ingest",
    status: "failed",
    progress: { processed: 1, total: 1, percent: 100 },
    requestedAt: "2026-07-30T06:00:00.000Z",
    startedAt: "2026-07-30T06:00:02.000Z",
    finishedAt: "2026-07-30T06:00:18.000Z",
    updatedAt: "2026-07-30T06:00:18.000Z",
    files: [
      {
        filename: "untitled-demo.wav",
        kind: "audio",
        status: "failed",
        attempt: 2,
        failure: { code: "transform_failed", retryable: true },
        updatedAt: "2026-07-30T06:00:18.000Z",
      },
    ],
  }),
};

const fixtureUpload = (
  id: string,
  filename: string,
  status: UploadIntent["status"],
  loaded: number,
  createdAt: string,
): UploadIntent => ({
  id,
  filename,
  mediaType: "audio/flac",
  file: status === "completed" ? null : new Blob(["fixture"], { type: "audio/flac" }),
  status,
  loaded,
  total: 100,
  error: null,
  sourceId: null,
  sourceFileId: null,
  bundleCommitted: true,
  kind: "audio",
  cueBinding: null,
  cueReference: null,
  textEncoding: null,
  checkpoint: null,
  createdAt,
  order: 0,
});

export const fixtureUploadIntents: UploadIntent[] = [
  fixtureUpload(
    "019fb710-0000-7000-8000-000000000001",
    "rainy-platform.flac",
    "uploading",
    47,
    "2026-07-31T07:02:00.000Z",
  ),
  fixtureUpload(
    "019fb710-0000-7000-8000-000000000002",
    "soft-circuits.cue",
    "paused",
    31,
    "2026-07-31T06:58:00.000Z",
  ),
  ...["field-notes.flac", "glass-hours.flac", "shapes-at-night.flac", "night-drive.flac"].map(
    (filename, index) =>
      fixtureUpload(
        `019fb710-0000-7000-8000-00000000000${index + 3}`,
        filename,
        "completed",
        100,
        `2026-07-31T06:${50 - index}:00.000Z`,
      ),
  ),
];

export const fixtureStorageKey = "streamist:fixture-profile";

/** Partial backup status missing one library, two days after the last complete backup. */
export const fixtureBackups: BackupStatus = {
  latest: {
    startedAt: new Date(Date.now() - 6 * 60 * 60 * 1_000).toISOString(),
    finishedAt: new Date(Date.now() - 6 * 60 * 60 * 1_000 + 95_000).toISOString(),
    outcome: "partial",
    libraries: 2,
    failures: ["@preview: Durable Object exceeded its CPU time limit"],
    error: null,
  },
  lastSucceededAt: new Date(Date.now() - 54 * 60 * 60 * 1_000).toISOString(),
  nextRunAt: new Date(Date.now() + 18 * 60 * 60 * 1_000).toISOString(),
  blockedBy: null,
};
