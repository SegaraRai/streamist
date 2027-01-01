import { randomUUIDv7 } from "node:crypto";
import { basename } from "node:path";

import { Option, type Command } from "@commander-js/extra-typings";
import { CUE_TEXT_ENCODINGS } from "@streamist/core/cue";
import { LIMITS } from "@streamist/core/limits";
import { isLyricsFile } from "@streamist/core/media";
import pc from "picocolors";

import { contextOf } from "../shared/context.ts";
import { intUpTo } from "../shared/options.ts";
import { binaryHasher, hashTracks } from "./hash.ts";
import { locateTranscoder } from "./transcoder.ts";
import { binaryTranscoder, planSources, uploadSource } from "./upload.ts";

export function registerUpload(program: Command) {
  program
    .command("upload")
    .description(
      "Import a CUE sheet, audio file, or directory (grouping loose audio by album tags)",
    )
    .argument("<path>", "CUE sheet, audio file or directory")
    .addOption(
      new Option("--transcode <where>", "Transcoding target (local or cloud)")
        .choices(["local", "cloud"] as const)
        .default("cloud" as const),
    )
    .option("--transcoder <path>", "Transcoder binary instead of the bundled one")
    .option("--album <id>", "Add tracks to an existing album")
    .option("--disc <n>", "Disc number within --album", intUpTo(LIMITS.trackNumber))
    .addOption(
      new Option(
        "--cue-encoding <encoding>",
        "Text encoding for CUE sheets when auto-detection fails",
      ).choices(CUE_TEXT_ENCODINGS),
    )
    .option("--dry-run", "Print the planned sources without uploading")
    .action(async (input, options, command) => {
      const ctx = contextOf(command);
      const { sources, leftOut, copies, spareCueSheets } = await planSources(input, {
        cueEncoding: options.cueEncoding,
        oneAlbum: options.album !== undefined,
      });
      const names = (paths: string[]) => paths.map((path) => basename(path)).join(", ");
      const lyrics = leftOut.filter((path) => isLyricsFile(path));
      const others = leftOut.filter((path) => !isLyricsFile(path));
      if (others.length > 0) {
        ctx.out.warn(
          `Skipped ambiguous companion files (${String(sources.length)} albums detected): ${names(others)}`,
        );
      }
      if (copies.length > 0) {
        ctx.out.warn(
          `Skipped duplicate audio referenced by a CUE sheet in another format: ${names(copies)}`,
        );
      }
      if (spareCueSheets.length > 0) {
        ctx.out.warn(
          `Skipped CUE sheets less detailed than another for the same audio: ${names(spareCueSheets)}`,
        );
      }
      if (lyrics.length > 0) {
        ctx.out.warn(
          `Skipped unmatched lyrics files (no audio file with matching filename): ${names(lyrics)}`,
        );
      }
      // Resolve before signing in or uploading, so a missing binary fails without side effects.
      const transcoder =
        options.transcode === "local"
          ? binaryTranscoder(
              locateTranscoder({
                explicit: options.transcoder ?? process.env.STREAMIST_TRANSCODER,
              }),
            )
          : undefined;
      if (options.dryRun) {
        process.stdout.write(JSON.stringify(sources, null, 2) + "\n");
        return;
      }
      const { api } = await ctx.client();
      for (const source of sources) {
        const outcome = await uploadSource(api, source, randomUUIDv7(), {
          transcode: options.transcode,
          targetAlbumId: options.album,
          discNumber: options.disc,
          ...(transcoder ? { transcoder } : {}),
          log: (message) => ctx.out.info(message),
        });
        process.stdout.write(JSON.stringify(outcome) + "\n");
      }
    });
}

