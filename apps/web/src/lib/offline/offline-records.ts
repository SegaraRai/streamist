import type { OfflineTrack } from "./offline-store";

/** A track the browser keeps or is about to keep offline. */
export interface OfflineRecord extends OfflineTrack {
  /** When the track was chosen, while its playback file is still to be stored. */
  waitingSince: number | null;
}

/** Records for newly chosen tracks; those saved or waiting already stay as they are. */
export function chosenRecords(
  records: readonly OfflineRecord[],
  tracks: readonly OfflineTrack[],
  now: number,
): OfflineRecord[] {
  const known = new Set(records.map(({ id, url }) => `${id} ${url}`));
  const chosen = new Map(tracks.map((track) => [track.id, track]));
  return [...chosen.values()]
    .filter(({ id, url }) => !known.has(`${id} ${url}`))
    .map((track, index) => ({
      ...track,
      waitingSince: now + index,
    }));
}

/** What changes in the records so that they follow the library. */
export function followLibrary(
  records: readonly OfflineRecord[],
  track: (id: string) => OfflineTrack | undefined,
  now: number,
): { removed: string[]; changed: OfflineRecord[] } {
  const removed: string[] = [];
  const changed: OfflineRecord[] = [];
  for (const record of records) {
    const current = track(record.id);
    if (!current) {
      removed.push(record.id);
    } else if (current.url !== record.url) {
      changed.push({
        ...current,
        waitingSince: record.waitingSince ?? now,
      });
    } else if (current.images.join() !== record.images.join()) {
      changed.push({
        ...record,
        images: current.images,
      });
    }
  }
  return { removed, changed };
}

/** The paths of stored files that no record needs. */
export function unneededFiles(
  stored: readonly string[],
  records: readonly OfflineRecord[],
): string[] {
  const needed = new Set(records.flatMap(({ url, images }) => [url, ...images]));
  return stored.filter((path) => !needed.has(path));
}
