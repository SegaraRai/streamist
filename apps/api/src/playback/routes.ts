import { ProfileIdSchema } from "@streamist/core/library";
import {
  PlaybackControlRequestSchema,
  PlaybackQueuePageRequestSchema,
  queuePage,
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
 * Resolves the managed profile ID for the caller's playback hub, or null for the owner's hub.
 * An explicit profile ID may still refer to the owner profile, which only the library DO knows.
 */
async function playbackProfile(context: Context<AppEnv>): Promise<string | null> {
  const caller = libraryCaller(context);
  return caller.profileId === null ? null : await callerLibrary(context).playbackProfile(caller);
}

/** Returns the playback hub Durable Object stub for the caller's profile. */
async function playbackHub(context: Context<AppEnv>, profileId?: string | null) {
  return context.env.PLAYBACK.getByName(
    playbackHubName(
      context.var.principal.user.durableObjectName,
      profileId === undefined ? await playbackProfile(context) : profileId,
    ),
  );
}

/**
 * Parses a composite playback ticket (`<userId>.<ticket>` or `<userId>.<profileId>.<ticket>`).
 * The prefix routes to the hub; only the issuing hub validates and consumes the ticket itself.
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

/** Playback status, queue inspection, and remote-control routes for a profile's devices. */
export const playback = new Hono<AppEnv>();

/**
 * Upgrades a WebSocket connection to the profile's playback hub using a single-use ticket.
 * Tickets replace standard credentials because native WebViews cannot attach auth headers or
 * cookies to WebSocket handshakes, and browsers send cookies cross-origin on WebSocket upgrades.
 */
playback.get("/connect", limitByAddress("RATE_LIMIT_PUBLIC", "connect"), async (context) => {
  if (context.req.header("upgrade")?.toLowerCase() !== "websocket") {
    return jsonError("Expected a WebSocket upgrade", 426);
  }
  const parsed = parseTicket(context.req.query("ticket") ?? "");
  const name = parsed ? await libraryName(context.env.ACCOUNTS, parsed.userId) : null;
  // Verify the managed profile exists so invalid tickets cannot instantiate new hub DOs.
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
 * Returns a paginated slice of the active playback queue in playback order (starting at the
 * current entry by default), reconstructing library-backed contexts from the caller's library.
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
    // Library-backed contexts omit inline track IDs and must be resolved from the library.
    const resolved =
      wire.trackIds || !wire.context
        ? []
        : await callerLibrary(context).contextTrackIds(
            libraryCaller(context),
            wire.context,
            wire.startedAt,
          );
    const shared = sharedQueueFromWire(wire, () => resolved);
    return context.json({
      ok: true,
      data: queuePage(shared, query),
    });
  }),
);

/** A single-use ticket to open a connection with, valid for a few seconds. */
playback.post("/tickets", authenticate, requireScope("playback"), async (context) => {
  const profileId = await playbackProfile(context);
  const ticket = await (
    await playbackHub(context, profileId)
  ).issueTicket(context.var.principal.credential);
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
