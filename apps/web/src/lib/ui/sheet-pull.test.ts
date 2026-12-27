import { expect, it } from "vite-plus/test";

import { closesSheet } from "./sheet-pull.ts";

it("returns true when dragged past the distance threshold or flicked downward", () => {
  expect(closesSheet(200, 0, 500)).toBe(true);
  expect(closesSheet(40, 0.8, 500)).toBe(true);
});

it("returns false for short drags or upward flicks", () => {
  expect(closesSheet(40, 0, 500)).toBe(false);
  expect(closesSheet(200, -0.6, 500)).toBe(false);
});
