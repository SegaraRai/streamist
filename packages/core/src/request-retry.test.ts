import { expect, it } from "vite-plus/test";

import { MAX_UNAVAILABLE_WAIT_SECONDS, retryAfter } from "./request-retry.ts";

const first = { attempt: 0, waited: 0 };

it("waits for a rate limit as long as it asks, up to a minute and twice", () => {
  expect(retryAfter(429, "5", first)).toEqual({ seconds: 5, reason: "rate_limited" });
  expect(retryAfter(429, "0", first)).toEqual({ seconds: 1, reason: "rate_limited" });
  expect(retryAfter(429, "3600", first)).toBeNull();
  expect(retryAfter(429, "5", { attempt: 2, waited: 10 })).toBeNull();
  expect(retryAfter(429, null, first)).toBeNull();
});

it("waits for the server to be updated for ten minutes in all", () => {
  expect(retryAfter(503, "30", first)).toEqual({ seconds: 30, reason: "unavailable" });
  expect(retryAfter(503, "600", first)).toEqual({ seconds: 60, reason: "unavailable" });
  let waited = 0;
  let attempt = 0;
  for (let wait; (wait = retryAfter(503, "30", { attempt, waited })); attempt += 1) {
    waited += wait.seconds;
  }
  expect(waited).toBe(MAX_UNAVAILABLE_WAIT_SECONDS);
  expect(attempt).toBe(20);
});

it("gives up on other failures, and on a 503 that does not say when to come back", () => {
  expect(retryAfter(503, null, first)).toBeNull();
  expect(retryAfter(500, "30", first)).toBeNull();
  expect(retryAfter(502, "30", first)).toBeNull();
  expect(retryAfter(503, "soon", first)).toBeNull();
});
