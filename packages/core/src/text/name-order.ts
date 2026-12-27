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

/** Splits a normalized name into alternating text and numeric runs for natural sorting. */
function nameKey(name: string): (string | number)[] {
  const folded = name
    .normalize("NFKC")
    .toLowerCase()
    // Map hiragana to katakana so equivalent kana sort together.
    .replaceAll(/[ぁ-ゖ]/gu, (kana) => String.fromCharCode(kana.charCodeAt(0) + 0x60))
    .trim();
  return [...folded.matchAll(/\d+|\D+/gu)].map(([part]) =>
    /^\d/u.test(part) ? Number(part) : part,
  );
}
