/**
 * Guesses the language of short text such as a title, for the `lang` that chooses its line
 * breaking and glyphs. General language detectors guess poorly on a few words, and what matters
 * here is only whether CJK rules apply, so this reads the scripts instead:
 *
 * - kana is Japanese, and hangul Korean;
 * - Han characters alone could be Japanese or Chinese, so the text around them decides, such as
 *   the other titles of the same album: kana there makes them Japanese, and characters only
 *   simplified Chinese uses make them Chinese;
 * - anything else, Latin text included, gets no language of its own and follows the page's.
 */

const KANA = /[\u3040-\u30ff\u31f0-\u31ff\uff66-\uff9f]/u;
const HANGUL = /[\u1100-\u11ff\u3130-\u318f\uac00-\ud7af]/u;
const HAN = /\p{Script=Han}/u;

/**
 * Common characters of simplified Chinese that Japanese does not write, its own forms being
 * different (这 for 這, 们 for 們, 说 for 説…). Characters the two share, such as 国 and 会, are
 * left out.
 */
const SIMPLIFIED_ONLY = new Set(
  "这们说时为对过还样么发气东车长门问间见书爱乐听让给从开关头电话风飞鸟龙马鱼语认识谁请钱难无梦岁华师边远运进选经结红绿线终组织纪约级视觉观现贝负责购买卖贵资质铁钢银错锁钟镜韩纳读谈调谢诗词记论设讲许评议译试".split(
    "",
  ),
);

/** The language the scripts of one text name by themselves, or null where they do not. */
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
 * The language of `text`, as a BCP 47 tag, or null to follow the page. `context` is text written
 * in the same language as likely as not, such as the album and the other titles of a track; it
 * only settles text of Han characters alone.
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
 * Whether text is written without spaces between words, in kana or Han characters. Balancing its
 * lines would split phrases to even them out, even where `word-break: auto-phrase` keeps them, so
 * such titles wrap as they come: phrases already make lines of similar length.
 */
export function writesWithoutSpaces(text: string): boolean {
  return KANA.test(text) || HAN.test(text);
}
