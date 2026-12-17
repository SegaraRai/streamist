// Builds the standalone CLI: a Node.js single executable application from the bundle that
// `vp pack` writes to dist-standalone/, with the native keyring module, the transcoder and the
// licenses of them all next to it. The CLI finds both through src/shared/standalone.ts. Run it
// on the platform it builds for, after `vp run @streamist/cli#build`:
//
//   vp run @streamist/cli#build:standalone --transcoder <path> --out <directory>

import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";

const KEYRING_FILENAME = "streamist-keyring.node";
const KEYRING_TRIPLES: Record<string, string> = {
  "win32-x64": "win32-x64-msvc",
  "linux-x64": "linux-x64-gnu",
  "linux-arm64": "linux-arm64-gnu",
  "darwin-arm64": "darwin-arm64",
};

const { values } = parseArgs({
  options: {
    transcoder: { type: "string" },
    out: { type: "string" },
  },
});
if (!values.transcoder || !values.out) {
  throw new Error("Pass --transcoder and --out");
}
const root = resolve(import.meta.dirname, "..");
const out = resolve(values.out);
const target = `${process.platform}-${process.arch}`;
const triple = KEYRING_TRIPLES[target];
if (!triple) {
  throw new Error(`No standalone build for ${target}`);
}

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const executable = join(out, process.platform === "win32" ? "streamist.exe" : "streamist");
const config = join(root, "dist-standalone", "sea-config.json");
writeFileSync(
  config,
  JSON.stringify({
    main: join(root, "dist-standalone", "streamist.mjs"),
    mainFormat: "module",
    output: executable,
    disableExperimentalSEAWarning: true,
  }),
);
execFileSync(process.execPath, ["--build-sea", config], { stdio: "inherit" });
// macOS refuses to run the rewritten binary until it carries a signature again.
if (process.platform === "darwin") {
  execFileSync("codesign", ["--sign", "-", "--force", executable], { stdio: "inherit" });
}

// The keyring is a dependency of @napi-rs/keyring, so resolve it from there.
const require = createRequire(
  createRequire(join(root, "package.json")).resolve("@napi-rs/keyring"),
);
const keyringPackage = `@napi-rs/keyring-${triple}`;
const { main } = require(`${keyringPackage}/package.json`) as { main: string };
copyFileSync(
  join(dirname(require.resolve(`${keyringPackage}/package.json`)), main),
  join(out, KEYRING_FILENAME),
);
copyFileSync(values.transcoder, join(out, basename(values.transcoder)));

const repository = resolve(root, "../..");
// pnpm installs the Node.js that package.json names, which runs this script, with its license.
const nodeLicense = join(repository, "node_modules/node/LICENSE");
copyFileSync(join(repository, "LICENSE"), join(out, "LICENSE"));
copyFileSync(join(root, "LICENSES.txt"), join(out, "LICENSES.txt"));
copyFileSync(
  join(repository, "crates/transcoder/LICENSES.txt"),
  join(out, "LICENSES-transcoder.txt"),
);
copyFileSync(nodeLicense, join(out, "LICENSES-nodejs.txt"));
console.info(`Built the standalone CLI for ${target} in ${out}`);
