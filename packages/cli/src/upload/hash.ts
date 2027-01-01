import { readFile } from "node:fs/promises";
import { basename } from "node:path";

import {
  cueFileForBinding,
  decodeCueSheet,
  detectCueSheetEncoding,
  parseCueSheet,
  planCueFileTrackRanges,
  validateCueSheet,
  type CueFile,
  type CueSheet,
  type CueTextEncoding,
} from "@streamist/core/cue";
import { z } from "zod";

import { cueEncoding, planSources, runTranscoder } from "./upload.ts";

const HashResultSchema = z.object({
  audio_info: z.object({
    codec: z.string(),
    lossless: z.boolean(),
  }),
  embedded_cue: z.string().optional(),
  pcm_sha256: z.array(z.string()),
});

/** Hashes a file, or ranges of it in CUE frames, as an import records them. */
export type PcmHasher = (
  path: string,
  ranges?: Array<{
    startFrame: number;
    endFrame: number | null;
  }>,
) => Promise<z.infer<typeof HashResultSchema>>;

/** One track that importing the file would make. */
export interface TrackHash {
  path: string;
  /** From the CUE sheet; null for a file that is one track. */
  trackNumber: number | null;
  title: string | null;
  codec: string;
  lossless: boolean;
  pcmSha256: string;
}

/** Run `streamist-transcoder hash`. */
export function binaryHasher(binary: string): PcmHasher {
  return async (path, ranges = []) =>
    HashResultSchema.parse(
      JSON.parse(
        await runTranscoder(binary, [
          "hash",
          path,
          ...ranges.map(
            ({ startFrame, endFrame }) => `${String(startFrame)}-${String(endFrame ?? "")}`,
          ),
        ]),
      ),
    );
}

/**
 * Hashes the audio of every track that importing `input` would make: files with a CUE sheet,
 * separate or embedded, are cut into its tracks.
 */
export async function hashTracks(
  input: string,
  hash: PcmHasher,
  options: {
    cueEncoding?: CueTextEncoding | undefined;
    ignoreEmbeddedCue?: boolean | undefined;
  } = {},
): Promise<TrackHash[]> {
  const tracks: TrackHash[] = [];
  const add = (path: string, result: Awaited<ReturnType<PcmHasher>>, cueFile?: CueFile) => {
    for (const [index, pcmSha256] of result.pcm_sha256.entries()) {
      const track = cueFile?.tracks[index];
      tracks.push({
        path,
        trackNumber: track?.number ?? null,
        title: track?.title ?? null,
        codec: result.audio_info.codec,
        lossless: result.audio_info.lossless,
        pcmSha256,
      });
    }
  };
  const { sources } = await planSources(input, {
    cueEncoding: options.cueEncoding,
    oneAlbum: true,
  });
  for (const source of sources) {
    let sheet: CueSheet | undefined;
    for (const file of source.files) {
      if (file.kind === "cueSheet") {
        sheet = parseCueSheet(decodeCueSheet(await readFile(file.path), file.textEncoding));
      }
      if (file.kind !== "audio") {
        continue;
      }
      const name = basename(file.path);
      try {
        if (sheet) {
          const cueFile = cueFileForBinding(sheet, {
            cueFileIndex: file.cueFileIndex!,
            cueFileName: file.cueFileName!,
          });
          add(file.path, await hash(file.path, planCueFileTrackRanges(cueFile)), cueFile);
          continue;
        }
        const whole = await hash(file.path);
        if (whole.embedded_cue === undefined || options.ignoreEmbeddedCue) {
          add(file.path, whole);
          continue;
        }
        const bytes = Buffer.from(whole.embedded_cue, "base64");
        const embedded = parseCueSheet(
          decodeCueSheet(
            bytes,
            cueEncoding(name, detectCueSheetEncoding(bytes), options.cueEncoding),
          ),
        );
        validateCueSheet(embedded, {
          allowMultipleFiles: false,
        });
        const cueFile = embedded.files[0]!;
        add(file.path, await hash(file.path, planCueFileTrackRanges(cueFile)), cueFile);
      } catch (error) {
        throw new Error(
          `Cannot hash ${name}: ${error instanceof Error ? error.message : String(error)}`,
          {
            cause: error,
          },
        );
      }
    }
  }
  return tracks;
}
