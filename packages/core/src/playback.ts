import { z } from "zod";

import {
  DeviceIdSchema,
  AudioVariantIdSchema,
  TimestampSchema,
  TrackIdSchema,
} from "./primitives.ts";

export const RepeatModeSchema = z.enum(["off", "all", "one"]);
export const PlaybackQualitySchema = z.enum(["auto", "low", "high"]);

export const PlaybackStateSchema = z.object({
  currentTrackId: TrackIdSchema.nullable(),
  queueIds: z.array(TrackIdSchema).max(10_000),
  positionMs: z.int().nonnegative(),
  playing: z.boolean(),
  volume: z.number().min(0).max(1),
  repeat: RepeatModeSchema,
  shuffled: z.boolean(),
  quality: PlaybackQualitySchema,
  selectedVariantId: AudioVariantIdSchema.nullable(),
});

const PlaybackMessageMetadataSchema = z.object({
  schemaVersion: z.literal(1),
  deviceId: DeviceIdSchema,
  sequence: z.int().nonnegative(),
  sentAt: TimestampSchema,
});

export const PlaybackMessageSchema = z.discriminatedUnion("type", [
  PlaybackMessageMetadataSchema.extend({
    type: z.literal("hello"),
    sessionId: z.string().trim().min(1).max(128),
  }),
  PlaybackMessageMetadataSchema.extend({
    type: z.literal("state"),
    state: PlaybackStateSchema,
  }),
  PlaybackMessageMetadataSchema.extend({
    type: z.literal("requestState"),
  }),
]);

export type RepeatMode = z.infer<typeof RepeatModeSchema>;
export type PlaybackQuality = z.infer<typeof PlaybackQualitySchema>;
export type PlaybackState = z.infer<typeof PlaybackStateSchema>;
export type PlaybackMessage = z.infer<typeof PlaybackMessageSchema>;

export function isNewerPlaybackMessage(
  message: PlaybackMessage,
  lastSequenceByDevice: ReadonlyMap<string, number>,
): boolean {
  return message.sequence > (lastSequenceByDevice.get(message.deviceId) ?? -1);
}
