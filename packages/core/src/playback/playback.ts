import { z } from "zod";

import { LIMITS } from "../limits.ts";
import { DeviceIdSchema, TrackIdSchema, CLIENT_ID_MAX_LENGTH } from "../primitives.ts";
import { lineInput, DEVICE_NAME_MAX_LENGTH } from "../text/text.ts";
import { PlaybackContextSchema } from "./play-queue.ts";
import { PlaybackQueueSchema } from "./shared-queue.ts";

/** Default normalized volume (1.0) before a user adjusts it. */
export const DEFAULT_VOLUME = 1;

export const PLAYBACK_HISTORY_LIMIT = 50;

/*
 * Playback control across an account's devices. Every open client connects to the account's
 * playback hub; one connection plays and the others are remotes. Remotes send commands, the hub
 * forwards them to the playing connection, and only that connection reports the playback state.
 */

export const RepeatModeSchema = z.enum(["off", "all", "one"]);

export type RepeatMode = z.infer<typeof RepeatModeSchema>;

export const PlaybackDeviceKindSchema = z.enum(["web", "windows", "android", "cli"]);

export type PlaybackDeviceKind = z.infer<typeof PlaybackDeviceKindSchema>;

/** Shared playback state synchronized across devices (quality and volume remain per-device). */
const PlaybackStateSchema = z.object({
  queue: PlaybackQueueSchema,
  playing: z.boolean(),
  /** Track position in milliseconds at `anchorAt`; advances with elapsed time while `playing` is true. */
  positionMs: z.int().nonnegative(),
  repeat: RepeatModeSchema,
  shuffled: z.boolean(),
});

export type PlaybackState = z.infer<typeof PlaybackStateSchema>;

/** Shared playback state anchored to the hub's server timestamp. */
const AnchoredPlaybackStateSchema = PlaybackStateSchema.extend({
  /** Milliseconds since the epoch on the hub's clock. */
  anchorAt: z.int().nonnegative(),
});

export type AnchoredPlaybackState = z.infer<typeof AnchoredPlaybackStateSchema>;

const VolumeSchema = z.number().min(0).max(1).describe("From 0, silent, to 1, full.");

/** Metadata reported by a client device upon connecting to the hub. */
export const PlaybackDeviceInfoSchema = z.object({
  deviceId: DeviceIdSchema,
  name: z.string().trim().min(1).max(DEVICE_NAME_MAX_LENGTH),
  kind: PlaybackDeviceKindSchema,
  /** False for a client that only controls, such as the CLI. */
  canPlay: z.boolean(),
  volume: VolumeSchema.nullable(),
});

export type PlaybackDeviceInfo = z.infer<typeof PlaybackDeviceInfoSchema>;

/** Connected device summary (multiple tabs/connections with the same `deviceId` collapse into one entry). */
export const PlaybackDeviceSchema = PlaybackDeviceInfoSchema.extend({
  /** True if this device is currently the active non-dormant player. */
  active: z.boolean(),
});

export type PlaybackDevice = z.infer<typeof PlaybackDeviceSchema>;

export const PlaybackSummarySchema = z.object({
  currentTrackId: TrackIdSchema.nullable(),
  playing: z.boolean(),
  revision: z.int().nonnegative(),
  trackIds: z.array(TrackIdSchema).max(PLAYBACK_HISTORY_LIMIT + 1),
});

export type PlaybackSummary = z.infer<typeof PlaybackSummarySchema>;

export const PlaybackSessionSchema = z.object({
  /** Monotonically increasing session revision counter. */
  revision: z.int().nonnegative(),
  /** Currently active player device ID (retained during reconnect grace). */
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
  /** Connection ID of the active player, or null while reconnecting. */
  activeConnectionId: z.string().nullable(),
  /** Last active player device ID, used as fallback target when idle. */
  lastActiveDeviceId: DeviceIdSchema.nullable(),
  /** Hub timestamp when playback was paused; omitted while playing. */
  pausedAt: z.int().nonnegative().optional(),
  /**
   * True once playback has been paused past `PAUSED_PLAYER_MILLIS`: other devices stop displaying
   * or controlling this player and handle local playback commands themselves.
   */
  dormant: z.boolean().optional(),
  state: AnchoredPlaybackStateSchema.nullable(),
});

