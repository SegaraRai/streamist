import { PlayPurgeRequestSchema, RecordPlaysRequestSchema } from "@streamist/core/playback";
import { Hono } from "hono";

import { announcesAccount } from "../auth/announce.ts";
import { authenticate, defineAppHandler, requireScope, type AppEnv } from "../auth/principal.ts";
import { callerLibrary, libraryCaller } from "./caller.ts";
import { PlayPageRequestSchema } from "./plays.ts";
import { resultResponse } from "./result.ts";

/**
 * Per-profile play history routes. Play history is independent of library content, so managed
 * profiles can record and purge their own history even though they have read-only library access.
 */
export const plays = new Hono<AppEnv>();

plays.use("*", authenticate);

// Any client with `playback` scope can record plays; reading history requires `history:read`.
// Clients drop a buffered play only on HTTP 400 validation errors.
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
  announcesAccount,
  defineAppHandler({ json: PlayPurgeRequestSchema })(async (context, { json }) =>
    resultResponse(await callerLibrary(context).purgePlays(libraryCaller(context), json)),
  ),
);
