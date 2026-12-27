import { z } from "zod";

import { NonEmptyTextSchema, TimestampSchema } from "../primitives.ts";
import { USERNAME_MAX_LENGTH, optionalLineInput } from "../text/text.ts";

/** A member of the instance, as its owner sees them. */
export const MemberSummarySchema = z.object({
  id: z.string().min(1),
  username: z.string().min(1).max(USERNAME_MAX_LENGTH),
  displayName: NonEmptyTextSchema,
  owner: z.boolean(),
  createdAt: TimestampSchema,
  /** When a browser session or connected app of theirs was last in use; null when never. */
  lastActiveAt: TimestampSchema.nullable(),
});

/** An unused registration link. */
export const InvitationSummarySchema = z.object({
  id: z.string().min(1),
  /** The username it registers; null lets the invitee choose one. */
  username: z.string().min(1).max(USERNAME_MAX_LENGTH).nullable(),
  createdAt: TimestampSchema,
  expiresAt: TimestampSchema,
});

/** How long an invitation link remains valid before it expires. */
export const INVITATION_EXPIRY_DAYS = 7;

export const InvitationCreateRequestSchema = z.object({
  /** Empty or null lets the invitee choose a username. */
  username: optionalLineInput(USERNAME_MAX_LENGTH)
    .nullish()
    .transform((value) => value || null),
});

/** A new registration link: shown once, since only its hash is kept. */
export const InvitationCreatedSchema = z.object({
  invitation: InvitationSummarySchema,
  url: z.url(),
  /** Whether it took the place of an unused link for the same username. */
  replaced: z.boolean(),
});
