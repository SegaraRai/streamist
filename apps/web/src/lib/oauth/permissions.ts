import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";

/** What each OAuth scope lets an app do, as the consent screen and Settings describe it. */
export const permissions: Record<
  string,
  { label: MessageDescriptor; description: MessageDescriptor }
> = {
  "account:read": {
    label: msg`See your account`,
    description: msg`Your display name, signed-in devices, and passkeys.`,
  },
  "account:write": {
    label: msg`Manage your account`,
    description: msg`Change your profile, sign out devices, and manage passkeys.`,
  },
  "library:read": {
    label: msg`Read your library`,
    description: msg`Albums, tracks, playlists, tags, profiles, and import history.`,
  },
  "library:write": {
    label: msg`Edit your library`,
    description: msg`Change metadata, playlists, and profiles, and delete music.`,
  },
  uploads: {
    label: msg`Upload files`,
    description: msg`Import music and images into your library.`,
  },
  playback: {
    label: msg`Control playback`,
    description: msg`See which devices are playing and control what they play.`,
  },
};
