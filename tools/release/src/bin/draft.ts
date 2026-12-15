#!/usr/bin/env node

// Writes the body of the draft GitHub Release for the fixed version group.
//
// The body links each changelog section that the release adds since the previous GitHub Release.
// An HTML comment in the body holds instructions that a coding agent follows to write the release
// notes from those sections, check the release state, and propose the next action. The Release
// workflow runs this script after it stages the npm packages:
//
//   RELEASE_TAGS="$(gh release list ...)" node tools/release/src/bin/draft.ts \
//     --repository owner/name --commit <sha> --body-file <path>
//
// `RELEASE_TAGS` lists the tags of published GitHub Releases, one per line. The script writes the
// body to `--body-file` and prints the release tag.

import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

import {
  parseLedger,
  previousReleaseTag,
  releaseSections,
  releaseTag,
  renderDraft,
} from "../draft.ts";

const root = path.resolve(import.meta.dirname, "../../../..");

const { values } = parseArgs({
  options: {
    repository: { type: "string" },
    commit: { type: "string" },
    "body-file": { type: "string" },
  },
});
const { repository, commit } = values;
const bodyFile = values["body-file"];
if (!repository || !commit || !bodyFile) {
  throw new Error("Pass --repository, --commit, and --body-file");
}
const read = (file: string): string => readFileSync(path.join(root, file), "utf8");
const { version } = JSON.parse(read("packages/cli/package.json")) as { version: string };
const tags = (process.env.RELEASE_TAGS ?? "").split(/\r?\n/u).filter(Boolean);
const previousTag = previousReleaseTag(tags, version);
const sections = releaseSections(
  parseLedger(read(".changeset/ledger.yaml")),
  version,
  previousTag?.slice(1),
);
writeFileSync(
  bodyFile,
  renderDraft({
    repository,
    commit,
    version,
    previousTag,
    sections,
    prompt: readFileSync(path.join(import.meta.dirname, "../release-notes-prompt.md"), "utf8"),
  }),
);
console.info(releaseTag(version));
