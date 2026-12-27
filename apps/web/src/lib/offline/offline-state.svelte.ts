import { msg } from "@lingui/core/macro";
import type { Track } from "@streamist/client";

import type { ClientContext } from "#lib/client-context.svelte.ts";
import { LocalizedError, errorMessage, type UiMessage } from "#lib/i18n.ts";
import type { LibraryState } from "#lib/library/library-state.svelte.ts";
import type { DeviceSettingsState } from "#lib/settings/device-settings-state.svelte.ts";
import {
  type OfflineAudioQuality,
  type OfflineImageMaxWidth,
} from "#lib/settings/device-settings.ts";
import { createOfflineStore } from "#platform/offline-store";

import { nextProgress, type OfflineProgress } from "./offline-progress.ts";
import type { OfflineSnapshot, OfflineStore, OfflineTrack, SavedTrack } from "./offline-store.ts";
import { offlineTracks } from "./offline-tracks.ts";

function canonicalMediaPath(url: string): string {
  const pathname = url.startsWith("/") ? url : new URL(url).pathname;
  const index = pathname.lastIndexOf("/media/");
  return index === -1 ? pathname : pathname.slice(index);
}

function matchesCurrent(saved: SavedTrack, current: OfflineTrack): boolean {
  if (saved.mediaPath !== canonicalMediaPath(current.url)) {
    return false;
  }
  const currentImages = current.images.map(canonicalMediaPath).toSorted();
  if (saved.images.length !== currentImages.length) {
    return false;
  }
  return saved.images.every((image, index) => image === currentImages[index]);
}

/** Host interface required by `OfflineState` from `AppState`. */
export interface OfflineHost {
  readonly client: ClientContext;
  readonly library: LibraryState;
  readonly device: DeviceSettingsState;
  error: UiMessage | null;
}

/** Reactive state and actions for tracks saved offline on this device. */
export class OfflineState {
  /** Active batch download progress, or null when no tracks are queued. */
  progress = $state.raw<OfflineProgress | null>(null);

  #store = $state.raw<OfflineStore | null>(null);
  #saved = $state.raw<ReadonlyMap<string, SavedTrack>>(new Map());
  #waiting = $state.raw<ReadonlySet<string>>(new Set());
  readonly #host: OfflineHost;
  /** Non-reactive map of saved track URLs for the player so saving another track does not re-trigger playback effects. */
  #urls: ReadonlyMap<string, string> = new Map();

  readonly bytes = $derived([...this.#saved.values()].reduce((sum, track) => sum + track.bytes, 0));

  /** Saved tracks whose stored audio or artwork no longer matches the current offline settings. */
  readonly #outdated = $derived.by(() => {
    if (this.#saved.size === 0 || this.#host.library.status !== "ready") {
      return [] as OfflineTrack[];
    }
    const find = offlineTracks(this.#host.library, {
      audioQuality: this.audioQuality,
      imageMaxWidth: this.imageMaxWidth,
    });
    const outdated: OfflineTrack[] = [];
    for (const saved of this.#saved.values()) {
      const current = find(saved.id);
      if (current && !matchesCurrent(saved, current)) {
        outdated.push(current);
      }
    }
    return outdated;
  });

  get audioQuality(): OfflineAudioQuality {
    return this.#host.device.values.offlineAudioQuality;
  }

  get imageMaxWidth(): OfflineImageMaxWidth {
    return this.#host.device.values.offlineImageMaxWidth;
  }

  get outdatedCount(): number {
    return this.#outdated.length;
  }

  constructor(host: OfflineHost) {
    this.#host = host;
  }

  /** Whether offline storage is supported and initialized on this device. */
  get available(): boolean {
    return this.#store !== null;
  }

  get count(): number {
    return this.#saved.size;
  }

  isSaved(trackId: string): boolean {
    return this.#saved.has(trackId);
  }

  isWaiting(trackId: string): boolean {
    return this.#waiting.has(trackId);
  }

  urlFor(trackId: string): string | undefined {
    return this.#urls.get(trackId);
  }

  /** Initializes the offline store for the current profile and subscribes to updates. */
  async start(userId: string): Promise<void> {
    const store = createOfflineStore(this.#host.client, userId);
    if (!store) {
      return;
    }
    try {
      await store.start({
        changed: (snapshot) => {
          this.#show(snapshot);
        },
        failed: (message) => {
          this.#host.error = message;
        },
      });
      this.#store = store;
    } catch (error) {
      // Offline storage is optional; the library remains usable without cached copies.
      console.error("Music saved offline is unavailable", error);
    }
  }

  stop(): void {
    this.#store?.stop();
    this.#store = null;
    this.#show({
      saved: [],
      waiting: [],
    });
  }

  setAudioQuality(quality: OfflineAudioQuality): void {
    this.#host.device.set("offlineAudioQuality", quality);
  }

  setImageMaxWidth(width: OfflineImageMaxWidth): void {
    this.#host.device.set("offlineImageMaxWidth", width);
  }

  #options() {
    return {
      audioQuality: this.audioQuality,
      imageMaxWidth: this.imageMaxWidth,
    };
  }

  async save(tracks: readonly Track[]): Promise<void> {
    await this.#change(async (store) => {
      const find = offlineTracks(this.#host.library, this.#options());
      const resolved = tracks.flatMap(({ id }) => find(id) ?? []);
      if (resolved.length === 0) {
        throw new LocalizedError(msg`This track has no playback version to save offline`);
      }
      await store.save(resolved);
    });
  }

  /** Explicitly redownloads saved tracks whose files differ from the current offline settings. */
  async redownload(): Promise<void> {
    const outdated = this.#outdated;
    if (outdated.length === 0) {
      return;
    }
    await this.#change((store) => store.save(outdated));
  }

  async remove(tracks: readonly Track[]): Promise<void> {
    await this.#change((store) => store.remove(tracks.map(({ id }) => id)));
  }

  async cancel(): Promise<void> {
    await this.#change((store) => store.cancel());
  }

  async clear(): Promise<void> {
    await this.#store?.clear();
  }

  /** Removes offline copies of tracks that are no longer in the library. Never starts downloads. */
  async update(): Promise<void> {
    if (this.#host.library.status !== "ready") {
      return;
    }
    const ids = new Set(this.#host.library.tracks.map(({ id }) => id));
    await this.#store?.update((id) => ids.has(id));
  }

  async #change(action: (store: OfflineStore) => Promise<void>): Promise<void> {
    if (!this.#store) {
      return;
    }
    try {
      await action(this.#store);
    } catch (error) {
      this.#host.error = errorMessage(error, msg`Could not change the music saved offline`);
    }
  }

  #show({ saved, waiting }: OfflineSnapshot): void {
    this.#saved = new Map(saved.map((track) => [track.id, track]));
    this.#urls = new Map(saved.map(({ id, url }) => [id, url]));
    this.#waiting = new Set(waiting);
    this.progress = nextProgress(this.progress, waiting.length);
  }
}
