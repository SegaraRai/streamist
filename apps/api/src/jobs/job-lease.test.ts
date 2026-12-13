import { describe, expect, it } from "vite-plus/test";

import { finalizeLeaseDecision, jobItemCanBeClaimed } from "./job-lease.ts";

describe("job lease fault handling", () => {
  it("allows reclaim only after lease expiry", () => {
    expect(jobItemCanBeClaimed("running", 1_001, 1_000)).toBe(false);
    expect(jobItemCanBeClaimed("running", 999, 1_000)).toBe(true);
    expect(jobItemCanBeClaimed("pending", null, 1_000)).toBe(true);
  });

  it("fences a stale workflow after reclaim", () => {
    const item = { status: "running", leaseOwner: "new", attempt: 2 };
    expect(finalizeLeaseDecision(item, "old", 1)).toBe("reject");
    expect(finalizeLeaseDecision(item, "new", 1)).toBe("reject");
    expect(finalizeLeaseDecision(item, "new", 2)).toBe("apply");
  });

  it("treats completion retried after response loss as a duplicate success", () => {
    expect(
      finalizeLeaseDecision({ status: "succeeded", leaseOwner: null, attempt: 1 }, "workflow", 1),
    ).toBe("duplicate");
  });
});
