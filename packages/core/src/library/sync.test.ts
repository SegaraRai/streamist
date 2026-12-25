import { describe, expect, it } from "vite-plus/test";

import {
  decideMutation,
  OfflineMutationEnvelopeSchema,
  validateEventBatch,
  type MutationReceipt,
  type OfflineMutationEnvelope,
  type SyncEvent,
} from "../index.ts";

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

const event = (revision: number): SyncEvent => ({
  eventId: `event-${revision}`,
  userId: mutation.userId,
  revision,
  mutationId: mutation.mutationId,
  occurredAt: mutation.createdAt,
  operation: mutation.operation,
});

describe("offline mutation idempotency", () => {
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

  it("executes only at the expected base revision", () => {
    expect(decideMutation(mutation, 4)).toEqual({ outcome: "execute" });
    expect(decideMutation(mutation, 5)).toEqual({
      outcome: "conflict",
      currentRevision: 5,
    });
  });

  it("returns the original receipt before checking revision", () => {
    const receipt = {
      mutationId: mutation.mutationId,
      outcome: "applied",
      revision: 5,
      eventId: "event-5",
      errorCode: null,
    } as MutationReceipt;
    expect(decideMutation(mutation, 99, receipt)).toEqual({
      outcome: "duplicate",
      receipt,
    });
  });
});

describe("monotonic event sync", () => {
  it("sorts a contiguous out-of-order delivery", () => {
    expect(validateEventBatch(4, [event(6), event(5)])).toMatchObject({
      outcome: "applied",
      revision: 6,
      events: [{ revision: 5 }, { revision: 6 }],
    });
  });

  it("ignores already applied events", () => {
    expect(validateEventBatch(6, [event(5), event(6)])).toEqual({
      outcome: "duplicate",
      revision: 6,
      events: [],
    });
  });

  it("deduplicates an event within the same delivery", () => {
    expect(validateEventBatch(4, [event(5), event(5), event(6)])).toMatchObject({
      outcome: "applied",
      revision: 6,
      events: [{ revision: 5 }, { revision: 6 }],
    });
  });

  it("reports the first missing revision without partial application", () => {
    expect(validateEventBatch(4, [event(5), event(7)])).toEqual({
      outcome: "gap",
      expectedRevision: 6,
      receivedRevision: 7,
    });
  });
});
