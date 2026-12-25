/**
 * Orders names the same wherever the page renders: on Workers, in browsers, and in the native
 * app's QuickJS, which has no `Intl.Collator` and whose `localeCompare` ignores the locale. Width,
 * case and hiragana or katakana do not matter, and numbers compare by value.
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

/** The name as runs of text and numbers, with the differences that do not count removed. */
function nameKey(name: string): (string | number)[] {
  const folded = name
    .normalize("NFKC")
    .toLowerCase()
    // Hiragana sort with the katakana that sounds the same.
    .replaceAll(/[ぁ-ゖ]/gu, (kana) => String.fromCharCode(kana.charCodeAt(0) + 0x60))
    .trim();
  return [...folded.matchAll(/\d+|\D+/gu)].map(([part]) =>
    /^\d/u.test(part) ? Number(part) : part,
  );
}
