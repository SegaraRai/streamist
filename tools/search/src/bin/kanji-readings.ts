#!/usr/bin/env node

// Writes the data on kanji that Japanese search uses, from the single kanji data of Mozc: their
// readings, and which are other forms of a common one. `packages/core` and `crates/search` read
// them.
//
//   vp run @streamist/tool-search#kanji-readings    after changing the revision below

import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";

const REVISION = "819c1d255984ab9c85fc577f497f38ec71d4ca19";
const SOURCE = `https://raw.githubusercontent.com/google/mozc/${REVISION}/src/data/single_kanji`;
const OUTPUT = resolve(import.meta.dirname, "../../../../packages/core/src/search/ja/generated");

/** Downloads a Mozc data file, verifies its SHA-256, and returns NFKC-normalized lines (matching search). */
async function linesOf(name: string, expected: string): Promise<string[]> {
  const response = await fetch(`${SOURCE}/${name}`);
  if (!response.ok) {
    throw new Error(`${name} answered ${String(response.status)}`);
  }
  const source = await response.text();
  const sha256 = createHash("sha256").update(source).digest("hex");
  if (sha256 !== expected) {
    throw new Error(`${name} has the SHA-256 ${sha256}`);
  }
  return source.normalize("NFKC").split("\n");
}

function write(output: string, data: Record<string, string>): void {
  writeFileSync(resolve(OUTPUT, output), `${JSON.stringify(data, null, 2)}\n`);
}

/** Each reading, in hiragana, with the kanji that have it. */
const readings: Record<string, string> = {};
for (const line of await linesOf(
  "single_kanji.tsv",
  "bfa6a4be1319a144f770ba281dfc04091a05320e334357f949b293dc5f9c3d0c",
)) {
  const [reading = "", characters = ""] = line.split("\t");
  const kanji = [...new Set(characters.match(/\p{Script=Han}/gu))].join("");
  if (/^[ぁ-ゖー]+$/u.test(reading) && kanji) {
    readings[reading] = (readings[reading] ?? "") + kanji;
  }
}
write("kanji-by-reading.json", readings);

/**
 * Variant pairs excluded because they conflate unrelated kanji (e.g., 倦 is not a variant of 券).
 */
const WRONG = new Set(["劵倦"]);
const common = new Map<string, string>();
const commonest = (kanji: string): string => {
  const other = common.get(kanji);
  return other ? commonest(other) : kanji;
};
for (const line of await linesOf(
  "variant_rule.txt",
  "5b771b7fae0474e13413eaf1a8de9b1bbbff21c12e4bfc3f0fadb4c7c644735e",
)) {
  const [variant, original] = line.split("\t");
  // Map each variant only to its first-listed canonical form rather than transitively merging
  // unrelated chains (which would conflate 界 and 堺). Some pairs appear in both directions.
  if (
    variant &&
    original &&
    !line.startsWith("#") &&
    !WRONG.has(variant + original) &&
    !common.has(variant) &&
    commonest(original) !== variant
  ) {
    common.set(variant, original);
  }
}
write(
  "kanji-variants.json",
  Object.fromEntries(
    Array.from(Map.groupBy(common.keys(), commonest), ([kanji, others]) => [
      kanji,
      others.join(""),
    ]),
  ),
);
console.info(
  `Wrote ${String(Object.keys(readings).length)} readings and ${String(common.size)} variants`,
);
