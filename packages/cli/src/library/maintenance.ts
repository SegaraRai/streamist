import type { Command } from "@commander-js/extra-typings";
import { HISTORY_SQL_NAMES, librarySqlSchemaDescription } from "@streamist/core/library-sql";
import pc from "picocolors";

import { confirm } from "../shared/confirm.ts";
import { contextOf } from "../shared/context.ts";
import { formatBytes } from "../shared/format.ts";
import { MAX_PARALLEL, intUpTo } from "../shared/options.ts";
import { locateTranscoder } from "../upload/transcoder.ts";
import { binaryTranscoder, runLocalRemoteJob } from "../upload/upload.ts";

export function registerMaintenance(program: Command) {
  const library = program
    .command("library")
    .description("Inspect library usage, run SQL queries, and check or repair integrity");
  library
    .command("usage")
    .description("Show entity counts, storage usage, job counts, and files pending deletion")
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
          ["import files", String(usage.records.jobItems)],
          ["import outputs", String(usage.records.artifacts)],
          ["import commands", formatBytes(usage.records.commandBytes)],
          ["sync history", String(usage.records.syncEvents)],
          ["playback history", String(usage.records.plays)],
        ]);
      });
    });
  library
    .command("query")
    .description(
      "Run a read-only SQL SELECT query over the library (pass - to read from stdin; use --schema to list tables)",
    )
    .argument("[sql]", "The query, or - for standard input")
    .option("--schema", "Print available tables and views")
    .action(async (sql, options, command) => {
      const ctx = contextOf(command);
      if (options.schema || !sql) {
        process.stdout.write(
          librarySqlSchemaDescription({
            history: true,
          }) +
            `\n${HISTORY_SQL_NAMES.join(" and ")} need the permission to see your playback history, which you give when you sign in.\n`,
        );
        return;
      }
      const text = sql === "-" ? await readStdin() : sql;
      const answer = await (await ctx.client()).queryLibrary(text);
      ctx.out.data(answer, () => {
        ctx.out.table(
          answer.rows,
          answer.columns.map((header, index) => ({
            header,
            value: (row) => row[index],
          })),
          "No rows.",
        );
      });
      // Write to stderr so callers parsing --json on stdout still see the warning.
      if (answer.truncated) {
        ctx.out.warn(
          `Only the first ${String(answer.rows.length)} rows came back; narrow the query, or page with LIMIT and OFFSET.`,
        );
      }
    });
  const report = (label: string, values: Record<string, unknown>) =>
    Object.entries(values)
      .filter(([, value]) => typeof value === "number" && value > 0)
      .map(([key, value]) => `${key}: ${String(value)}`)
      .join(", ") || label;
  // Write to stderr so callers parsing --json on stdout still see the warning.
  const warnPartial = (ctx: ReturnType<typeof contextOf>, found: { jobScanTruncated: boolean }) => {
    if (found.jobScanTruncated) {
      ctx.out.warn(
        "Only a batch of unrecorded import expectations was backfilled; run check again to continue.",
      );
    }
  };
  library
    .command("check")
    .description("Scan for library inconsistencies without making changes")
    .action(async (_options, command) => {
      const ctx = contextOf(command);
      const found = await (await ctx.client()).checkLibrary();
      ctx.out.data(found, () => {
        const { revision: _revision, ...counts } = found;
        ctx.out.info(report(pc.green("Nothing to repair"), counts));
      });
      warnPartial(ctx, found);
    });
  library
    .command("repair")
    .description(
      "Repair issues found by check, backfill outdated metadata and image variants, and delete orphaned files",
    )
    .option("-y, --yes", "Repair without asking")
    .option(
      "--local",
      "Run image refreshes and metadata backfills on this machine instead of Cloudflare Containers",
    )
    .option("--transcoder <path>", "Path to streamist-transcoder when using --local")
    .option(
      "--concurrency <n>",
      "Parallel local transcoder workers when using --local",
      intUpTo(MAX_PARALLEL),
      2,
    )
    .action(async (options, command) => {
      const ctx = contextOf(command);
      if (!options.yes && !(await confirm("Repair the library?"))) {
        ctx.out.warn("Cancelled");
        process.exitCode = 1;
        return;
      }
      const transcoderBinary = options.local
        ? locateTranscoder({
            explicit: options.transcoder ?? process.env.STREAMIST_TRANSCODER,
          })
        : null;
      const client = await ctx.client();
      const repaired = await client.repairLibrary(
        options.local
          ? {
              transcode: "local",
            }
          : undefined,
      );
      let localCompleted = 0;
      let localFailed = 0;
      if (transcoderBinary && repaired.localRepairJobIds.length > 0) {
        const transcoder = binaryTranscoder(transcoderBinary);
        for (const jobId of repaired.localRepairJobIds) {
          const run = await runLocalRemoteJob(client.api, jobId, transcoder, {
            concurrency: options.concurrency,
            log: (message) => ctx.out.info(message),
          });
          localCompleted += run.completed;
          localFailed += run.failed;
        }
      }
      const deletions = await client.reconcileDeletions();
      ctx.out.data(
        {
          ...repaired,
          ...(options.local
            ? {
                localCompleted,
                localFailed,
              }
            : {}),
          deletions,
        },
        () => {
          const {
            revision: _revision,
            eventIds: _events,
            localRepairJobIds: _localJobs,
            ...counts
          } = repaired;
          ctx.out.success(report("Repaired", counts));
          if (options.local && (localCompleted > 0 || localFailed > 0)) {
            ctx.out.info(
              `Local repair: ${String(localCompleted)} completed, ${String(localFailed)} failed`,
            );
          }
          ctx.out.info(
            `Deleted ${String(deletions.deleted)} files, ${String(deletions.remaining)} remain`,
          );
        },
      );
      if (localFailed > 0) {
        process.exitCode = 1;
      }
      warnPartial(ctx, repaired);
    });
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}
