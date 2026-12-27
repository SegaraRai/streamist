import type { ClientScope } from "@streamist/client/api-transport";

/**
 * Native URLs encode account and profile scope in the path (`/a/{account}/p/{profile}/…`, where
 * `owner` represents the account's primary library). The same prefix routes through the host's
 * API forwarder so SSR and client requests stay bound to the page's account and profile.
 */
const SCOPED_PATH = /^\/a\/([0-9a-f]{64})\/p\/(owner|[0-9A-Fa-f-]{1,64})(\/.*)?$/u;

export function scopeFromPath(pathname: string): ClientScope | null {
  const match = SCOPED_PATH.exec(pathname);
  if (!match) {
    return null;
  }
  const account = match[1]!;
  const profile = match[2]!;
  return {
    account,
    profile: profile === "owner" ? null : profile,
    prefix: `/a/${account}/p/${profile}`,
  };
}

/** Strips the account/profile scope prefix to return the SvelteKit route path for `reroute`. */
export function unscopedPath(pathname: string): string | undefined {
  const match = SCOPED_PATH.exec(pathname);
  return match ? (match[3] ?? "/") : undefined;
}
