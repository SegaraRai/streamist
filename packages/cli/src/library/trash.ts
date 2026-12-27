import { resolve } from "node:path";

import type { Command } from "@commander-js/extra-typings";
import { TRASH_RESTORE_REQUIRES } from "@streamist/core/maintenance";
import pc from "picocolors";
import { z } from "zod";

import { HttpError } from "../auth/session.ts";
import { contextOf } from "../shared/context.ts";
import { formatBytes } from "../shared/format.ts";
import { fetchTo, safeName } from "./download.ts";

const RefusalSchema = z.object({
  error: z.object({
    code: z.string().optional(),
    requires: z.array(z.string()).optional(),
  }),
});

export function registerTrash(program: Command) {
  const trash = program
    .command("trash")
    .description("List, restore and download deletions; the web app alone purges them early");
  trash
    .command("list")
    .alias("ls")
    .description("Deletions that can still be restored, newest first")
    .action(async (_options, command) => {
      const ctx = contextOf(command);
      const entries = await (await ctx.client()).trash();
      ctx.out.data({ entries }, () =>
        ctx.out.table(
          entries,
          [
            { header: "ID", value: (e) => e.id },
            { header: "KIND", value: (e) => e.kind },
            { header: "TRACKS", value: (e) => e.trackCount },
            { header: "SIZE", value: (e) => formatBytes(e.byteSize) },
            { header: "DELETED", value: (e) => e.deletedAt.slice(0, 10) },
            { header: "PURGED", value: (e) => e.purgeAt.slice(0, 10) },
            { header: "NAME", value: (e) => e.name },
          ],
          "The trash is empty.",
        ),
      );
    });
  trash
    .command("restore")
    .description("Put back what a deletion removed")
    .argument("<id>", "The deletion's ID from trash list")
    .action(async (id, _options, command) => {
      const ctx = contextOf(command);
      try {
        const restored = await (await ctx.client()).restoreTrash(id);
        ctx.out.data(restored, () =>
          ctx.out.success(
            `Restored ${String(restored.restored)} items` +
              pc.dim(` (revision ${String(restored.revision)})`),
          ),
        );
      } catch (error) {
        const refusal =
          error instanceof HttpError && error.status === 409
            ? RefusalSchema.safeParse(JSON.parse(error.body))
            : null;
        if (!refusal?.success || refusal.data.error.code !== TRASH_RESTORE_REQUIRES) {
          throw error;
        }
        const requires = refusal.data.error.requires ?? [];
        ctx.out.warn(
          requires.length > 0
            ? `Restore what it belonged to first: ${requires.join(", ")}`
            : "What it belonged to was purged; it cannot be restored",
        );
        process.exitCode = 1;
      }
    });
  trash
    .command("download")
    .description(
      "Download a ZIP of the originals a deletion still holds, to rescue what cannot be restored",
    )
    .argument("<id>", "The deletion's ID from trash list")
    .option("-o, --output <dir>", "Directory to save the ZIP in", ".")
    .action(async (id, options, command) => {
      const ctx = contextOf(command);
      const link = await (await ctx.client()).trashOriginals(id);
      const destination = resolve(options.output, safeName(link.filename));
      await fetchTo(link.url, destination, link.byteSize);
      ctx.out.data({ path: destination, ...link, url: undefined }, () => {
        ctx.out.success(
          `Saved ${String(link.fileCount)} originals to ${destination}` +
            pc.dim(` (${formatBytes(link.byteSize)})`),
        );
        if (link.missing.length > 0) {
          ctx.out.warn(`Left out, with no checksum recorded: ${link.missing.join(", ")}`);
        }
      });
    });
}
