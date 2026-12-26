import type { SyncEvent } from "@streamist/core/library";
import { describe, expect, it } from "vite-plus/test";

import { prepareSyncPage, reorderIds } from "./sync.ts";

function event(revision: number): SyncEvent {
  return {
    eventId: `0198ad68-0e0${revision}-7000-8000-00000000000${revision}`,
    userId: "0198ad68-0e00-7000-8000-000000000001",
    revision,
    mutationId: null,
    occurredAt: "2026-07-31T00:00:00.000Z",
    operation: {
      type: "delete",
      entityType: "track",
      entityId: "0198ad68-0e00-7000-8000-000000000002",
    },
  } as SyncEvent;
}

describe("sync page preparation", () => {
  it("sorts events and advances to the last contiguous revision", () => {
    const page = prepareSyncPage(10, [event(12), event(11)]);

    expect(page.events.map(({ revision }) => revision)).toEqual([11, 12]);
    expect(page.revision).toBe(12);
    expect(page.hasGap).toBe(false);
  });

  it("detects gaps anywhere in a page", () => {
    expect(prepareSyncPage(10, [event(11), event(13)]).hasGap).toBe(true);
  });

  it("keeps the current revision for an empty page", () => {
    expect(prepareSyncPage(10, [])).toMatchObject({ revision: 10, hasGap: false });
  });
});

describe("ordered relation updates", () => {
  it("moves an existing item before an anchor without duplicating it", () => {
    expect(reorderIds(["a", "b", "c"], "c", { beforeId: "a" })).toEqual(["c", "a", "b"]);
  });

  it("moves an item after an anchor", () => {
    expect(reorderIds(["a", "b", "c"], "a", { afterId: "b" })).toEqual(["b", "a", "c"]);
  });

  it("rejects a stale item or anchor instead of diverging from the server", () => {
    expect(() => reorderIds(["a", "b"], "c", { beforeId: "a" })).toThrow(/Unknown item/u);
    expect(() => reorderIds(["a", "b"], "a", { beforeId: "missing" })).toThrow(/Unknown anchor/u);
  });
});
