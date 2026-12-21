import { compareNames } from "./name-order.ts";

/** Longer names are cut to this many characters before they are compared. */
const COMPARED_LENGTH = 64;

/** A name and the other names it goes by, such as an artist's aliases. */
export interface NamedCandidate {
  readonly title: string;
  readonly aliases?: readonly string[] | undefined;
}

/**
 * The name with the differences that do not tell two names apart removed: width, case,
 * hiragana or katakana, spaces and punctuation.
 */
function similarityKey(name: string): string {
  const folded = name
    .normalize("NFKC")
    .toLowerCase()
    .replaceAll(/[ぁ-ゖ]/gu, (kana) => String.fromCharCode(kana.charCodeAt(0) + 0x60));
  const letters = folded.replaceAll(/[^\p{L}\p{N}]/gu, "");
  return (letters || folded.trim()).slice(0, COMPARED_LENGTH);
}

/**
 * The fewest single-character edits that turn one string into the other, counted in UTF-16 code
 * units: names rarely leave the Basic Multilingual Plane, and the order needs no more.
 */
function editDistance(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      current[j] = Math.min(
        previous[j]! + 1,
        current[j - 1]! + 1,
        previous[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    previous = current;
  }
  return previous[b.length]!;
}

/**
 * How far apart two names are; lower is closer. Same names come first, then names one starts the
 * other with, then names one contains, then the rest by how much of them differs.
 */
function nameDistance(left: string, right: string): number {
  if (!left || !right) {
    return 4;
  }
  if (left === right) {
    return 0;
  }
  if (left.startsWith(right) || right.startsWith(left)) {
    return 1 + editDistance(left, right) / Math.max(left.length, right.length);
  }
  if (left.includes(right) || right.includes(left)) {
    return 2 + editDistance(left, right) / Math.max(left.length, right.length);
  }
  return 3 + editDistance(left, right) / Math.max(left.length, right.length);
}

function keys(candidate: NamedCandidate): string[] {
  return [candidate.title, ...(candidate.aliases ?? [])].map(similarityKey);
}

/**
 * The candidates ordered by how close their names, aliases included, are to the subject's: the
 * likely duplicates of an album or artist first. Equally close names keep alphabetical order.
 */
export function sortByNameSimilarity<T extends NamedCandidate>(
  subject: NamedCandidate,
  candidates: readonly T[],
): T[] {
  const subjectKeys = keys(subject);
  return candidates
    .map((candidate) => {
      const candidateKeys = keys(candidate);
      const distance = Math.min(
        ...subjectKeys.flatMap((left) => candidateKeys.map((right) => nameDistance(left, right))),
      );
      return { candidate, distance };
    })
    .toSorted(
      (left, right) =>
        left.distance - right.distance || compareNames(left.candidate.title, right.candidate.title),
    )
    .map(({ candidate }) => candidate);
}
