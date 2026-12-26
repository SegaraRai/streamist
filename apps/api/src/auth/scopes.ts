import { heldScopes, isScope, isTokenScope, withImplied, type Scope } from "@streamist/core/scopes";

/** Grants refresh tokens; every token carries it and no route checks it. */
export const OFFLINE_ACCESS = "offline_access";

/**
 * Reads a stored scope string: what a token holds of what it was granted, now that its account
 * may hold less. Values no route checks are ignored.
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
 * Validates a requested scope string and returns its canonical form, or null when it asks for a
 * scope no token carries or for no scope at all.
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
 * The scopes the account holder chose from a request, with what they imply, as a canonical scope
 * string, or null when the choice grants nothing.
 */
export function chosenScope(requested: string, chosen: readonly string[]): string | null {
  const offered = new Set(requested.split(/\s+/u).filter(isTokenScope));
  const granted = withImplied(chosen.filter(isTokenScope).filter((scope) => offered.has(scope)));
  if (granted.length === 0) {
    return null;
  }
  return [...granted.toSorted(), OFFLINE_ACCESS].join(" ");
}
