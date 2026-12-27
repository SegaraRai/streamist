import type { LanguageReading } from "../language-reading.ts";
import { kanjiReadings, type KanjiReadings } from "./kanji-readings.ts";

const HAN = /\p{Script=Han}/u;
const KANA = /[ぁ-ゖ]/u;

/** Rendaku voicing map for the initial kana of a non-leading reading (e.g., 花 -> "ばな" in 火花). */
const VOICED: Record<string, string> = {
  か: "が",
  き: "ぎ",
  く: "ぐ",
  け: "げ",
  こ: "ご",
  さ: "ざ",
  し: "じ",
  す: "ず",
  せ: "ぜ",
  そ: "ぞ",
  た: "だ",
  ち: "ぢじ",
  つ: "づず",
  て: "で",
  と: "ど",
  は: "ばぱ",
  ひ: "びぴ",
  ふ: "ぶぷ",
  へ: "べぺ",
  ほ: "ぼぽ",
};

/** Alternate readings for small kana counters in names such as 霧ヶ峰. */
const COUNTERS: Record<string, readonly string[]> = {
  ゕ: ["か", "が", "こ"],
  ゖ: ["か", "が", "こ"],
};

/** Expands a kanji reading with rendaku voicing and geminate (`っ`) variants. */
function soundsOf(reading: string, first: boolean): string[] {
  const voiced = first
    ? []
    : Array.from(VOICED[reading[0]!] ?? "", (kana) => kana + reading.slice(1));
  return [reading, ...voiced].flatMap((sound) =>
    // Allow geminate contraction at reading boundaries (e.g., 学 -> "がっ" in 学校).
    sound.length > 1 && /[きくちつ]$/u.test(sound) ? [sound, `${sound.slice(0, -1)}っ`] : [sound],
  );
}

/**
 * Returns true if `letters` is eligible for kana reading lookup: requires at least 2 characters
 * and at least one kana (single-kana queries match too many kanji).
 */
function canBeReading(letters: string): boolean {
  return letters.length > 1 && KANA.test(letters);
}

/** Matched span `[from, to)` within the query string contributed by one character or word. */
type Step = readonly [from: number, to: number];

/**
 * Builds a predicate matching folded letter strings against `query` by any valid combination of
 * kanji and word readings (avoiding single-reading disambiguation errors on names). Supports
 * prefix matches at the end of `query` for incremental typing.
 */
export function readingMatcher(
  query: string,
  { kanji, words }: KanjiReadings,
): (letters: string) => boolean {
  /** Computes all `[from, to)` positions in `query` where any sound in `sounds` matches. */
  const stepsOf = (sounds: Iterable<string>): Step[] =>
    Array.from(new Set(sounds)).flatMap((sound) =>
      Array.from({ length: query.length }, (_, from): Step[] => {
        const to = from + sound.length;
        if (to >= query.length) {
          return sound.startsWith(query.slice(from)) ? [[from, query.length]] : [];
        }
        return query.startsWith(sound, from) ? [[from, to]] : [];
      }).flat(),
    );

  // Cache per-character/word step lookups across repeated characters in the library.
  const known = new Map<string, readonly Step[]>();
  const once = (key: string, sounds: () => Iterable<string>): readonly Step[] => {
    let steps = known.get(key);
    if (!steps) {
      steps = stepsOf(sounds());
      known.set(key, steps);
    }
    return steps;
  };
  const stepsOfCharacter = (character: string, first: boolean) =>
    once(first ? `^${character}` : character, () => [
      character,
      ...(COUNTERS[character] ?? []),
      ...(kanji.get(character) ?? []).flatMap((reading) => soundsOf(reading, first)),
    ]);

  return (letters) => {
    if (!HAN.test(letters)) {
      return false;
    }
    /** Reachable query offsets at each character index in `letters`. */
    const reached: (Set<number> | undefined)[] = [];
    let start = 0;
    let index = 0;
    let previous = "";
    for (const character of letters) {
      const places = reached[index];
      const follow = (steps: readonly Step[], characters: number) =>
        steps.some(([from, to]) => {
          if (from !== 0 && !places?.has(from)) {
            return false;
          }
          (reached[index + characters] ??= new Set()).add(to);
          return to === query.length;
        });
      if (
        follow(stepsOfCharacter(character, index === 0), 1) ||
        (character === "々" && follow(stepsOfCharacter(previous, false), 1)) ||
        words.get(character)?.some(
          ({ word, readings }) =>
            letters.startsWith(word, start) &&
            follow(
              once(index === 0 ? `^${word}` : word, () =>
                readings.flatMap((reading) => soundsOf(reading, index === 0)),
              ),
              Array.from(word).length,
            ),
        )
      ) {
        return true;
      }
      start += character.length;
      index += 1;
      previous = character;
    }
    return false;
  };
}

/** Japanese `LanguageReading` matching kanji strings against kana queries. */
export const japaneseReading: LanguageReading = {
  matcher: (query) => (canBeReading(query) ? readingMatcher(query, kanjiReadings()) : null),
};
