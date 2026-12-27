import { describe, expect, it } from "vite-plus/test";

import { OfflineMutationEnvelopeSchema, type OfflineMutationEnvelope } from "./sync.ts";

const mutation = {
  mutationId: "0198f4ec-7bb9-7000-8000-000000000001",
  deviceId: "0198f4ec-7bb9-7000-8000-000000000002",
  userId: "0198f4ec-7bb9-7000-8000-000000000003",
  baseRevision: 4,
  createdAt: "2026-07-31T00:00:00.000Z",
  operation: {
    type: "delete",
    entityType: "track",
    entityId: "0198f4ec-7bb9-7000-8000-000000000004",
  },
} as OfflineMutationEnvelope;

describe("offline mutations", () => {
  it("rejects ambiguous and cross-entity ordered fields at the wire boundary", () => {
    const base = {
      ...mutation,
      operation: {
        type: "reorder",
        entityType: "playlist",
        entityId: "0198f4ec-7bb9-7000-8000-000000000004",
        field: "trackIds",
        itemId: "0198f4ec-7bb9-7000-8000-000000000005",
      },
    };
    expect(
      OfflineMutationEnvelopeSchema.safeParse({
        ...base,
        operation: {
          ...base.operation,
          beforeId: "0198f4ec-7bb9-7000-8000-000000000006",
          afterId: "0198f4ec-7bb9-7000-8000-000000000007",
        },
      }).success,
    ).toBe(false);
    expect(
      OfflineMutationEnvelopeSchema.safeParse({
        ...base,
        operation: { ...base.operation, entityType: "artist" },
      }).success,
    ).toBe(false);
  });
});
