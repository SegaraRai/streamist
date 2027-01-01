export const DELETION_BATCH_SIZE = 50;
export const DELETION_LEASE_MILLIS = 2 * 60_000;

export function deletionRetryAt(now: number, attempt: number, random: number): number {
  const boundedAttempt = Math.max(1, Math.min(10, Math.trunc(attempt)));
  const baseDelay = Math.min(60 * 60_000, 2 ** boundedAttempt * 1_000);
  const boundedRandom = Math.max(0, Math.min(1, random));
  const jitter = 0.75 + boundedRandom * 0.5;
  return now + Math.round(baseDelay * jitter);
}

export function nextDeletionAlarm(
  rows: readonly {
    nextAttemptAt: number;
    leaseExpiresAt: number | null;
  }[],
  now: number,
): number | null {
  if (rows.length === 0) {
    return null;
  }
  return Math.max(
    now,
    Math.min(
      ...rows.map((row) =>
        row.leaseExpiresAt !== null && row.leaseExpiresAt > now
          ? row.leaseExpiresAt
          : row.nextAttemptAt,
      ),
    ),
  );
}

export function deletionFailureTransition(
  currentAttempt: number,
  now: number,
  random: number,
): {
  attempt: number;
  nextAttemptAt: number;
} {
  const attempt = currentAttempt + 1;
  return {
    attempt,
    nextAttemptAt: deletionRetryAt(now, attempt, random),
  };
}
