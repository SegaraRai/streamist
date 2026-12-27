import { expect, it } from "vite-plus/test";

import { formatDuration } from "./duration.ts";

it("formats durations as minutes and zero-padded seconds", () => {
  expect(formatDuration(254)).toBe("4:14");
  expect(formatDuration(65)).toBe("1:05");
  expect(formatDuration(59.6)).toBe("0:59");
});
