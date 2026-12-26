import { z } from "zod";

import { LIMITS } from "../limits.ts";
import { DeviceIdSchema, TrackIdSchema, CLIENT_ID_MAX_LENGTH } from "../primitives.ts";
import { lineInput, DEVICE_NAME_MAX_LENGTH } from "../text/text.ts";
import { PlaybackContextSchema } from "./play-queue.ts";
import { PlaybackQueueSchema } from "./shared-queue.ts";

/** A device's volume until someone sets it: full, since the device has a volume of its own. */
export const DEFAULT_VOLUME = 1;

export const PLAYBACK_HISTORY_LIMIT = 50;

/*
 * Playback control across an account's devices. Every open client connects to the account's
 * playback hub; one connection plays and the others are remotes. Remotes send commands, the hub
 * forwards them to the playing connection, and only that connection reports the playback state.
 */

export const RepeatModeSchema = z.enum(["off", "all", "one"]);
export const PlaybackQualitySchema = z.enum(["low", "high"]);
export const PlaybackDeviceKindSchema = z.enum(["web", "windows", "android", "cli"]);

const VolumeSchema = z.number().min(0).max(1).describe("From 0, silent, to 1, full.");

/** These name entries of the player's queue, so a remote's stale view never hits a neighbour. */
const QueueEntryIdSchema = z
  .int()
  .nonnegative()
  .describe("A queue entry's entryId, as get_playback_queue lists it.");

const QueueSchema = z.array(TrackIdSchema).max(LIMITS.playlistTracks);

/** What every device shares: the queue and where it is. Quality and volume stay per device. */
export const PlaybackStateSchema = z.object({
  queue: PlaybackQueueSchema,
  playing: z.boolean(),
  /** The position at `anchorAt`; while playing, it advances with the clock from there. */
  positionMs: z.int().nonnegative(),
  repeat: RepeatModeSchema,
  shuffled: z.boolean(),
});

/** The shared state as the hub stores it: the position is anchored to the hub's clock. */
export const AnchoredPlaybackStateSchema = PlaybackStateSchema.extend({
  /** Milliseconds since the epoch on the hub's clock. */
  anchorAt: z.int().nonnegative(),
});

const DeviceNameInputSchema = lineInput(DEVICE_NAME_MAX_LENGTH);

/** A device as the hub knows it. */
export const PlaybackDeviceInfoSchema = z.object({
  deviceId: DeviceIdSchema,
  name: z.string().trim().min(1).max(DEVICE_NAME_MAX_LENGTH),
  kind: PlaybackDeviceKindSchema,
  /** False for a client that only controls, such as the CLI. */
  canPlay: z.boolean(),
  volume: VolumeSchema.nullable(),
});

/** A connected device. Several connections of one device, such as browser tabs, are one device. */
export const PlaybackDeviceSchema = PlaybackDeviceInfoSchema.extend({
  /** Whether this device is the account's player, unless the session is `dormant`. */
  active: z.boolean(),
});

export const PlaybackSummarySchema = z.object({
  currentTrackId: TrackIdSchema.nullable(),
  playing: z.boolean(),
  revision: z.int().nonnegative(),
  trackIds: z.array(TrackIdSchema).max(PLAYBACK_HISTORY_LIMIT + 1),
});

export type PlaybackSummary = z.infer<typeof PlaybackSummarySchema>;

export const PlaybackSessionSchema = z.object({
  /** Increases with every change of the session. */
  revision: z.int().nonnegative(),
  /** The device that plays, also while it reconnects. */
  activeDeviceId: DeviceIdSchema.nullable(),
  /** Incremented whenever playback ownership changes so stale reports are ignored. */
  generation: z.int().nonnegative(),
  /** The most recent distinct track starts recorded by this account's session. */
  history: z
    .array(
      z.object({
        id: z.string().max(CLIENT_ID_MAX_LENGTH),
        trackId: TrackIdSchema,
        startedAt: z.int().nonnegative(),
      }),
    )
    .max(PLAYBACK_HISTORY_LIMIT),
  /** The connection of that device that plays; null while it reconnects. */
  activeConnectionId: z.string().nullable(),
  /** The device that played last, where a play command goes when no device plays. */
  lastActiveDeviceId: DeviceIdSchema.nullable(),
  /** When the player stopped playing, on the hub's clock; absent while it plays. */
  pausedAt: z.int().nonnegative().optional(),
  /**
   * Whether that is so long ago that nobody expects music from the player any more: it can still go
   * on by itself, but other devices no longer show or steer it, and play what is started on them.
   */
  dormant: z.boolean().optional(),
  state: AnchoredPlaybackStateSchema.nullable(),
});

