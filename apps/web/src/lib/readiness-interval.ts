/** While offline, this is how long the app takes to notice that the server is back. */
const OFFLINE_MS = 5_000;
const WAITING_MS = 15_000;
const IDLE_MS = 60_000;
const LONGEST_MS = 300_000;

/** Returns how long to wait before asking the server again whether it is ready. */
export function readinessInterval({
  online,
  waiting,
  refusals,
}: {
  online: boolean;
  /** Whether something goes on once the server is ready. */
  waiting: boolean;
  /** How often in a row the server answered with an error. Only these make the app back off. */
  refusals: number;
}): number {
  const usual = !online ? OFFLINE_MS : waiting ? WAITING_MS : IDLE_MS;
  return refusals ? Math.max(usual, Math.min(WAITING_MS * 2 ** refusals, LONGEST_MS)) : usual;
}
