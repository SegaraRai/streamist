// Client retry policy for rejected API requests (429/503). Because the server rejects these
// before mutating state, retrying the same request is safe.

/** Maximum Retry-After delay (seconds) accepted for 429 retries; longer delays indicate daily limits. */
const MAX_RATE_LIMIT_WAIT_SECONDS = 60;

const MAX_RATE_LIMIT_RETRIES = 2;

/** Maximum cumulative wait time (seconds) across 503 retries during server updates. */
export const MAX_UNAVAILABLE_WAIT_SECONDS = 600;

/** Reason a request is scheduled for retry. */
export type RetryReason = "rate_limited" | "unavailable";

/**
 * Computes the retry delay in seconds for a rejected HTTP response, or null to stop retrying.
 * `attempt` is the prior retry count and `waited` is cumulative seconds waited.
 * Retries 429 up to 2 times for delays <= 60s, and 503 (with numeric Retry-After) up to 600s total.
 */
export function retryAfter(
  status: number,
  retryAfterHeader: string | null,
  { attempt, waited }: { attempt: number; waited: number },
): { seconds: number; reason: RetryReason } | null {
  const asked = Number(retryAfterHeader ?? "");
  if (retryAfterHeader === null || !Number.isFinite(asked) || asked < 0) {
    return null;
  }
  if (status === 429) {
    return attempt < MAX_RATE_LIMIT_RETRIES && asked <= MAX_RATE_LIMIT_WAIT_SECONDS
      ? { seconds: Math.max(1, asked), reason: "rate_limited" }
      : null;
  }
  if (status === 503) {
    const seconds = Math.min(Math.max(1, asked), 60);
    return waited + seconds <= MAX_UNAVAILABLE_WAIT_SECONDS
      ? { seconds, reason: "unavailable" }
      : null;
  }
  return null;
}
