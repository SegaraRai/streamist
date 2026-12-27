import { Option, type Command } from "@commander-js/extra-typings";
import { TRASH_RETENTION_DAYS } from "@streamist/core/maintenance";
import { LibraryCommandSchema } from "@streamist/core/management";
import pc from "picocolors";

import { confirm } from "../shared/confirm.ts";
import { contextOf, type Context } from "../shared/context.ts";
import { collectSet, nonNegativeInt, parseJsonObject } from "../shared/options.ts";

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
  return {
    ok,
    commandId: "commandId" in receipt ? receipt.commandId : null,
  };
}

/**
 * Registers a `delete` subcommand that displays the target name, prompts for confirmation unless
 * `--yes` is passed, and applies the delete command against the base revision.
 */
export function deleteCommand(
  group: Command,
  {
    what,
    describe,
    command,
  }: {
    what: string;
    /** Resolves the display name of the entity to delete, or throws if it does not exist. */
    describe: (ctx: Context, id: string) => Promise<string>;
    command: (id: string) => unknown;
  },
) {
  group
    .command("delete")
    .description(`Delete ${/^[aeiou]/iu.test(what) ? "an" : "a"} ${what}`)
    .argument("<id>")
    .option("-y, --yes", "Delete without asking")
    .addOption(revisionOption())
    .action(async (id, options, cmd) => {
      const ctx = contextOf(cmd);
      const name = await describe(ctx, id);
      if (!options.yes && !(await confirm(`Delete ${what} ${pc.bold(name)}?`))) {
        ctx.out.warn("Cancelled");
        process.exitCode = 1;
        return;
      }
      const applied = await applyCommand(ctx, command(id), options.baseRevision);
      if (applied.ok && applied.commandId && !ctx.out.json) {
        ctx.out.info(
          pc.dim(
            `In the trash for ${String(TRASH_RETENTION_DAYS)} days: streamist trash restore ${applied.commandId}`,
          ),
        );
      }
    });
}
