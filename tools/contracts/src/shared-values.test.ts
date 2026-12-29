import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { CUE_FRAMES_PER_SECOND } from "@streamist/core/cue";
import { MAX_PALETTE_SWATCHES } from "@streamist/core/library";
import {
  LIST_STRETCH_MAX,
  PART_COLLECTION_TRACKS,
  PART_LIST_LENGTH,
} from "@streamist/core/library-part";
import { LIMITS } from "@streamist/core/limits";
import {
  CURRENT_AUDIO_ANALYSIS_ALGORITHM,
  LOUDNESS_HISTOGRAM_BINS,
  LOUDNESS_HISTOGRAM_FLOOR,
  LOUDNESS_HISTOGRAM_STEP,
  MAX_SILENCE_GAPS,
  MAX_WAVEFORM_POINTS,
  MEDIA_CACHE_CONTROL,
  SPECTRUM_CEIL_DB,
  SPECTRUM_FLOOR_DB,
} from "@streamist/core/media";
import { DEVICE_NAME_MAX_LENGTH } from "@streamist/core/text";
import { expect, it } from "vite-plus/test";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

/** Extracts a constant value (string, number, or simple multiplicative expression) from a Rust or TypeScript file. */
function constant(path: string, name: string): number | string {
  const source = readFileSync(resolve(root, path), "utf8");
  const values = [...source.matchAll(new RegExp(`\\bconst ${name}\\b[^=;]*=\\s*([^;]+);`, "gu"))];
  expect(values, `${name} in ${path}`).toHaveLength(1);
  const value = values[0]![1]!.trim();
  if (/^"[^"\\]*"$/u.test(value)) {
    return value.slice(1, -1);
  }
  const factors = value.split("*").map((factor) => Number(factor.trim().replaceAll("_", "")));
  expect(factors, `${name} in ${path}: ${value}`).not.toContain(Number.NaN);
  return factors.reduce((product, factor) => product * factor, 1);
}

const validation = "crates/transcoder/src/executor/validate.rs";
const analysis = "crates/media/src/audio/analysis";
const host = "apps/native/src-tauri/src";

it.each([
  [validation, "MAX_PICTURES", LIMITS.embeddedPictures],
  [validation, "MAX_OUTPUTS", LIMITS.transformOutputs],
  [validation, "MAX_INSPECT_RANGES", LIMITS.inspectRanges],
  [validation, "MAX_SILENCE_SECONDS", LIMITS.silenceSeconds],
  [validation, "MAX_IMAGE_WIDTH", LIMITS.imageWidth],
  [validation, "MAX_OPUS_KBPS", LIMITS.opusKbps],
  [validation, "TIME_BASE", CUE_FRAMES_PER_SECOND],
  ["crates/transcoder/src/http_io.rs", "CACHE_CONTROL", MEDIA_CACHE_CONTROL],
  ["crates/media/src/tags.rs", "MAX_CUE_BYTES", LIMITS.textFileBytes],
  ["crates/media/src/image/palette.rs", "SWATCH_COUNT", MAX_PALETTE_SWATCHES],
  [`${analysis}/mod.rs`, "ALGORITHM", CURRENT_AUDIO_ANALYSIS_ALGORITHM],
  [`${analysis}/loudness.rs`, "ABSOLUTE_GATE", LOUDNESS_HISTOGRAM_FLOOR],
  [`${analysis}/loudness.rs`, "HISTOGRAM_STEP", LOUDNESS_HISTOGRAM_STEP],
  [`${analysis}/loudness.rs`, "HISTOGRAM_BINS", LOUDNESS_HISTOGRAM_BINS],
  [`${analysis}/spectrum.rs`, "SPECTRUM_FLOOR_DB", SPECTRUM_FLOOR_DB],
  [`${analysis}/spectrum.rs`, "SPECTRUM_CEIL_DB", SPECTRUM_CEIL_DB],
  [`${analysis}/silence.rs`, "MAX_GAPS", MAX_SILENCE_GAPS],
  [`${analysis}/waveform.rs`, "POINTS", MAX_WAVEFORM_POINTS],
  [`${host}/device_name.rs`, "MAX_UNITS", DEVICE_NAME_MAX_LENGTH],
  ["crates/library/src/request.rs", "LIST_LENGTH", PART_LIST_LENGTH],
  ["crates/library/src/request.rs", "STRETCH_MAX", LIST_STRETCH_MAX],
  ["crates/library/src/read.rs", "COLLECTION_TRACKS", PART_COLLECTION_TRACKS],
  ["crates/library/src/answer.rs", "PLAYED_TRACKS", LIMITS.playlistTracks],
])("has the same value in Rust and in the shared core: %s %s", (path, name, shared) => {
  expect(constant(path, name)).toBe(shared);
});

it("uses the same name comparison length limit in Rust and core", () => {
  expect(constant("crates/search/src/similarity.rs", "COMPARED_LENGTH")).toBe(
    constant("packages/core/src/text/name-similarity.ts", "COMPARED_LENGTH"),
  );
});

it.each([
  ["web.rs", "REQUEST_BODY_BYTES", "apps/api/src/ops/body-limit.ts", "BODY_BYTES"],
  [
    "auth/relay.rs",
    "MAX_RATE_LIMIT_RETRIES",
    "packages/core/src/request-retry.ts",
    "MAX_RATE_LIMIT_RETRIES",
  ],
])("has the same value in the native host and in TypeScript: %s %s", (path, name, other, its) => {
  expect(constant(`${host}/${path}`, name)).toBe(constant(other, its));
});
