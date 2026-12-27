/** Route cached by the service worker to handle offline navigation fallbacks. */
export const OFFLINE_PATH = "/offline";

/** Response header identifying the app release so the service worker caches matching shells and assets together. */
export const VERSION_HEADER = "x-streamist-version";

/** Extracts and validates the target application path from the offline fallback query string. */
export function offlineTarget(search: URLSearchParams, origin: string): string {
  const requested = search.get("to");
  if (!requested?.startsWith("/")) {
    return "/";
  }
  const url = new URL(requested, origin);
  return url.origin === origin && url.pathname !== OFFLINE_PATH
    ? `${url.pathname}${url.search}`
    : "/";
}
