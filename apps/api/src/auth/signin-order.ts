/** Identifies a browser session among the credentials that requests are made with. */
export const sessionCredential = (sessionId: string) => `session:${sessionId}`;

/** Identifies a connected app's grant among the credentials that requests are made with. */
export const grantCredential = (grantId: string) => `grant:${grantId}`;

/** Returns whether the request principal's `credential` matches this browser session. */
export function isCurrentSession(session: { id: string }, credential: string): boolean {
  return credential === sessionCredential(session.id);
}

/** Returns whether the request principal's `credential` belongs to this connected app's grant. */
export function isCurrentGrant(grant: { id: string }, credential: string): boolean {
  return credential === grantCredential(grant.id);
}

/** Comparator placing the caller's current session first, followed by others by most recent activity. */
export const currentSessionFirst = (credential: string) =>
  currentFirst(
    (session: { id: string; last_seen_at: number }) => isCurrentSession(session, credential),
    (session) => session.last_seen_at,
  );

/** Comparator placing the calling app's own grant first, followed by others by most recent activity. */
export const currentGrantFirst = (credential: string) =>
  currentFirst(
    (grant: { id: string; last_used_at: number }) => isCurrentGrant(grant, credential),
    (grant) => grant.last_used_at,
  );

function currentFirst<T>(isCurrent: (item: T) => boolean, lastActive: (item: T) => number) {
  return (left: T, right: T) =>
    Number(isCurrent(right)) - Number(isCurrent(left)) || lastActive(right) - lastActive(left);
}
