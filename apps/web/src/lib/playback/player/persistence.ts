import {
  PlaybackQueueSchema,
  sharedQueueFromWire,
  type ContextResolver,
  type PlaybackQueueWire,
} from "@streamist/core/playback";
import type { RestoredPlayerState, SavedPlayerSnapshot } from "@streamist/player";

import type { ClientContext } from "#lib/client-context.svelte.ts";
import { databaseFor } from "#lib/offline/db.ts";

/** Reads the locally cached player state from IndexedDB. */
export async function loadSavedPlayer(
  client: ClientContext,
  userId: string,
  resolve: ContextResolver,
  prepare: (wire: PlaybackQueueWire) => Promise<void> | undefined,
): Promise<RestoredPlayerState | null> {
  const saved = await databaseFor(client, userId).player.get("player");
  if (!saved) {
    return null;
  }
  const wire = PlaybackQueueSchema.safeParse(saved.queue);
  if (!wire.success) {
    return null;
  }
  try {
    await prepare(wire.data);
  } catch {
    return null;
  }
  return {
    volume: saved.volume,
    position: saved.position,
    repeat: saved.repeat,
    shuffled: saved.shuffled,
    shared: sharedQueueFromWire(wire.data, resolve),
  };
}

/** Persists the current device's playback state to IndexedDB for offline fallback. */
export async function savePlayerState(
  client: ClientContext,
  userId: string,
  snapshot: SavedPlayerSnapshot,
): Promise<void> {
  await databaseFor(client, userId).player.put({
    key: "player",
    ...snapshot,
  });
}
