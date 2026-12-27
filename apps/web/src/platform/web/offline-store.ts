import { msg } from "@lingui/core/macro";
import { liveQuery, type Subscription } from "dexie";

import type { ClientContext } from "#lib/client-context.svelte.ts";
import { errorMessage } from "#lib/i18n.ts";
import { databaseFor, type UserDatabase } from "#lib/offline/db.ts";
import {
  chosenRecords,
  removedTracks,
  unneededFiles,
  type OfflineRecord,
} from "#lib/offline/offline-records.ts";
import { deviceFull, filesMissing, notEnoughStorage } from "#lib/offline/offline-space.ts";
import type {
  CreateOfflineStore,
  OfflineSnapshot,
  OfflineStore,
  OfflineStoreListener,
  OfflineTrack,
} from "#lib/offline/offline-store.ts";

/** Cache name prefix deleted by the service worker on sign-out. */
const cachePrefix = "streamist-media-";
/** Storage headroom reserved for the app shell and IndexedDB library data. */
const reservedBytes = 100_000_000;
const retryDelay = 30_000;

/** Raised on transient network or server errors so the download retries later. */
class Interrupted extends Error {}

async function fetchFile(url: string, signal: AbortSignal): Promise<Response> {
  let response;
  try {
    response = await fetch(url, { signal });
  } catch (error) {
    throw error instanceof TypeError ? new Interrupted() : error;
  }
  if ([401, 408, 429].includes(response.status) || response.status >= 500) {
    throw new Interrupted();
  }
  return response;
}

const path = (request: Request) => new URL(request.url).pathname;
const named = (error: unknown, name: string) =>
  error instanceof DOMException && error.name === name;

function snapshotOf(records: readonly OfflineRecord[]): OfflineSnapshot {
  return {
    saved: records
      .filter(({ waitingSince }) => waitingSince === null)
      .map(({ id, url, images, bytes }) => ({
        id,
        url,
        mediaPath: url,
        images: [...images].toSorted(),
        bytes,
      })),
    waiting: records.flatMap(({ id, waitingSince }) => (waitingSince === null ? [] : [id])),
  };
}

/**
 * Browser offline store backed by Cache Storage (served by the service worker) and the profile's
 * IndexedDB database. Downloads run only when requested via `save`, serialized across tabs with a Web Lock.
 */
class WebOfflineStore implements OfflineStore {
  readonly #db: UserDatabase;
  readonly #cacheName: string;
  readonly #stopped = new AbortController();
  #listener: OfflineStoreListener | null = null;
  #subscription: Subscription | null = null;
  #running = false;
  #runAgain = false;
  #retry: ReturnType<typeof setTimeout> | undefined;
  #download: { id: string; abort: AbortController } | null = null;
  /** Artwork URLs that returned non-OK responses, skipped until the next page reload. */
  readonly #missingImages = new Set<string>();

  constructor(client: ClientContext, userId: string) {
    this.#db = databaseFor(client, userId);
    this.#cacheName = `${cachePrefix}${client.profileKey(userId)}`;
  }

  async start(listener: OfflineStoreListener): Promise<void> {
    this.#listener = listener;
    await this.#reconcileWhenIdle();
    listener.changed(snapshotOf(await this.#db.offline.toArray()));
    this.#subscription = liveQuery(() => this.#db.offline.toArray()).subscribe({
      next: (records) => {
        listener.changed(snapshotOf(records));
      },
      error: (error: unknown) => {
        console.error("The offline record can no longer be followed", error);
      },
    });
  }

