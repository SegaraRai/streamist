import { randomUUIDv7 } from "node:crypto";

import { Option, type Command } from "@commander-js/extra-typings";
import { CUE_TEXT_ENCODINGS } from "@streamist/core";

import { contextOf } from "../context.ts";
import { locateTranscoder } from "../transcoder.ts";
import { binaryTranscoder, planSources, uploadSource } from "../upload.ts";
import { positiveInt } from "./parse.ts";

export function registerUpload(program: Command) {
  program
    .command("upload")
    .description("Import a CUE sheet, an audio file or a directory of them")
    .argument("<path>", "CUE sheet, audio file or directory")
    .addOption(
      new Option("--transcode <where>", "Where to encode")
        .choices(["local", "cloud"] as const)
        .default("cloud" as const),
    )
    .option("--transcoder <path>", "Transcoder binary instead of the bundled one")
    .option("--album <id>", "Add tracks to an existing album")
    .option("--disc <n>", "Disc number within --album", positiveInt)
    .addOption(
      new Option(
        "--cue-encoding <encoding>",
        "Text encoding of the CUE sheets, when detection cannot tell",
      ).choices(CUE_TEXT_ENCODINGS),
    )
    .option("--dry-run", "Print the planned sources without uploading")
    .action(async (input, options, command) => {
      const ctx = contextOf(command);
      const sources = await planSources(
        input,
        options.cueEncoding ? { cueEncoding: options.cueEncoding } : {},
      );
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
