#!/usr/bin/env node

// Writes `latest.json` into a directory of release files, from the Windows installer in it and the
// signature next to it, and removes the signature, which the manifest then holds. The Release
// workflow runs it before it drafts the GitHub Release:
//
//   node tools/release/src/bin/updater-manifest.ts \
//     --repository owner/name --version 1.2.3 --directory <path>

import { readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

import { renderUpdaterManifest } from "../updater-manifest.ts";

const { repository, version, directory } = parseArgs({
  options: {
    repository: { type: "string" },
    version: { type: "string" },
    directory: { type: "string" },
  },
}).values;
if (!repository || !version || !directory) {
  throw new Error("Pass --repository, --version, and --directory");
}
const installers = readdirSync(directory).filter((name) => name.endsWith("-setup.exe"));
const [installer] = installers;
if (!installer || installers.length !== 1) {
  throw new Error(`Expected one Windows installer, found ${String(installers.length)}`);
}
const signatureFile = path.join(directory, `${installer}.sig`);
writeFileSync(
  path.join(directory, "latest.json"),
  renderUpdaterManifest({
    repository,
    version,
    date: new Date(),
    installer,
    signature: readFileSync(signatureFile, "utf8"),
  }),
);
rmSync(signatureFile);
