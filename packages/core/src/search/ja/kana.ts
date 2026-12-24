/** Katakana as the hiragana that sound the same: Japanese writes a word in either. */
export function foldKana(text: string): string {
  return text.replaceAll(/[ァ-ヶ]/gu, (kana) => String.fromCharCode(kana.charCodeAt(0) - 0x60));
}
