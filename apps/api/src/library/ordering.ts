import { EntitySchema, type Entity, type OfflineMutationEnvelope } from "@streamist/core";

import { generateOrderPosition } from "../sync/fractional-order.ts";
import {
  evenlySpacedOrder,
  toOrderPosition,
  toOrderPositionBinding,
} from "../sync/ordered-relations.ts";
import type { LibraryDurableObject } from "./durable-object.ts";
import type { EntityRow, OrderedField, OrderedRelationRow } from "./types.ts";

export function orderedFields(
  lib: LibraryDurableObject,
  entity: Entity,
): Array<[OrderedField, string[]]> {
  return entity.entityType === "playlist" ? [["entries", entity.entries.map(({ id }) => id)]] : [];
}

/** Items in the stored order; an item without a stored position keeps its place after them. */
export function sortByOrder<T extends { id: string }>(
  items: readonly T[],
  order: readonly string[],
): T[] {
  const index = new Map(order.map((id, position) => [id, position]));
  return items.toSorted(
    (left, right) => (index.get(left.id) ?? order.length) - (index.get(right.id) ?? order.length),
  );
}

export function hasOrderGroup(
  lib: LibraryDurableObject,
  ownerType: string,
  ownerId: string,
  field: OrderedField,
): boolean {
  return (
    [
      ...lib.sql.exec<{ present: number }>(
        `SELECT 1 AS present FROM ordered_relation_groups
          WHERE owner_type = ? AND owner_id = ? AND field = ? LIMIT 1`,
        ownerType,
        ownerId,
        field,
      ),
    ][0]?.present === 1
  );
}

export function replaceOrderRows(lib: LibraryDurableObject, entity: Entity): void {
  for (const [field, itemIds] of orderedFields(lib, entity)) {
    lib.sql.exec(
      `INSERT INTO ordered_relation_groups(owner_type, owner_id, field)
       VALUES (?, ?, ?)
       ON CONFLICT(owner_type, owner_id, field) DO NOTHING`,
      entity.entityType,
      entity.id,
      field,
    );
    lib.sql.exec(
      "DELETE FROM ordered_relations WHERE owner_type = ? AND owner_id = ? AND field = ?",
      entity.entityType,
      entity.id,
      field,
    );
    for (const { itemId, position } of evenlySpacedOrder(itemIds)) {
      lib.sql.exec(
        `INSERT INTO ordered_relations(owner_type, owner_id, field, item_id, position)
         VALUES (?, ?, ?, ?, ?)`,
        entity.entityType,
        entity.id,
        field,
        itemId,
        toOrderPositionBinding(position),
      );
    }
  }
}

export function ensureOrderRows(lib: LibraryDurableObject, entity: Entity): void {
  for (const [field] of orderedFields(lib, entity)) {
    if (!hasOrderGroup(lib, entity.entityType, entity.id, field)) {
      replaceOrderRows(lib, entity);
      return;
    }
  }
}

export function orderedIds(
  lib: LibraryDurableObject,
  ownerType: string,
  ownerId: string,
  field: OrderedField,
): string[] {
  return [
    ...lib.sql.exec<OrderedRelationRow>(
      `SELECT item_id, position FROM ordered_relations
        WHERE owner_type = ? AND owner_id = ? AND field = ?
        ORDER BY position`,
      ownerType,
      ownerId,
      field,
    ),
  ].map((row) => row.item_id);
}

export function applyReorder(
  lib: LibraryDurableObject,
  operation: Extract<OfflineMutationEnvelope["operation"], { type: "reorder" }>,
  revision: number,
): OfflineMutationEnvelope["operation"] {
  const row = [
    ...lib.sql.exec<EntityRow>(
      `SELECT entity_type, entity_id, payload, revision, updated_at FROM entities
        WHERE entity_type = ? AND entity_id = ? AND deleted = 0`,
      operation.entityType,
      operation.entityId,
    ),
  ][0];
  if (!row || row.payload === null) {
    throw new Error("Cannot reorder a missing entity");
  }
  const entity = EntitySchema.parse(JSON.parse(row.payload));
  if (!orderedFields(lib, entity).some(([field]) => field === operation.field)) {
    throw new Error("Ordered field is invalid");
  }
  ensureOrderRows(lib, entity);
  if (
    !orderPositionOrNull(
      lib,
      operation.entityType,
      operation.entityId,
      operation.field,
      operation.itemId,
    )
  ) {
    throw new Error("Ordered item was not found");
  }
  let position;
  try {
    position = nextOrderPosition(lib, operation);
  } catch {
    rebalanceOrderRows(
      lib,
      operation.entityType,
      operation.entityId,
      operation.field,
      orderedIds(lib, operation.entityType, operation.entityId, operation.field),
    );
    position = nextOrderPosition(lib, operation);
  }
  lib.sql.exec(
    `UPDATE ordered_relations SET position = ?
      WHERE owner_type = ? AND owner_id = ? AND field = ? AND item_id = ?`,
    toOrderPositionBinding(position),
    operation.entityType,
    operation.entityId,
    operation.field,
    operation.itemId,
  );
  lib.sql.exec(
    `UPDATE entities SET revision = ?, updated_at = ?
      WHERE entity_type = ? AND entity_id = ?`,
    revision,
    Date.now(),
    operation.entityType,
    operation.entityId,
  );
  return operation;
}

