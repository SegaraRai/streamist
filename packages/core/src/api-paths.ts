/** URL prefixes served by the API Worker rather than the web Worker. */
export const API_PATH_PREFIXES = ["/api/", "/media/", "/oauth/request/", "/internal/"] as const;

/** Exact URL paths served by the API Worker rather than the web Worker. */
export const API_EXACT_PATHS = [
  "/mcp",
  "/.well-known/oauth-protected-resource/mcp",
  "/.well-known/oauth-authorization-server",
  "/healthz",
  "/oauth/authorize",
  "/oauth/token",
  "/oauth/revoke",
] as const;

const API_EXACT_PATH_SET = new Set<string>(API_EXACT_PATHS);

const EXACT_ONLY_ROUTE_PATTERNS = new Set<string>([
  "/mcp",
  "/.well-known/oauth-protected-resource/mcp",
]);

/**
 * Cloudflare Worker route patterns for the public hostname that reach the API Worker;
 * everything else goes to the web Worker.
 */
export const API_ROUTE_PATTERNS: readonly string[] = [
  ...API_PATH_PREFIXES.map((prefix) => `${prefix}*`),
  ...API_EXACT_PATHS.map((path) => (EXACT_ONLY_ROUTE_PATTERNS.has(path) ? path : `${path}*`)),
];

/** Whether a request pathname belongs to the API Worker. */
export function isApiPath(pathname: string): boolean {
  return (
    API_EXACT_PATH_SET.has(pathname) ||
    API_PATH_PREFIXES.some((prefix) => pathname.startsWith(prefix))
  );
}
