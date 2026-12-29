import { randomBytes, randomUUIDv7 } from "node:crypto";

import type { AudioAnalysis } from "@streamist/core/media";

import type { LibraryDurableObject } from "../../src/library/durable-object.ts";
import { audioAnalysis, data } from "../../tests/library-fixtures.ts";

const TRACKS_PER_ALBUM = 12;
const TRACKS_PER_ARTIST = 15;
/** Import batches hold at most this many entities. */
const BATCH_ENTITIES = 500;
const RENDITION_WIDTHS = [80, 160, 480, 1280];

const WORDS =
  "夜空 桜 風 恋 海 青春 記憶 星屑 約束 永遠 雨音 光 影 旅立ち 物語 未来 花火 月光 残響 東京 迷宮 祈り ドリーム スカイ メロディ ハート きらめき さよなら ひかり Love Night Blue Dance Star Memory Rain Opening Ending Battle Piano Requiem Remix".split(
    " ",
  );

/** Deterministic PRNG (mulberry32) returning an integer below `bound` so runs generate identical fixtures. */
function numbers(seed: number): (bound: number) => number {
  let state = seed;
  return (bound) => {
    state = (state + 0x6d_2b_79_f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) % bound;
  };
}

function names(seed: number): () => string {
  const below = numbers(seed);
  return () => {
    const words = Array.from({ length: 1 + below(4) }, () => WORDS[below(WORDS.length)]!);
    return words.join(" ") + (below(3) === 0 ? ` ${String(below(100))}` : "");
  };
}

const base64 = (bytes: number) => randomBytes(bytes).toString("base64");

/** As large as the analysis of a real track: full waveform, spectrum, and loudness histogram. */
function analysis(): AudioAnalysis {
  const small = audioAnalysis(-12);
  return {
    ...small,
    algorithm: "streamist-audio-analysis/2",
    loudness: {
      ...small.loudness,
      histogram: Array.from({ length: 150 }, (_, bin) => [400 + bin, 10 + bin]),
    },
    waveform: {
      points: 1_024,
      peak: base64(1_024),
      rms: base64(1_024),
    },
    spectrum: {
      bins: 256,
      nyquistHz: 22_050,
      mean: base64(256),
      p95: base64(256),
      effectiveCutoffHz: 20_000,
      rolloff99Hz: 12_000,
      shelfDropDb: null,
    },
  };
}

/**
 * Fills an empty library with `tracks` synthetic tracks in albums of twelve, each with artwork,
 * the way an import does. Returns the ID of the last track.
 */
export async function fillLibrary(
  library: LibraryDurableObject,
  userId: string,
  tracks: number,
): Promise<string> {
  const name = names(1);
  const record = {
    userId,
    revision: 0,
    createdAt: "2020-01-01T00:00:00.000Z",
    updatedAt: "2020-01-01T00:00:00.000Z",
  };
  const object = () => ({
    objectKey: `users/${userId}/scale/${randomBytes(32).toString("hex")}/${randomUUIDv7()}`,
    byteSize: 1,
    sha256: randomBytes(32).toString("hex"),
    crc32: 1,
  });
  let batches = 0;
  let entities: object[] = [];
  let trackAnalyses: object[] = [];
  const flush = async () => {
    const batch = {
      entities,
      trackAnalyses,
    };
    entities = [];
    trackAnalyses = [];
    batches += 1;
    data(await library.importLibraryBatch({ batchId: `scale-${String(batches)}`, userId, batch }));
  };
  const add = async (added: readonly object[]) => {
    if (entities.length + added.length > BATCH_ENTITIES) {
      await flush();
    }
    entities.push(...added);
  };

  const artistIds = Array.from({ length: Math.ceil(tracks / TRACKS_PER_ARTIST) }, () =>
    randomUUIDv7(),
  );
  for (const id of artistIds) {
    await add([{ entityType: "artist", id, name: name(), ...record }]);
  }
  let trackId = "";
  for (let album = 0; album * TRACKS_PER_ALBUM < tracks; album += 1) {
    const albumId = randomUUIDv7();
    const sourceId = randomUUIDv7();
    const imageId = randomUUIDv7();
    const pictureId = randomUUIDv7();
    const artistId = artistIds[album % artistIds.length]!;
    const file = (id: string, kind: string, filename: string, mediaType: string) => ({
      entityType: "sourceFile",
      id,
      sourceId,
      kind,
      filename,
      mediaType,
      ...object(),
      ...record,
    });
    const swatch = {
      hex: "#102030",
      population: 0.08,
      x: 0.4,
      y: 0.1,
      lightness: 0.2,
    };
    const added: object[] = [
      {
        entityType: "album",
        id: albumId,
        title: name(),
        credits: [{ artistId, role: "primary" }],
        ...record,
      },
      {
        entityType: "source",
        id: sourceId,
        kind: "migration",
        ...record,
      },
      file(pictureId, "image", "cover.jpg", "image/jpeg"),
      {
        entityType: "image",
        id: imageId,
        name: "cover.jpg",
        owner: {
          type: "album",
          id: albumId,
        },
        role: "artwork",
        sourceFileId: pictureId,
        width: 1_280,
        height: 1_280,
        palette: {
          algorithm: "oklab-kmeans-v1",
          dominant: "#102030",
          accent: "#102030",
          swatches: Array.from({ length: 12 }, () => ({
            ...swatch,
            chroma: 0.01,
            hue: 123.4,
          })),
        },
        ...record,
      },
      ...RENDITION_WIDTHS.map((width) => ({
        entityType: "imageVariant",
        id: randomUUIDv7(),
        imageId,
        purpose: "artwork",
        format: "avif",
        mediaType: "image/avif",
        width,
        height: width,
        ...object(),
        ...record,
      })),
    ];
    const albumTracks = Math.min(TRACKS_PER_ALBUM, tracks - album * TRACKS_PER_ALBUM);
    const analyses: object[] = [];
    for (let trackNumber = 1; trackNumber <= albumTracks; trackNumber += 1) {
      trackId = randomUUIDv7();
      const sourceFileId = randomUUIDv7();
      const title = name();
      added.push(
        file(sourceFileId, "audio", `${title}.flac`, "audio/flac"),
        {
          entityType: "track",
          id: trackId,
          title,
          albumId,
          credits: [
            { artistId, role: "primary" },
            { artistId, role: "composer" },
          ],
          sourceFileId,
          trackNumber,
          durationMs: 200_000,
          lyrics: trackNumber % 3 === 0 ? "歌詞の一行です\n".repeat(40) : null,
          sourceTags: {
            title,
          },
          ...record,
        },
        ...["stream", "download"].map((purpose) => ({
          entityType: "audioVariant",
          id: randomUUIDv7(),
          trackId,
          purpose,
          format: "opus",
          mediaType: "audio/webm; codecs=opus",
          durationMs: 200_000,
          ...object(),
          ...record,
        })),
      );
      analyses.push({
        trackId,
        analysis: analysis(),
      });
    }
    await add(added);
    trackAnalyses.push(...analyses);
  }
  await flush();
  return trackId;
}
