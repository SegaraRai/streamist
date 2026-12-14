import { reorder, type ReorderRequest } from "@streamist/core";

import {
  generateOrderPosition,
  generateOrderPositions,
  type OrderPosition,
} from "./fractional-order.ts";

export const ORDERED_RELATIONS_MIGRATION_SQL = `
  CREATE TABLE ordered_relation_groups (
    owner_type TEXT NOT NULL,
    owner_id TEXT NOT NULL,
    field TEXT NOT NULL,
    PRIMARY KEY(owner_type, owner_id, field)
  );
  CREATE TABLE ordered_relations (
    owner_type TEXT NOT NULL,
    owner_id TEXT NOT NULL,
    field TEXT NOT NULL,
    item_id TEXT NOT NULL,
    position BLOB NOT NULL,
    PRIMARY KEY(owner_type, owner_id, field, item_id),
    UNIQUE(owner_type, owner_id, field, position),
    FOREIGN KEY(owner_type, owner_id, field)
      REFERENCES ordered_relation_groups(owner_type, owner_id, field)
      ON DELETE CASCADE
  );
  CREATE INDEX ordered_relations_order
    ON ordered_relations(owner_type, owner_id, field, position);
  INSERT INTO schema_migrations(version, applied_at)
  VALUES (3, unixepoch('subsec') * 1000);
`;

export interface OrderedItem {
  itemId: string;
  position: OrderPosition;
}

export function compareOrderPositions(left: Uint8Array, right: Uint8Array): number {
  for (let index = 0; index < Math.min(left.length, right.length); index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference !== 0) {
      return difference;
    }
  }
  return left.length - right.length;
}

export function projectOrderedIds(items: readonly OrderedItem[]): string[] {
  return items
    .toSorted((left, right) => compareOrderPositions(left.position, right.position))
    .map(({ itemId }) => itemId);
}

export function evenlySpacedOrder(items: readonly string[]): OrderedItem[] {
  const positions = generateOrderPositions(items.length);
  return items.map((itemId, index) => {
    const position = positions[index];
    if (!position) {
      throw new Error("Fractional position was not generated");
    }
    return { itemId, position };
  });
}

export function planOrderedReorder(
  items: readonly OrderedItem[],
  request: ReorderRequest<string>,
): OrderedItem {
  const current = projectOrderedIds(items);
  const ordered = reorder(current, request);
  const movedIndex = ordered.indexOf(request.itemId);
  const positions = new Map(items.map((item) => [item.itemId, item.position]));
  const lowerId = ordered[movedIndex - 1];
  const upperId = ordered[movedIndex + 1];
  const lower = lowerId ? (positions.get(lowerId) ?? null) : null;
  const upper = upperId ? (positions.get(upperId) ?? null) : null;
  return {
    itemId: request.itemId,
    position: generateOrderPosition(lower, upper),
  };
}

export function toOrderPosition(value: ArrayBuffer): OrderPosition {
  return new Uint8Array(value) as OrderPosition;
}

export function toOrderPositionBinding(position: OrderPosition): ArrayBuffer {
  return Uint8Array.from(position).buffer;
}
