/** The page the service worker keeps, which opens the others while there is no connection. */
export const OFFLINE_PATH = "/offline";

/** Names the release a page belongs to, so that its shell is stored with its own assets only. */
export const VERSION_HEADER = "x-streamist-version";

/** The application path the offline page was asked to open. */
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
