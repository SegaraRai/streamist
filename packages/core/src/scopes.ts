/** Access policy for a single authorization scope. */
interface ScopePolicy<Name extends string> {
  /** Account role required to hold this scope (`member` or `owner`). */
  readonly role: "member" | "owner";
  /**
   * Whether OAuth tokens may be granted this scope. When false, the scope is restricted to
   * browser sessions and cannot be delegated to apps, CLIs, or agents.
   */
  readonly tokens: boolean;
  /** Prerequisite scopes automatically implied by this scope. */
  readonly implies: readonly Name[];
}

function definePolicies<const T extends { [K in keyof T]: ScopePolicy<keyof T & string> }>(
  policies: T,
): T {
  return policies;
}

/**
 * Authorization scope definitions. Browser sessions receive all scopes allowed for their account
 * role; OAuth tokens receive the intersection of requested, granted, role-allowed, and token-allowed
 * scopes. Every authenticated principal can read its own identity.
 *
 * Ordered for the OAuth consent screen: library scopes first, instance scopes last, read before write.
 */
export const SCOPE_POLICIES = definePolicies({
  "library:read": { role: "member", tokens: true, implies: [] },
  "library:write": { role: "member", tokens: true, implies: ["library:read"] },
  // Soft-deleted items can be restored with `library:write`; permanent purge is browser-only so tokens cannot cause irreversible loss.
  "library:purge": { role: "member", tokens: false, implies: ["library:write"] },
  // Agents follow the policy, so an agent misled by library text must not be able to rewrite it.
  "policy:write": { role: "member", tokens: false, implies: ["library:read"] },
  uploads: { role: "member", tokens: true, implies: [] },
  playback: { role: "member", tokens: true, implies: [] },
  // Play history is privacy-sensitive and granted separately; recording plays only requires `playback`.
  "history:read": { role: "member", tokens: true, implies: [] },
  // Erasing play history is irreversible, so it is restricted to browser sessions.
  "history:purge": { role: "member", tokens: false, implies: ["history:read"] },
  "account:write": { role: "member", tokens: true, implies: [] },
  "signins:read": { role: "member", tokens: true, implies: [] },
  "signins:write": { role: "member", tokens: true, implies: ["signins:read"] },
  // Managing passkeys is browser-only so a leaked token cannot establish persistent account access.
  "passkeys:write": { role: "member", tokens: false, implies: ["signins:read"] },
  // Modifying grant scopes is browser-only to prevent a token from escalating its own privileges.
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

/** Returns the maximum set of scopes allowed for the given account role and principal type. */
export function heldScopes(principal: { owner: boolean; browser: boolean }): ReadonlySet<Scope> {
  return new Set(
    SCOPES.filter((scope) => {
      const policy = SCOPE_POLICIES[scope];
      return (principal.owner || policy.role !== "owner") && (principal.browser || policy.tokens);
    }),
  );
}

/** Returns the transitive closure of `scopes` including implied scopes, in canonical order. */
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
