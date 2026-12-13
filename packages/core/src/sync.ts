import { z } from "zod";

import {
  DeviceIdSchema,
  EntityTypeSchema,
  MutationIdSchema,
  RevisionSchema,
  TimestampSchema,
  UserIdSchema,
} from "./primitives.ts";

const ReorderMutationOperationSchema = z
  .object({
    type: z.literal("reorder"),
    entityType: z.literal("playlist"),
    entityId: z.uuidv7(),
    field: z.literal("trackIds"),
    itemId: z.uuidv7(),
    beforeId: z.uuidv7().optional(),
    afterId: z.uuidv7().optional(),
  })
  .superRefine((operation, context) => {
    if (operation.beforeId && operation.afterId) {
      context.addIssue({
        code: "custom",
        message: "Specify either beforeId or afterId, not both",
      });
    }
    if (operation.field === "trackIds" && operation.entityType !== "playlist") {
      context.addIssue({
        code: "custom",
        path: ["field"],
        message: "Only playlists contain ordered tracks",
      });
    }
  });

export const MutationOperationSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("put"),
    entityType: EntityTypeSchema,
    entityId: z.uuidv7(),
    value: z.record(z.string(), z.unknown()),
  }),
  z.object({
    type: z.literal("delete"),
    entityType: EntityTypeSchema,
    entityId: z.uuidv7(),
  }),
  ReorderMutationOperationSchema,
]);

export const OfflineMutationEnvelopeSchema = z.object({
  mutationId: MutationIdSchema,
  deviceId: DeviceIdSchema,
  userId: UserIdSchema,
  baseRevision: RevisionSchema,
  createdAt: TimestampSchema,
  operation: MutationOperationSchema,
});
export const OfflineMutationSchema = OfflineMutationEnvelopeSchema;
export type OfflineMutationEnvelope = z.infer<typeof OfflineMutationEnvelopeSchema>;
export type OfflineMutation = OfflineMutationEnvelope;

export const MutationReceiptSchema = z.object({
  mutationId: MutationIdSchema,
  outcome: z.enum(["applied", "duplicate", "conflict", "rejected"]),
  revision: RevisionSchema,
  eventId: z.string().min(1).nullable(),
  errorCode: z.string().min(1).nullable(),
});
export type MutationReceipt = z.infer<typeof MutationReceiptSchema>;

export type IdempotencyDecision =
  | { outcome: "execute" }
  | { outcome: "duplicate"; receipt: MutationReceipt }
  | { outcome: "conflict"; currentRevision: number };

export function decideMutation(
  mutation: OfflineMutationEnvelope,
  currentRevision: number,
  existingReceipt?: MutationReceipt,
): IdempotencyDecision {
  if (existingReceipt !== undefined) {
    return { outcome: "duplicate", receipt: existingReceipt };
  }
  if (mutation.baseRevision !== currentRevision) {
    return { outcome: "conflict", currentRevision };
  }
  return { outcome: "execute" };
}

export const SyncEventSchema = z.object({
  eventId: z.string().min(1),
  userId: UserIdSchema,
  revision: RevisionSchema.positive(),
  mutationId: MutationIdSchema.nullable(),
  occurredAt: TimestampSchema,
  operation: MutationOperationSchema,
});
export type SyncEvent = z.infer<typeof SyncEventSchema>;

export type EventBatchValidation =
  | { outcome: "applied"; revision: number; events: SyncEvent[] }
  | { outcome: "duplicate"; revision: number; events: [] }
  | { outcome: "gap"; expectedRevision: number; receivedRevision: number };

export function validateEventBatch(
  localRevision: number,
  incoming: readonly SyncEvent[],
): EventBatchValidation {
  const unseen = incoming
    .filter((event) => event.revision > localRevision)
    .toSorted((a, b) => a.revision - b.revision);
  if (unseen.length === 0) {
    return { outcome: "duplicate", revision: localRevision, events: [] };
  }

  let expected = localRevision + 1;
  const accepted: SyncEvent[] = [];
  for (const event of unseen) {
    if (event.revision < expected) {
      continue;
    }
    if (event.revision !== expected) {
      return {
        outcome: "gap",
        expectedRevision: expected,
        receivedRevision: event.revision,
      };
    }
    accepted.push(event);
    expected += 1;
  }
  return {
    outcome: "applied",
    revision: expected - 1,
    events: accepted,
  };
}
