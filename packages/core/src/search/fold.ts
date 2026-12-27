import { foldKana } from "./ja/kana.ts";
import { foldKanji } from "./ja/variants.ts";

/**
 * NFD-decomposed Latin and Greek letters with trailing combining marks.
 * Accent stripping is limited to these scripts because marks in other scripts (e.g., Japanese
 * dakuten in "が" or Devanagari vowel signs) change the character itself.
 */
const ACCENTED = /[\p{Script=Latin}\p{Script=Greek}]\p{M}+/gu;

function foldAccents(text: string): string {
  return /[^\0-\x7f]/u.test(text)
    ? text
        .normalize("NFD")
        .replaceAll(ACCENTED, (letter) => letter.replaceAll(/\p{M}/gu, ""))
        .normalize("NFC")
    : text;
}

/** Normalizes text for search by folding width, case, Latin/Greek accents, kana, and kanji variants. */
export function foldText(text: string): string {
  return foldKanji(foldKana(foldAccents(text.normalize("NFKC").toLowerCase())));
}

/** Strips whitespace, punctuation, and symbols from folded text, leaving letters, marks, and numbers. */
export function lettersOf(folded: string): string {
  return folded.replaceAll(/[^\p{L}\p{M}\p{N}]/gu, "");
}
