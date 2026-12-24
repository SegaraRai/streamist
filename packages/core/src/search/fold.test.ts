import { expect, it } from "vite-plus/test";

import { foldText } from "./fold.ts";

it.each([
  ["Beyoncé", "beyonce"],
  ["BEYONCE\u0301", "beyonce"],
  ["Sigur Rós", "sigur ros"],
  ["Motörhead", "motorhead"],
  ["Việt Nam", "viet nam"],
  ["İstanbul", "istanbul"],
  ["Μαρία", "μαρια"],
  ["Ｓｎｏｗ　１", "snow 1"],
  ["ﾌﾗﾝ", "ふらん"],
])("folds %s", (text, folded) => {
  expect(foldText(text)).toBe(folded);
});

it.each(["が", "ぱ", "й", "हिन्दी", "ไทย", "한국어", "עִבְרִית"])(
  "keeps the marks of %s, which make another letter",
  (text) => {
    expect(foldText(text)).toBe(text.normalize("NFKC"));
  },
);

it("tells が from か in either normal form", () => {
  expect(foldText("か\u3099")).toBe("が");
  expect(foldText("が")).not.toBe(foldText("か"));
});
