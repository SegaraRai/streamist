import { KANJI_VARIANTS } from "./generated/kanji-variants.ts";

/** Supplemental name kanji variants missing from the generated Mozc table. */
const MORE_VARIANTS = `
吉𠮷
崎﨑嵜
島嶋嶌
富冨
辺邉
槙槇
桑桒
柳栁
浜濵
館舘
昇曻
峰峯
野埜
磯礒
剣劔劒剱
喜㐂
凛凜
遥遙
姫姬
内內
清淸
教敎
説說
悦悅
`;

let common: Map<string, string> | undefined;

function commonForms(): Map<string, string> {
  const forms = new Map<string, string>();
  for (const line of (KANJI_VARIANTS + MORE_VARIANTS).trim().split(/\n+/u)) {
    const [kanji, ...others] = Array.from(line);
    for (const other of others) {
      forms.set(other, kanji!);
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
