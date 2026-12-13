import { describe, expect, it } from "vite-plus/test";

import { mutationBatchSucceeded } from "./uploads.ts";

const mutationId = "0198f4ec-7bb9-7000-8000-000000000004";

function mutationResponse(outcomes: Array<"applied" | "duplicate" | "conflict" | "rejected">) {
  return new Response(
    JSON.stringify({
      ok: true,
      data: {
        receipts: outcomes.map((outcome, index) => ({
          mutationId,
          outcome,
          revision: index + 1,
          eventId: outcome === "applied" ? `event-${String(index)}` : null,
          errorCode: ["applied", "duplicate"].includes(outcome) ? null : "revision_conflict",
        })),
        revision: outcomes.length,
      },
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

describe("upload metadata mutations", () => {
  it("accepts only complete applied or duplicate mutation batches", async () => {
    await expect(
      mutationBatchSucceeded(mutationResponse(["applied", "duplicate"]), 2),
    ).resolves.toBe(true);
    await expect(mutationBatchSucceeded(mutationResponse(["applied"]), 2)).resolves.toBe(false);
  });

  it("does not treat an HTTP 200 conflict receipt as success", async () => {
    await expect(
      mutationBatchSucceeded(mutationResponse(["applied", "conflict"]), 2),
    ).resolves.toBe(false);
  });
});
