const PLACEHOLDER_ORIGIN = "https://streamist.invalid";

/**
 * Returns `value` when it is a safe same-origin relative path, or `"/"` otherwise.
 * Refuses protocol-relative URLs (`//evil.example`), backslash paths (`/\evil.example`),
 * and full external URLs so `/login?returnTo=...` cannot be used as an open redirect.
 */
export function safeReturnTo(value: string | null | undefined): string {
  if (!value || !value.startsWith("/") || value.startsWith("//") || value.startsWith("/\\")) {
    return "/";
  }
  try {
    const resolved = new URL(value, PLACEHOLDER_ORIGIN);
    if (resolved.origin !== PLACEHOLDER_ORIGIN) {
      return "/";
    }
    return `${resolved.pathname}${resolved.search}${resolved.hash}`;
  } catch {
    return "/";
  }
}
