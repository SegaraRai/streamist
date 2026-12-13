import { describe, expect, it } from "vite-plus/test";

import { releaseReadiness } from "./readiness.ts";

describe("release-scoped media readiness", () => {
  it("does not inherit readiness from the previous Worker release", () => {
    expect(
      releaseReadiness(
        {
          state: "ready",
          target_release_id: "old-release",
          ready_release_id: "old-release",
        },
        "new-release",
      ),
    ).toEqual({ available: false, state: "deploying" });
  });

  it("exposes ready and degraded states only for the active release", () => {
    expect(
      releaseReadiness(
        { state: "ready", target_release_id: "release", ready_release_id: "release" },
        "release",
      ),
    ).toEqual({ available: true, state: "ready" });
    expect(
      releaseReadiness(
        { state: "degraded", target_release_id: "release", ready_release_id: null },
        "release",
      ),
    ).toEqual({ available: false, state: "degraded" });
  });
});
