/**
 * The account and profile a page belongs to. Every API request, storage key and native call is
 * made for a scope that the caller passes in; nothing here holds a current account or profile.
 *
 * A browser page belongs to the account of its origin's session: `account` is null, `prefix` is
 * empty, and the page chooses the profile itself (`profile` is undefined). A native page names
 * both in its path, `/a/{account}/p/{profile}`, and the Tauri host answers each request for the
 * account and profile its path names.
 */
export interface ClientScope {
  /** The storage namespace of the account, or null where the origin already isolates it. */
  readonly account: string | null;
  /** The profile the URL names (null for the owner), or undefined when the page chooses it. */
  readonly profile: string | null | undefined;
  /** The path prefix of every page and API path in this scope. */
  readonly prefix: string;
}

export interface ApiTransport {
  readonly scope: ClientScope;
  request(path: string, init?: RequestInit): Promise<Response>;
}

/**
 * Sends requests to the API of `scope`. Browsers authenticate with the session cookie and send the
 * selected profile as a header; in the native app the host behind the app's URI scheme attaches
 * the access token and the profile that the path names.
 */
export function createApiTransport(
  scope: ClientScope,
  selectedProfile: () => string | null,
): ApiTransport {
  return {
    scope,
    request(path, init = {}) {
      const headers = new Headers(init.headers);
      const profile = scope.profile === undefined ? selectedProfile() : null;
      if (profile) {
        headers.set("x-streamist-profile", profile);
      }
      return fetch(`${scope.prefix}/api${path}`, {
        ...init,
        credentials: "include",
        headers,
      });
    },
  };
}

/** A storage key of `scope`: unchanged in the browser, suffixed with the native account. */
export function scopedStorageKey(scope: ClientScope, key: string): string {
  return scope.account ? `${key}:${scope.account}` : key;
}

/** An application path of `scope`. */
export function scopedHref(scope: ClientScope, path: string): string {
  if (!path.startsWith("/") || path.startsWith("//")) {
    return path;
  }
  return scope.prefix + path;
}
