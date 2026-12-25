/** What a scope allows, and who may hold it. */
interface ScopePolicy<Name extends string> {
  /** Which accounts hold it: every member, or only the instance owner. */
  readonly role: "member" | "owner";
  /**
   * Whether an OAuth token may carry it. A scope no token carries is held by browser sessions
   * alone, so no app, CLI or agent can be granted it.
   */
  readonly tokens: boolean;
  /** Scopes that come along with it: no route lets a principal change what it cannot read. */
  readonly implies: readonly Name[];
}

function definePolicies<const T extends { [K in keyof T]: ScopePolicy<keyof T & string> }>(
  policies: T,
): T {
  return policies;
}

/**
 * What a principal may do. A browser session holds every scope its account holds; an OAuth token
 * holds the scopes its client asked for and the account holder granted, within what the account
 * holds and tokens may carry. Any principal may read who it signs in as.
 *
 * The consent screen lists them in this order: by what they reach, the library first and the
 * instance last, and within each from reading to changing.
 */
export const SCOPE_POLICIES = definePolicies({
  "library:read": { role: "member", tokens: true, implies: [] },
  "library:write": { role: "member", tokens: true, implies: ["library:read"] },
  // Deletions go to the trash, where `library:write` can restore them. Purging it is final, so a
  // leaked token or a mistaken agent can only delete what can still be brought back.
  "library:purge": { role: "member", tokens: false, implies: ["library:write"] },
  uploads: { role: "member", tokens: true, implies: [] },
  playback: { role: "member", tokens: true, implies: [] },
  // What was played says more about a person than their library does, so reading it is granted
  // apart. Sending what a device played needs only `playback`.
  "history:read": { role: "member", tokens: true, implies: [] },
  // Nothing brings an erased history back, so, as with the trash, no token erases it.
  "history:purge": { role: "member", tokens: false, implies: ["history:read"] },
  "account:write": { role: "member", tokens: true, implies: [] },
  "signins:read": { role: "member", tokens: true, implies: [] },
  "signins:write": { role: "member", tokens: true, implies: ["signins:read"] },
  // A passkey is how the account signs in: a leaked token that could add one would keep the
  // account after the token is revoked.
  "passkeys:write": { role: "member", tokens: false, implies: ["signins:read"] },
  // What a connected app may do. A token that could change it would grant itself the rest.
  "grants:write": { role: "member", tokens: false, implies: ["signins:read"] },
  // The instance's members and the registration links that add them.
  "members:read": { role: "owner", tokens: true, implies: [] },
  "members:write": { role: "owner", tokens: true, implies: ["members:read"] },
});

export type Scope = keyof typeof SCOPE_POLICIES;

/** The scopes an OAuth token may carry. */
export type TokenScope = {
  [K in Scope]: (typeof SCOPE_POLICIES)[K]["tokens"] extends true ? K : never;
}[Scope];

export const SCOPES = Object.keys(SCOPE_POLICIES) as readonly Scope[];

export const TOKEN_SCOPES = SCOPES.filter(
  (scope): scope is TokenScope => SCOPE_POLICIES[scope].tokens,
) as readonly TokenScope[];

export function isScope(value: string): value is Scope {
  return Object.hasOwn(SCOPE_POLICIES, value);
}

export function isTokenScope(value: string): value is TokenScope {
  return isScope(value) && SCOPE_POLICIES[value].tokens;
}

/**
 * The most a principal of an account may hold: a browser session holds all of it, and a token
 * holds what it was granted within it.
 */
export function heldScopes(principal: { owner: boolean; browser: boolean }): ReadonlySet<Scope> {
  return new Set(
    SCOPES.filter((scope) => {
      const policy = SCOPE_POLICIES[scope];
      return (principal.owner || policy.role !== "owner") && (principal.browser || policy.tokens);
    }),
  );
}

/** The scopes with every scope they imply, in the canonical order. */
export function withImplied<S extends Scope>(scopes: Iterable<S>): S[] {
  const held = new Set<Scope>();
  const add = (scope: Scope) => {
    if (!held.has(scope)) {
      held.add(scope);
      SCOPE_POLICIES[scope].implies.forEach(add);
    }
  };
  for (const scope of scopes) {
    add(scope);
  }
  return SCOPES.filter((scope) => held.has(scope)) as S[];
}
