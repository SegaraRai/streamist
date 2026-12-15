/**
 * What a principal may do. A browser session holds every scope; an OAuth token holds the scopes
 * its client asked for and the account holder granted, within what the client may hold. Any
 * principal may read who it signs in as, and only a browser session changes passkeys.
 *
 * The consent screen lists them in this order: by what they reach, the library first and the
 * instance last, and within each from reading to changing.
 */
export const SCOPES = [
  "library:read",
  "library:write",
  "uploads",
  "playback",
  "account:write",
  "signins:read",
  "signins:write",
  "members:read",
  "members:write",
] as const;

export type Scope = (typeof SCOPES)[number];

/**
 * Scopes only the instance owner holds: they reach the instance's members and registration
 * links. Another account's browser session lacks them, and its consent screen never offers them.
 */
export const OWNER_SCOPES = ["members:read", "members:write"] as const satisfies readonly Scope[];

export function isOwnerScope(scope: string): boolean {
  return (OWNER_SCOPES as readonly string[]).includes(scope);
}
