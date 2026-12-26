import { describe, expect, it } from "vite-plus/test";

import { UNMEASURED_VIEWPORT } from "./first-draw.ts";
import { FixedRows } from "./fixed-rows.svelte.ts";
import { fixedRowWindow } from "./rows.ts";

describe("a list whose scroller is not bound yet", () => {
  it("measures nothing and draws no more than an unmeasured screen shows", () => {
    const rows = new FixedRows({
      count: () => 4_260,
      rowHeight: 64,
    });
    expect(rows.scrolledBy(undefined)).toBeUndefined();
    expect(rows.window).toEqual(fixedRowWindow(4_260, 0, UNMEASURED_VIEWPORT, 64));
    expect(rows.slice(Array.from({ length: 4_260 })).length).toBeLessThan(50);
  });
});
