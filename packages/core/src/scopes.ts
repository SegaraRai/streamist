/**
 * What a principal may do. A browser session holds every scope; an OAuth token holds the scopes
 * its client asked for and the account holder granted, within what the client may hold. Any
 * principal may read who it signs in as, and only a browser session changes passkeys.
 *
 * The consent screen lists them in this order: by what they reach, the library first and the
 * sign-ins last, and within each from reading to changing.
 */
export const SCOPES = [
  "library:read",
  "library:write",
  "uploads",
  "playback",
  "account:write",
  "signins:read",
  "signins:write",
] as const;

export type Scope = (typeof SCOPES)[number];
