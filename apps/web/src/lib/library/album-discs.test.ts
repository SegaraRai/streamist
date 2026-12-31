import { expect, it } from "vite-plus/test";

import { discDrafts, discPayload } from "./album-discs.ts";

it("saves only discs with a title or a catalog number", () => {
  const saved = [{ discNumber: 2, title: "Bonus", catalog: null }];
  expect(discPayload(discDrafts(saved))).toEqual(saved);
  expect(
    discPayload({
      10: { title: "", catalog: " ABC-3 " },
      2: { title: " ", catalog: "" },
      1: { title: "Main", catalog: "" },
    }),
  ).toEqual([
    { discNumber: 1, title: "Main", catalog: null },
    { discNumber: 10, title: null, catalog: "ABC-3" },
  ]);
});