export function orderPositionOrNull(
  lib: LibraryDurableObject,
  ownerType: string,
  ownerId: string,
  field: OrderedField,
  itemId: string,
): ReturnType<typeof toOrderPosition> | null {
  const row = [
    ...lib.sql.exec<{ position: ArrayBuffer }>(
      `SELECT position FROM ordered_relations
        WHERE owner_type = ? AND owner_id = ? AND field = ? AND item_id = ?`,
      ownerType,
      ownerId,
      field,
      itemId,
    ),
  ][0];
  return row ? toOrderPosition(row.position) : null;
}

export function adjacentOrderPosition(
  lib: LibraryDurableObject,
  ownerType: string,
  ownerId: string,
  field: OrderedField,
  movedItemId: string,
  direction: "first" | "last",
  bound?: { operator: "<" | ">"; position: ReturnType<typeof toOrderPosition> },
): ReturnType<typeof toOrderPosition> | null {
  const comparison = bound ? `AND position ${bound.operator} ?` : "";
  const order = direction === "first" ? "ASC" : "DESC";
  const bindings: SqlStorageValue[] = [ownerType, ownerId, field, movedItemId];
  if (bound) {
    bindings.push(toOrderPositionBinding(bound.position));
  }
  const row = [
    ...lib.sql.exec<{ position: ArrayBuffer }>(
      `SELECT position FROM ordered_relations
        WHERE owner_type = ? AND owner_id = ? AND field = ? AND item_id <> ?
        ${comparison}
        ORDER BY position ${order} LIMIT 1`,
      ...bindings,
    ),
  ][0];
  return row ? toOrderPosition(row.position) : null;
}

export function nextOrderPosition(
  lib: LibraryDurableObject,
  operation: Extract<OfflineMutationEnvelope["operation"], { type: "reorder" }>,
): ReturnType<typeof toOrderPosition> {
  if (operation.beforeId === operation.itemId || operation.afterId === operation.itemId) {
    const current = orderPositionOrNull(
      lib,
      operation.entityType,
      operation.entityId,
      operation.field,
      operation.itemId,
    );
    if (!current) {
      throw new Error("Ordered item was not found");
    }
    return current;
  }
  if (operation.beforeId) {
    const upper = orderPositionOrNull(
      lib,
      operation.entityType,
      operation.entityId,
      operation.field,
      operation.beforeId,
    );
    if (!upper) {
      throw new Error("Ordered anchor was not found");
    }
    const lower = adjacentOrderPosition(
      lib,
      operation.entityType,
      operation.entityId,
      operation.field,
      operation.itemId,
      "last",
      { operator: "<", position: upper },
    );
    return generateOrderPosition(lower, upper);
  }
  if (operation.afterId) {
    const lower = orderPositionOrNull(
      lib,
      operation.entityType,
      operation.entityId,
      operation.field,
      operation.afterId,
    );
    if (!lower) {
      throw new Error("Ordered anchor was not found");
    }
    const upper = adjacentOrderPosition(
      lib,
      operation.entityType,
      operation.entityId,
      operation.field,
      operation.itemId,
      "first",
      { operator: ">", position: lower },
    );
    return generateOrderPosition(lower, upper);
  }
  const lower = adjacentOrderPosition(
    lib,
    operation.entityType,
    operation.entityId,
    operation.field,
    operation.itemId,
    "last",
  );
  return generateOrderPosition(lower, null);
}

export function rebalanceOrderRows(
  lib: LibraryDurableObject,
  ownerType: string,
  ownerId: string,
  field: OrderedField,
  itemIds: readonly string[],
): void {
  const rebalanced = evenlySpacedOrder(itemIds);
  for (const [index, itemId] of itemIds.entries()) {
    lib.sql.exec(
      `UPDATE ordered_relations SET position = ?
        WHERE owner_type = ? AND owner_id = ? AND field = ? AND item_id = ?`,
      `~rebalance:${index}`,
      ownerType,
      ownerId,
      field,
      itemId,
    );
  }
  for (const { itemId, position } of rebalanced) {
    lib.sql.exec(
      `UPDATE ordered_relations SET position = ?
        WHERE owner_type = ? AND owner_id = ? AND field = ? AND item_id = ?`,
      toOrderPositionBinding(position),
      ownerType,
      ownerId,
      field,
      itemId,
    );
  }
}
