import { expect, it } from "vite-plus/test";

import { textLanguage, writesWithoutSpaces } from "./text-language.ts";

it("reads Japanese from kana and Korean from hangul, and leaves other scripts to the page", () => {
  expect(textLanguage("夜に駆ける")).toBe("ja");
  expect(textLanguage("ｱｲﾄﾞﾙ")).toBe("ja");
  expect(textLanguage("밤양갱")).toBe("ko");
  expect(textLanguage("Blue Train")).toBeNull();
  expect(textLanguage("")).toBeNull();
});

it("settles Han characters alone from the text around them", () => {
  expect(textLanguage("東京事変")).toBeNull();
  expect(textLanguage("東京事変", ["Blue Train", "群青日和"])).toBeNull();
  expect(textLanguage("群青日和", ["教育", "林檎の唄"])).toBe("ja");
  expect(textLanguage("晴天", ["我们的歌"])).toBe("zh");
  expect(textLanguage("我们的歌")).toBe("zh");
  // Characters the two languages share do not make text Chinese.
  expect(textLanguage("国会", ["万里"])).toBeNull();
});

it("tells text written without spaces between words, which keeps from balancing its lines", () => {
  expect(writesWithoutSpaces("雨の日に窓辺で")).toBe(true);
  expect(writesWithoutSpaces("東京事変")).toBe(true);
  expect(writesWithoutSpaces("밤양갱 Remix")).toBe(false);
  expect(writesWithoutSpaces("Blue Train")).toBe(false);
});
