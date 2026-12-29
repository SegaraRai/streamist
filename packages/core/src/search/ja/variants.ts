import kanjiVariants from "./generated/kanji-variants.json" with { type: "json" };
import moreKanjiVariants from "./more-kanji-variants.json" with { type: "json" };

let common: Map<string, string> | undefined;

function commonForms(): Map<string, string> {
  const forms = new Map<string, string>();
  for (const [kanji, others] of [
    ...Object.entries(kanjiVariants),
    ...Object.entries(moreKanjiVariants),
  ]) {
    for (const other of others) {
      forms.set(other, kanji);
    }
  }
  return forms;
}

/** Maps variant kanji forms (traditional/name variants) to their canonical form (e.g., 髙 -> 高). */
export function foldKanji(text: string): string {
  return text.replaceAll(/\p{Script=Han}/gu, (kanji) => {
    common ??= commonForms();
    return common.get(kanji) ?? kanji;
  });
}
