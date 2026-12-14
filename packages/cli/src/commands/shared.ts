import { Option } from "@commander-js/extra-typings";
import {
  formatArtistCredits,
  LibraryCommandSchema,
  type ArtistCredit,
  type PublicLibraryEntity,
} from "@streamist/core";
import pc from "picocolors";

import type { Context } from "../context.ts";
import { collectSet, nonNegativeInt, parseJsonObject } from "./parse.ts";

/** --base-revision: fail on concurrent edits, as MCP edits do. Defaults to the current revision. */
export const revisionOption = () =>
  new Option(
    "--base-revision <n>",
    "Fail with a conflict unless the library is at this revision",
  ).argParser(nonNegativeInt);

export const setOption = () =>
  new Option("--set <field=value>", "Set a field: key=text or key:=json (repeatable)").argParser(
    collectSet,
  );

export const patchOption = () =>
  new Option("--patch <json>", "Fields to change as a JSON object").argParser(parseJsonObject);

/** Validates and applies a library command, then reports the receipt. */
export async function applyCommand(
  ctx: Context,
  command: unknown,
  baseRevision: number | undefined,
  createdId?: string,
) {
  const parsed = LibraryCommandSchema.safeParse(command);
  if (!parsed.success) {
    throw new Error(
      "Invalid input: " +
        parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; "),
    );
  }
  const client = await ctx.client();
  const receipt = await client.apply(parsed.data, baseRevision);
  const ok = receipt.outcome === "applied" || receipt.outcome === "duplicate";
  const result = createdId && ok ? { ...receipt, createdId } : receipt;
  ctx.out.data(result, () => {
    if (ok) {
      ctx.out.success(
        (createdId ? `Created ${createdId}` : "Applied") +
          pc.dim(` (revision ${String(receipt.revision)})`),
      );
      if (createdId) {
        process.stdout.write(createdId + "\n");
      }
    } else {
      const code = "errorCode" in receipt && receipt.errorCode ? `: ${receipt.errorCode}` : "";
      ctx.out.warn(`${receipt.outcome}${code} at revision ${String(receipt.revision)}`);
    }
  });
  if (!ok) {
    process.exitCode = 1;
  }
}

export function titleOf(entity: PublicLibraryEntity): string {
  return entity.entityType === "artist" ||
    entity.entityType === "image" ||
    entity.entityType === "tag"
    ? entity.name
    : entity.title;
}

export function artistNames(entities: readonly PublicLibraryEntity[]) {
  const names = new Map<string, string>();
  for (const entity of entities) {
    if (entity.entityType === "artist") {
      names.set(entity.id, entity.name);
    }
  }
  return names;
}

/** The artist line of an album or track, as the web app shows it. */
export function creditLine(credits: readonly ArtistCredit[], names: ReadonlyMap<string, string>) {
  return formatArtistCredits(
    credits.map((credit) => ({
      ...credit,
      artistName: names.get(credit.artistId) ?? credit.artistId,
    })),
  );
}

export function formatDuration(ms: number | null | undefined) {
  if (ms === null || ms === undefined) {
    return "";
  }
  const seconds = Math.round(ms / 1000);
  return `${String(Math.floor(seconds / 60))}:${String(seconds % 60).padStart(2, "0")}`;
}
