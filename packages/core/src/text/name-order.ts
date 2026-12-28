/**
 * Deterministic cross-runtime name comparator for Workers, browsers, and QuickJS (which lacks
 * `Intl.Collator` and locale-aware `localeCompare`). Folds width, case, and kana, and compares
 * numeric runs by value.
 */
export function compareNames(left: string, right: string): number {
  const a = nameKey(left);
  const b = nameKey(right);
  const length = Math.min(a.length, b.length);
  for (let index = 0; index < length; index++) {
    const [x, y] = [a[index]!, b[index]!];
    const order =
      typeof x === "number" && typeof y === "number"
        ? x - y
        : typeof x === "number"
          ? -1
          : typeof y === "number"
            ? 1
            : x < y
              ? -1
              : x > y
                ? 1
                : 0;
    if (order !== 0) {
      return order;
    }
  }
  return a.length - b.length;
}

/** Normalizes a name and splits it into alternating runs of text and digits. */
function runsOf(name: string): string[] {
  const folded = name
    .normalize("NFKC")
    .toLowerCase()
    // Map hiragana to katakana so equivalent kana sort together.
    .replaceAll(/[ぁ-ゖ]/gu, (kana) => String.fromCharCode(kana.charCodeAt(0) + 0x60))
    .trim();
  return folded.match(/\d+|\D+/gu) ?? [];
}

const isNumber = (run: string) => /^\d/u.test(run);

/** Parses the runs of a name for natural sorting. */
function nameKey(name: string): (string | number)[] {
  return runsOf(name).map((run) => (isNumber(run) ? Number(run) : run));
}

/**
 * A key whose plain order is that of {@link compareNames}, for databases to sort by. Digits are
 * preceded by their count, so that longer numbers come later; text ends with a character lower than
 * any other, so that a name comes before those it begins.
 */
export function nameSortKey(name: string): string {
  return runsOf(name)
    .map((run) => {
      if (!isNumber(run)) {
        return `\u0003${run}\u0001`;
      }
      const digits = run.replace(/^0+(?=\d)/u, "");
      return `\u0002${String(digits.length).padStart(4, "0")}${digits}`;
    })
    .join("");
}
