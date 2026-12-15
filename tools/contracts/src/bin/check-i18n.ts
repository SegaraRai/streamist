#!/usr/bin/env node

// Checks that the Lingui catalogs of the web application in the working directory are
// extracted, translated and compiled, and leaves them as they were.

import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { relative, resolve } from "node:path";

const webRoot = process.cwd();
const localeRoot = resolve(webRoot, "src/lib/i18n/locales");
const poFiles = [resolve(localeRoot, "en.po"), resolve(localeRoot, "ja.po")];
const compiledFiles = [resolve(localeRoot, "en.ts"), resolve(localeRoot, "ja.ts")];
const catalogFiles = [...poFiles, ...compiledFiles];
const original = new Map<string, Buffer | null>(
  catalogFiles.map((path) => [path, existsSync(path) ? readFileSync(path) : null]),
);

function runLingui(args: readonly string[]): SpawnSyncReturns<string> {
  return spawnSync("vp", ["exec", "lingui", ...args], {
    cwd: webRoot,
    encoding: "utf8",
    env: process.env,
  });
}

function changed(path: string): boolean {
  const before = original.get(path);
  return !before || !existsSync(path) || !before.equals(readFileSync(path));
}

function reportFailure(label: string, result: SpawnSyncReturns<string>): void {
  console.error(label);
  if (result.error) {
    console.error(result.error.message);
  }
  if (result.stdout) {
    console.error(result.stdout.trim());
  }
  if (result.stderr) {
    console.error(result.stderr.trim());
  }
}

let failed = false;
try {
  const extraction = runLingui(["extract", "--clean"]);
  if (extraction.status !== 0) {
    reportFailure("Lingui catalog extraction failed.", extraction);
    failed = true;
  } else {
    const staleCatalogs = poFiles.filter(changed);
    if (staleCatalogs.length > 0) {
      console.error("Lingui catalogs are stale. Run `vp run @streamist/web#i18n:extract`.");
      for (const path of staleCatalogs) {
        console.error(`- ${relative(webRoot, path)}`);
      }
      failed = true;
    }

    const compilation = runLingui(["compile", "--strict"]);
    if (compilation.status !== 0) {
      reportFailure("Lingui catalogs contain missing translations.", compilation);
      failed = true;
    } else {
      const staleBundles = compiledFiles.filter(changed);
      if (staleBundles.length > 0) {
        console.error(
          "Compiled Lingui catalogs are stale. Run `vp run @streamist/web#i18n:compile`.",
        );
        for (const path of staleBundles) {
          console.error(`- ${relative(webRoot, path)}`);
        }
        failed = true;
      }
    }
  }
} finally {
  for (const [path, contents] of original) {
    if (contents === null) {
      rmSync(path, { force: true });
    } else {
      writeFileSync(path, contents);
    }
  }
}

if (failed) {
  process.exitCode = 1;
} else {
  console.info("Lingui catalogs are extracted, translated, and compiled.");
}
