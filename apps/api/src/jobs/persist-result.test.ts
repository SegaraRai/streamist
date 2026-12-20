import type { WorkflowStep } from "cloudflare:workers";
import { expect, it, vi } from "vite-plus/test";

import { persistResult } from "./persist-result.ts";

function steps() {
  const sleep = vi.fn();
  const step = {
    do: async (_name: string, _config: unknown, run: () => Promise<unknown>) => run(),
    sleep,
  } as unknown as WorkflowStep;
  return {
    step,
    sleep,
  };
}

it("defers overloaded writes and can still save the verified result after six failures", async () => {
  const { step, sleep } = steps();
  let attempts = 0;
  await persistResult(step, async () => {
    if (++attempts <= 6) {
      throw Object.assign(new Error("overloaded"), {
        overloaded: true,
      });
    }
    return {
      ok: true,
    };
  });
  expect(attempts).toBe(7);
  expect(sleep).toHaveBeenCalledTimes(6);
  expect(sleep.mock.calls[0]![1]).toBeGreaterThanOrEqual(15_000);
});

it("stops writing on a rejected lease and bounds retries during an outage", async () => {
  const { step, sleep } = steps();
  await expect(
    persistResult(step, async () => ({
      ok: false,
      message: "lease lost",
    })),
  ).rejects.toThrow("lease lost");
  expect(sleep).not.toHaveBeenCalled();
  await expect(
    persistResult(step, async () => {
      throw new Error("offline");
    }),
  ).rejects.toThrow("offline");
  expect(sleep).toHaveBeenCalledTimes(7);
});
