import { expect, it } from "vite-plus/test";

import { formatBytes } from "./format.ts";

it("formats byte sizes in appropriate units with a 1 kB minimum for small non-zero files", () => {
  expect(
    [0, 12, 14_220, 1_250_000, 48_312_004, 2_340_000_000].map((value) => formatBytes(value, "en")),
  ).toEqual(["0 MB", "1 kB", "14 kB", "1.3 MB", "48.3 MB", "2.3 GB"]);
});
