import { expect, it } from "vite-plus/test";

import { MAX_UNAVAILABLE_WAIT_SECONDS, retryAfter } from "./request-retry.ts";

const first = { attempt: 0, waited: 0 };

it("retries 429 responses up to twice when Retry-After is within 60 seconds", () => {
  expect(retryAfter(429, "5", first)).toEqual({ seconds: 5, reason: "rate_limited" });
  expect(retryAfter(429, "0", first)).toEqual({ seconds: 1, reason: "rate_limited" });
  expect(retryAfter(429, "3600", first)).toBeNull();
  expect(retryAfter(429, "5", { attempt: 2, waited: 10 })).toBeNull();
  expect(retryAfter(429, null, first)).toBeNull();
});

it("retries 503 responses with Retry-After up to a 10-minute total wait budget", () => {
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

it("returns null for non-retryable statuses and 503 responses without a valid Retry-After header", () => {
  expect(retryAfter(503, null, first)).toBeNull();
  expect(retryAfter(500, "30", first)).toBeNull();
  expect(retryAfter(502, "30", first)).toBeNull();
  expect(retryAfter(503, "soon", first)).toBeNull();
});
