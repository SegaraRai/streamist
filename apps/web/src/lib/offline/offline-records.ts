import type { OfflineTrack } from "./offline-store.ts";

/** IndexedDB record for a track saved or queued for offline playback. */
export interface OfflineRecord extends OfflineTrack {
  /** Timestamp when the track was queued, or null once its audio file is stored. */
  waitingSince: number | null;
}

/** Key identifying the exact audio file and artwork set stored for a track. */
function trackKey(track: Pick<OfflineTrack, "id" | "url" | "images">): string {
  return `${track.id}\0${track.url}\0${track.images.join("\0")}`;
}

/** Builds new queued records for selected tracks, skipping tracks already saved or queued with identical files. */
export function chosenRecords(
  records: readonly OfflineRecord[],
  tracks: readonly OfflineTrack[],
  now: number,
): OfflineRecord[] {
  const known = new Set(records.map(trackKey));
  const chosen = new Map(tracks.map((track) => [track.id, track]));
  return [...chosen.values()]
    .filter((track) => !known.has(trackKey(track)))
    .map((track, index) => ({
      ...track,
      waitingSince: now + index,
    }));
}

/** Saved or waiting track IDs that are no longer present in the library. */
export function removedTracks(
  records: readonly OfflineRecord[],
  hasTrack: (id: string) => boolean,
): string[] {
  return records.filter(({ id }) => !hasTrack(id)).map(({ id }) => id);
}

/** Returns stored file paths not referenced by any offline record. */
export function unneededFiles(
  stored: readonly string[],
  records: readonly OfflineRecord[],
): string[] {
  const needed = new Set(records.flatMap(({ url, images }) => [url, ...images]));
  return stored.filter((path) => !needed.has(path));
}
