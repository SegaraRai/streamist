#!/usr/bin/env node

// Writes the component fingerprints and, in GitHub Actions, their outputs and environment:
//
//   node tools/ci/src/bin/fingerprints.ts [--root <directory>] [--output <file>]
//       [--github-output <file>] [--github-env <file>]

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, relative, resolve } from "node:path";

import { generateFingerprints, normalizePath, type Fingerprints } from "../fingerprints.ts";

const DEFAULT_OUTPUT = "node_modules/.cache/streamist/component-fingerprints.json";

async function appendLines(path: string | undefined, lines: readonly string[]): Promise<void> {
  if (!path) {
    return;
  }
  await mkdir(dirname(resolve(path)), { recursive: true });
  const existing = await readFile(path, "utf8").catch(() => "");
  await writeFile(path, `${existing}${lines.join("\n")}\n`);
}

interface Options {
  root: string;
  output: string;
  githubOutput: string | undefined;
  githubEnv: string | undefined;
}

const optionKeys: Record<string, keyof Options> = {
  "--root": "root",
  "--output": "output",
  "--github-output": "githubOutput",
  "--github-env": "githubEnv",
};

function parseArguments(argv: readonly string[]): Options {
  const options: Options = {
    root: process.cwd(),
    output: DEFAULT_OUTPUT,
    githubOutput: undefined,
    githubEnv: undefined,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index] ?? "";
    const value = argv[index + 1];
    if (argument.startsWith("--")) {
      const key = optionKeys[argument];
      if (!key || !value) {
        throw new Error(`Invalid argument: ${argument}`);
      }
      options[key] = value;
      index += 1;
    } else {
      throw new Error(`Invalid argument: ${argument}`);
    }
  }
  return options;
}

function groupHash(fingerprints: Fingerprints, name: string): string {
  const group = fingerprints.groups[name];
  if (!group) {
    throw new Error(`Unknown fingerprint group: ${name}`);
  }
  return group.hash;
}

async function main(): Promise<void> {
  const options = parseArguments(process.argv.slice(2));
  const current = await generateFingerprints(options.root);
  const outputPath = resolve(options.root, options.output);
  await mkdir(dirname(outputPath), { recursive: true });
  await writeFile(outputPath, `${JSON.stringify(current, null, 2)}\n`);

  const outputLines = [];
  for (const [name, fingerprint] of Object.entries(current.groups)) {
    const outputName = name.replaceAll(/[A-Z]/gu, (character) => `_${character.toLowerCase()}`);
    outputLines.push(`${outputName}_hash=${fingerprint.hash}`);
  }
  await appendLines(options.githubOutput, outputLines);

  await appendLines(options.githubEnv, [
    `STREAMIST_WEB_RELEASE_ID=${groupHash(current, "web")}`,
    `STREAMIST_API_RELEASE_ID=${groupHash(current, "api")}`,
    `STREAMIST_TRANSCODER_RELEASE_ID=${groupHash(current, "transcoder")}`,
    `STREAMIST_NATIVE_RELEASE_ID=${groupHash(current, "nativeRelease")}`,
  ]);

  console.info(
    JSON.stringify(
      {
        output: normalizePath(relative(process.cwd(), outputPath)),
        hashes: Object.fromEntries(
          Object.entries(current.groups).map(([name, value]) => [name, value.hash]),
        ),
      },
      null,
      2,
    ),
  );
}

await main();
