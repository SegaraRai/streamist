import { EntitySchema, type Entity, type OfflineMutationEnvelope } from "@streamist/core/library";

import { generateOrderPosition } from "../sync/fractional-order.ts";
import { evenlySpacedOrder, type toOrderPosition } from "../sync/ordered-relations.ts";
import type { LibraryDurableObject } from "./durable-object.ts";
import deleteOrderRows from "./queries/ordering/delete-order-rows.sql";
import getAdjacentOrderAfter from "./queries/ordering/get-adjacent-order-after.sql";
import getAdjacentOrderBefore from "./queries/ordering/get-adjacent-order-before.sql";
import getFirstOrderPosition from "./queries/ordering/get-first-order-position.sql";
import getLastOrderPosition from "./queries/ordering/get-last-order-position.sql";
import getLiveEntity from "./queries/ordering/get-live-entity.sql";
import getOrderPosition from "./queries/ordering/get-order-position.sql";
import hasOrderGroupQuery from "./queries/ordering/has-order-group.sql";
import insertOrderGroup from "./queries/ordering/insert-order-group.sql";
import insertOrderRow from "./queries/ordering/insert-order-row.sql";
import listOrderedRelations from "./queries/ordering/list-ordered-relations.sql";
import touchEntityRevision from "./queries/ordering/touch-entity-revision.sql";
import updateOrderPosition from "./queries/ordering/update-order-position.sql";
import type { OrderedField } from "./types.ts";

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
    hasOrderGroupQuery.runSync(lib.sql, {
      ownerType,
      ownerId,
      field,
    })?.present === 1
  );
}

export function replaceOrderRows(lib: LibraryDurableObject, entity: Entity): void {
  for (const [field, itemIds] of orderedFields(lib, entity)) {
    insertOrderGroup.runSync(lib.sql, {
      ownerType: entity.entityType,
      ownerId: entity.id,
      field,
    });
    deleteOrderRows.runSync(lib.sql, {
      ownerType: entity.entityType,
      ownerId: entity.id,
      field,
    });
    for (const { itemId, position } of evenlySpacedOrder(itemIds)) {
      insertOrderRow.runSync(lib.sql, {
        ownerType: entity.entityType,
        ownerId: entity.id,
        field,
        itemId,
        position: Uint8Array.from(position),
      });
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
  return listOrderedRelations
    .runSync(lib.sql, {
      ownerType,
      ownerId,
      field,
    })
    .map((row) => row.item_id);
}

export function applyReorder(
  lib: LibraryDurableObject,
  operation: Extract<OfflineMutationEnvelope["operation"], { type: "reorder" }>,
  revision: number,
): OfflineMutationEnvelope["operation"] {
  const row = getLiveEntity.runSync(lib.sql, {
    entityType: operation.entityType,
    entityId: operation.entityId,
  });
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
  updateOrderPosition.runSync(lib.sql, {
    position: Uint8Array.from(position),
    ownerType: operation.entityType,
    ownerId: operation.entityId,
    field: operation.field,
    itemId: operation.itemId,
  });
  touchEntityRevision.runSync(lib.sql, {
    revision,
    updatedAt: Date.now(),
    entityType: operation.entityType,
    entityId: operation.entityId,
  });
  return operation;
}

export function orderPositionOrNull(
  lib: LibraryDurableObject,
  ownerType: string,
  ownerId: string,
  field: OrderedField,
  itemId: string,
): ReturnType<typeof toOrderPosition> | null {
  const row = getOrderPosition.runSync(lib.sql, {
    ownerType,
    ownerId,
    field,
    itemId,
  });
  return row ? (new Uint8Array(row.position) as ReturnType<typeof toOrderPosition>) : null;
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
  const row = bound
    ? bound.operator === "<"
      ? getAdjacentOrderBefore.runSync(lib.sql, {
          ownerType,
          ownerId,
          field,
          movedItemId,
          bound: Uint8Array.from(bound.position),
        })
      : getAdjacentOrderAfter.runSync(lib.sql, {
          ownerType,
          ownerId,
          field,
          movedItemId,
          bound: Uint8Array.from(bound.position),
        })
    : direction === "first"
      ? getFirstOrderPosition.runSync(lib.sql, {
          ownerType,
          ownerId,
          field,
          movedItemId,
        })
      : getLastOrderPosition.runSync(lib.sql, {
          ownerType,
          ownerId,
          field,
          movedItemId,
        });
  return row ? (new Uint8Array(row.position) as ReturnType<typeof toOrderPosition>) : null;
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
  const encoder = new TextEncoder();
  for (const [index, itemId] of itemIds.entries()) {
    updateOrderPosition.runSync(lib.sql, {
      position: encoder.encode(`~rebalance:${index}`),
      ownerType,
      ownerId,
      field,
      itemId,
    });
  }
  for (const { itemId, position } of rebalanced) {
    updateOrderPosition.runSync(lib.sql, {
      position: Uint8Array.from(position),
      ownerType,
      ownerId,
      field,
      itemId,
    });
  }
}
