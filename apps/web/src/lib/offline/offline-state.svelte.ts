import { msg } from "@lingui/core/macro";

import type { ClientContext } from "#lib/client-context.svelte.ts";
import { LocalizedError, errorMessage, type UiMessage } from "#lib/i18n.ts";
import type { LibraryState } from "#lib/library/library-state.svelte.ts";
import {
  DEFAULT_OFFLINE_AUDIO_QUALITY,
  DEFAULT_OFFLINE_IMAGE_MAX_WIDTH,
  storeOfflineAudioQuality,
  storeOfflineImageMaxWidth,
  storedOfflineAudioQuality,
  storedOfflineImageMaxWidth,
  type OfflineAudioQuality,
  type OfflineImageMaxWidth,
} from "#lib/settings/device-settings.ts";
import type { Track } from "#lib/types.ts";
import { createOfflineStore } from "#platform/offline-store";

import { nextProgress, type OfflineProgress } from "./offline-progress";
import type { OfflineSnapshot, OfflineStore, SavedTrack } from "./offline-store";
import { offlineTracks } from "./offline-tracks";

/** What saving offline needs from the app it belongs to. */
export interface OfflineHost {
  readonly client: ClientContext;
  readonly library: LibraryState;
  error: UiMessage | null;
}

/** The music saved on this device, as the pages show it and change it. */
export class OfflineState {
  /** Set while the music being saved is not all there yet. */
  progress = $state.raw<OfflineProgress | null>(null);
  audioQuality = $state<OfflineAudioQuality>(DEFAULT_OFFLINE_AUDIO_QUALITY);
  imageMaxWidth = $state<OfflineImageMaxWidth>(DEFAULT_OFFLINE_IMAGE_MAX_WIDTH);
  #store = $state.raw<OfflineStore | null>(null);
  #saved = $state.raw<ReadonlyMap<string, SavedTrack>>(new Map());
  #waiting = $state.raw<ReadonlySet<string>>(new Set());
  readonly #host: OfflineHost;
  /** The saved files for the player, which must not start over when another track is saved. */
  #urls: ReadonlyMap<string, string> = new Map();

  readonly bytes = $derived([...this.#saved.values()].reduce((sum, track) => sum + track.bytes, 0));

  constructor(host: OfflineHost) {
    this.#host = host;
  }

  /** Whether this device can save music at all. */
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

  /** Reads what is saved for the user's current profile. */
  async start(userId: string): Promise<void> {
    if (typeof localStorage !== "undefined") {
      this.audioQuality = storedOfflineAudioQuality();
      this.imageMaxWidth = storedOfflineImageMaxWidth();
    }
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
      // The library works without its offline copies.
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
    this.audioQuality = quality;
    if (typeof localStorage !== "undefined") {
      storeOfflineAudioQuality(quality);
    }
    void this.update();
  }

  setImageMaxWidth(width: OfflineImageMaxWidth): void {
    this.imageMaxWidth = width;
    if (typeof localStorage !== "undefined") {
      storeOfflineImageMaxWidth(width);
    }
    void this.update();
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

  async remove(tracks: readonly Track[]): Promise<void> {
    await this.#change((store) => store.remove(tracks.map(({ id }) => id)));
  }

  async cancel(): Promise<void> {
    await this.#change((store) => store.cancel());
  }

  async clear(): Promise<void> {
    await this.#store?.clear();
  }

  /** Follows the library once it is in step with the server. */
  async update(): Promise<void> {
    await this.#store?.update(offlineTracks(this.#host.library, this.#options()));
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
