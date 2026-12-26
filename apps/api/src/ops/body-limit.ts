import { LIMIT_EXCEEDED } from "@streamist/core/limits";
import type { Context, MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";

import { jsonError } from "../utils.ts";

/** What a request without an account may send: a passkey's answer or an OAuth form. */
const PUBLIC_BODY_BYTES = 64 * 1024;

/**
 * What a signed-in request may send, which has to hold a playlist of all its tracks or the result
 * of a local conversion. The native apps read no more from their pages either.
 */
const BODY_BYTES = 16 * 1024 * 1024;

const limitBody = (maxSize: number) =>
  bodyLimit({
    maxSize,
    onError: () => jsonError("The request is too large", 413, LIMIT_EXCEEDED),
  });

/** Refuses a large body on the routes that anybody may call, before anything reads it. */
export const limitPublicBody: MiddlewareHandler = limitBody(PUBLIC_BODY_BYTES);

const signedIn = limitBody(BODY_BYTES);

/**
 * The refusal of a body that is too large, or null. A body that does not say its size is read to
 * find out, so this comes after the caller is known, and may replace the raw request.
 */
export async function refuseLargeBody(context: Context): Promise<Response | null> {
  return (await signedIn(context, async () => {})) ?? null;
}
