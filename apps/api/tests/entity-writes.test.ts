import { randomUUIDv7 } from "node:crypto";

import { EntitySchema } from "@streamist/core/library";
import { expect, it, vi } from "vite-plus/test";

import { entitiesByKeys } from "../src/library/entities.ts";
import { entityWriter } from "../src/library/entity-writes.ts";
import { openLibrary } from "./library-fixtures.ts";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class {
    readonly ctx: DurableObjectState;
    constructor(ctx: DurableObjectState) {
      this.ctx = ctx;
    }
  },
}));

it("gives each change a revision and a sync event, and queues only objects it has a reason for", async () => {
  const { db, library } = await openLibrary();
  const now = new Date().toISOString();
  const [kept, deleted] = ["Kept", "Deleted"].map((name) =>
    EntitySchema.parse({
      entityType: "artist",
      id: randomUUIDv7(),
      userId: randomUUIDv7(),
      name,
      revision: 0,
      createdAt: now,
      updatedAt: now,
    }),
  );
  const start = library.revision();
  const mutationId = randomUUIDv7();
  const remove = (objectKey: string) => ({
    type: "delete" as const,
    entityType: "artist" as const,
    entityId: deleted!.id,
    objectKey,
  });
  library.ctx.storage.transactionSync(() => {
    const writer = entityWriter(library, mutationId);
    writer.write({ type: "put", entity: kept! });
    writer.write({ type: "put", entity: deleted! });
    writer.write(remove("stays"));
    writer.write(remove("goes"), "test");
    expect(writer.finish()).toBe(start + 4);
  });

  expect(library.revision()).toBe(start + 4);
  const keys = [kept!, deleted!].map(({ id }) => ({ entityType: "artist" as const, entityId: id }));
  expect(entitiesByKeys(library, keys)).toMatchObject([{ name: "Kept", revision: start + 1 }]);
  expect(
    db
      .prepare(
        `SELECT revision, mutation_id AS mutationId, json_extract(operation, '$.type') AS type
          FROM sync_events ORDER BY revision`,
      )
      .all(),
  ).toEqual(
    ["put", "put", "delete", "delete"].map((type, index) => ({
      revision: start + index + 1,
      mutationId,
      type,
    })),
  );
  expect(db.prepare("SELECT object_key AS key, reason FROM deletion_outbox").all()).toEqual([
    { key: "goes", reason: "test" },
  ]);
  db.close();
});
