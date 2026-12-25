#!/usr/bin/env node

// Release versioning: one version, set by `pnpm version -r` on the fixed group in
// pnpm-workspace.yaml, covers the server, the native apps, the CLI and the shared packages.
//
//   vp run @streamist/tool-release#version sync   copy the version to Tauri and Cargo (Version PR)
//   vp run @streamist/tool-release#version check  verify that every place agrees (`vp run check`)
//   vp run @streamist/tool-release#version print  print the version

import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

interface Manifest {
  name: string;
  version: string;
  optionalDependencies?: Record<string, string>;
}

const ROOT = resolve(import.meta.dirname, "../../../..");
const PACKAGES = [
  "apps/api",
  "apps/web",
  "apps/native",
  "packages/cli",
  "packages/client",
  "packages/core",
  "packages/player",
];
const PLATFORM_ROOT = "packages/cli-native";
const TAURI_CONFIG = "apps/native/src-tauri/tauri.conf.json";
const CARGO_MANIFEST = "Cargo.toml";
const WORKSPACE_VERSION = /(\[workspace\.package\][^[]*?\nversion = ")([^"]+)(")/u;

const read = (path: string): string => readFileSync(join(ROOT, path), "utf8");
const manifest = (directory: string): Manifest =>
  JSON.parse(read(join(directory, "package.json"))) as Manifest;

function packageDirectories(): string[] {
  const platforms = readdirSync(join(ROOT, PLATFORM_ROOT), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => `${PLATFORM_ROOT}/${entry.name}`);
  return [...PACKAGES, ...platforms];
}

/** The fixed group of pnpm-workspace.yaml, read without a YAML parser. */
function fixedGroup(): string[] {
  const source = read("pnpm-workspace.yaml");
  const block = /\n {2}fixed:\n((?: {4,}.*\n)+)/u.exec(source)?.[1] ?? "";
  return [...block.matchAll(/"([^"]+)"/gu)]
    .map(([, name = ""]) => name)
    .toSorted((a, b) => a.localeCompare(b));
}

function releaseVersion(): string {
  return manifest("packages/cli").version;
}

function cargoVersion(): string | undefined {
  return WORKSPACE_VERSION.exec(read(CARGO_MANIFEST))?.[2];
}

function check(): void {
  const problems: string[] = [];
  const directories = packageDirectories();
  const names = directories
    .map((directory) => manifest(directory).name)
    .toSorted((a, b) => a.localeCompare(b));
  if (JSON.stringify(names) !== JSON.stringify(fixedGroup())) {
    problems.push(`versioning.fixed must list exactly: ${names.join(", ")}`);
  }
  const version = releaseVersion();
  for (const directory of directories) {
    const found = manifest(directory).version;
    if (found !== version) {
      problems.push(`${directory}/package.json has ${found}, expected ${version}`);
    }
  }
  const tauri = (JSON.parse(read(TAURI_CONFIG)) as { version: string }).version;
  if (tauri !== version) {
    problems.push(`${TAURI_CONFIG} has ${tauri}, expected ${version}`);
  }
  if (cargoVersion() !== version) {
    problems.push(
      `${CARGO_MANIFEST} [workspace.package] has ${String(cargoVersion())}, expected ${version}`,
    );
  }
  const cli = manifest("packages/cli");
  for (const directory of directories.filter((path) => path.startsWith(PLATFORM_ROOT))) {
    const { name } = manifest(directory);
    if (cli.optionalDependencies?.[name] !== "workspace:*") {
      problems.push(`@streamist/cli must list ${name} as an optional workspace:* dependency`);
    }
  }
  if (problems.length > 0) {
    throw new Error(`Release versions disagree:\n- ${problems.join("\n- ")}`);
  }
  console.info(`Release version ${version} is consistent.`);
}

function sync(): void {
  const version = releaseVersion();
  const tauriPath = join(ROOT, TAURI_CONFIG);
  const tauri = JSON.parse(readFileSync(tauriPath, "utf8")) as { version: string };
  tauri.version = version;
  writeFileSync(tauriPath, `${JSON.stringify(tauri, null, 2)}\n`);
  const cargo = read(CARGO_MANIFEST);
  if (!WORKSPACE_VERSION.test(cargo)) {
    throw new Error("Cargo.toml has no [workspace.package] version");
  }
  writeFileSync(join(ROOT, CARGO_MANIFEST), cargo.replace(WORKSPACE_VERSION, `$1${version}$3`));
  // Rewrites the lock entries of the workspace members and nothing else.
  execFileSync("cargo", ["update", "--workspace"], { cwd: ROOT, stdio: "inherit" });
  check();
}

const command = process.argv[2];
if (command === "sync") {
  sync();
} else if (command === "check") {
  check();
} else if (command === "print") {
  process.stdout.write(`${releaseVersion()}\n`);
} else {
  throw new Error("Usage: vp run @streamist/tool-release#version sync|check|print");
}
