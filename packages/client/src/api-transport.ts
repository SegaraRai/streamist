import { retryAfter, type RetryReason } from "@streamist/core/request-retry";

/** Header set by the native host on synthetic responses when the server is unreachable. */
const OFFLINE_HEADER = "x-streamist-offline";

/** Profile header value used when a browser page views the library as the owner. */
export const OWNER_PROFILE_HEADER = "owner";

/**
 * Account and profile scope passed into API requests, storage keys, and native calls.
 *
 * In the browser, the origin session identifies the account (`account` is null, `prefix` is empty)
 * and the page selects the profile (`profile` is undefined). In the native app, both are encoded
 * in the path `/a/{account}/p/{profile}`, and the Tauri host handles requests for that scope.
 */
export interface ClientScope {
  /** Account storage namespace, or null when the browser origin already isolates it. */
  readonly account: string | null;
  /** Profile encoded in the URL (null for owner), or undefined when chosen by the browser page. */
  readonly profile: string | null | undefined;
  /** URL path prefix for all pages and API requests in this scope. */
  readonly prefix: string;
}

export interface ApiTransport {
  readonly scope: ClientScope;
  request(path: string, init?: RequestInit): Promise<Response>;
}

/** Sends a single HTTP request (defaults to `fetch` in browsers). */
export type SendRequest = (url: string, init: RequestInit) => Promise<Response>;

/** Pending retry delay and reason for an API request. */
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
      {
        once: true,
      },
    );
  });
}

/**
 * Sends API requests for `scope`. Browsers authenticate via the session cookie and send the
 * selected profile in `x-streamist-profile`; in the native app, the URI-scheme host attaches the
 * access token and path-encoded profile. Retryable responses (rate limits or server updates)
 * wait according to `retryAfter`, notify `onWaiting`, and retry. Offline responses throw
 * `TypeError` to match `fetch`. `send` overrides `fetch` in environments where `fetch` is unavailable or unsuitable.
 */
export function createApiTransport(
  scope: ClientScope,
  selectedProfile: () => string | null,
  onWaiting?: (wait: RetryWait, waiting: boolean) => void,
  send: SendRequest = (url, init) => fetch(url, init),
): ApiTransport {
  return {
    scope,
    async request(path, init = {}) {
      const headers = new Headers(init.headers);
      // Always send the profile header in the browser (including for owner) because the profile
      // cookie is shared across tabs and switching profiles in one tab must not affect another's requests.
      if (scope.profile === undefined) {
        headers.set("x-streamist-profile", selectedProfile() ?? OWNER_PROFILE_HEADER);
      }
      let waited = 0;
      for (let attempt = 0; ; attempt += 1) {
        const response = await send(`${scope.prefix}/api${path}`, {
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

/** Returns a storage key scoped to `scope` (unchanged in the browser, suffixed with native account). */
export function scopedStorageKey(scope: ClientScope, key: string): string {
  return scope.account ? `${key}:${scope.account}` : key;
}

/** Prefixes a relative application path with `scope.prefix`. */
export function scopedHref(scope: ClientScope, path: string): string {
  if (!path.startsWith("/") || path.startsWith("//")) {
    return path;
  }
  return scope.prefix + path;
}
