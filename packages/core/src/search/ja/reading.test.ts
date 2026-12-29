import { readFileSync } from "node:fs";

import { describe, expect, it } from "vite-plus/test";

import { textMatcher, textPreparer } from "../matcher.ts";
import { kanjiReadings } from "./kanji-readings.ts";
import { japaneseReading, readingMatcher } from "./reading.ts";
import wordReadings from "./word-readings.json" with { type: "json" };

const rank = (query: string, ...texts: string[]) =>
  textMatcher(query, [japaneseReading])(textPreparer()(texts));

describe("searching Japanese", () => {
  it("treats hiragana and katakana as equivalent", () => {
    expect(rank("めろでぃー", "メロディーのうた")).toBe(1);
    expect(rank("ウサギ", "うさぎのダンス")).toBe(1);
    expect(rank("ヴェール", "夜の＊ゔぇーる")).toBe(1);
    expect(rank("がらす", "ｶﾞﾗｽの靴")).toBe(1);
    expect(rank("夜のベール", "夜の＊べーる")).toBe(2);
  });

  it.each([
    ["たかはしひな", "高橋陽菜（佐藤アンナ）"],
    ["さとうあんな", "高橋陽菜（佐藤アンナ）"],
    ["たなかゆい", "田中結衣"],
    ["こばやしはるか", "鈴木美月(CV:小林遥)"],
    ["アオイミズウミ", "青い湖"],
    ["あおい湖のうた", "青い湖の歌"],
    ["ささきひび", "佐々木日々"],
    ["きりがみね", "霧ヶ峰"],
    ["がっこう", "学校"],
    ["はなび", "花火"],
    ["あしたのてんき", "明日の天気"],
    // Partial prefix at the end of a reading (while typing).
    ["たかはしよ", "高橋陽菜"],
    ["𠮷のや", "𠮷野家"],
  ])("finds %s in %s by its reading", (query, text) => {
    expect(rank(query, text)).toBe(4);
  });

  it("treats kanji variants as equivalent", () => {
    expect(rank("高橋", "髙橋")).toBe(1);
    expect(rank("髙橋", "高橋")).toBe(1);
    expect(rank("吉野家", "𠮷野家")).toBe(1);
    expect(rank("渡辺", "渡邊", "渡邉")).toBe(1);
    expect(rank("山崎", "山﨑")).toBe(1);
    expect(rank("たかはし", "髙橋")).toBe(4);
    expect(rank("よしのや", "𠮷野家")).toBe(4);
    // Distinct kanji that happen to share a variant with a third kanji do not match.
    expect(rank("堺", "世界")).toBe(0);
    expect(rank("財", "海賊")).toBe(0);
  });

  it("ignores reading lookup for single-kana, non-kana, or non-matching queries", () => {
    expect(rank("ゆ", "雪")).toBe(0);
    expect(rank("雪", "幸")).toBe(0);
    expect(rank("yuki", "雪")).toBe(0);
    expect(rank("たかはしゆい", "高橋陽菜")).toBe(0);
  });
});

it("ensures word-readings.json contains no entries already matched by single-kanji readings", () => {
  const kanjiOnly = { kanji: kanjiReadings().kanji, words: new Map() };
  const found = Object.entries(wordReadings).flatMap(([word, readings]) => {
    expect(readings.length, word).toBeGreaterThan(0);
    for (const reading of readings) {
      expect(reading, word).toMatch(/^[ぁ-ゖー]+$/u);
    }
    return (
      readings
        // Trailing character ensures the full reading matches, not just a prefix.
        .filter((reading) => readingMatcher(`${reading}ん`, kanjiOnly)(`${word}ん`))
        .map((reading) => `${word} ${reading}`)
    );
  });
  expect(found).toEqual([]);
});

// Parsers keep only the last of the entries with the same key.
it.each(["more-kanji-by-reading.json", "more-kanji-variants.json", "word-readings.json"])(
  "has each key of %s once",
  (file) => {
    const source = readFileSync(new URL(file, import.meta.url), "utf8");
    const keys = Array.from(source.matchAll(/^ {2}"(.+?)":/gmu), ([, key]) => key);
    expect(keys).toEqual(Object.keys(JSON.parse(source) as object));
  },
);
