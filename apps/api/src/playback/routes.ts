import {
  PlaybackControlRequestSchema,
  PlaybackQueuePageRequestSchema,
  queuePage,
  referencedContextTrackIds,
  sharedQueueFromWire,
} from "@streamist/core";
import { Hono, type Context } from "hono";
import { z } from "zod";

import { libraryName } from "../auth/accounts.ts";
import { authenticate, defineAppHandler, requireScope, type AppEnv } from "../auth/principal.ts";
import { callerLibrary, libraryCaller } from "../library/caller.ts";
import { failureResponse } from "../library/result.ts";
import { limitByAddress } from "../ops/rate-limit.ts";
import { jsonError } from "../utils.ts";

function playbackHub(context: Context<AppEnv>) {
  return context.env.PLAYBACK.getByName(context.var.principal.user.durableObjectName);
}

const commandErrorMessage = {
  no_active_device: "No device is playing. Name a device to play on.",
  unknown_device: "The device is not connected.",
  not_playable: "The device cannot play audio.",
} as const;

/** Playback across the account's devices: who plays, what, and remote control. */
export const playback = new Hono<AppEnv>();

/**
 * Opens a client's connection to the account's playback hub. The ticket stands in for the
 * credentials a WebSocket handshake cannot carry: a native page has no cookie and cannot set a
 * header, and a browser would send its cookie with a handshake from any site. The hub checks and
 * consumes it; the user part only finds the hub.
 */
playback.get("/connect", limitByAddress("RATE_LIMIT_PUBLIC", "connect"), async (context) => {
  if (context.req.header("upgrade")?.toLowerCase() !== "websocket") {
    return jsonError("Expected a WebSocket upgrade", 426);
  }
  const [userId, ticket] = (context.req.query("ticket") ?? "").split(".", 2);
  const name = userId && ticket ? await libraryName(context.env.ACCOUNTS, userId) : null;
  if (!name || !ticket) {
    return jsonError("Invalid playback ticket", 401);
  }
  const url = new URL("https://playback.internal/connect");
  url.searchParams.set("ticket", ticket);
  return context.env.PLAYBACK.getByName(name).fetch(url, { headers: context.req.raw.headers });
});

playback.get("/", authenticate, requireScope("playback"), async (context) =>
  context.json({
    ok: true,
    data: await playbackHub(context).overview(),
  }),
);

/**
 * A page of the queue that plays, in playing order: by default from the current entry on. The
 * server builds it as the devices do, from the caller's library for a context made from it.
 */
playback.get("/queue", authenticate, requireScope("playback"), async (context) => {
  const page = PlaybackQueuePageRequestSchema.safeParse({
    offset: context.req.query("offset"),
    limit: context.req.query("limit"),
  });
  if (!page.success) {
    return failureResponse({
      ok: false,
      status: 400,
      message: "Invalid request",
      details: z.treeifyError(page.error),
    });
  }
  const { session } = await playbackHub(context).overview();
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
    data: queuePage(shared, page.data),
  });
});

/** A single-use ticket to open a connection with, valid for a few seconds. */
playback.post("/tickets", authenticate, requireScope("playback"), async (context) => {
  const ticket = await playbackHub(context).issueTicket();
  const url = new URL("/api/playback/connect", context.env.APP_ORIGIN);
  url.protocol = url.protocol === "http:" ? "ws:" : "wss:";
  url.searchParams.set("ticket", `${context.var.principal.user.id}.${ticket}`);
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
    const { error } = await playbackHub(context).control(json);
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
      data: await playbackHub(context).overview(),
    });
  }),
);
