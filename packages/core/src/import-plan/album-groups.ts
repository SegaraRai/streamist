import { artistNameKey } from "../library/artist-name-key.ts";
import { fileStem } from "../media/upload-formats.ts";
import type { AlbumTags } from "./album-tags.ts";

/** Maximum number of files read concurrently for tag parsing. */
const CONCURRENT_READS = 8;

/** Audio files to import as one album. */
export interface AlbumGroup<T> {
  /** Album title from the first file's tags, or null if untagged or unread. */
  title: string | null;
  files: T[];
}

/**
 * Groups loose audio files by album tags while preserving input order. Files sharing an album title
 * stay in one album even if track artists differ (e.g., compilations), unless they specify
 * different album artists. Untagged files form a single group; a single-file input skips tag
 * reading.
 *
 * Splitting too much is easier to repair than splitting too little: albums can be merged.
 */
export async function groupByAlbum<T>(
  files: readonly T[],
  read: (file: T) => Promise<AlbumTags>,
): Promise<AlbumGroup<T>[]> {
  if (files.length === 1) {
    return [
      {
        title: null,
        files: [...files],
      },
    ];
  }
  const tags = Array.from<AlbumTags>({ length: files.length });
  let next = 0;
  await Promise.all(
    Array.from({ length: CONCURRENT_READS }, async () => {
      while (next < files.length) {
        const index = next++;
        tags[index] = await read(files[index]!);
      }
    }),
  );
  const artistsByTitle = new Map<string, Set<string>>();
  const keys = tags.map(({ album, albumArtist }) => {
    const title = album && artistNameKey(album);
    const artist = albumArtist && artistNameKey(albumArtist);
    if (title && artist) {
      artistsByTitle.set(title, (artistsByTitle.get(title) ?? new Set()).add(artist));
    }
    return {
      title,
      artist,
    };
  });
  const groups = new Map<string, AlbumGroup<T>>();
  for (const [index, file] of files.entries()) {
    const { title, artist } = keys[index]!;
    const artists = [...((title && artistsByTitle.get(title)) || [])];
    // Group a file without an album artist with the other files when they share a single album artist.
    const key = title
      ? JSON.stringify([title, artist || (artists.length === 1 ? artists[0] : null)])
      : "";
    const group = groups.get(key);
    if (group) {
      group.files.push(file);
    } else {
      groups.set(key, {
        title: tags[index]!.album,
        files: [file],
      });
    }
  }
  return [...groups.values()];
}

/** Finds the album group containing an audio file with the same filename stem as the lyrics file. */
export function albumOfLyrics<T extends { name: string }>(
  albums: readonly AlbumGroup<T>[],
  lyricsName: string,
): AlbumGroup<T> | undefined {
  const stem = fileStem(lyricsName);
  return albums.find(({ files }) => files.some(({ name }) => fileStem(name) === stem));
}
