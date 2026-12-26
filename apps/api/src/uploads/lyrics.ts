import { LIMITS } from "@streamist/core/limits";
import { decodeLyrics, fileStem, isLyricsFile, type SourceFileKind } from "@streamist/core/media";

export interface LyricsCandidate {
  filename: string;
  kind: SourceFileKind;
  objectKey: string;
  byteSize: number;
}

/** Files read from R2 at once; a Worker keeps no more connections open. */
const READS = 6;

/**
 * Pairs each audio file with the lyrics file that has its name. A name that several audio files or
 * several lyrics files share tells nothing, so those stay without.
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
 * Reads the lyrics files of an import, by the audio file they belong to. The import goes on without
 * those that cannot be used: the files stay with it, and lyrics can be added later.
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
  // Text takes at most twice the bytes it has in UTF-8, so a larger file need not be read.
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
