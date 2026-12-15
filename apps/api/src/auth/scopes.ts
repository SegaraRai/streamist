import { isOwnerScope, SCOPES, type Scope } from "@streamist/core";

/** Grants refresh tokens; every token carries it and no route checks it. */
export const OFFLINE_ACCESS = "offline_access";

export const ALL_SCOPES: ReadonlySet<Scope> = new Set(SCOPES);

export function isScope(value: string): value is Scope {
  return (SCOPES as readonly string[]).includes(value);
}

/**
 * Reads a stored scope string, ignoring values that no route checks, and the owner's scopes for
 * any other account.
 */
export function grantedScopes(value: string, owner: boolean): ReadonlySet<Scope> {
  return new Set(
    value
      .split(/\s+/u)
      .filter(isScope)
      .filter((scope) => owner || !isOwnerScope(scope)),
  );
}

/** What a browser session holds: every scope, but the owner's only for the owner. */
export function sessionScopes(owner: boolean): ReadonlySet<Scope> {
  return owner ? ALL_SCOPES : grantedScopes(SCOPES.join(" "), false);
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

/**
 * The scopes the account holder chose from a request, as a canonical scope string, or null when
 * the choice grants nothing. A `:write` scope brings its `:read` scope along: no route lets a
 * client change what it cannot read.
 */
export function chosenScope(requested: string, chosen: readonly string[]): string | null {
  const offered = new Set(requested.split(/\s+/u).filter(isScope));
  const granted = new Set(chosen.filter((scope) => isScope(scope) && offered.has(scope)));
  for (const scope of granted) {
    const read = scope.replace(/:write$/u, ":read");
    if (read !== scope && isScope(read)) {
      granted.add(read);
    }
  }
  if (granted.size === 0) {
    return null;
  }
  return [...[...granted].toSorted(), OFFLINE_ACCESS].join(" ");
}
