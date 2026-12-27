/**
 * Script-based CJK language heuristic for setting HTML `lang` (for glyph selection and line
 * breaking) on short titles where statistical language detectors are unreliable:
 *
 * - kana -> `ja`, hangul -> `ko`;
 * - Han-only text is disambiguated using sibling context (e.g., other track titles on the album):
 *   kana implies `ja`, simplified-Chinese-only characters imply `zh`;
 * - all other scripts (including Latin) return null to inherit the page locale.
 */

const KANA = /[\u3040-\u30ff\u31f0-\u31ff\uff66-\uff9f]/u;
const HANGUL = /[\u1100-\u11ff\u3130-\u318f\uac00-\ud7af]/u;
const HAN = /\p{Script=Han}/u;

/**
 * High-frequency simplified Chinese characters not used in Japanese (e.g., 这, 们, 说).
 * Characters shared with Japanese (e.g., 国, 会) are excluded.
 */
const SIMPLIFIED_ONLY = new Set(
  "这们说时为对过还样么发气东车长门问间见书爱乐听让给从开关头电话风飞鸟龙马鱼语认识谁请钱难无梦岁华师边远运进选经结红绿线终组织纪约级视觉观现贝负责购买卖贵资质铁钢银错锁钟镜韩纳读谈调谢诗词记论设讲许评议译试".split(
    "",
  ),
);

/** Infers language from the scripts in `text` alone, returning `"han"` for ambiguous Han-only text. */
function scriptLanguage(text: string): "ja" | "ko" | "zh" | "han" | null {
  if (KANA.test(text)) {
    return "ja";
  }
  if (HANGUL.test(text)) {
    return "ko";
  }
  if (!HAN.test(text)) {
    return null;
  }
  for (const character of text) {
    if (SIMPLIFIED_ONLY.has(character)) {
      return "zh";
    }
  }
  return "han";
}

/**
 * Returns a BCP 47 language tag for `text` (`ja`, `ko`, or `zh`), or null to inherit the page
 * language. `context` (e.g., album title and sibling track titles) is consulted only for Han-only text.
 */
export function textLanguage(text: string, context: Iterable<string> = []): string | null {
  const own = scriptLanguage(text);
  if (own !== "han") {
    return own;
  }
  let chinese = false;
  for (const other of context) {
    const language = scriptLanguage(other);
    if (language === "ja") {
      return "ja";
    }
    chinese ||= language === "zh";
  }
  return chinese ? "zh" : null;
}

/**
 * Returns true if `text` contains kana or Han characters (unspaced scripts).
 * CSS `text-wrap: balance` splits phrases in these scripts even with `word-break: auto-phrase`,
 * so callers disable balancing when this returns true.
 */
export function writesWithoutSpaces(text: string): boolean {
  return KANA.test(text) || HAN.test(text);
}
