import type { ClientContext } from "#lib/client-context.svelte.ts";
import type { UiMessage } from "#lib/i18n.ts";

/** A track of the library as it is saved offline. */
export interface OfflineTrack {
  id: string;
  /** The playback file. */
  url: string;
  /** The size of the playback file, or 0 when the library does not tell. */
  bytes: number;
  /** The artwork shown with the track: of its album, its artists and its playlists. */
  images: string[];
}

export interface SavedTrack {
  id: string;
  /** What a player opens to play the saved file. */
  url: string;
  /** The canonical `/media/audio/...` path of the saved playback file. */
  mediaPath: string;
  /** The canonical `/media/image/...` paths saved with this track, in ascending order. */
  images: string[];
  bytes: number;
}

export interface OfflineSnapshot {
  saved: SavedTrack[];
  /** Tracks that are chosen but not stored yet. */
  waiting: string[];
}

export interface OfflineStoreListener {
  changed(snapshot: OfflineSnapshot): void;
  /** Reports what went wrong after `save` returned. */
  failed(message: UiMessage): void;
}

/**
 * The music one profile keeps on this device. The store owns the files, the record of them, the
 * order of downloads and the space they take; the app only asks and shows what `changed` reports.
 * Every platform has its own, created by `createOfflineStore` of `#platform/offline-store`.
 */
export interface OfflineStore {
  /** Reads what is saved and begins to report changes. Downloads may wait for `update`. */
  start(listener: OfflineStoreListener): Promise<void>;
  stop(): void;
  /**
   * Chooses tracks to save. It returns once they are accepted, and refuses all of them when they
   * do not fit; nothing saved earlier gives way to them.
   */
  save(tracks: readonly OfflineTrack[]): Promise<void>;
  remove(ids: readonly string[]): Promise<void>;
  /** Gives up the tracks that are still waiting. */
  cancel(): Promise<void>;
  clear(): Promise<void>;
  /**
   * Follows the library after a sync by removing tracks that are no longer in the library.
   * Never queues or starts downloads.
   */
  update(hasTrack: (id: string) => boolean): Promise<void>;
}

export type CreateOfflineStore = (client: ClientContext, userId: string) => OfflineStore | null;
