import { expect, it } from "vite-plus/test";

import { compareNames, nameSortKey } from "../text/name-order.ts";
import cases from "./cases.json" with { type: "json" };
import { foldText, searchReadings, textMatcher, textPreparer } from "./index.ts";

// `crates/search` has to agree with these; its tests read the same file.

it("folds, ranks and sorts as the native apps do", () => {
  for (const [text, folded] of cases.folds) {
    expect(foldText(text!), text).toBe(folded);
  }
  for (const [query, texts, rank] of cases.ranks as [string, string[], number][]) {
    expect(textMatcher(query, searchReadings)(textPreparer()(texts)), query).toBe(rank);
  }
  expect(cases.sorted.toReversed().toSorted(compareNames)).toEqual(cases.sorted);
  const keys = cases.sorted.map(nameSortKey);
  expect(keys.toSorted((left, right) => (left < right ? -1 : 1))).toEqual(keys);
});
