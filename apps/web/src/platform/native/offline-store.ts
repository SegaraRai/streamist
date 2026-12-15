import { msg } from "@lingui/core/macro";
import { invoke } from "@tauri-apps/api/core";

import type { ClientContext } from "#lib/client-context.svelte.ts";
import { errorMessage } from "#lib/i18n.ts";
import { notEnoughStorage } from "#lib/offline/offline-space.ts";
import type {
  CreateOfflineStore,
  OfflineStore,
  OfflineStoreListener,
  OfflineTrack,
} from "#lib/offline/offline-store.ts";

interface OfflineEntry {
  trackId: string;
  url: string;
  bytes: number;
  localUrl: string;
}

const maxOfflineBytes = 2_000_000_000;

/**
 * The host writes the files, one track at a time; the record of them is still kept by the page,
 * in local storage.
 */
class NativeOfflineStore implements OfflineStore {
  readonly savesCollections = false;

  readonly #client: ClientContext;
  readonly #userId: string;
  readonly #key: string;
  #listener: OfflineStoreListener | null = null;
  #waiting: OfflineTrack[] = [];
  #running = false;

  constructor(client: ClientContext, userId: string) {
    this.#client = client;
    this.#userId = userId;
    this.#key = `streamist:offline-tracks:${client.profileKey(userId)}`;
  }

  async start(listener: OfflineStoreListener): Promise<void> {
    this.#listener = listener;
    this.#changed();
  }

  stop(): void {
    this.#listener = null;
    this.#waiting = [];
  }

  async save(tracks: readonly OfflineTrack[]): Promise<void> {
    const needed = tracks.reduce((sum, { bytes }) => sum + bytes, 0);
    const used = [...this.#entries(), ...this.#waiting].reduce((sum, { bytes }) => sum + bytes, 0);
    if (used + needed > maxOfflineBytes) {
      throw notEnoughStorage(needed, Math.max(0, maxOfflineBytes - used));
    }
    this.#waiting.push(...tracks);
    this.#changed();
    if (!this.#running) {
      this.#running = true;
      void this.#download().finally(() => {
        this.#running = false;
      });
    }
  }

  async remove(ids: readonly string[]): Promise<void> {
    this.#waiting = this.#waiting.filter(({ id }) => !ids.includes(id));
    for (const trackId of ids) {
      await this.#invoke("native_media_remove", {
        trackId,
      });
    }
    this.#store(this.#entries().filter(({ trackId }) => !ids.includes(trackId)));
  }

  async cancel(): Promise<void> {
    this.#waiting = [];
    this.#changed();
  }

  async clear(): Promise<void> {
    this.#waiting = [];
    await this.remove(this.#entries().map(({ trackId }) => trackId));
  }

  async update(): Promise<void> {
    // The files stay playable whatever the library does; nothing waits beyond the page.
  }

  async #download(): Promise<void> {
    for (let track = this.#waiting[0]; track; track = this.#waiting[0]) {
      const { id, url } = track;
      try {
        const result = await this.#invoke<{ bytes: number; localUrl: string }>(
          "native_media_download",
          {
            profile: this.#client.scope.profile ?? "owner",
            trackId: id,
            sourceUrl: url,
          },
        );
        if (this.#waiting[0] === track) {
          this.#waiting.shift();
          this.#store([
            ...this.#entries().filter(({ trackId }) => trackId !== id),
            {
              trackId: id,
              url,
              ...result,
            },
          ]);
        } else {
          await this.#invoke("native_media_remove", {
            trackId: id,
          });
        }
      } catch (error) {
        this.#waiting = this.#waiting.filter((waiting) => waiting !== track);
        this.#changed();
        this.#listener?.failed(errorMessage(error, msg`Could not save offline`));
      }
    }
  }

  #invoke<T = void>(command: string, args: Record<string, string>): Promise<T> {
    return invoke<T>(command, {
      account: this.#client.scope.account,
      userId: this.#userId,
      ...args,
    });
  }

  #entries(): OfflineEntry[] {
    try {
      const parsed: unknown = JSON.parse(localStorage.getItem(this.#key) ?? "[]");
      return Array.isArray(parsed)
        ? parsed.filter(
            (value): value is OfflineEntry =>
              typeof value === "object" &&
              value !== null &&
              typeof value.trackId === "string" &&
              typeof value.url === "string" &&
              typeof value.localUrl === "string" &&
              typeof value.bytes === "number",
          )
        : [];
    } catch {
      return [];
    }
  }

  #store(entries: readonly OfflineEntry[]): void {
    localStorage.setItem(this.#key, JSON.stringify(entries));
    this.#changed();
  }

  #changed(): void {
    this.#listener?.changed({
      saved: this.#entries().map(({ trackId, localUrl, bytes }) => ({
        id: trackId,
        url: localUrl,
        bytes,
      })),
      waiting: this.#waiting.map(({ id }) => id),
    });
  }
}

export const createOfflineStore: CreateOfflineStore = (client, userId) =>
  new NativeOfflineStore(client, userId);

/** Removes the files of every profile of the account. The host needs its session to do so. */
export async function purgeOfflineFiles(client: ClientContext, userId: string): Promise<void> {
  await invoke("native_media_clear", {
    account: client.scope.account,
    userId,
  });
}
