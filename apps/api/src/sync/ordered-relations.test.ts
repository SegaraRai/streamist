import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vite-plus/test";

import { generateOrderPosition, type OrderPosition } from "./fractional-order.ts";
import {
  ORDERED_RELATIONS_MIGRATION_SQL,
  evenlySpacedOrder,
  planOrderedReorder,
  projectOrderedIds,
} from "./ordered-relations.ts";

describe("ordered relation persistence", () => {
  it("migrates a version 2 database with BLOB positions and supports an empty group", () => {
    const database = new DatabaseSync(":memory:");
    database.exec(`
      PRAGMA foreign_keys = ON;
      CREATE TABLE schema_migrations (
        version INTEGER PRIMARY KEY,
        applied_at INTEGER NOT NULL
      );
      INSERT INTO schema_migrations(version, applied_at) VALUES (1, 1), (2, 2);
      ${ORDERED_RELATIONS_MIGRATION_SQL}
    `);

    expect(
      database
        .prepare("SELECT version FROM schema_migrations ORDER BY version")
        .all()
        .map((row) => row.version),
    ).toEqual([1, 2, 3]);
    expect(
      database
        .prepare("PRAGMA table_info(ordered_relations)")
        .all()
        .find((row) => row.name === "position")?.type,
    ).toBe("BLOB");

    database
      .prepare("INSERT INTO ordered_relation_groups(owner_type, owner_id, field) VALUES (?, ?, ?)")
      .run("playlist", "empty", "trackIds");
    expect(database.prepare("SELECT count(*) AS count FROM ordered_relations").get()?.count).toBe(
      0,
    );
    database.close();
  });

  it("seeds and projects a legacy array in bytewise order", () => {
    const ids = ["track-c", "track-a", "track-b"];
    const seeded = evenlySpacedOrder(ids);
    expect(projectOrderedIds(seeded.toReversed())).toEqual(ids);
    expect(seeded.every(({ position }) => position.byteLength <= 50)).toBe(true);
  });

  it("plans a reorder by changing only the moved item position", () => {
    const seeded = evenlySpacedOrder(["a", "b", "c", "d"]);
    const moved = planOrderedReorder(seeded, { itemId: "d", beforeId: "b" });
    const updated = seeded.map((item) => (item.itemId === moved.itemId ? moved : item));

    expect(projectOrderedIds(updated)).toEqual(["a", "d", "b", "c"]);
    expect(updated.filter((item, index) => item.position !== seeded[index]?.position)).toHaveLength(
      1,
    );
  });

  it("enforces unique positions and can rebalance after key exhaustion", () => {
    const database = new DatabaseSync(":memory:");
    database.exec(`
      CREATE TABLE schema_migrations (
        version INTEGER PRIMARY KEY,
        applied_at INTEGER NOT NULL
      );
      ${ORDERED_RELATIONS_MIGRATION_SQL}
    `);
    database
      .prepare("INSERT INTO ordered_relation_groups(owner_type, owner_id, field) VALUES (?, ?, ?)")
      .run("playlist", "one", "trackIds");
    const [first] = evenlySpacedOrder(["a"]);
    if (!first) {
      throw new Error("Expected an initial position");
    }
    const insert = database.prepare(`
      INSERT INTO ordered_relations(owner_type, owner_id, field, item_id, position)
      VALUES (?, ?, ?, ?, ?)
    `);
    insert.run("playlist", "one", "trackIds", "a", Uint8Array.from(first.position));
    expect(() =>
      insert.run("playlist", "one", "trackIds", "b", Uint8Array.from(first.position)),
    ).toThrow();

    const [lower, initialUpper] = evenlySpacedOrder(["lower", "upper"]).map(
      ({ position }) => position,
    ) as [OrderPosition, OrderPosition];
    let upper = initialUpper;
    expect(() => {
      for (let attempt = 0; attempt < 10_000; attempt += 1) {
        upper = generateOrderPosition(lower, upper);
      }
    }).toThrow();
    const rebalanced = evenlySpacedOrder(["a", "b", "c"]);
    expect(projectOrderedIds(rebalanced)).toEqual(["a", "b", "c"]);
    expect(rebalanced.every(({ position }) => position.byteLength <= 50)).toBe(true);
    database.close();
  });
});
