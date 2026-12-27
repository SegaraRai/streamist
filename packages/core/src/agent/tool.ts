import { z } from "zod";

import { TRASH_RETENTION_DAYS } from "../maintenance/trash.ts";
import { RevisionSchema } from "../primitives.ts";
import type { Scope } from "../scopes.ts";
import { PROFILE_NAME_MAX_LENGTH } from "../text/text.ts";
import type { AgentToolResult } from "./client.ts";

export interface AgentTool<Shape extends z.ZodRawShape = z.ZodRawShape> {
  /**
   * Scopes required by the API routes this tool calls. The tool is exposed only when the caller
   * holds all of them, ensuring every granted scope subset yields a working tool set.
   */
  scopes: readonly Scope[];
  /** Side-effect classification: read-only, additive (including playback control), or destructive. */
  effect: "read" | "additive" | "destructive";
  /** Requires explicit user confirmation before execution (agent prompt or UI dialog). */
  confirm?: true;
  /** Requires direct HTTP file uploads from the agent, which browser-hosted agents cannot perform. */
  remoteOnly?: true;
  /** Marks read tools whose output comes from user policy or built-in guides rather than untrusted library text. */
  trusted?: true;
  description: string;
  input: Shape;
}

export function tool<const Shape extends z.ZodRawShape>(definition: AgentTool<Shape>) {
  return definition;
}

/** Extracts a library command's input fields, omitting its `type` discriminator. */
export function commandFields<Shape extends { type: z.ZodType }>(
  shape: Shape,
): Omit<Shape, "type"> {
  const { type: _, ...fields } = shape;
  return fields;
}

/** The parsed input of a tool. */
export type ToolInput<Tool extends { input: z.ZodRawShape }> = z.output<z.ZodObject<Tool["input"]>>;

/** Handler map corresponding to a set of agent tool definitions. */
export type HandlersOf<Tools extends Record<string, { input: z.ZodRawShape }>> = {
  [Name in keyof Tools]: (input: ToolInput<Tools[Name]>) => Promise<AgentToolResult>;
};

export const pageLimit = z.int().min(1).max(100).optional();

export const baseRevisionInput = RevisionSchema.describe(
  "The library revision of the latest read. Any subsequent change causes a conflict; re-read before retrying.",
);

/**
 * Optional profile selector for single-call read or playback operations. Profiles are not a
 * security boundary; any authorized tool caller can inspect the library as any profile.
 */
export const asProfile = {
  profile: z
    .string()
    .trim()
    .min(1)
    .max(PROFILE_NAME_MAX_LENGTH)
    .optional()
    .describe(
      "Profile name or ID to scope library visibility and playback (each profile has its own playback session). Defaults to the owner profile. The response includes the resolved profile.",
    ),
};

/** Reminder appended to metadata-editing tool descriptions to check library conventions first. */
export const FOLLOW_POLICY = "Read get_library_policy before the first edit.";

/** Retention notice included in delete tool responses. */
export const IN_THE_TRASH = `Deleted items remain in the trash for ${String(TRASH_RETENTION_DAYS)} days and can be restored with restore_trash.`;
