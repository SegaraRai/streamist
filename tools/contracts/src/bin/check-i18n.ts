#!/usr/bin/env node

// Checks that the Lingui catalogs of the web application in the working directory are
// extracted, translated, free of cross-catalog translation conflicts, and compiled, and
// leaves them as they were.

import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join, relative, resolve } from "node:path";

import { parsePoEntries, untranslatedEntries } from "../po.ts";

const webRoot = process.cwd();
const localeRoot = resolve(webRoot, "src/lib/i18n/locales");
/** The catalogs of the pages, and those of what the host of the native apps says by itself. */
const configs = ["lingui.config.ts", "lingui.native.config.ts"];

function collectFiles(directory: string, extension: string): string[] {
  if (!existsSync(directory)) {
    return [];
  }
  const files: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectFiles(path, extension));
    } else if (entry.isFile() && entry.name.endsWith(extension)) {
      files.push(path);
    }
  }
  return files.toSorted();
}

const collectCompiled = () => [
  ...collectFiles(localeRoot, ".ts"),
  ...collectFiles(localeRoot, ".json"),
];

const poFiles = collectFiles(localeRoot, ".po");
const compiledFiles = collectCompiled();
const catalogFiles = [...poFiles, ...compiledFiles];
const original = new Map<string, Buffer | null>(
  catalogFiles.map((path) => [path, existsSync(path) ? readFileSync(path) : null]),
);

/** Runs a command on all catalogs, up to the first that fails. */
function runLingui(args: readonly string[]): SpawnSyncReturns<string> {
  const run = (config: string) =>
    spawnSync("vp", ["exec", "lingui", ...args, "--config", config], {
      cwd: webRoot,
      encoding: "utf8",
      env: process.env,
    });
  const [first = "", ...others] = configs;
  let result = run(first);
  for (const config of others) {
    if (result.status !== 0) {
      break;
    }
    result = run(config);
  }
  return result;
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

function findTranslationConflicts(files: readonly string[]): string[] {
  const byLocale = new Map<string, string[]>();
  for (const file of files) {
    const locale = basename(file, ".po");
    const list = byLocale.get(locale) ?? [];
    list.push(file);
    byLocale.set(locale, list);
  }

  const conflicts: string[] = [];
  for (const [locale, localeFiles] of byLocale) {
    const seen = new Map<string, { translation: string; file: string }>();
    for (const file of localeFiles) {
      for (const entry of parsePoEntries(readFileSync(file, "utf8"))) {
        const key = entry.context ? `${entry.context}\u0004${entry.id}` : entry.id;
        const previous = seen.get(key);
        if (!previous) {
          seen.set(key, { translation: entry.translation, file });
        } else if (previous.translation !== entry.translation) {
          conflicts.push(
            `[${locale}] ${JSON.stringify(entry.id)}: ${relative(webRoot, previous.file)} (${JSON.stringify(previous.translation)}) vs ${relative(webRoot, file)} (${JSON.stringify(entry.translation)})`,
          );
        }
      }
    }
  }
  return conflicts;
}

let failed = false;
try {
  const extraction = runLingui(["extract", "--clean"]);
  if (extraction.status !== 0) {
    reportFailure("Lingui catalog extraction failed.", extraction);
    failed = true;
  } else {
    const discoveredPo = collectFiles(localeRoot, ".po");
    for (const path of discoveredPo) {
      if (!original.has(path)) {
        original.set(path, null);
      }
    }
    const staleCatalogs = discoveredPo.filter(changed);
    if (staleCatalogs.length > 0) {
      console.error("Lingui catalogs are stale. Run `vp run @streamist/web#i18n:extract`.");
      for (const path of staleCatalogs) {
        console.error(`- ${relative(webRoot, path)}`);
      }
      failed = true;
    }

    // Compiling, even strictly, takes the source language for a missing translation.
    const untranslated = discoveredPo.flatMap((path) =>
      untranslatedEntries(readFileSync(path, "utf8")).map(
        ({ id }) => `${relative(webRoot, path)}: ${JSON.stringify(id)}`,
      ),
    );
    if (untranslated.length > 0) {
      console.error("Lingui catalogs contain missing translations:");
      for (const entry of untranslated) {
        console.error(`- ${entry}`);
      }
      failed = true;
    }

    const conflicts = findTranslationConflicts(discoveredPo);
    if (conflicts.length > 0) {
      console.error("Lingui catalogs contain conflicting translations for the same message:");
      for (const conflict of conflicts) {
        console.error(`- ${conflict}`);
      }
      failed = true;
    }

    const compilation = runLingui(["compile", "--strict"]);
    if (compilation.status !== 0) {
      reportFailure("Lingui catalogs could not be compiled.", compilation);
      failed = true;
    } else {
      const compiled = collectCompiled();
      for (const path of compiled) {
        if (!original.has(path)) {
          original.set(path, null);
        }
      }
      const staleBundles = [...new Set([...compiledFiles, ...compiled])].filter(changed);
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
  console.info("Lingui catalogs are extracted, translated, consistent, and compiled.");
}
