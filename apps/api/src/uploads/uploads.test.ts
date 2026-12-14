import { describe, expect, it } from "vite-plus/test";

import { ok } from "../library/result.ts";
import { mutationBatchSucceeded } from "./uploads.ts";

const mutationId = "0198f4ec-7bb9-7000-8000-000000000004";

function mutationResponse(outcomes: Array<"applied" | "duplicate" | "conflict" | "rejected">) {
  return ok({
    receipts: outcomes.map((outcome, index) => ({
      mutationId,
      outcome,
      revision: index + 1,
      eventId: outcome === "applied" ? `event-${String(index)}` : null,
      errorCode: ["applied", "duplicate"].includes(outcome) ? null : "revision_conflict",
    })),
    revision: outcomes.length,
  });
}

describe("upload metadata mutations", () => {
  it("accepts only complete applied or duplicate mutation batches", () => {
    expect(mutationBatchSucceeded(mutationResponse(["applied", "duplicate"]), 2)).toBe(true);
    expect(mutationBatchSucceeded(mutationResponse(["applied"]), 2)).toBe(false);
  });

  it("does not treat a conflict receipt as success", () => {
    expect(mutationBatchSucceeded(mutationResponse(["applied", "conflict"]), 2)).toBe(false);
  });
});
