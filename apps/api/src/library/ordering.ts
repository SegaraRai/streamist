import type { OfflineMutationEnvelope } from "@streamist/core/library";

import { generateOrderPosition } from "../sync/fractional-order.ts";
import { evenlySpacedOrder, type toOrderPosition } from "../sync/ordered-relations.ts";
import type { LibraryDurableObject } from "./durable-object.ts";
import deleteEntries from "./queries/ordering/delete-entries.sql";
import getAdjacentOrderAfter from "./queries/ordering/get-adjacent-order-after.sql";
import getAdjacentOrderBefore from "./queries/ordering/get-adjacent-order-before.sql";
import getEntryPosition from "./queries/ordering/get-entry-position.sql";
import getLastOrderPosition from "./queries/ordering/get-last-order-position.sql";
import insertEntry from "./queries/ordering/insert-entry.sql";
import listEntryIds from "./queries/ordering/list-entry-ids.sql";
import touchEntityRevision from "./queries/ordering/touch-entity-revision.sql";
import updateEntryPosition from "./queries/ordering/update-entry-position.sql";

type Position = ReturnType<typeof toOrderPosition>;
type Reorder = Extract<OfflineMutationEnvelope["operation"], { type: "reorder" }>;

const position = (row: { position: Uint8Array } | null | undefined): Position | null =>
  row ? (new Uint8Array(row.position) as Position) : null;

/** Stores the entries of a playlist in this order, in place of those it has. */
export function replaceEntries(
  lib: LibraryDurableObject,
  playlistId: string,
  entries: readonly { id: string; trackId: string }[],
): void {
  deleteEntries.runSync(lib.sql, { playlistId });
  const tracks = new Map(entries.map(({ id, trackId }) => [id, trackId]));
  for (const { itemId, position: at } of evenlySpacedOrder(entries.map(({ id }) => id))) {
    insertEntry.runSync(lib.sql, {
      playlistId,
      entryId: itemId,
      trackId: tracks.get(itemId)!,
      position: Uint8Array.from(at),
    });
  }
}

/** Moves one entry of a playlist, which writes its row alone. */
export function applyReorder(
  lib: LibraryDurableObject,
  operation: Reorder,
  revision: number,
): Reorder {
  const { entityId: playlistId, itemId: entryId } = operation;
  if (!entryPosition(lib, playlistId, entryId)) {
    throw new Error("Ordered item was not found");
  }
  let next: Position;
  try {
    next = nextPosition(lib, operation);
  } catch {
    rebalanceEntries(lib, playlistId);
    next = nextPosition(lib, operation);
  }
  updateEntryPosition.runSync(lib.sql, {
    position: Uint8Array.from(next),
    playlistId,
    entryId,
  });
  touchEntityRevision.runSync(lib.sql, {
    revision,
    updatedAt: Date.now(),
    id: playlistId,
  });
  return operation;
}

function entryPosition(lib: LibraryDurableObject, playlistId: string, entryId: string) {
  return position(getEntryPosition.runSync(lib.sql, { playlistId, entryId }));
}

function nextPosition(lib: LibraryDurableObject, operation: Reorder): Position {
  const { entityId: playlistId, itemId: movedEntryId, beforeId, afterId } = operation;
  const anchorId = beforeId ?? afterId;
  if (!anchorId) {
    const last = getLastOrderPosition.runSync(lib.sql, { playlistId, movedEntryId });
    return generateOrderPosition(position(last), null);
  }
  const anchor = entryPosition(lib, playlistId, anchorId);
  if (!anchor) {
    throw new Error("Ordered anchor was not found");
  }
  if (anchorId === movedEntryId) {
    return anchor;
  }
  const beyond = { playlistId, movedEntryId, bound: Uint8Array.from(anchor) };
  return beforeId
    ? generateOrderPosition(position(getAdjacentOrderBefore.runSync(lib.sql, beyond)), anchor)
    : generateOrderPosition(anchor, position(getAdjacentOrderAfter.runSync(lib.sql, beyond)));
}

/** Spaces the entries evenly again, once no position is left between two of them. */
function rebalanceEntries(lib: LibraryDurableObject, playlistId: string): void {
  const entryIds = listEntryIds.runSync(lib.sql, { playlistId }).map(({ id }) => id);
  const encoder = new TextEncoder();
  // No two entries may share a position, not even while they move.
  for (const [index, entryId] of entryIds.entries()) {
    updateEntryPosition.runSync(lib.sql, {
      position: encoder.encode(`~rebalance:${String(index)}`),
      playlistId,
      entryId,
    });
  }
  for (const { itemId: entryId, position: at } of evenlySpacedOrder(entryIds)) {
    updateEntryPosition.runSync(lib.sql, {
      position: Uint8Array.from(at),
      playlistId,
      entryId,
    });
  }
}
