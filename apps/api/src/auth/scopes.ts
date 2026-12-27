import { heldScopes, isScope, isTokenScope, withImplied, type Scope } from "@streamist/core/scopes";

/** Grants refresh tokens; every token carries it and no route checks it. */
export const OFFLINE_ACCESS = "offline_access";

/**
 * Parses a stored scope string into the subset of scopes still permitted for the account
 * (filtering out browser-only or unrecognized scopes).
 */
export function grantedScopes(value: string, owner: boolean): ReadonlySet<Scope> {
  const held = heldScopes({ owner, browser: false });
  return new Set(
    value
      .split(/\s+/u)
      .filter(isScope)
      .filter((scope) => held.has(scope)),
  );
}

/**
 * Validates and canonicalizes a requested scope string, or returns null if empty or containing
 * any scope not allowed on tokens.
 */
export function normalizedScope(value: string): string | null {
  const scopes = new Set(value.split(/\s+/u).filter(Boolean));
  scopes.delete(OFFLINE_ACCESS);
  if (scopes.size === 0 || [...scopes].some((scope) => !isTokenScope(scope))) {
    return null;
  }
  return [...[...scopes].toSorted(), OFFLINE_ACCESS].join(" ");
}

/**
 * Returns the canonical scope string for the user's selected scopes plus their implied scopes,
 * or null if no valid scopes remain.
 */
export function chosenScope(requested: string, chosen: readonly string[]): string | null {
  const offered = new Set(requested.split(/\s+/u).filter(isTokenScope));
  const granted = withImplied(chosen.filter(isTokenScope).filter((scope) => offered.has(scope)));
  if (granted.length === 0) {
    return null;
  }
  return [...granted.toSorted(), OFFLINE_ACCESS].join(" ");
}
