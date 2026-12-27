import { z } from "zod";

import {
  PlaybackCommandSchema,
  PlaybackDeviceSchema,
  PlaybackSessionSchema,
  playbackPositionMs,
} from "../../playback/playback.ts";
import { MAX_QUEUE_PAGE, PlaybackQueuePageSchema } from "../../playback/shared-queue.ts";
import { DeviceIdSchema } from "../../primitives.ts";
import { answerData, assertOk, err, ok, type AgentClient } from "../client.ts";
import { asProfile, tool, type HandlersOf } from "../tool.ts";

const PlaybackOverviewSchema = z.object({
  serverTime: z.int(),
  devices: z.array(PlaybackDeviceSchema),
  session: PlaybackSessionSchema,
});

// A position is anchored to the hub's clock; an agent reads it as of the response.
const overview = (body: unknown) => {
  const { serverTime, devices, session } = answerData(body, PlaybackOverviewSchema);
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
      "Get the profile's connected devices, active device, queue state, current track, and playback position. activeConnectionId is null when idle or reconnecting. pausedAt is the pause timestamp (null while playing) in epoch milliseconds on the same clock as serverTime. revision increments on every state change; generation increments only on device takeover or player disconnect.",
    input: {
      ...asProfile,
    },
  }),
  get_playback_queue: tool({
    scopes: ["playback"],
    effect: "read",
    description:
      "Return a page of the playback queue in playback order, starting from the current track unless offset is specified. Each entry includes index, entryId, trackId, and whether it was user-queued. Use entryId with control_playback entry commands (skipToEntry, removeEntries, moveEntry). total gives the queue length; paginate with offset.",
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
      "Send a playback command to the active device (play, pause, seek, skip, play tracks, modify queue, repeat, or shuffle). setVolume targets its specified device. If no device is active, play starts on deviceId or falls back to the last active device.",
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
        .describe(
          "true to start playing on the target device, false to pause; omit to preserve the current play/pause state.",
        ),
      ...asProfile,
    },
  }),
} as const;

export function playbackHandlers(client: AgentClient): HandlersOf<typeof playbackTools> {
  const { request, send } = client;

  async function control(body: unknown) {
    const response = await send("/playback/control", "POST", body);
    const answer: unknown = await response.json().catch(() => null);
    if (response.status === 409) {
      return err(answer);
    }
    assertOk(response);
    return ok(overview(answer));
  }

  return {
    async get_playback() {
      const body = await request("/playback");
      const { serverTime, session } = answerData(body, PlaybackOverviewSchema);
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
      return ok(answerData(await request(`/playback/queue${suffix}`), PlaybackQueuePageSchema));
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
