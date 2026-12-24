import type { LanguageReading } from "../readings.ts";
import { kanjiReadings } from "./kanji-readings.ts";

/** The readings of kanji and of words, in hiragana. */
export interface KanjiReadings {
  /** The readings of one kanji. */
  kanji: ReadonlyMap<string, readonly string[]>;
  /** Words not read as their kanji are, by their first character. */
  words: ReadonlyMap<
    string,
    readonly {
      word: string;
      readings: readonly string[];
    }[]
  >;
}

const HAN = /\p{Script=Han}/u;
const KANA = /[ぁ-ゖ]/u;

/** How the first kana of a reading may sound after another character: 花 is "ばな" in 火花. */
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

/** The small kana of names such as 霧ヶ峰, which stand for a word of their own. */
const COUNTERS: Record<string, readonly string[]> = {
  ゕ: ["か", "が", "こ"],
  ゖ: ["か", "が", "こ"],
};

/** A reading with the forms it takes between other characters. */
function soundsOf(reading: string, first: boolean): string[] {
  const voiced = first
    ? []
    : Array.from(VOICED[reading[0]!] ?? "", (kana) => kana + reading.slice(1));
  return [reading, ...voiced].flatMap((sound) =>
    // The end of a reading may shorten before the next: 学 is "がっ" in 学校.
    sound.length > 1 && /[きくちつ]$/u.test(sound) ? [sound, `${sound.slice(0, -1)}っ`] : [sound],
  );
}

/**
 * Whether a query can be looked for by reading: it has kana, and more than one character, since
 * nearly every title has a kanji whose reading starts with a given kana.
 */
function canBeReading(letters: string): boolean {
  return letters.length > 1 && KANA.test(letters);
}

/** What reading one character or word adds: from one place in the query to a later one. */
type Step = readonly [from: number, to: number];

/**
 * Finds text by how it is read. Rather than guess the one reading of a text, which goes wrong for
 * names above all, any combination of the readings of its kanji counts. Both the query and the
 * texts are the letters of folded text; the query may end within a reading, as while it is typed.
 */
export function readingMatcher(
  query: string,
  { kanji, words }: KanjiReadings,
): (letters: string) => boolean {
  /** Where in the query any of these sounds may be read. */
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

  // A library repeats its characters, so each is looked up in the query once.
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
    /** The places in the query that may be read by the time each character starts. */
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

/** Japanese, whose kanji are found by their readings in kana. */
export const japaneseReading: LanguageReading = {
  matcher: (query) => (canBeReading(query) ? readingMatcher(query, kanjiReadings()) : null),
};
