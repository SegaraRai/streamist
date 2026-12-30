import { ProfileIdSchema } from "@streamist/core/library";

import { readCookie } from "../auth/principal.ts";

const PROFILE_COOKIE = "streamist_profile";

/** Returns the profile ID that the browser last chose, or null without a valid one. */
export function cookieProfileId(request: Request): string | null {
  const encoded = readCookie(request, PROFILE_COOKIE);
  if (!encoded) {
    return null;
  }
  try {
    const candidate = decodeURIComponent(encoded);
    return ProfileIdSchema.safeParse(candidate).success ? candidate : null;
  } catch {
    return null;
  }
}

/** Builds the cookie that remembers the chosen profile, for the browser session by default. */
export function profileCookie(profileId: string, secure: boolean, maxAgeSeconds?: number): string {
  return [
    `${PROFILE_COOKIE}=${encodeURIComponent(profileId)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    ...(secure ? ["Secure"] : []),
    ...(maxAgeSeconds === undefined ? [] : [`Max-Age=${String(maxAgeSeconds)}`]),
  ].join("; ");
}
