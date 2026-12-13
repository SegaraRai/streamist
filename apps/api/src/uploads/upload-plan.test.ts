import { describe, expect, it } from "vite-plus/test";

import { normalizeCompleteMultipartParts } from "./upload-plan.ts";

describe("multipart completion plan", () => {
  it("sorts a complete contiguous part set", () => {
    expect(
      normalizeCompleteMultipartParts(
        [
          { partNumber: 2, etag: "two" },
          { partNumber: 1, etag: "one" },
        ],
        101,
        100,
      ),
    ).toEqual([
      { partNumber: 1, etag: "one" },
      { partNumber: 2, etag: "two" },
    ]);
  });

  it("rejects missing and duplicate parts before R2 finalization", () => {
    expect(normalizeCompleteMultipartParts([{ partNumber: 1, etag: "one" }], 101, 100)).toBeNull();
    expect(
      normalizeCompleteMultipartParts(
        [
          { partNumber: 1, etag: "one" },
          { partNumber: 1, etag: "duplicate" },
        ],
        101,
        100,
      ),
    ).toBeNull();
  });
});
