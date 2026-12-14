/**
 * What a principal may do. A browser session holds every scope; an OAuth token holds the scopes
 * its client asked for and the account holder granted, within what the client may hold.
 */
export const SCOPES = [
  "account:read",
  "account:write",
  "library:read",
  "library:write",
  "uploads",
] as const;

export type Scope = (typeof SCOPES)[number];

/** Grants refresh tokens; every token carries it and no route checks it. */
export const OFFLINE_ACCESS = "offline_access";

export const ALL_SCOPES: ReadonlySet<Scope> = new Set(SCOPES);

export function isScope(value: string): value is Scope {
  return (SCOPES as readonly string[]).includes(value);
}

/** Reads a stored scope string, ignoring values that no route checks. */
export function grantedScopes(value: string): ReadonlySet<Scope> {
  return new Set(value.split(/\s+/u).filter(isScope));
}

/**
 * Validates a requested scope string against what a client may hold and returns its canonical
 * form, or null when it asks for anything else or for no scope at all.
 */
export function normalizedScope(value: string, allowed: readonly Scope[]): string | null {
  const scopes = new Set(value.split(/\s+/u).filter(Boolean));
  scopes.delete(OFFLINE_ACCESS);
  if (
    scopes.size === 0 ||
    [...scopes].some((scope) => !isScope(scope) || !allowed.includes(scope))
  ) {
    return null;
  }
  return [...[...scopes].toSorted(), OFFLINE_ACCESS].join(" ");
}

/** Drops every scope that changes data, for a grant the account holder made read-only. */
export function readOnlyScope(value: string): string {
  return value
    .split(" ")
    .filter((scope) => scope === OFFLINE_ACCESS || scope.endsWith(":read"))
    .join(" ");
}
