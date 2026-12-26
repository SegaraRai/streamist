import { retryAfter, type RetryReason } from "@streamist/core/request-retry";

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

/** The native host sets it on the answers it gives because the server could not be reached. */
const OFFLINE_HEADER = "x-streamist-offline";

/** A request waiting to be sent again, and why. */
export type RetryWait = {
  seconds: number;
  reason: RetryReason;
};

function wait(seconds: number, signal: AbortSignal | null | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, seconds * 1_000);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(signal.reason);
      },
      { once: true },
    );
  });
}

/** The profile header of a browser page that views the library as its owner. */
export const OWNER_PROFILE_HEADER = "owner";

/**
 * Sends requests to the API of `scope`. Browsers authenticate with the session cookie and send the
 * selected profile as a header; in the native app the host behind the app's URI scheme attaches
 * the access token and the profile that the path names. A request the API refuses for now, rate
 * limited or while the server is updated, waits as `retryAfter` says, telling `onWaiting`, and is
 * sent again. Without a connection it throws a `TypeError`, as `fetch` does, also where the native
 * host is there to answer.
 */
export function createApiTransport(
  scope: ClientScope,
  selectedProfile: () => string | null,
  onWaiting?: (wait: RetryWait, waiting: boolean) => void,
): ApiTransport {
  return {
    scope,
    async request(path, init = {}) {
      const headers = new Headers(init.headers);
      // A browser page names its own profile, the owner's too: the profile cookie is shared by
      // every tab, and a switch in one must not move another's requests, such as its uploads.
      if (scope.profile === undefined) {
        headers.set("x-streamist-profile", selectedProfile() ?? OWNER_PROFILE_HEADER);
      }
      let waited = 0;
      for (let attempt = 0; ; attempt += 1) {
        const response = await fetch(`${scope.prefix}/api${path}`, {
          ...init,
          credentials: "include",
          headers,
        });
        if (response.headers.has(OFFLINE_HEADER)) {
          throw new TypeError("The server cannot be reached");
        }
        // A streamed body cannot be sent twice.
        const retry =
          init.body instanceof ReadableStream
            ? null
            : retryAfter(response.status, response.headers.get("retry-after"), {
                attempt,
                waited,
              });
        if (retry === null) {
          return response;
        }
        waited += retry.seconds;
        onWaiting?.(retry, true);
        try {
          await wait(retry.seconds, init.signal);
        } finally {
          onWaiting?.(retry, false);
        }
      }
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
