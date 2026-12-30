/**
 * Resolves `value` against `origin` and returns the absolute URL, or the home page of `origin` when
 * it leads anywhere else, so `/login?returnTo=...` cannot be used as an open redirect. Navigate to
 * the result as it is: a path taken out of it can lead elsewhere (`/.//evil.example` has the path
 * `//evil.example`).
 */
export function safeReturnTo(value: string | null | undefined, origin: string): string {
  const home = `${origin}/`;
  const target = value && URL.canParse(value, origin) ? new URL(value, origin).href : home;
  // Compare the URL itself rather than its `origin`, which `blob:` URLs share.
  return target.startsWith(home) ? target : home;
}
