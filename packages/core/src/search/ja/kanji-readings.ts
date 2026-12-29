import kanjiByReading from "./generated/kanji-by-reading.json" with { type: "json" };
import moreKanjiByReading from "./more-kanji-by-reading.json" with { type: "json" };
import { foldKanji } from "./variants.ts";
import wordReadings from "./word-readings.json" with { type: "json" };

/** Hiragana readings for single kanji and irregular multi-character words. */
export interface KanjiReadings {
  /** Hiragana readings for each single kanji. */
  kanji: ReadonlyMap<string, readonly string[]>;
  /** Irregular word readings (jukujikun), indexed by the word's first character. */
  words: ReadonlyMap<
    string,
    readonly {
      word: string;
      readings: readonly string[];
    }[]
  >;
}

function parse(): KanjiReadings {
  const kanji = new Map<string, string[]>();
  for (const [reading, characters] of [
    ...Object.entries(kanjiByReading),
    ...Object.entries(moreKanjiByReading),
  ]) {
    // Kanji variants are folded to their canonical form so their readings merge.
    for (const character of new Set(foldKanji(characters))) {
      const readings = kanji.get(character);
      if (readings) {
        readings.push(reading);
      } else {
        kanji.set(character, [reading]);
      }
    }
  }
  const words = new Map<
    string,
    {
      word: string;
      readings: string[];
    }[]
  >();
  for (const [word, readings] of Object.entries(wordReadings)) {
    const first = Array.from(word)[0]!;
    words.set(first, [
      ...(words.get(first) ?? []),
      {
        word,
        readings,
      },
    ]);
  }
  return {
    kanji,
    words,
  };
}

let parsed: KanjiReadings | undefined;

/** Lazily parses reading tables on first use (most searches do not contain kana). */
export function kanjiReadings(): KanjiReadings {
  return (parsed ??= parse());
}
