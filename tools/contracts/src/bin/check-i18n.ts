#!/usr/bin/env node

// Checks that the Lingui catalogs of the web application in the working directory are
// extracted, translated, free of cross-catalog translation conflicts, and compiled, and
// leaves them as they were.

import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join, relative, resolve } from "node:path";

const webRoot = process.cwd();
const localeRoot = resolve(webRoot, "src/lib/i18n/locales");

function collectPoFiles(directory: string): string[] {
  if (!existsSync(directory)) {
    return [];
  }
  const files: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectPoFiles(path));
    } else if (entry.isFile() && entry.name.endsWith(".po")) {
      files.push(path);
    }
  }
  return files.toSorted();
}

const poFiles = collectPoFiles(localeRoot);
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

interface PoEntry {
  context: string;
  id: string;
  translation: string;
}

function unquotePo(literal: string): string {
  return JSON.parse(literal) as string;
}

/** Parses non-header entries from a GNU gettext `.po` catalog. */
function parsePoEntries(source: string): PoEntry[] {
  const entries: PoEntry[] = [];
  let context = "";
  let id = "";
  let translation = "";
  let field: "msgctxt" | "msgid" | "msgstr" | null = null;
  let seenId = false;

  const flush = () => {
    if (seenId && id !== "") {
      entries.push({ context, id, translation });
    }
    context = "";
    id = "";
    translation = "";
    field = null;
    seenId = false;
  };

  for (const rawLine of source.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (line === "") {
      flush();
      continue;
    }
    if (line.startsWith("#")) {
      continue;
    }
    if (line.startsWith("msgctxt ")) {
      field = "msgctxt";
      context = unquotePo(line.slice("msgctxt ".length));
    } else if (line.startsWith("msgid ")) {
      field = "msgid";
      seenId = true;
      id = unquotePo(line.slice("msgid ".length));
    } else if (line.startsWith("msgstr ")) {
      field = "msgstr";
      translation = unquotePo(line.slice("msgstr ".length));
    } else if (line.startsWith('"') && field) {
      const value = unquotePo(line);
      if (field === "msgctxt") {
        context += value;
      } else if (field === "msgid") {
        id += value;
      } else {
        translation += value;
      }
    }
  }
  flush();
  return entries;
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
    const discoveredPo = collectPoFiles(localeRoot);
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
  console.info("Lingui catalogs are extracted, translated, consistent, and compiled.");
}
