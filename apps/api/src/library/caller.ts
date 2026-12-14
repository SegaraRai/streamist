import { ProfileIdSchema } from "@streamist/core";
import type { Context } from "hono";

import type { AppEnv } from "../auth/principal.ts";
import { readCookie } from "../auth/principal.ts";

/** The profile a client views: its header, else the Web's profile cookie. */
export function requestedProfileId(request: Request): string | null {
  const header = request.headers.get("x-streamist-profile");
  if (header && ProfileIdSchema.safeParse(header).success) {
    return header;
  }
  const encoded = readCookie(request, "streamist_profile");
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

/** The library Durable Object of the authenticated account. */
export function callerLibrary(context: Context<AppEnv>) {
  return context.env.LIBRARIES.getByName(context.var.principal.user.durableObjectName);
}

/** A library URL for the authenticated account; the object reads the caller's ID from it. */
export function libraryUrl(context: Context<AppEnv>, path: string, search = ""): URL {
  const url = new URL(path, "https://library.internal");
  url.search = search;
  url.searchParams.set("userId", context.var.principal.user.id);
  return url;
}

/**
 * The request headers forwarded to the library, plus who is calling: the active profile, the
 * owner's display name, and for the native app the origin its media links must use.
 */
export function libraryHeaders(context: Context<AppEnv>): Headers {
  const headers = new Headers(context.req.raw.headers);
  headers.delete("x-streamist-media-origin");
  if (headers.get("sec-streamist-native") === "1") {
    headers.set("x-streamist-media-origin", context.env.APP_ORIGIN);
  }
  const profileId = requestedProfileId(context.req.raw);
  if (profileId) {
    headers.set("x-streamist-profile", profileId);
  } else {
    headers.delete("x-streamist-profile");
  }
  headers.set("x-streamist-owner-name", context.var.principal.user.displayName);
  return headers;
}
