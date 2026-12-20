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

/** The service worker deletes the caches of this name when the user signs out. */
const cachePrefix = "streamist-media-";
/** Left free for the app itself and the library. */
const reservedBytes = 100_000_000;
const retryDelay = 30_000;

/** The server or the connection is not there now, and the download is to go on later. */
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
 * Keeps the files in Cache Storage, where the service worker finds them, and the record of them
 * in the profile's database. Downloads run only when explicitly requested via `save`. One tab at
 * a time downloads, under a lock.
 */
class WebOfflineStore implements OfflineStore {
  readonly #db: UserDatabase;
  readonly #cacheName: string;
  readonly #userId: string;
  readonly #stopped = new AbortController();
  #listener: OfflineStoreListener | null = null;
  #subscription: Subscription | null = null;
  #running = false;
  #runAgain = false;
  #retry: ReturnType<typeof setTimeout> | undefined;
  #download: { id: string; abort: AbortController } | null = null;
  /** Artwork the server did not give, which is not asked for again until the page reloads. */
  readonly #missingImages = new Set<string>();

  constructor(client: ClientContext, userId: string) {
    this.#db = databaseFor(client, userId);
    this.#userId = userId;
    this.#cacheName = `${cachePrefix}${client.profileKey(userId)}`;
  }

  async start(listener: OfflineStoreListener): Promise<void> {
    this.#listener = listener;
    // Earlier releases shared one cache among the profiles, which no record describes now.
    await caches.delete(`${cachePrefix}${this.#userId}`);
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
    // Asks the browser not to clear this site's storage when the device runs short of it.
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
      // Whatever it is, going on with the rest would only repeat it.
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

  /** Stores the files of a track, and tells whether its playback file was there to store. */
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
      // Removed or replaced meanwhile, perhaps in another tab.
      await this.#removeUnneeded();
    }
    return true;
  }

  /** A track is saved even if one of its images is not there. */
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
      // A copy, because a response that was redirected cannot answer every request.
      await cache.put(url, new Response(response.body, { headers: response.headers }));
    } catch (error) {
      // The connection ended within the file.
      throw error instanceof TypeError || named(error, "NetworkError") ? new Interrupted() : error;
    }
  }
}

/** Cache Storage, and so saving offline, exists only on secure origins. */
export const createOfflineStore: CreateOfflineStore = (client, userId) =>
  "caches" in globalThis && "locks" in navigator && "storage" in navigator
    ? new WebOfflineStore(client, userId)
    : null;

/** Removes the files of every profile; the record of them goes with the user's databases. */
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
