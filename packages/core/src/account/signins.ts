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

/** User-assigned display name for a connected app, CLI, or MCP client. */
export const GrantNameSchema = lineInput(GRANT_NAME_MAX_LENGTH);

/** Summary of an active OAuth grant (one accepted authorization and its tokens) for an app, CLI, or MCP client. */
export const GrantSummarySchema = z.object({
  id: z.string().min(1),
  client: z.object({
    id: z.string().min(1),
    name: NonEmptyTextSchema,
    platform: z.enum(["CLI", "MCP", "Windows", "Android"]),
    /** Hostname from an MCP client's Client ID Metadata Document URL, or null for built-in Streamist clients. */
    host: z.string().min(1).nullable(),
  }),
  /** User-assigned label for the grant, or null to display the client's default name. */
  name: z.string().min(1).nullable(),
  scopes: z.array(z.string().min(1)),
  /**
   * Optional scopes the caller can add or remove on this grant. Omitted for non-browser callers
   * and for clients that require all of their scopes.
   */
  optionalScopes: z.array(z.string().min(1)).optional(),
  createdAt: TimestampSchema,
  /** Timestamp of the last token renewal, which occurs every few minutes while active. */
  lastUsedAt: TimestampSchema,
  expiresAt: TimestampSchema,
  /** True if the current request is authenticated with this grant. */
  current: z.boolean(),
});

export const GrantRenameRequestSchema = z.object({
  name: GrantNameSchema.nullable(),
});

/** Optional scopes to assign to the grant; scopes required by the client are always retained. */
export const GrantScopesRequestSchema = z.object({
  scopes: z.array(z.string().min(1)).max(64),
});

export const GrantRevokeResultSchema = z.object({
  revokedCurrent: z.boolean(),
});
