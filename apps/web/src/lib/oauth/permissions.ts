import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import type { TokenScope } from "@streamist/core/scopes";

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
  "history:read": {
    label: msg`See your playback history`,
    description: msg`What you played, when, and on which device.`,
  },
  "signins:read": {
    label: msg`See sign-ins`,
    description: msg`Signed-in browsers, connected apps, and the names of your passkeys.`,
  },
  "signins:write": {
    label: msg`Manage sign-ins`,
    description: msg`Sign out browsers, and rename or disconnect apps. Passkeys cannot be changed.`,
  },
  "members:read": {
    label: msg`See members`,
    description: msg`Who uses this Streamist, and its open invitations.`,
  },
  "members:write": {
    label: msg`Invite members`,
    description: msg`Create and revoke invitation links, and back up this Streamist.`,
  },
  uploads: {
    label: msg`Upload files`,
    description: msg`Import music and images into your library.`,
  },
};

/**
 * Human-readable labels and descriptions for OAuth scopes shown on the consent screen and in
 * Settings. Keyed by raw scope string because the server may return scopes unknown to this client.
 */
export const permissions: Record<string, Permission | undefined> = tokenPermissions;

/** Summary of granted abilities within a single account area. */
export interface GrantArea {
  id: "library" | "playback" | "members" | "signins" | "account";
  label: MessageDescriptor;
  abilities: MessageDescriptor[];
}

const AREAS: readonly {
  id: GrantArea["id"];
  label: MessageDescriptor;
  abilities: readonly [string, MessageDescriptor][];
}[] = [
  {
    id: "library",
    label: msg`Library`,
    abilities: [
      ["library:read", msg`Read`],
      ["library:write", msg`Edit`],
      ["uploads", msg`Upload`],
    ],
  },
  {
    id: "playback",
    label: msg`Playback`,
    abilities: [
      ["playback", msg`Control`],
      ["history:read", msg`See history`],
    ],
  },
  {
    id: "members",
    label: msg`Members`,
    abilities: [
      ["members:read", msg`See`],
      ["members:write", msg`Invite`],
    ],
  },
  {
    id: "signins",
    label: msg`Sign-ins`,
    abilities: [
      ["signins:read", msg`See`],
      ["signins:write", msg`Manage`],
    ],
  },
  {
    id: "account",
    label: msg`Account`,
    abilities: [["account:write", msg`Edit`]],
  },
];

const READ_SCOPES = new Set(["history:read", "library:read", "members:read", "signins:read"]);

/** Groups `scopes` into account areas in canonical order, ignoring unknown scopes. */
export function grantAreas(scopes: readonly string[]): GrantArea[] {
  const held = new Set(scopes);
  return AREAS.flatMap(({ abilities, ...area }) => {
    const granted = abilities.filter(([scope]) => held.has(scope)).map(([, label]) => label);
    return granted.length ? [{ ...area, abilities: granted }] : [];
  });
}

/**
 * Summarizes the breadth of `scopes` as `"full"`, `"read"`, or `"partial"`.
 * Unknown scopes prevent a grant from being classified as `"full"` or `"read"`.
 */
export function grantLevel(
  scopes: readonly string[],
  known: readonly string[] = Object.keys(tokenPermissions),
): "full" | "read" | "partial" {
  if (known.every((scope) => scopes.includes(scope))) {
    return "full";
  }
  return scopes.length > 0 && scopes.every((scope) => READ_SCOPES.has(scope)) ? "read" : "partial";
}
