import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import type { TokenScope } from "@streamist/core";

interface Permission {
  label: MessageDescriptor;
  description: MessageDescriptor;
}

const tokenPermissions: Record<TokenScope, Permission> = {
  "account:write": {
    label: msg`Edit your account details`,
    description: msg`Change your display name and language.`,
  },
  "library:read": {
    label: msg`Read your library`,
    description: msg`Albums, tracks, playlists, tags, profiles, and import history.`,
  },
  "library:write": {
    label: msg`Edit your library`,
    description: msg`Change metadata, playlists, and profiles, and delete music.`,
  },
  playback: {
    label: msg`Control playback`,
    description: msg`See which devices are playing and control what they play.`,
  },
  "signins:read": {
    label: msg`See where you are signed in`,
    description: msg`Signed-in browsers, connected apps, and the names of your passkeys.`,
  },
  "signins:write": {
    label: msg`Manage where you are signed in`,
    description: msg`Sign out browsers, and rename or disconnect connected apps. Passkeys cannot be changed.`,
  },
  "members:read": {
    label: msg`See members`,
    description: msg`Who uses this Streamist, and its open invitation links.`,
  },
  "members:write": {
    label: msg`Invite members`,
    description: msg`Create and revoke invitation links.`,
  },
  uploads: {
    label: msg`Upload files`,
    description: msg`Import music and images into your library.`,
  },
};

/**
 * What each OAuth scope lets an app do, as the consent screen and Settings describe it. Looked up
 * by what the server answers, which may name a scope this client does not know.
 */
export const permissions: Record<string, Permission | undefined> = tokenPermissions;
