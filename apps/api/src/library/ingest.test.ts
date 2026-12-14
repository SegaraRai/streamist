import { describe, expect, it } from "vite-plus/test";

import { withDiscCatalog } from "./ingest.ts";

describe("disc catalog on import", () => {
  it("adds the disc the tracks land on, in disc order", () => {
    expect(
      withDiscCatalog([{ discNumber: 3, title: "Bonus", catalog: null }], 2, "4988000000002"),
    ).toEqual([
      { discNumber: 2, title: null, catalog: "4988000000002" },
      { discNumber: 3, title: "Bonus", catalog: null },
    ]);
    expect(withDiscCatalog([], 1, "4988000000001")).toEqual([
      { discNumber: 1, title: null, catalog: "4988000000001" },
    ]);
  });

  it("fills a disc without a catalog and keeps its other fields", () => {
    expect(
      withDiscCatalog([{ discNumber: 1, title: "Main", catalog: null }], 1, "4988000000001"),
    ).toEqual([{ discNumber: 1, title: "Main", catalog: "4988000000001" }]);
  });

  it("keeps a catalog the disc already has, and the discs when there is none to add", () => {
    const discs = [{ discNumber: 1, title: null, catalog: "EDITED-1" }];
    expect(withDiscCatalog(discs, 1, "4988000000001")).toBe(discs);
    expect(withDiscCatalog(discs, 2, null)).toBe(discs);
  });
});
