/** Polling interval (ms) while offline to detect when the server becomes reachable again. */
const OFFLINE_MS = 5_000;
const WAITING_MS = 15_000;
const IDLE_MS = 60_000;
const LONGEST_MS = 300_000;

/** Returns the delay (ms) before the next server readiness check. */
export function readinessInterval({
  online,
  waiting,
  refusals,
}: {
  online: boolean;
  /** Whether pending work is waiting for the server to become ready. */
  waiting: boolean;
  /** Number of consecutive server error responses (only these trigger exponential backoff). */
  refusals: number;
}): number {
  const usual = !online ? OFFLINE_MS : waiting ? WAITING_MS : IDLE_MS;
  return refusals ? Math.max(usual, Math.min(WAITING_MS * 2 ** refusals, LONGEST_MS)) : usual;
}