export const PlaybackCommandSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("play"),
  }),
  z.object({
    type: z.literal("pause"),
  }),
  z.object({
    type: z.literal("seek"),
    positionMs: z.int().nonnegative().describe("Milliseconds from the start of the track."),
  }),
  z.object({
    type: z.literal("next"),
  }),
  z.object({
    type: z.literal("previous"),
  }),
  z.object({
    type: z.literal("playTracks"),
    trackIds: QueueSchema.min(1),
    index: z.int().nonnegative().describe("Which of trackIds to start at, counted from 0."),
    context: PlaybackContextSchema.nullish().describe(
      "What the tracks are, such as the album they come from.",
    ),
  }),
  z
    .object({
      type: z.literal("playContext"),
      context: PlaybackContextSchema,
      index: z.int().nonnegative().describe("The position of trackId in the context, from 0."),
      trackId: TrackIdSchema.describe(
        "The track to start at; it wins when the device's library orders it elsewhere.",
      ),
    })
    .describe(
      "Play a context that devices build from the library, such as the whole library or an artist, from one of its tracks.",
    ),
  z.object({
    type: z.literal("setRepeat"),
    repeat: RepeatModeSchema,
  }),
  z.object({
    type: z.literal("setShuffle"),
    shuffled: z.boolean(),
  }),
  z.object({
    type: z.literal("enqueue"),
    trackIds: QueueSchema.min(1),
    next: z.boolean().describe("true: right after the current track; false: at the end."),
  }),
  z.object({
    type: z.literal("skipToEntry"),
    entryId: QueueEntryIdSchema,
  }),
  z.object({
    type: z.literal("removeEntries"),
    entryIds: z.array(QueueEntryIdSchema).min(1).max(LIMITS.playlistTracks),
  }),
  z.object({
    type: z.literal("moveEntry"),
    entryId: QueueEntryIdSchema,
    to: z
      .int()
      .nonnegative()
      .describe("The index to move it to, counted in the queue without the entry."),
  }),
  z.object({
    type: z.literal("clearQueue"),
  }),
  z
    .object({
      type: z.literal("setVolume"),
      deviceId: DeviceIdSchema,
      volume: VolumeSchema,
    })
    .describe("Set the volume of the named device, which need not be the one playing."),
]);

const CommandIdSchema = z.string().min(1).max(CLIENT_ID_MAX_LENGTH);

/** Messages a client sends to the hub. */
export const PlaybackClientMessageSchema = z.discriminatedUnion("type", [
  /** The first message of a connection; until then it is no device. */
  z.object({
    type: z.literal("hello"),
    device: PlaybackDeviceInfoSchema.extend({
      name: DeviceNameInputSchema,
    }),
    /**
     * The connection this one replaces after a dropped network: if it played, this one plays on
     * without the hub waiting for the old one to time out.
     */
    previousConnectionId: z.string().max(CLIENT_ID_MAX_LENGTH).optional(),
  }),
  /** The device's name or volume changed. */
  z.object({
    type: z.literal("device"),
    name: DeviceNameInputSchema.optional(),
    volume: VolumeSchema.optional(),
  }),
  /** The connection came to the foreground; another device that picks its device plays here. */
  z.object({
    type: z.literal("focus"),
  }),
  /**
   * The state of the playing connection; the hub drops it from any other unless it claims:
   * a connection that starts playing by itself, as when no device plays or in another tab of
   * the playing device, becomes the player with its state.
   */
  z.object({
    type: z.literal("state"),
    state: PlaybackStateSchema,
    generation: z.int().nonnegative(),
    started: z.string().min(1).max(CLIENT_ID_MAX_LENGTH).optional(),
    claim: z.boolean().default(false),
  }),
  /**
   * Sends a playback command. When no device is active, a sender that can play takes over
   * locally; a controller-only client falls back to the last active device.
   */
  z.object({
    type: z.literal("command"),
    commandId: CommandIdSchema,
    command: PlaybackCommandSchema,
  }),
  /** Moves playback to a device, keeping the queue and position. */
  z.object({
    type: z.literal("transfer"),
    deviceId: DeviceIdSchema,
    /** Starts or pauses playback there; omitted, it keeps playing or paused. */
    play: z.boolean().optional(),
    /**
     * The revision of the session that this was decided on, by a device rather than its user. The
     * hub refuses it once the session has changed; the sender decides again on the new one.
     */
    revision: z.int().nonnegative().optional(),
  }),
]);

