/** Orders sessions for a list: the caller's own first, then the others by when they were used. */
export function currentSessionFirst(currentHash: string | null) {
  return (
    left: { token_hash: string | null; last_seen_at: number },
    right: { token_hash: string | null; last_seen_at: number },
  ) =>
    Number(right.token_hash === currentHash) - Number(left.token_hash === currentHash) ||
    right.last_seen_at - left.last_seen_at;
}
