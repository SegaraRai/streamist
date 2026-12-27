import { z } from "zod";

import { LIMITS } from "../limits.ts";
import { TimestampSchema } from "../primitives.ts";
import { textInput } from "../text/text.ts";

/** API error code returned when the policy was saved elsewhere since it was read. */
export const POLICY_CONFLICT = "policy_conflict";

/**
 * Free-text library organization policy written by the owner. Agents read it before editing;
 * only the owner's browser session can update it.
 */
export const LibraryPolicySchema = z.object({
  /** Empty when no policy is set. */
  text: z.string().max(LIMITS.policyText),
  /** Incremented on every save; 0 until the first one. */
  version: z.int().nonnegative(),
  updatedAt: TimestampSchema.nullable(),
});

export type LibraryPolicy = z.infer<typeof LibraryPolicySchema>;

export const LibraryPolicyUpdateRequestSchema = z.object({
  text: textInput(LIMITS.policyText),
  /** Expected current version for optimistic concurrency; returns 409 if the policy changed since. */
  baseVersion: LibraryPolicySchema.shape.version,
});

export type LibraryPolicyUpdateRequest = z.infer<typeof LibraryPolicyUpdateRequestSchema>;

/** A guide from `guides/` in the repository, as listed. */
export const GuideSummarySchema = z.object({
  id: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u),
  title: z.string().min(1),
  summary: z.string().min(1),
});

export type GuideSummary = z.infer<typeof GuideSummarySchema>;

export const GuideSchema = GuideSummarySchema.extend({
  /** Markdown. */
  text: z.string().min(1),
});

export type Guide = z.infer<typeof GuideSchema>;

export const GuideListSchema = z.object({
  guides: z.array(GuideSummarySchema),
});