  stop(): void {
    this.#stopped.abort();
    this.#subscription?.unsubscribe();
    this.#download?.abort.abort();
    clearTimeout(this.#retry);
  }

  async save(tracks: readonly OfflineTrack[]): Promise<void> {
    // Request persistent storage so the browser avoids evicting offline media under storage pressure.
    void navigator.storage.persist().catch(() => false);
    const { quota, usage } = await navigator.storage.estimate();
    const queued = await this.#db.transaction("rw", this.#db.offline, async () => {
      const records = await this.#db.offline.toArray();
      const chosen = chosenRecords(records, tracks, Date.now());
      if (chosen.length === 0) {
        return 0;
      }
      const replaced = new Set(chosen.map(({ id }) => id));
      const savedUrls = new Set(
        records.filter(({ waitingSince }) => waitingSince === null).map(({ url }) => url),
      );
      const needed = chosen
        .filter(({ url }) => !savedUrls.has(url))
        .reduce((sum, { bytes }) => sum + bytes, 0);
      const promised = records
        .filter(({ id, waitingSince }) => waitingSince !== null && !replaced.has(id))
        .reduce((sum, { bytes }) => sum + bytes, 0);
      if (quota !== undefined && usage !== undefined) {
        const free = Math.max(0, quota - usage - promised - reservedBytes);
        if (needed > free) {
          throw notEnoughStorage(needed, free);
        }
      }
      await this.#db.offline.bulkPut(chosen);
      return chosen.length;
    });
    if (queued > 0) {
      this.#run();
    }
  }

  async remove(ids: readonly string[]): Promise<void> {
    await this.#db.offline.bulkDelete([...ids]);
    if (this.#download && ids.includes(this.#download.id)) {
      this.#download.abort.abort();
    }
    await this.#removeUnneeded();
  }

  async cancel(): Promise<void> {
    const records = await this.#db.offline.toArray();
    await this.remove(snapshotOf(records).waiting);
  }

  async clear(): Promise<void> {
    await this.remove((await this.#db.offline.toArray()).map(({ id }) => id));
  }

  async update(hasTrack: (id: string) => boolean): Promise<void> {
    const removed = await this.#db.transaction("rw", this.#db.offline, async () => {
      const gone = removedTracks(await this.#db.offline.toArray(), hasTrack);
      if (gone.length > 0) {
        await this.#db.offline.bulkDelete(gone);
      }
      return gone.length;
    });
    if (removed > 0) {
      await this.#removeUnneeded();
    }
  }

  async #reconcileWhenIdle(): Promise<void> {
    await navigator.locks.request(
      `streamist-offline:${this.#cacheName}`,
      {
        ifAvailable: true,
      },
      async (lock) => {
        if (!lock) {
          return;
        }
        const cache = await caches.open(this.#cacheName);
        const stored = new Set((await cache.keys()).map(path));
        const dropped = await this.#db.transaction("rw", this.#db.offline, async () => {
          const records = await this.#db.offline.toArray();
          const stale = records
            .filter(({ url, waitingSince }) => waitingSince !== null || !stored.has(url))
            .map(({ id }) => id);
          if (stale.length > 0) {
            await this.#db.offline.bulkDelete(stale);
          }
          return stale.length;
        });
        if (dropped > 0) {
          await this.#removeUnneeded();
        }
      },
    );
  }

  async #removeUnneeded(): Promise<void> {
    const cache = await caches.open(this.#cacheName);
    const stored = (await cache.keys()).map(path);
    for (const file of unneededFiles(stored, await this.#db.offline.toArray())) {
      await cache.delete(file);
    }
  }

  #run(): void {
    this.#runAgain = true;
    if (this.#running || this.#stopped.signal.aborted) {
      return;
    }
    this.#running = true;
    clearTimeout(this.#retry);
    void this.#work().finally(() => {
      this.#running = false;
      if (this.#runAgain) {
        this.#run();
      }
    });
  }

  async #work(): Promise<void> {
    try {
      await navigator.locks.request(
        `streamist-offline:${this.#cacheName}`,
        { signal: this.#stopped.signal },
        async () => {
          while (this.#runAgain) {
            this.#runAgain = false;
            await this.#downloadWaiting();
            await this.#removeUnneeded();
          }
        },
      );
    } catch (error) {
      this.#runAgain = false;
      if (this.#stopped.signal.aborted) {
        return;
      }
      if (error instanceof Interrupted) {
        this.#retry = setTimeout(() => {
          this.#run();
        }, retryDelay);
        return;
      }
      // Cancel remaining queued downloads because a non-transient error will repeat for subsequent tracks.
      await this.cancel();
      this.#listener?.failed(
        named(error, "QuotaExceededError")
          ? deviceFull
          : errorMessage(error, msg`Could not save offline`),
      );
    }
  }

  async #downloadWaiting(): Promise<void> {
    let missing = 0;
    for (;;) {
      const waiting = await this.#db.offline
        .filter(({ waitingSince }) => waitingSince !== null)
        .sortBy("waitingSince");
      const next = waiting[0];
      if (!next) {
        break;
      }
      const abort = new AbortController();
      this.#download = { id: next.id, abort };
      try {
        if (!(await this.#downloadTrack(next, abort.signal))) {
          missing += 1;
          await this.remove([next.id]);
        }
      } catch (error) {
        if (!abort.signal.aborted || this.#stopped.signal.aborted) {
          throw error;
        }
      } finally {
        this.#download = null;
      }
    }
    if (missing > 0) {
      this.#listener?.failed(filesMissing);
    }
  }

  /** Caches a track's audio and artwork files; returns false if the audio file is unavailable. */
  async #downloadTrack(record: OfflineRecord, signal: AbortSignal): Promise<boolean> {
    const cache = await caches.open(this.#cacheName);
    for (const image of record.images) {
      await this.#storeImage(cache, image, signal);
    }
    if (!(await cache.match(record.url))) {
      const response = await fetchFile(record.url, signal);
      if (!response.ok) {
        return false;
      }
      await this.#put(cache, record.url, response);
    }
    const stored = await (await cache.match(record.url))?.blob();
    const kept = await this.#db.offline
      .where({ id: record.id })
      .filter(({ url }) => url === record.url)
      .modify({ bytes: stored?.size ?? record.bytes, waitingSince: null });
    if (kept === 0) {
      // Track record was removed or replaced concurrently (e.g. from another tab).
      await this.#removeUnneeded();
    }
    return true;
  }

  /** Caches an artwork image if available; missing images do not fail the track download. */
  async #storeImage(cache: Cache, image: string, signal: AbortSignal): Promise<void> {
    if (this.#missingImages.has(image) || (await cache.match(image))) {
      return;
    }
    const response = await fetchFile(image, signal);
    if (response.ok) {
      await this.#put(cache, image, response);
    } else {
      this.#missingImages.add(image);
    }
  }

  async #put(cache: Cache, url: string, response: Response): Promise<void> {
    try {
      // Clone into a fresh Response because redirected responses cannot satisfy all fetch modes.
      await cache.put(url, new Response(response.body, { headers: response.headers }));
    } catch (error) {
      // Connection dropped mid-stream while reading the response body.
      throw error instanceof TypeError || named(error, "NetworkError") ? new Interrupted() : error;
    }
  }
}

/** Offline storage requires Cache Storage, Web Locks, and StorageManager (secure contexts only). */
export const createOfflineStore: CreateOfflineStore = (client, userId) =>
  "caches" in globalThis && "locks" in navigator && "storage" in navigator
    ? new WebOfflineStore(client, userId)
    : null;

/** Deletes offline media caches for all profiles; IndexedDB records are deleted with user databases. */
export async function purgeOfflineFiles(_client: ClientContext, _userId: string): Promise<void> {
  if (!("caches" in globalThis)) {
    return;
  }
  for (const name of await caches.keys()) {
    if (name.startsWith(cachePrefix)) {
      await caches.delete(name);
    }
  }
}
