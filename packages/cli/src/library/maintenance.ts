import type { Command } from "@commander-js/extra-typings";
import pc from "picocolors";

import { confirm } from "../shared/confirm.ts";
import { contextOf } from "../shared/context.ts";
import { formatBytes } from "../shared/format.ts";

export function registerMaintenance(program: Command) {
  const library = program
    .command("library")
    .description("See what the library holds, and check and repair it");
  library
    .command("usage")
    .description("Entities, stored bytes, jobs and files waiting to be deleted")
    .action(async (_options, command) => {
      const ctx = contextOf(command);
      const usage = await (await ctx.client()).usage();
      ctx.out.data(usage, () => {
        ctx.out.fields([
          ["originals", formatBytes(usage.sourceBytes)],
          ["transcoded", formatBytes(usage.variantBytes)],
          ["to delete", String(usage.pendingDeletionObjects)],
          ...Object.entries(usage.entities).map(([kind, count]): [string, string] => [
            kind,
            String(count),
          ]),
          ...Object.entries(usage.jobs).map(([status, count]): [string, string] => [
            `jobs ${status}`,
            String(count),
          ]),
        ]);
      });
    });
  const report = (label: string, values: Record<string, unknown>) =>
    Object.entries(values)
      .filter(([, value]) => typeof value === "number" && value > 0)
      .map(([key, value]) => `${key}: ${String(value)}`)
      .join(", ") || label;
  library
    .command("check")
    .description("Look for inconsistencies without changing anything")
    .action(async (_options, command) => {
      const ctx = contextOf(command);
      const found = await (await ctx.client()).checkLibrary();
      ctx.out.data(found, () => {
        const { revision: _revision, ...counts } = found;
        ctx.out.info(report(pc.green("Nothing to repair"), counts));
      });
    });
  library
    .command("repair")
    .description("Fix what check finds, and delete the files that nothing uses")
    .option("-y, --yes", "Repair without asking")
    .action(async (options, command) => {
      const ctx = contextOf(command);
      if (!options.yes && !(await confirm("Repair the library?"))) {
        ctx.out.warn("Cancelled");
        process.exitCode = 1;
        return;
      }
      const client = await ctx.client();
      const repaired = await client.repairLibrary();
      const deletions = await client.reconcileDeletions();
      ctx.out.data({ ...repaired, deletions }, () => {
        const { revision: _revision, eventIds: _events, ...counts } = repaired;
        ctx.out.success(report("Repaired", counts));
        ctx.out.info(
          `Deleted ${String(deletions.deleted)} files, ${String(deletions.remaining)} remain`,
        );
      });
    });
}
