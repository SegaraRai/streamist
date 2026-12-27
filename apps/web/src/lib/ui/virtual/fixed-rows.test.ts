import { describe, expect, it } from "vite-plus/test";

import { UNMEASURED_VIEWPORT } from "./first-draw.ts";
import { FixedRows } from "./fixed-rows.svelte.ts";
import { fixedRowWindow } from "./rows.ts";

describe("FixedRows before scroll container is bound", () => {
  it("skips measurement and bounds rendered rows to UNMEASURED_VIEWPORT", () => {
    const rows = new FixedRows({
      count: () => 4_260,
      rowHeight: 64,
    });
    expect(rows.scrolledBy(undefined)).toBeUndefined();
    expect(rows.window).toEqual(fixedRowWindow(4_260, 0, UNMEASURED_VIEWPORT, 64));
    expect(rows.slice(Array.from({ length: 4_260 })).length).toBeLessThan(50);
  });
});
