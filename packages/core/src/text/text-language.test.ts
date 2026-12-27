import { expect, it } from "vite-plus/test";

import { textLanguage, writesWithoutSpaces } from "./text-language.ts";

it("detects Japanese from kana, Korean from hangul, and returns null for other scripts", () => {
  expect(textLanguage("夜に駆ける")).toBe("ja");
  expect(textLanguage("ｱｲﾄﾞﾙ")).toBe("ja");
  expect(textLanguage("밤양갱")).toBe("ko");
  expect(textLanguage("Blue Train")).toBeNull();
  expect(textLanguage("")).toBeNull();
});

it("disambiguates Han-only text using surrounding context strings", () => {
  expect(textLanguage("東京事変")).toBeNull();
  expect(textLanguage("東京事変", ["Blue Train", "群青日和"])).toBeNull();
  expect(textLanguage("群青日和", ["教育", "林檎の唄"])).toBe("ja");
  expect(textLanguage("晴天", ["我们的歌"])).toBe("zh");
  expect(textLanguage("我们的歌")).toBe("zh");
  // Han characters shared by Japanese and Chinese do not trigger a Chinese classification.
  expect(textLanguage("国会", ["万里"])).toBeNull();
});

it("identifies unspaced CJK text (kana or Han) where CSS line balancing should be disabled", () => {
  expect(writesWithoutSpaces("雨の日に窓辺で")).toBe(true);
  expect(writesWithoutSpaces("東京事変")).toBe(true);
  expect(writesWithoutSpaces("밤양갱 Remix")).toBe(false);
  expect(writesWithoutSpaces("Blue Train")).toBe(false);
});
