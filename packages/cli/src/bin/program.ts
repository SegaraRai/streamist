import { Command } from "@commander-js/extra-typings";

import packageJson from "../../package.json" with { type: "json" };
import { registerAuth } from "../auth/commands.ts";
import { registerGuidance } from "../guidance/commands.ts";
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
import { registerHash, registerJobs, registerUpload } from "../upload/commands.ts";
import { registerUser } from "../user/commands.ts";

export function createProgram() {
  const program = new Command()
    .name("streamist")
    .description("Manage a self-hosted Streamist library from the command line")
    .version(packageJson.version)
    .option("-a, --account <name>", "Saved account to use (defaults to the active account)")
    .option(
      "-p, --profile <profile>",
      "Profile name, ID, or 'owner' (defaults to the account's active profile; see profile use)",
    )
    .option("--json", "Print machine-readable JSON")
    .showHelpAfterError()
    .addHelpText(
      "after",
      `
Environment: STREAMIST_ORIGIN, and optionally STREAMIST_ACCESS_TOKEN, STREAMIST_PROFILE and
STREAMIST_TRANSCODER.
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
  registerHash(program);
  program.commandsGroup("Library:");
  registerLibrary(program);
  registerCollections(program);
  registerTags(program);
  registerProfiles(program);
  registerTrash(program);
  registerMaintenance(program);
  registerGuidance(program);
  program.commandsGroup("Playback:");
  registerPlayback(program);

  return program;
}
