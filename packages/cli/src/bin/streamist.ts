#!/usr/bin/env node

import { Command, CommanderError } from "@commander-js/extra-typings";
import pc from "picocolors";

import packageJson from "../../package.json" with { type: "json" };
import { registerAuth } from "../auth/commands.ts";
import { HttpError } from "../auth/session.ts";
import { registerCollections } from "../library/collections.ts";
import { registerLibrary } from "../library/commands.ts";
import { registerDownload } from "../library/download.ts";
import { registerMaintenance } from "../library/maintenance.ts";
import { registerTags } from "../library/tags.ts";
import { registerTrash } from "../library/trash.ts";
import { registerMembers } from "../members/commands.ts";
import { registerPlayback } from "../playback/commands.ts";
import { registerProfiles } from "../profiles/commands.ts";
import { registerSignins } from "../signins/commands.ts";
import { registerJobs, registerUpload } from "../upload/commands.ts";
import { registerUser } from "../user/commands.ts";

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
registerUser(program);
registerSignins(program);
registerMembers(program);
program.commandsGroup("Import and download:");
registerUpload(program);
registerJobs(program);
registerDownload(program);
program.commandsGroup("Library:");
registerLibrary(program);
registerCollections(program);
registerTags(program);
registerProfiles(program);
registerTrash(program);
registerMaintenance(program);
program.commandsGroup("Playback:");
registerPlayback(program);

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
