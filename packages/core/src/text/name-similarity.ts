import { foldText } from "../search/fold.ts";
import { compareNames } from "./name-order.ts";

/** Maximum normalized character length used when computing edit distance. */
const COMPARED_LENGTH = 64;

/** Candidate item with a primary title and optional aliases for similarity ranking. */
interface NamedCandidate {
  readonly title: string;
  readonly aliases?: readonly string[] | undefined;
}

/** Normalizes a name for similarity comparison using {@link foldText} and stripping punctuation/spaces. */
function similarityKey(name: string): string {
  const folded = foldText(name);
  const letters = folded.replaceAll(/[^\p{L}\p{N}]/gu, "");
  return (letters || folded.trim()).slice(0, COMPARED_LENGTH);
}

/** Levenshtein edit distance in UTF-16 code units (sufficient for ranking BMP names). */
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
 * Computes a similarity distance between two normalized names (lower is closer):
 * 0 = exact match, [1, 2) = prefix match, [2, 3) = substring match, [3, 4] = normalized edit distance.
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
 * Sorts `candidates` by similarity to `subject` (checking titles and aliases) to surface likely
 * duplicate albums or artists first. Ties break alphabetically via `compareNames`.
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
