import { foldKana } from "./ja/kana.ts";
import { foldKanji } from "./ja/variants.ts";

/**
 * Letters with the accents after them, once decomposed. Only in these scripts
 * is a letter without its marks still the same letter to someone searching: elsewhere, such as in
 * Japanese "が" or Hindi vowels, the marks make another one.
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

/**
 * Text without the differences that search ignores: width, case, accents, and what a language
 * writes in more than one way.
 */
export function foldText(text: string): string {
  return foldKanji(foldKana(foldAccents(text.normalize("NFKC").toLowerCase())));
}

/** Folded text without its spaces, punctuation and symbols. */
export function lettersOf(folded: string): string {
  return folded.replaceAll(/[^\p{L}\p{M}\p{N}]/gu, "");
}
