#!/usr/bin/env node

import { Command, CommanderError } from "@commander-js/extra-typings";
import pc from "picocolors";

import packageJson from "../../package.json" with { type: "json" };
import { registerAuth } from "../commands/auth.ts";
import { registerCollections } from "../commands/collections.ts";
import { registerDownload } from "../commands/download.ts";
import { registerLibrary } from "../commands/library.ts";
import { registerPlayback } from "../commands/playback.ts";
import { registerSignins } from "../commands/signins.ts";
import { registerUpload } from "../commands/upload.ts";
import { HttpError } from "../session.ts";

const program = new Command()
  .name("streamist")
  .description("Manage a self-hosted Streamist library from the command line")
  .version(packageJson.version)
  .option("-a, --account <name>", "Saved account to use (default: the selected one)")
  .option("--json", "Print machine-readable JSON")
  .showHelpAfterError()
  .addHelpText(
    "after",
    `
Environment: STREAMIST_ORIGIN, and optionally STREAMIST_ACCESS_TOKEN and STREAMIST_TRANSCODER.
Run streamist <command> --help for details.`,
  );

program.commandsGroup("Accounts:");
registerAuth(program);
program.commandsGroup("Import and download:");
registerUpload(program);
registerDownload(program);
program.commandsGroup("Library:");
registerLibrary(program);
registerCollections(program);
program.commandsGroup("Playback:");
registerPlayback(program);
registerSignins(program);

try {
  await program.parseAsync();
} catch (error) {
  if (error instanceof CommanderError) {
    process.exit(error.exitCode);
  }
  const message =
    error instanceof HttpError
      ? `HTTP ${String(error.status)} ${error.path}: ${error.body.slice(0, 500)}`
      : error instanceof Error
        ? error.message
        : String(error);
  process.stderr.write(pc.red("error ") + message + "\n");
  process.exit(1);
}
