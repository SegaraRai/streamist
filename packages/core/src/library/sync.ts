import { z } from "zod";

import {
  DeviceIdSchema,
  EntityTypeSchema,
  MutationIdSchema,
  RevisionSchema,
  TimestampSchema,
  UserIdSchema,
} from "../primitives.ts";

const ReorderMutationOperationSchema = z
  .object({
    type: z.literal("reorder"),
    entityType: z.literal("playlist"),
    entityId: z.uuidv7(),
    field: z.literal("entries"),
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
    if (operation.field === "entries" && operation.entityType !== "playlist") {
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
export type OfflineMutationEnvelope = z.infer<typeof OfflineMutationEnvelopeSchema>;

export const MutationReceiptSchema = z.object({
  mutationId: MutationIdSchema,
  outcome: z.enum(["applied", "duplicate", "conflict", "rejected"]),
  revision: RevisionSchema,
  eventId: z.string().min(1).nullable(),
  errorCode: z.string().min(1).nullable(),
});
export type MutationReceipt = z.infer<typeof MutationReceiptSchema>;

export const SyncEventSchema = z.object({
  eventId: z.string().min(1),
  userId: UserIdSchema,
  revision: RevisionSchema.positive(),
  mutationId: MutationIdSchema.nullable(),
  occurredAt: TimestampSchema,
  operation: MutationOperationSchema,
});
export type SyncEvent = z.infer<typeof SyncEventSchema>;
