/** Returns whether the request principal's `credential` matches this browser session. */
export function isCurrentSession(session: { id: string }, credential: string): boolean {
  return credential === `session:${session.id}`;
}

/** Comparator placing the caller's current session first, followed by others by most recent activity. */
export function currentSessionFirst(credential: string) {
  return (
    left: { id: string; last_seen_at: number },
    right: { id: string; last_seen_at: number },
  ) =>
    Number(isCurrentSession(right, credential)) - Number(isCurrentSession(left, credential)) ||
    right.last_seen_at - left.last_seen_at;
}
