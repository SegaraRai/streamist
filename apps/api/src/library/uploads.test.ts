import { describe, expect, it } from "vite-plus/test";

import { mutationsApplied } from "./uploads.ts";

const receipts = (...outcomes: Array<"applied" | "duplicate" | "conflict" | "rejected">) =>
  outcomes.map((outcome) => ({ outcome }));

describe("upload metadata mutations", () => {
  it("accepts only complete applied or duplicate mutation batches", () => {
    expect(mutationsApplied(receipts("applied", "duplicate"), 2)).toBe(true);
    expect(mutationsApplied(receipts("applied"), 2)).toBe(false);
  });

  it("does not treat a conflict receipt as success", () => {
    expect(mutationsApplied(receipts("applied", "conflict"), 2)).toBe(false);
  });
});