/** Messages the hub sends to a client. */
export const PlaybackServerMessageSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("welcome"),
    connectionId: z.string(),
    /** The hub's clock, to anchor positions on a client whose clock differs. */
    serverTime: z.int().nonnegative(),
    devices: z.array(PlaybackDeviceSchema),
    session: PlaybackSessionSchema,
  }),
  z.object({
    type: z.literal("devices"),
    devices: z.array(PlaybackDeviceSchema),
  }),
  z.object({
    type: z.literal("session"),
    session: PlaybackSessionSchema,
  }),
  /** This connection plays now: load the state, then run the command if there is one. */
  z.object({
    type: z.literal("activate"),
    session: PlaybackSessionSchema,
    command: PlaybackCommandSchema.nullable(),
  }),
  /** This connection no longer plays: stop the audio. */
  z.object({
    type: z.literal("deactivate"),
  }),
  /** A command for this connection to run: it plays, or the command names its device. */
  z.object({
    type: z.literal("command"),
    command: PlaybackCommandSchema,
  }),
  /** The account's library changed and is now at this revision: pull the changes. */
  z.object({
    type: z.literal("library"),
    revision: z.int().nonnegative(),
  }),
  /** The account's imports moved on: read them again. */
  z.object({
    type: z.literal("jobs"),
  }),
  z.object({
    type: z.literal("result"),
    commandId: CommandIdSchema,
    error: z.enum(["no_active_device", "unknown_device", "not_playable"]).nullable(),
  }),
]);

/** A command or transfer from outside a connection, such as the CLI or an MCP agent. */
export const PlaybackControlRequestSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("command"),
    command: PlaybackCommandSchema,
    /** Where to play when no device plays; defaults to the device that played last. */
    deviceId: DeviceIdSchema.optional(),
  }),
  z.object({
    type: z.literal("transfer"),
    deviceId: DeviceIdSchema,
    play: z.boolean().optional(),
  }),
]);

export type RepeatMode = z.infer<typeof RepeatModeSchema>;
export type PlaybackQuality = z.infer<typeof PlaybackQualitySchema>;
export type PlaybackDeviceKind = z.infer<typeof PlaybackDeviceKindSchema>;
export type PlaybackState = z.infer<typeof PlaybackStateSchema>;
export type AnchoredPlaybackState = z.infer<typeof AnchoredPlaybackStateSchema>;
export type PlaybackDeviceInfo = z.infer<typeof PlaybackDeviceInfoSchema>;
export type PlaybackDevice = z.infer<typeof PlaybackDeviceSchema>;
export type PlaybackSession = z.infer<typeof PlaybackSessionSchema>;
export type PlaybackCommand = z.infer<typeof PlaybackCommandSchema>;
export type PlaybackClientMessage = z.input<typeof PlaybackClientMessageSchema>;
export type PlaybackServerMessage = z.infer<typeof PlaybackServerMessageSchema>;
export type PlaybackControlRequest = z.infer<typeof PlaybackControlRequestSchema>;
export type PlaybackCommandError = NonNullable<
  Extract<PlaybackServerMessage, { type: "result" }>["error"]
>;

/** The position of an anchored state at a time on the same clock. */
export function playbackPositionMs(state: AnchoredPlaybackState, now: number): number {
  return state.playing
    ? Math.max(0, state.positionMs + Math.max(0, now - state.anchorAt))
    : state.positionMs;
}

/** Anchors a reported state to the hub's clock. */
export function anchorPlaybackState(state: PlaybackState, now: number): AnchoredPlaybackState {
  return {
    ...state,
    anchorAt: now,
  };
}
