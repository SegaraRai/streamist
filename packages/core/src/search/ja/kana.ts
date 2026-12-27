/** Converts katakana characters to their corresponding hiragana equivalents. */
export function foldKana(text: string): string {
  return text.replaceAll(/[ァ-ヶ]/gu, (kana) => String.fromCharCode(kana.charCodeAt(0) - 0x60));
}
