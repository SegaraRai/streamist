#!/usr/bin/env node

// Generates Rust bindings for native app SQL queries, type-checked against their schemas.

import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const ROOT = resolve(import.meta.dirname, "../../../..");
const GENERATOR = join(import.meta.dirname, "generator.ts");
const REYLO = join(dirname(fileURLToPath(import.meta.resolve("reylo"))), "cli.js");

const LIBRARY = "crates/library/src";
const OFFLINE = "apps/native/src-tauri/src/offline";

/** Directories containing `queries/` (to generate `queries.rs`) paired with their SQL schema files. */
const FOLDERS = [
  {
    folder: LIBRARY,
    schema: [`${LIBRARY}/schema.sql`],
  },
  {
    folder: OFFLINE,
    // `MIGRATIONS` of `database.rs`
    schema: [
      `${OFFLINE}/migrations/0001_tracks.sql`,
      `${OFFLINE}/migrations/0002_player.sql`,
      `${OFFLINE}/migrations/0003_opening.sql`,
      `${OFFLINE}/migrations/0004_copies.sql`,
      `${LIBRARY}/schema.sql`,
    ],
  },
];

function run(command: string, args: string[], cwd: string): boolean {
  const { status, error } = spawnSync(command, args, {
    cwd,
    stdio: ["ignore", "ignore", "inherit"],
  });
  if (error) {
    throw error;
  }
  return status === 0;
}

/** Returns generated Rust code, or undefined after printing SQL validation errors. */
function write(folder: string, schema: string[], temporary: string): string | undefined {
  const name = folder.replaceAll("/", "-");
  const database = join(temporary, `${name}.sqlite`);
  const db = new DatabaseSync(database);
  for (const file of schema) {
    db.exec(readFileSync(join(ROOT, file), "utf8"));
  }
  db.close();
  const written = join(temporary, `${name}.rs`);
  const url = `sqlite:${database.replaceAll("\\", "/")}`;
  const generator = [process.execPath, GENERATOR, written];
  const args = [REYLO, "generate", "queries", "--url", url, "--", ...generator];
  if (
    !run(process.execPath, args, join(ROOT, folder)) ||
    !run("rustfmt", ["--edition", "2024", written], ROOT)
  ) {
    return undefined;
  }
  return readFileSync(written, "utf8").replaceAll("\r\n", "\n");
}

const check = process.argv.includes("--check");
const temporary = mkdtempSync(join(tmpdir(), "streamist-queries-"));
try {
  for (const { folder, schema } of FOLDERS) {
    const output = join(ROOT, folder, "queries.rs");
    const code = write(folder, schema, temporary);
    if (code === undefined) {
      process.exitCode = 1;
    } else if (!check) {
      writeFileSync(output, code);
    } else if (readFileSync(output, "utf8").replaceAll("\r\n", "\n") !== code) {
      console.error(`${folder}/queries.rs is out of date: run \`vp run fix\``);
      process.exitCode = 1;
    }
  }
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
