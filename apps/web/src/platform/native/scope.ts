import type { ClientScope } from "@streamist/client/api-transport";

/**
 * Native pages name their account and profile in the path: `/a/{account}/p/{profile}/…`, where
 * `owner` is the account's own library. The same path reaches the host's API forwarder, so a page,
 * its server rendering and its requests are all answered for the account the page shows.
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

/** The application route of a scoped path, for SvelteKit's `reroute`. */
export function unscopedPath(pathname: string): string | undefined {
  const match = SCOPED_PATH.exec(pathname);
  return match ? (match[3] ?? "/") : undefined;
}
