import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import type { PlaybackFailure } from "@streamist/player";

/** User-facing error messages for each playback failure kind. */
export const failureMessages: Record<PlaybackFailure, MessageDescriptor> = {
  unplayable: msg`This track could not be played.`,
  unreachable: msg`The playing device could not be reached.`,
  inactive: msg`No device is playing.`,
};
