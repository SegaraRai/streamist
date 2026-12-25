import { z } from "zod";

import { TRASH_RETENTION_DAYS } from "../management/management.ts";
import { RevisionSchema } from "../primitives.ts";
import type { Scope } from "../scopes.ts";
import { PROFILE_NAME_MAX_LENGTH } from "../text/text.ts";
import type { AgentToolResult } from "./client.ts";

export interface AgentTool<Shape extends z.ZodRawShape = z.ZodRawShape> {
  /**
   * Every scope that the API routes the tool calls require. A caller is offered the tool only
   * when it holds them all, so any set of granted scopes leaves a working set of tools.
   */
  scopes: readonly Scope[];
  /** Reads only; changes only by adding (or by steering playback); or may overwrite and remove. */
  effect: "read" | "additive" | "destructive";
  /** The person confirms it before it runs: an agent asks them, a page shows its own dialog. */
  confirm?: true;
  /** Needs the agent to send a file over HTTP itself, which an agent in a page cannot do. */
  remoteOnly?: true;
  description: string;
  input: Shape;
}

export function tool<const Shape extends z.ZodRawShape>(definition: AgentTool<Shape>) {
  return definition;
}

/** The fields of a library command, without its type, that a tool takes as input. */
export function commandFields<Shape extends { type: z.ZodType }>(
  shape: Shape,
): Omit<Shape, "type"> {
  const { type: _, ...fields } = shape;
  return fields;
}

/** The parsed input of a tool. */
export type ToolInput<Tool extends { input: z.ZodRawShape }> = z.output<z.ZodObject<Tool["input"]>>;

/** What runs each tool of a set. */
export type HandlersOf<Tools extends Record<string, { input: z.ZodRawShape }>> = {
  [Name in keyof Tools]: (input: ToolInput<Tools[Name]>) => Promise<AgentToolResult>;
};

export const pageLimit = z.int().min(1).max(100).optional();

export const baseRevisionInput = RevisionSchema.describe(
  "The library revision of the latest read. Any change since is a conflict: read again.",
);

/**
 * Reads or plays as another profile of the library for one call. Profiles are not a security
 * boundary: whoever may use the tools may view the library as any of its profiles.
 */
export const asProfile = {
  profile: z
    .string()
    .trim()
    .min(1)
    .max(PROFILE_NAME_MAX_LENGTH)
    .optional()
    .describe(
      "A profile's name or ID, to answer as that profile sees the library and to use its own playback (each profile plays on its own). Omit for the owner's. The answer names the profile it used.",
    ),
};

/** What the delete tools tell of the trash. */
export const IN_THE_TRASH = `It stays in the trash for ${String(TRASH_RETENTION_DAYS)} days, where restore_trash brings it back.`;
