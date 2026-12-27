// When a client sends a refused API request again. The server refuses before it does any work,
// so sending the same request again changes nothing that the first one did.

/** A rate-limited request asks to wait at most this long; longer is the daily ceiling. */
const MAX_RATE_LIMIT_WAIT_SECONDS = 60;

const MAX_RATE_LIMIT_RETRIES = 2;

/** An update of the server takes minutes; a request waits for it this long in all. */
export const MAX_UNAVAILABLE_WAIT_SECONDS = 600;

/** Why a request waits before it is sent again. */
export type RetryReason = "rate_limited" | "unavailable";

/**
 * How long to wait before sending a refused request again, or null to give up. `waited` is how
 * many seconds this request has already waited for the same reason, `attempt` how many times it
 * was sent before. A 429 is waited for as long as it asks, up to a minute, twice. A 503 that says
 * when to come back is the server being updated, and is waited for up to ten minutes in all.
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
