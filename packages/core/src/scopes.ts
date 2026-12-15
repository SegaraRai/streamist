/**
 * What a principal may do. A browser session holds every scope; an OAuth token holds the scopes
 * its client asked for and the account holder granted, within what the client may hold.
 */
export const SCOPES = [
  "account:read",
  "account:write",
  "library:read",
  "library:write",
  "playback",
  "uploads",
] as const;

export type Scope = (typeof SCOPES)[number];
