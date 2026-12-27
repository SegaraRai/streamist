import { PLAY_BATCH, type Play } from "@streamist/core/playback";
import { postPlays } from "@streamist/player";

import type { ClientContext } from "#lib/client-context.svelte.ts";
import { databaseFor } from "#lib/offline/db.ts";

/** Timeout after which an open play without Web Locks support is treated as abandoned. */
const ABANDONED_MILLIS = 60_000;

const playLock = (id: string) => `streamist-play:${id}`;

/**
 * Acquires a Web Lock for an in-progress play until released or the tab unloads, preventing
 * other tabs from treating it as abandoned.
 */
export function holdPlay(id: string): () => void {
  let release = () => {};
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  navigator.locks?.request(playLock(id), () => released).catch(() => {});
  return release;
}

/** Persists a play record to IndexedDB (`open = true` while in progress, `false` when ready to sync). */
export async function savePlay(
  client: ClientContext,
  userId: string,
  play: Play,
  open: boolean,
): Promise<void> {
  await databaseFor(client, userId).plays.put({
    id: play.id,
    open: open ? 1 : 0,
    savedAt: Date.now(),
    play,
  });
}

/** Marks orphaned open play records from crashed or reloaded tabs as closed so they can sync. */
async function closeAbandoned(client: ClientContext, userId: string): Promise<void> {
  const { plays } = databaseFor(client, userId);
  const close = (id: string) =>
    plays.update(id, {
      open: 0,
    });
  for (const { id, savedAt } of await plays.where("open").equals(1).toArray()) {
    if (navigator.locks) {
      await navigator.locks.request(playLock(id), { ifAvailable: true }, async (lock) => {
        // Record may have already closed and been deleted since the query; update is a no-op if missing.
        if (lock) {
          await close(id);
        }
      });
    } else if (Date.now() - savedAt > ABANDONED_MILLIS) {
      await close(id);
    }
  }
}

/**
 * Flushes closed local play records to the server, serialized across tabs via Web Locks.
 * Unsent records remain queued for retry; the server deduplicates plays by ID.
 */
export async function sendPlays(client: ClientContext, userId: string): Promise<void> {
  const work = async () => {
    await closeAbandoned(client, userId);
    const { plays } = databaseFor(client, userId);
    while (navigator.onLine) {
      const rows = await plays.where("open").equals(0).limit(PLAY_BATCH).toArray();
      if (
        rows.length === 0 ||
        !(await postPlays(
          client.api,
          rows.map(({ play }) => play),
        ))
      ) {
        return;
      }
      await plays.bulkDelete(rows.map(({ id }) => id));
    }
  };
  if (!navigator.locks) {
    await work();
    return;
  }
  await navigator.locks.request(
    `streamist-plays:${client.profileKey(userId)}`,
    { ifAvailable: true },
    async (lock) => {
      if (lock) {
        await work();
      }
    },
  );
}
