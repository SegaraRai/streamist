import { PLAY_BATCH, type Play } from "@streamist/core";

import type { ClientContext } from "#lib/client-context.svelte.ts";
import { databaseFor, type StoredPlay } from "#lib/offline/db.ts";

/** A play still under way that was not saved for this long is over, where tabs cannot lock it. */
const ABANDONED_MILLIS = 60_000;

const playLock = (id: string) => `streamist-play:${id}`;

/**
 * Marks a play as this page's until the returned function is called or the page goes away, so
 * that no other tab takes it for one that was cut off.
 */
export function holdPlay(id: string): () => void {
  let release = () => {};
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  navigator.locks?.request(playLock(id), () => released).catch(() => {});
  return release;
}

/** Saves a play on this device: `open` while it lasts, and to be sent once it ended. */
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

/** Ends the plays that were cut off with their page, by a reload or a crash, where they stood. */
async function closeAbandoned(client: ClientContext, userId: string): Promise<void> {
  const { plays } = databaseFor(client, userId);
  const close = (id: string) =>
    plays.update(id, {
      open: 0,
    });
  for (const { id, savedAt } of await plays.where("open").equals(1).toArray()) {
    if (navigator.locks) {
      await navigator.locks.request(playLock(id), { ifAvailable: true }, async (lock) => {
        // It may have ended, and been sent, since it was listed: then there is nothing to update.
        if (lock) {
          await close(id);
        }
      });
    } else if (Date.now() - savedAt > ABANDONED_MILLIS) {
      await close(id);
    }
  }
}

/** Sends plays; tells whether the server is done with them, taken or refused for good. */
async function send(client: ClientContext, rows: readonly StoredPlay[]): Promise<boolean> {
  const response = await client.api.request("/plays", {
    method: "POST",
    headers: {
      "content-type": "application/json",
    },
    body: JSON.stringify({
      plays: rows.map(({ play }) => play),
    }),
  });
  if (response.ok) {
    return true;
  }
  if (response.status !== 400) {
    return false;
  }
  if (rows.length === 1) {
    // It will never be accepted, and must not hold up the others.
    return true;
  }
  const half = Math.ceil(rows.length / 2);
  return (await send(client, rows.slice(0, half))) && (await send(client, rows.slice(half)));
}

/**
 * Sends the plays that wait on this device, one tab at a time. What cannot be sent now waits for
 * the next call; the server keeps a play that reaches it twice only once.
 */
export async function sendPlays(client: ClientContext, userId: string): Promise<void> {
  const work = async () => {
    await closeAbandoned(client, userId);
    const { plays } = databaseFor(client, userId);
    while (navigator.onLine) {
      const rows = await plays.where("open").equals(0).limit(PLAY_BATCH).toArray();
      if (rows.length === 0 || !(await send(client, rows))) {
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