export function registerHash(program: Command) {
  program
    .command("hash")
    .description("Print the pcm_sha256 that importing local audio would record for each track")
    .argument("<path>", "CUE sheet, audio file or directory")
    .option("--transcoder <path>", "Transcoder binary instead of the bundled one")
    .option("--ignore-embedded-cue", "Hash files with an embedded CUE sheet as one track")
    .addOption(
      new Option(
        "--cue-encoding <encoding>",
        "Text encoding for CUE sheets when auto-detection fails",
      ).choices(CUE_TEXT_ENCODINGS),
    )
    .action(async (input, options, command) => {
      const ctx = contextOf(command);
      const binary = locateTranscoder({
        explicit: options.transcoder ?? process.env.STREAMIST_TRANSCODER,
      });
      const tracks = await hashTracks(input, binaryHasher(binary), options);
      ctx.out.data(tracks, () => {
        ctx.out.table(tracks, [
          { header: "PCM SHA-256", value: (t) => t.pcmSha256 },
          { header: "TRACK", value: (t) => t.trackNumber },
          { header: "FILE", value: (t) => basename(t.path) },
        ]);
      });
      if (tracks.some(({ lossless }) => !lossless)) {
        ctx.out.warn(
          "Hashes of lossy files depend on the decoder: only Streamist gives the same ones, and another version may not.",
        );
      }
    });
}

/** Import and conversion jobs, listed under the library commands. */
export function registerJobs(program: Command) {
  const job = program.command("job").description("Inspect and manage import and transcoding jobs");
  job
    .command("list")
    .alias("ls")
    .description("Recent jobs, newest first")
    .option("--cursor <cursor>", "Continue from nextCursor")
    .option(
      "-n, --limit <n>",
      `Maximum jobs (1-${String(LIMITS.jobPage)})`,
      intUpTo(LIMITS.jobPage),
      30,
    )
    .action(async (options, command) => {
      const ctx = contextOf(command);
      const result = await (await ctx.client()).jobs(options);
      ctx.out.data(result, () => {
        ctx.out.table(result.jobs, [
          { header: "ID", value: (j) => j.id },
          { header: "STATUS", value: (j) => j.status },
          { header: "REQUESTED", value: (j) => j.requestedAt },
          { header: "LABEL", value: (j) => j.label },
        ]);
        if (result.page.nextCursor) {
          ctx.out.info(pc.dim(`More: --cursor ${result.page.nextCursor}`));
        }
      });
    });
  job
    .command("get")
    .description("Processing status, files and imported track IDs")
    .argument("<jobId>")
    .action(async (jobId, _options, command) => {
      const ctx = contextOf(command);
      const result = await (await ctx.client()).job(jobId);
      ctx.out.data(result);
    });
  job
    .command("retry")
    .description("Retry failed items in a job")
    .argument("<jobId>")
    .option("--item <itemId>", "Retry only this job item")
    .option("--ignore-embedded-cue", "Ignore any embedded CUE sheet and import as one track")
    .addOption(
      new Option(
        "--cue-encoding <encoding>",
        "Decode a pending embedded CUE sheet using this text encoding",
      ).choices(CUE_TEXT_ENCODINGS),
    )
    .action(async (jobId, options, command) => {
      const ctx = contextOf(command);
      if (options.ignoreEmbeddedCue && options.cueEncoding) {
        throw new Error("Pass either --ignore-embedded-cue or --cue-encoding, not both");
      }
      const retryOptions =
        options.item || options.ignoreEmbeddedCue || options.cueEncoding
          ? {
              ...(options.item ? { itemId: options.item } : {}),
              ...(options.ignoreEmbeddedCue
                ? { embeddedCue: { mode: "ignore" as const } }
                : options.cueEncoding
                  ? { embeddedCue: { mode: "encoding" as const, encoding: options.cueEncoding } }
                  : {}),
            }
          : undefined;
      await (await ctx.client()).retryJob(jobId, retryOptions);
      ctx.out.data({ queued: true }, () => ctx.out.success(`Retrying ${jobId}`));
    });
  job
    .command("cloud")
    .description("Switch a pending local-transcoding job to server-side transcoding")
    .argument("<jobId>")
    .action(async (jobId, _options, command) => {
      const ctx = contextOf(command);
      await (await ctx.client()).transcodeJobInCloud(jobId);
      ctx.out.data({ queued: true }, () => ctx.out.success(`The server transcodes ${jobId}`));
    });
  job
    .command("remove")
    .alias("rm")
    .description(
      "Remove a finished or pending local-transcoding job; unimported staged files are deleted",
    )
    .argument("<jobId>")
    .action(async (jobId, _options, command) => {
      const ctx = contextOf(command);
      await (await ctx.client()).removeJob(jobId);
      ctx.out.data({ removed: true }, () => ctx.out.success(`Removed ${jobId}`));
    });
}
