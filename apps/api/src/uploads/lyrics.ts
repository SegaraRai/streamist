import { LIMITS } from "@streamist/core/limits";
import { decodeLyrics, fileStem, isLyricsFile, type SourceFileKind } from "@streamist/core/media";

export interface LyricsCandidate {
  filename: string;
  kind: SourceFileKind;
  objectKey: string;
  byteSize: number;
}

/** Maximum concurrent R2 reads (bounded by the Workers simultaneous connection limit). */
const READS = 6;

/**
 * Pairs each audio file with a matching lyrics file by normalized filename stem.
 * Ambiguous stems shared by multiple audio or lyrics files are left unpaired.
 */
export function pairLyrics<T extends LyricsCandidate>(files: readonly T[]): Map<T, T> {
  const byStem = (chosen: readonly T[]) =>
    Map.groupBy(chosen, ({ filename }) => fileStem(filename));
  const audio = byStem(files.filter(({ kind }) => kind === "audio"));
  const lyrics = byStem(
    files.filter(({ kind, filename }) => kind === "supplemental" && isLyricsFile(filename)),
  );
  const pairs = new Map<T, T>();
  for (const [stem, [file, ...others]] of lyrics) {
    const [track, ...sameName] = audio.get(stem) ?? [];
    if (file && track && !others.length && !sameName.length) {
      pairs.set(track, file);
    }
  }
  return pairs;
}

/**
 * Reads paired lyrics files for an import, keyed by audio file. Unusable files are skipped and
 * reported so the import can still proceed.
 */
export async function readLyrics<T extends LyricsCandidate>(
  media: Pick<R2Bucket, "get">,
  files: readonly T[],
): Promise<{ lyrics: Map<T, string>; skipped: T[] }> {
  const lyrics = new Map<T, string>();
  const skipped: T[] = [];
  const pairs = [...pairLyrics(files)];
  await Promise.all(
    Array.from({ length: Math.min(READS, pairs.length) }, async () => {
      for (let pair = pairs.pop(); pair; pair = pairs.pop()) {
        const [audio, file] = pair;
        const text = await readText(media, file);
        if (text === null) {
          skipped.push(file);
        } else if (text) {
          lyrics.set(audio, text);
        }
      }
    }),
  );
  return { lyrics, skipped };
}

async function readText(
  media: Pick<R2Bucket, "get">,
  { objectKey, byteSize }: LyricsCandidate,
): Promise<string | null> {
  // UTF-16/UTF-8 worst-case encoding cannot exceed 2x raw bytes, so skip obviously oversized files.
  if (byteSize > LIMITS.importedLyricsBytes * 2) {
    return null;
  }
  const object = await media.get(objectKey);
  if (!object) {
    return null;
  }
  const text = decodeLyrics(await object.arrayBuffer());
  const size = new TextEncoder().encode(JSON.stringify(text)).byteLength;
  return size > LIMITS.importedLyricsBytes ? null : text;
}
