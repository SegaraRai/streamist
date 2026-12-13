import { describe, expect, it } from "vite-plus/test";

import { hasCompleteSyncHistory } from "./sync-history.ts";

describe("hasCompleteSyncHistory", () => {
  it("accepts one event for every revision after the client cursor", () => {
    expect(hasCompleteSyncHistory([{ revision: 4 }, { revision: 5 }], 3, 5)).toBe(true);
  });

  it("rejects empty, leading, internal, and trailing gaps", () => {
    expect(hasCompleteSyncHistory([], 3, 5)).toBe(false);
    expect(hasCompleteSyncHistory([{ revision: 5 }], 3, 5)).toBe(false);
    expect(hasCompleteSyncHistory([{ revision: 4 }, { revision: 6 }], 3, 6)).toBe(false);
    expect(hasCompleteSyncHistory([{ revision: 4 }], 3, 5)).toBe(false);
  });

  it("accepts an unchanged cursor without events", () => {
    expect(hasCompleteSyncHistory([], 5, 5)).toBe(true);
  });
});
