/** Comparator placing the caller's current session first, followed by others by most recent activity. */
export function currentSessionFirst(currentHash: string | null) {
  return (
    left: { token_hash: string | null; last_seen_at: number },
    right: { token_hash: string | null; last_seen_at: number },
  ) =>
    Number(right.token_hash === currentHash) - Number(left.token_hash === currentHash) ||
    right.last_seen_at - left.last_seen_at;
}
