import { LIMIT_EXCEEDED } from "@streamist/core/limits";
import type { Context, MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";

import { jsonError } from "../utils.ts";

/** Maximum request body size for unauthenticated routes (e.g., passkey assertions, OAuth forms). */
const PUBLIC_BODY_BYTES = 64 * 1024;

/**
 * Maximum request body size for authenticated routes (large enough for full playlists or local
 * transcode results; matches the native apps' response limit).
 */
const BODY_BYTES = 16 * 1024 * 1024;

const limitBody = (maxSize: number) =>
  bodyLimit({
    maxSize,
    onError: () => jsonError("The request is too large", 413, LIMIT_EXCEEDED),
  });

/** Rejects oversized request bodies on public routes before handlers read them. */
export const limitPublicBody: MiddlewareHandler = limitBody(PUBLIC_BODY_BYTES);

const signedIn = limitBody(BODY_BYTES);

/**
 * Returns a 413 response if the request body exceeds `BODY_BYTES`, or null if within limits.
 * Streaming bodies without Content-Length must be read to measure size, so this runs after
 * authentication and may replace the raw request.
 */
export async function refuseLargeBody(context: Context): Promise<Response | null> {
  return (await signedIn(context, async () => {})) ?? null;
}
