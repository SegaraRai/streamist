import { KANJI_BY_READING } from "./generated/kanji-by-reading.ts";
import { foldKanji } from "./variants.ts";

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

/** Supplemental single-kanji readings missing from the generated Mozc table. */
const MORE_BY_READING = `
かなで奏
はるか遥
ひずみ歪
あたし私
きずな絆
まぶ眩
にじ滲
なび靡
うつむ俯
つぶ瞑
つむ瞑
つま摘
や止
よ止
とど止
す空
つ点
つつ突
つ浸
ふ蒸
せ急
のろ鈍
かけ翔
あ褪
たくま逞
ほの仄
きら煌
おご奢
うた謳
あお扇
しび痺
かゆ痒
ほこり埃
おり檻
へそ臍
すね脛
よだれ涎
かつら鬘
はら孕
うるさ煩
おろそ疎
ささ細
さ錆
むら斑
いわ曰
わ把
けな貶
とぼ惚
ぼ暈
は撥
かか罹
さら浚
ただ糺
ひ轢
ぬめ滑
まっと全
まぐ紛
ゆ言
まわ巡
あんま余
ほっ頬
おと落
つつみ包
あ悪
おろ疎
しゅうと舅
つくり旁
`;

/**
 * Common words with irregular readings (jukujikun) not derivable from their individual kanji.
 * Excludes words already matched by single-kanji readings, rare names, and title-specific readings
 * (which are handled by `sortName` / `sortTitle`).
 */
export const WORD_READINGS = `
明日 あした
昨日 きのう
今日 きょう
今朝 けさ
今年 ことし
今宵 こよい
昨夜 ゆうべ
一昨日 おととい
一昨年 おととし
明後日 あさって
一日 ついたち
二日 ふつか
二十日 はつか
二十歳 はたち
一人 ひとり
二人 ふたり
大人 おとな
素人 しろうと
玄人 くろうと
仲人 なこうど
若人 わこうど
巫女 みこ
息子 むすこ
貴方 あなた あんた
貴女 あなた
姉さん ねえさん
祖父さん じいさん
祖母さん ばあさん
叔父 おじ
伯父 おじ
叔母 おば
伯母 おば
従兄弟 いとこ
従姉妹 いとこ
何処 どこ
何時 いつ
何故 なぜ
何方 どなた どちら
何卒 なにとぞ
如何 いか いかが
彼方 かなた
此処 ここ
其処 そこ
所謂 いわゆる
流石 さすが
風邪 かぜ
果物 くだもの
景色 けしき
心地 ここち
時計 とけい
白髪 しらが
裸足 はだし
尻尾 しっぽ
欠片 かけら
欠伸 あくび
田舎 いなか
故郷 ふるさと
老舗 しにせ
七夕 たなばた
梅雨 つゆ
五月雨 さみだれ
時雨 しぐれ
吹雪 ふぶき
雪崩 なだれ
日向 ひなた ひゅうが
陽炎 かげろう
黄昏 たそがれ
東雲 しののめ
師走 しわす
紅葉 もみじ
紫陽花 あじさい
向日葵 ひまわり
百合 ゆり
薔薇 ばら
蒲公英 たんぽぽ
秋桜 こすもす
小豆 あずき
南瓜 かぼちゃ
胡瓜 きゅうり
胡桃 くるみ
茄子 なす
山葵 わさび
生姜 しょうが
海苔 のり
雲雀 ひばり
蜻蛉 とんぼ かげろう
海月 くらげ
案山子 かかし
名残 なごり
行方 ゆくえ
息吹 いぶき
微笑 ほほえ
眼差 まなざ
真似 まね
真面目 まじめ
真っ青 まっさお
上手い うまい
下手 へた
不味い まずい
美味し おいし
相応し ふさわし
容易 たやす
手伝 てつだ
自惚 うぬぼ
自棄 やけ
悪戯 いたずら
戯言 たわごと
意気地 いくじ
洒落 しゃれ
面倒くさ めんどくさ
格好 かっこ
流行 はや
長閑 のどか
居心地 いごこち
火傷 やけど
目眩 めまい
亡骸 なきがら
天辺 てっぺん
土産 みやげ
玩具 おもちゃ
独楽 こま
眼鏡 めがね
浴衣 ゆかた
足袋 たび
団扇 うちわ
暖簾 のれん
炬燵 こたつ
蚊帳 かや
剃刀 かみそり
硝子 がらす
煙草 たばこ
珈琲 こーひー
白粉 おしろい
餃子 ぎょーざ
神楽 かぐら
神輿 みこし
祝詞 のりと
相撲 すもう
三味線 しゃみせん
詩歌 しいか
数珠 じゅず
太刀 たち
竹刀 しない
山車 だし
為替 かわせ
硫黄 いおう
小火 ぼや
博士 はかせ
伊達 だて
大和 やまと
難波 なにわ
気質 かたぎ
云々 うんぬん
胡坐 あぐら
有難う ありがとう
見出 みいだ
選り より
蔓延 はびこ
強請 ねだ
蕎麦 そば
等閑 なおざり
`;

function parse(): KanjiReadings {
  const kanji = new Map<string, string[]>();
  for (const [, reading, characters] of foldKanji(KANJI_BY_READING + MORE_BY_READING).matchAll(
    /^([ぁ-ゖー]+)(.+)$/gmu,
  )) {
    // Kanji variants are folded to their canonical form so their readings merge.
    for (const character of new Set(characters)) {
      const readings = kanji.get(character);
      if (readings) {
        readings.push(reading!);
      } else {
        kanji.set(character, [reading!]);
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
  for (const line of WORD_READINGS.trim().split("\n")) {
    const [word, ...readings] = line.split(" ");
    const first = Array.from(word!)[0]!;
    words.set(first, [
      ...(words.get(first) ?? []),
      {
        word: word!,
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
