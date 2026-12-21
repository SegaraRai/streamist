import {
  PlaybackQueueSchema,
  sharedQueueFromWire,
  type ContextResolver,
  type PlaybackQueueWire,
  type SharedQueue,
} from "@streamist/core";

import type { ClientContext } from "#lib/client-context.svelte.ts";
import { databaseFor } from "#lib/offline/db.ts";

import type { RepeatMode } from "./queue.svelte.ts";

export interface SavedPlayerSnapshot {
  readonly queue: PlaybackQueueWire;
  readonly repeat: RepeatMode;
  readonly shuffled: boolean;
  readonly position: number;
  readonly volume: number;
}

export interface RestoredPlayerState {
  readonly volume: number;
  readonly position: number;
  readonly repeat: RepeatMode;
  readonly shuffled: boolean;
  readonly shared: SharedQueue;
}

/** Reads the locally cached player state from IndexedDB. */
export async function loadSavedPlayer(
  client: ClientContext,
  userId: string,
  resolve: ContextResolver,
): Promise<RestoredPlayerState | null> {
  const saved = await databaseFor(client, userId).player.get("player");
  if (!saved) {
    return null;
  }
  const wire = PlaybackQueueSchema.safeParse(saved.queue);
  if (!wire.success) {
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
