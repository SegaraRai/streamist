import { PlayPurgeRequestSchema, RecordPlaysRequestSchema } from "@streamist/core/playback";
import { Hono } from "hono";

import { authenticate, defineAppHandler, requireScope, type AppEnv } from "../auth/principal.ts";
import { callerLibrary, libraryCaller } from "./caller.ts";
import { PlayPageRequestSchema } from "./plays.ts";
import { resultResponse } from "./result.ts";

/**
 * What the caller's profile played. Each profile has a history of its own, a managed one too: it
 * is no part of the library, so a page that only views the library still records and erases it.
 */
export const plays = new Hono<AppEnv>();

plays.use("*", authenticate);

// Any app that plays sends what it played; reading that back takes a scope of its own. A device
// drops a record only when it is refused with 400, as the validation answers.
plays.post(
  "/",
  requireScope("playback"),
  defineAppHandler({ json: RecordPlaysRequestSchema })(async (context, { json }) =>
    resultResponse(await callerLibrary(context).recordPlays(libraryCaller(context), json.plays)),
  ),
);

plays.get(
  "/",
  requireScope("history:read"),
  defineAppHandler({ query: PlayPageRequestSchema })(async (context, { query }) =>
    resultResponse(await callerLibrary(context).plays(libraryCaller(context), query.cursor)),
  ),
);

plays.post(
  "/purge",
  requireScope("history:purge"),
  defineAppHandler({ json: PlayPurgeRequestSchema })(async (context, { json }) =>
    resultResponse(await callerLibrary(context).purgePlays(libraryCaller(context), json)),
  ),
);
