import type { ClientContext } from "#lib/client-context.svelte.ts";
import type { UiMessage } from "#lib/i18n.ts";

/** Track audio and artwork metadata prepared for offline download. */
export interface OfflineTrack {
  id: string;
  /** Playback audio URL. */
  url: string;
  /** Playback audio byte size, or 0 if unknown. */
  bytes: number;
  /** Artwork URLs associated with the track (album, artist, and playlist covers). */
  images: string[];
}

export interface SavedTrack {
  id: string;
  /** Local playback URL opened by the audio backend. */
  url: string;
  /** The canonical `/media/audio/...` path of the saved playback file. */
  mediaPath: string;
  /** The canonical `/media/image/...` paths saved with this track, in ascending order. */
  images: string[];
  bytes: number;
}

export interface OfflineSnapshot {
  saved: SavedTrack[];
  /** Track IDs queued for download but not yet stored. */
  waiting: string[];
}

export interface OfflineStoreListener {
  changed(snapshot: OfflineSnapshot): void;
  /** Reports asynchronous download errors occurring after `save` resolves. */
  failed(message: UiMessage): void;
}

/**
 * Platform-specific offline media store for a single profile. Manages stored files, metadata,
 * download ordering, and quota enforcement; the app drives it through methods and observes
 * updates via `changed`. Instantiated by `createOfflineStore` in `#platform/offline-store`.
 */
export interface OfflineStore {
  /** Loads persisted offline state and starts emitting updates. Pending downloads may wait for `update`. */
  start(listener: OfflineStoreListener): Promise<void>;
  stop(): void;
  /**
   * Queues tracks for offline storage. Resolves once accepted, or rejects the entire batch if
   * insufficient space is available without evicting previously saved tracks.
   */
  save(tracks: readonly OfflineTrack[]): Promise<void>;
  remove(ids: readonly string[]): Promise<void>;
  /** Cancels all queued tracks that have not finished downloading. */
  cancel(): Promise<void>;
  clear(): Promise<void>;
  /**
   * Prunes offline records for tracks no longer present in the library after a sync.
   * Never queues or starts downloads.
   */
  update(hasTrack: (id: string) => boolean): Promise<void>;
}

export type CreateOfflineStore = (client: ClientContext, userId: string) => OfflineStore | null;
