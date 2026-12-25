import { z } from "zod";

import {
  PlaybackCommandSchema,
  PlaybackDeviceSchema,
  PlaybackSessionSchema,
  playbackPositionMs,
} from "../../playback/playback.ts";
import { MAX_QUEUE_PAGE, PlaybackQueuePageSchema } from "../../playback/shared-queue.ts";
import { DeviceIdSchema } from "../../primitives.ts";
import { err, ok, type AgentClient } from "../client.ts";
import { asProfile, tool, type HandlersOf } from "../tool.ts";

const PlaybackOverviewSchema = z.object({
  ok: z.literal(true),
  data: z.object({
    serverTime: z.int(),
    devices: z.array(PlaybackDeviceSchema),
    session: PlaybackSessionSchema,
  }),
});

// A position is anchored to the hub's clock; an agent reads it as of the response.
const overview = (body: unknown) => {
  const { serverTime, devices, session } = PlaybackOverviewSchema.parse(body).data;
  const state = session.state && {
    ...session.state,
    positionMs: playbackPositionMs(session.state, serverTime),
  };
  return {
    devices,
    activeDeviceId: session.activeDeviceId,
    lastActiveDeviceId: session.lastActiveDeviceId,
    state: state && {
      currentTrackId: state.queue.currentTrackId,
      context: state.queue.context,
      contextTrackIds: state.queue.trackIds,
      playing: state.playing,
      positionMs: state.positionMs,
      repeat: state.repeat,
      shuffled: state.shuffled,
    },
  };
};

export const playbackTools = {
  get_playback: tool({
    scopes: ["playback"],
    effect: "read",
    description:
      "List the profile's connected devices, which one plays, and its queue, track and position. activeConnectionId is null while no device plays or the active one reconnects. pausedAt is when playback stopped, null while it plays, on the same clock as serverTime (milliseconds since the epoch). revision grows with every change, generation only when another connection takes over or the player's is lost.",
    input: {
      ...asProfile,
    },
  }),
  get_playback_queue: tool({
    scopes: ["playback"],
    effect: "read",
    description:
      "List a page of the playing queue in playing order, from the current track on unless offset is given: each entry's index, entryId and trackId, and whether the user queued it. Entry commands of control_playback (skipToEntry, removeEntries, moveEntry) take these entryIds. total says how long the queue is; page with offset.",
    input: {
      offset: z.int().nonnegative().optional(),
      limit: z.int().min(1).max(MAX_QUEUE_PAGE).optional(),
      ...asProfile,
    },
  }),
  control_playback: tool({
    scopes: ["playback"],
    effect: "additive",
    description:
      "Control the device that plays: play, pause, seek, skip, play tracks, change the queue, repeat or shuffle. setVolume goes to the device it names. When no device plays, play starts on deviceId, or else on the device that played last.",
    input: {
      command: PlaybackCommandSchema,
      deviceId: DeviceIdSchema.optional().describe(
        "Where play starts when no device plays. Ignored otherwise.",
      ),
      ...asProfile,
    },
  }),
  transfer_playback: tool({
    scopes: ["playback"],
    effect: "additive",
    description: "Move playback to another connected device, keeping the queue and position.",
    input: {
      deviceId: DeviceIdSchema,
      play: z
        .boolean()
        .optional()
        .describe("true plays there, false pauses there; omit to keep playing or paused."),
      ...asProfile,
    },
  }),
} as const;

export function playbackHandlers(client: AgentClient): HandlersOf<typeof playbackTools> {
  const { request, runtime } = client;

  async function control(body: unknown) {
    const response = await runtime.fetch("/playback/control", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
    const answer: unknown = await response.json().catch(() => null);
    if (response.status === 409) {
      return err(answer);
    }
    if (!response.ok) {
      throw new Error("Streamist HTTP " + response.status);
    }
    return ok(overview(answer));
  }

  return {
    async get_playback() {
      const body = await request("/playback");
      const { serverTime, session } = PlaybackOverviewSchema.parse(body).data;
      return ok({
        ...overview(body),
        serverTime,
        activeConnectionId: session.activeConnectionId,
        pausedAt: session.pausedAt ?? null,
        revision: session.revision,
        generation: session.generation,
      });
    },

    async get_playback_queue({ offset, limit }) {
      const query = new URLSearchParams();
      if (offset !== undefined) {
        query.set("offset", String(offset));
      }
      if (limit !== undefined) {
        query.set("limit", String(limit));
      }
      const suffix = query.size > 0 ? `?${query.toString()}` : "";
      return ok(
        z
          .object({
            ok: z.literal(true),
            data: PlaybackQueuePageSchema,
          })
          .parse(await request(`/playback/queue${suffix}`)).data,
      );
    },

    async control_playback({ command, deviceId }) {
      return control({
        type: "command",
        command,
        ...(deviceId ? { deviceId } : {}),
      });
    },

    async transfer_playback({ deviceId, play }) {
      return control({
        type: "transfer",
        deviceId,
        ...(play === undefined ? {} : { play }),
      });
    },
  };
}
