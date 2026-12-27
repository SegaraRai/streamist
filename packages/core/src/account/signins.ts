import { z } from "zod";

import { localeSetting } from "../locale.ts";
import { NonEmptyTextSchema, TimestampSchema } from "../primitives.ts";
import { GRANT_NAME_MAX_LENGTH, USER_AGENT_MAX_LENGTH, lineInput } from "../text/text.ts";

/** Days of inactivity before a connected app or agent is disconnected automatically. */
export const CONNECTED_APP_IDLE_DAYS = 30;

export const AccountUpdateRequestSchema = z
  .object({
    displayName: lineInput().optional(),
    /** A supported language in any form, such as `ja` or `ja-JP`, or `auto` to follow each device. */
    locale: z
      .string()
      .trim()
      .min(2)
      .max(32)
      .refine((value) => localeSetting(value) !== null, "Unsupported language")
      .optional(),
  })
  .refine((patch) => Object.keys(patch).length > 0, "Patch cannot be empty");

export const SessionSummarySchema = z.object({
  id: z.string().min(1),
  createdAt: TimestampSchema,
  lastSeenAt: TimestampSchema,
  expiresAt: TimestampSchema,
  userAgent: z.string().max(USER_AGENT_MAX_LENGTH).nullable(),
  current: z.boolean(),
});

export const PasskeySummarySchema = z.object({
  id: z.string().min(1),
  name: NonEmptyTextSchema,
  createdAt: TimestampSchema,
  deviceType: z.string().min(1),
  backedUp: z.boolean(),
  transports: z.array(z.string()),
});

export const PasskeyRenameRequestSchema = z.object({
  name: lineInput(),
});

export const SessionRevokeResultSchema = z.object({
  revokedCurrent: z.boolean(),
});

/** What an account holder calls an app, the CLI or an MCP client they connected. */
export const GrantNameSchema = lineInput(GRANT_NAME_MAX_LENGTH);

/** A grant an app, the CLI or an MCP client holds: one accepted authorization and its tokens. */
export const GrantSummarySchema = z.object({
  id: z.string().min(1),
  client: z.object({
    id: z.string().min(1),
    name: NonEmptyTextSchema,
    platform: z.enum(["CLI", "MCP", "Windows", "Android"]),
    /**
     * The host of the URL an MCP client named itself by, through its Client ID Metadata
     * Document; null for Streamist's own clients.
     */
    host: z.string().min(1).nullable(),
  }),
  /** The account holder's name for it; null shows the client's name. */
  name: z.string().min(1).nullable(),
  scopes: z.array(z.string().min(1)),
  /**
   * The scopes the caller may give it or take from it. Absent where nothing can be changed: for a
   * caller other than a browser, and for an app that requires every scope.
   */
  optionalScopes: z.array(z.string().min(1)).optional(),
  createdAt: TimestampSchema,
  /** When it last renewed its tokens, which it does every few minutes while in use. */
  lastUsedAt: TimestampSchema,
  expiresAt: TimestampSchema,
  /** Whether the request itself comes with this grant. */
  current: z.boolean(),
});

export const GrantRenameRequestSchema = z.object({
  name: GrantNameSchema.nullable(),
});

/** The optional scopes a grant is to hold; the ones its client requires stay whatever this says. */
export const GrantScopesRequestSchema = z.object({
  scopes: z.array(z.string().min(1)).max(64),
});

export const GrantRevokeResultSchema = z.object({
  revokedCurrent: z.boolean(),
});
