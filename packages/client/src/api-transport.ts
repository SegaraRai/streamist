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

/** A rate-limited request waits at most this long before it is tried again; longer, it fails. */
const MAX_RETRY_WAIT_SECONDS = 60;
const MAX_RETRIES = 2;

/**
 * How long a 429 response asks to wait, or null when the request should not be tried again: the
 * wait is too long (the daily ceiling) or the body could not be sent twice.
 */
export function rateLimitWait(response: Response, init: RequestInit): number | null {
  if (response.status !== 429 || init.body instanceof ReadableStream) {
    return null;
  }
  const seconds = Number(response.headers.get("retry-after") ?? "");
  if (!Number.isFinite(seconds) || seconds < 0 || seconds > MAX_RETRY_WAIT_SECONDS) {
    return null;
  }
  return Math.max(1, seconds);
}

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
 * the access token and the profile that the path names. A request the API rate-limits waits as
 * long as it asks, telling `onRateLimited`, and is tried again. Without a connection it throws a
 * `TypeError`, as `fetch` does, also where the native host is there to answer.
 */
export function createApiTransport(
  scope: ClientScope,
  selectedProfile: () => string | null,
  onRateLimited?: (waiting: { seconds: number } | null) => void,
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
      for (let attempt = 0; ; attempt += 1) {
        const response = await fetch(`${scope.prefix}/api${path}`, {
          ...init,
          credentials: "include",
          headers,
        });
        if (response.headers.has(OFFLINE_HEADER)) {
          throw new TypeError("The server cannot be reached");
        }
        const seconds = attempt < MAX_RETRIES ? rateLimitWait(response, init) : null;
        if (seconds === null) {
          return response;
        }
        onRateLimited?.({ seconds });
        try {
          await wait(seconds, init.signal);
        } finally {
          onRateLimited?.(null);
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
