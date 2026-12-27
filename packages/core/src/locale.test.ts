import { expect, it } from "vite-plus/test";

import { acceptedLanguages, localeSetting, resolveLocale, supportedLocale } from "./locale.ts";

it("parses supported locales and settings from BCP 47 tags", () => {
  expect(supportedLocale("ja-JP")).toBe("ja");
  expect(supportedLocale(" EN_us ")).toBe("en");
  expect(supportedLocale("fr")).toBeNull();
  expect(supportedLocale(null)).toBeNull();
  expect(localeSetting("Auto")).toBe("auto");
  expect(localeSetting("ja-JP")).toBe("ja");
  expect(localeSetting("de")).toBeNull();
});

it("sorts Accept-Language entries by q-weight and omits wildcards and zero weights", () => {
  expect(acceptedLanguages("fr;q=0.5, ja-JP, en;q=0.8, *;q=0.1, de;q=0")).toEqual([
    "ja-JP",
    "en",
    "fr",
  ]);
  expect(acceptedLanguages(null)).toEqual([]);
});

it("uses device preferences only when set to auto and falls back to English", () => {
  expect(resolveLocale("ja", ["en-US"])).toBe("ja");
  expect(resolveLocale("ja-JP", [])).toBe("ja");
  expect(resolveLocale("auto", ["fr", "ja-JP", "en"])).toBe("ja");
  expect(resolveLocale(undefined, ["en-GB"])).toBe("en");
  expect(resolveLocale("auto", ["fr"])).toBe("en");
});
