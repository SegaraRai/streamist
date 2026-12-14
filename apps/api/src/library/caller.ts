import { ProfileIdSchema } from "@streamist/core";
import type { Context } from "hono";

import type { AppEnv } from "../auth/principal.ts";
import { readCookie } from "../auth/principal.ts";
import type { SessionUser } from "../env.ts";
import type { LibraryCaller } from "./types.ts";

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

/**
 * Who the library serves: the account, its active profile, and for the native app the origin
 * its media links must use.
 */
export function libraryCaller(context: Context<AppEnv>): LibraryCaller {
  const { user } = context.var.principal;
  return {
    userId: user.id,
    ownerName: user.displayName,
    profileId: requestedProfileId(context.req.raw),
    mediaOrigin: context.req.header("sec-streamist-native") === "1" ? context.env.APP_ORIGIN : null,
  };
}

/** The owner's own view of the library, for server-side work on the owner's behalf. */
export function ownerCaller(user: SessionUser): LibraryCaller {
  return { userId: user.id, ownerName: user.displayName, profileId: null, mediaOrigin: null };
}
