const safeMethods = new Set(["GET", "HEAD", "OPTIONS"]);

export function applicationOrigins(
  applicationOrigin: string,
  developmentOrigin?: string,
): string[] {
  return [applicationOrigin, developmentOrigin].filter((origin): origin is string =>
    Boolean(origin),
  );
}

export function isTrustedWrite(request: Request, allowedOrigins: readonly string[]): boolean {
  if (safeMethods.has(request.method.toUpperCase())) {
    return true;
  }
  // Native clients authenticate every request with a bearer token and do not
  // participate in browser-origin CSRF. A malformed token still fails auth.
  if (request.headers.has("authorization")) {
    return true;
  }
  const origin = request.headers.get("origin");
  if (!origin) {
    return false;
  }
  try {
    const normalized = new URL(origin).origin;
    return allowedOrigins.some((candidate) => normalized === new URL(candidate).origin);
  } catch {
    return false;
  }
}

export function applyApiSecurityHeaders(headers: Headers): void {
  headers.set("cache-control", "no-store");
  headers.set("cross-origin-resource-policy", "same-origin");
  headers.set("referrer-policy", "no-referrer");
  headers.set("x-content-type-options", "nosniff");
  headers.set("x-frame-options", "DENY");
}
