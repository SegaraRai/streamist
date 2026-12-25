import { expect, it } from "vite-plus/test";

import { closesSheet } from "./sheet-pull.ts";

it("closes a sheet that was pulled down far enough or flicked", () => {
  expect(closesSheet(200, 0, 500)).toBe(true);
  expect(closesSheet(40, 0.8, 500)).toBe(true);
});

it("brings a sheet back that was pulled a little or pushed up again", () => {
  expect(closesSheet(40, 0, 500)).toBe(false);
  expect(closesSheet(200, -0.6, 500)).toBe(false);
});
