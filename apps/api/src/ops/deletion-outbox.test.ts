import { describe, expect, it } from "vite-plus/test";

import {
  deletionFailureTransition,
  deletionRetryAt,
  nextDeletionAlarm,
} from "./deletion-outbox.ts";

describe("deletion outbox scheduling", () => {
  it("applies bounded exponential backoff with jitter", () => {
    expect(deletionRetryAt(1_000, 1, 0)).toBe(2_500);
    expect(deletionRetryAt(1_000, 1, 1)).toBe(3_500);
    expect(deletionRetryAt(1_000, 100, 0.5)).toBe(1_025_000);
  });

  it("schedules due work immediately and leased work at lease expiry", () => {
    expect(
      nextDeletionAlarm(
        [
          { nextAttemptAt: 500, leaseExpiresAt: null },
          { nextAttemptAt: 2_000, leaseExpiresAt: null },
        ],
        1_000,
      ),
    ).toBe(1_000);
    expect(nextDeletionAlarm([{ nextAttemptAt: 500, leaseExpiresAt: 3_000 }], 1_000)).toBe(3_000);
    expect(nextDeletionAlarm([], 1_000)).toBeNull();
  });

  it("increments attempt and schedules alarm retry after an injected failure", () => {
    expect(deletionFailureTransition(2, 10_000, 0.5)).toEqual({
      attempt: 3,
      nextAttemptAt: 18_000,
    });
  });
});
