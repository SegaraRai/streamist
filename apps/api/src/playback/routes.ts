import { ProfileIdSchema } from "@streamist/core/library";
import {
  PlaybackControlRequestSchema,
  PlaybackQueuePageRequestSchema,
  queuePage,
  referencedContextTrackIds,
  sharedQueueFromWire,
} from "@streamist/core/playback";
import { Hono, type Context } from "hono";

import { libraryName } from "../auth/accounts.ts";
import { authenticate, defineAppHandler, requireScope, type AppEnv } from "../auth/principal.ts";
import { callerLibrary, libraryCaller } from "../library/caller.ts";
import { limitByAddress } from "../ops/rate-limit.ts";
import { jsonError } from "../utils.ts";
import { playbackHubName } from "./hub-name.ts";

/**
 * The managed profile whose playback hub the caller plays in, or null for the owner's. Without a
 * profile it is the owner's; a named one may be the owner's too, which only the library knows.
 */
async function playbackProfile(context: Context<AppEnv>): Promise<string | null> {
  const caller = libraryCaller(context);
  return caller.profileId === null ? null : await callerLibrary(context).playbackProfile(caller);
}

/** The playback hub of the caller's profile: each profile plays on its own. */
async function playbackHub(context: Context<AppEnv>, profileId?: string | null) {
  return context.env.PLAYBACK.getByName(
    playbackHubName(
      context.var.principal.user.durableObjectName,
      profileId === undefined ? await playbackProfile(context) : profileId,
    ),
  );
}

/**
 * Where a ticket leads: the account it names and, for a managed profile, the profile. The ticket
 * itself is the last part; only the hub that issued it accepts it.
 */
function parseTicket(value: string) {
  const parts = value.split(".");
  const [userId, profileId, ticket] =
    parts.length === 2 ? [parts[0], null, parts[1]] : parts.length === 3 ? parts : [];
  return userId && ticket && (profileId === null || ProfileIdSchema.safeParse(profileId).success)
    ? { userId, profileId: profileId ?? null, ticket }
    : null;
}

const commandErrorMessage = {
  no_active_device: "No device is playing. Name a device to play on.",
  unknown_device: "The device is not connected.",
  not_playable: "The device cannot play audio.",
} as const;

/**
 * Playback across the devices of a profile of the account: who plays, what, and remote control.
 */
export const playback = new Hono<AppEnv>();

/**
 * Opens a client's connection to its profile's playback hub. The ticket stands in for the
 * credentials a WebSocket handshake cannot carry: a native page has no cookie and cannot set a
 * header, and a browser would send its cookie with a handshake from any site. The hub checks and
 * consumes it; the user and profile parts only find the hub.
 */
playback.get("/connect", limitByAddress("RATE_LIMIT_PUBLIC", "connect"), async (context) => {
  if (context.req.header("upgrade")?.toLowerCase() !== "websocket") {
    return jsonError("Expected a WebSocket upgrade", 426);
  }
  const parsed = parseTicket(context.req.query("ticket") ?? "");
  const name = parsed ? await libraryName(context.env.ACCOUNTS, parsed.userId) : null;
  // Only a profile that exists has a hub: a made-up one must not create one.
  if (
    !parsed ||
    !name ||
    (parsed.profileId !== null &&
      !(await context.env.LIBRARIES.getByName(name).hasManagedProfile(parsed.profileId)))
  ) {
    return jsonError("Invalid playback ticket", 401);
  }
  const url = new URL("https://playback.internal/connect");
  url.searchParams.set("ticket", parsed.ticket);
  return context.env.PLAYBACK.getByName(playbackHubName(name, parsed.profileId)).fetch(url, {
    headers: context.req.raw.headers,
  });
});

playback.get("/", authenticate, requireScope("playback"), async (context) =>
  context.json({
    ok: true,
    data: await (await playbackHub(context)).overview(),
  }),
);

/**
 * A page of the queue that plays, in playing order: by default from the current entry on. The
 * server builds it as the devices do, from the caller's library for a context made from it.
 */
playback.get(
  "/queue",
  authenticate,
  requireScope("playback"),
  defineAppHandler({ query: PlaybackQueuePageRequestSchema })(async (context, { query }) => {
    const { session } = await (await playbackHub(context)).overview();
    const wire = session.state?.queue;
    if (!wire) {
      return context.json({
        ok: true,
        data: {
          context: null,
          total: 0,
          currentIndex: -1,
          offset: 0,
          entries: [],
        },
      });
    }
    // Only a context made from the library needs it; a listed one carries its tracks.
    const tracks = wire.trackIds
      ? []
      : await callerLibrary(context).contextTracks(libraryCaller(context));
    const shared = sharedQueueFromWire(wire, (playing, startedAt) =>
      referencedContextTrackIds(tracks, playing, startedAt),
    );
    return context.json({
      ok: true,
      data: queuePage(shared, query),
    });
  }),
);

/** A single-use ticket to open a connection with, valid for a few seconds. */
playback.post("/tickets", authenticate, requireScope("playback"), async (context) => {
  const profileId = await playbackProfile(context);
  const ticket = await (await playbackHub(context, profileId)).issueTicket();
  const url = new URL("/api/playback/connect", context.env.APP_ORIGIN);
  url.protocol = url.protocol === "http:" ? "ws:" : "wss:";
  url.searchParams.set(
    "ticket",
    [context.var.principal.user.id, profileId, ticket].filter((part) => part !== null).join("."),
  );
  return context.json({
    ok: true,
    data: {
      url: url.href,
    },
  });
});

playback.post(
  "/control",
  authenticate,
  requireScope("playback"),
  defineAppHandler({ json: PlaybackControlRequestSchema })(async (context, { json }) => {
    const hub = await playbackHub(context);
    const { error } = await hub.control(json);
    if (error) {
      return Response.json(
        {
          error: {
            message: commandErrorMessage[error],
            status: 409,
            code: error,
          },
        },
        {
          status: 409,
        },
      );
    }
    return context.json({
      ok: true,
      data: await hub.overview(),
    });
  }),
);