export type PlaybackSession = z.infer<typeof PlaybackSessionSchema>;

const QueueSchema = z.array(TrackIdSchema).max(LIMITS.playlistTracks);

/** Stable queue entry ID so remote edits never target the wrong track after queue changes. */
const QueueEntryIdSchema = z
  .int()
  .nonnegative()
  .describe("A queue entry's entryId, as get_playback_queue lists it.");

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
    restart: z
      .boolean()
      .optional()
      .describe(
        "false: go to the previous track even when the current one is past its first seconds, instead of restarting it.",
      ),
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

export type PlaybackCommand = z.infer<typeof PlaybackCommandSchema>;

const CommandIdSchema = z.string().min(1).max(CLIENT_ID_MAX_LENGTH);

const DeviceNameInputSchema = lineInput(DEVICE_NAME_MAX_LENGTH);

/** Messages a client sends to the hub. */
export const PlaybackClientMessageSchema = z.discriminatedUnion("type", [
  /** Initial handshake message registering the connection's device identity. */
  z.object({
    type: z.literal("hello"),
    device: PlaybackDeviceInfoSchema.extend({
      name: DeviceNameInputSchema,
    }),
    /** Previous connection ID being replaced after a network drop, enabling immediate ownership handover. */
    previousConnectionId: z.string().max(CLIENT_ID_MAX_LENGTH).optional(),
  }),
  /** The device's name or volume changed. */
  z.object({
    type: z.literal("device"),
    name: DeviceNameInputSchema.optional(),
    volume: VolumeSchema.optional(),
  }),
  /** Signals that this connection gained foreground focus (making it the preferred tab for its device). */
  z.object({
    type: z.literal("focus"),
  }),
  /**
   * Playback state report from a connection. Ignored from non-active connections unless
   * `claim: true` is set while no other connection is actively playing.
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
    /** Optional expected session revision for optimistic concurrency; the hub ignores the transfer if the session changed. */
    revision: z.int().nonnegative().optional(),
  }),
]);

export type PlaybackClientMessage = z.input<typeof PlaybackClientMessageSchema>;

/** Tells clients what to read again, as it changed on the server. */
export const ChangeNoticeSchema = z.discriminatedUnion("type", [
  /** The library advanced to `revision`. */
  z.object({
    type: z.literal("library"),
    revision: z.int().nonnegative(),
  }),
  /** The state of an import or repair job changed. */
  z.object({
    type: z.literal("jobs"),
  }),
  /**
   * Something of the account besides its library changed: its name or language, profiles, policy,
   * sign-ins, trash, or erased history. These change rarely, so clients read all that they show.
   */
  z.object({
    type: z.literal("account"),
  }),
]);

export type ChangeNotice = z.infer<typeof ChangeNoticeSchema>;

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
  /** Grants playback ownership to this connection; client should load `session` and execute `command` if present. */
  z.object({
    type: z.literal("activate"),
    session: PlaybackSessionSchema,
    command: PlaybackCommandSchema.nullable(),
  }),
  /** Revokes playback ownership from this connection; client should stop local audio output. */
  z.object({
    type: z.literal("deactivate"),
  }),
  /** Forwarded playback command for the active player or named target device. */
  z.object({
    type: z.literal("command"),
    command: PlaybackCommandSchema,
  }),
  ChangeNoticeSchema,
  z.object({
    type: z.literal("result"),
    commandId: CommandIdSchema,
    error: z.enum(["no_active_device", "unknown_device", "not_playable"]).nullable(),
  }),
]);

export type PlaybackServerMessage = z.infer<typeof PlaybackServerMessageSchema>;

export type PlaybackCommandError = NonNullable<
  Extract<PlaybackServerMessage, { type: "result" }>["error"]
>;

/** A command or transfer from outside a connection, such as the CLI or an MCP agent. */
export const PlaybackControlRequestSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("command"),
    command: PlaybackCommandSchema,
    /** Target device ID when idle; defaults to `lastActiveDeviceId`. */
    deviceId: DeviceIdSchema.optional(),
  }),
  z.object({
    type: z.literal("transfer"),
    deviceId: DeviceIdSchema,
    play: z.boolean().optional(),
  }),
]);

export type PlaybackControlRequest = z.infer<typeof PlaybackControlRequestSchema>;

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
