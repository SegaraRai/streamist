import { z } from "zod";

import { AlbumIdSchema, PlaylistIdSchema, TagIdSchema, TrackIdSchema } from "../primitives.ts";
import { lineInput, PROFILE_NAME_MAX_LENGTH } from "../text/text.ts";

/** Any UUID: profiles were given random ones before they got UUIDv7 as entities have. */
export const ProfileIdSchema = z.uuid();

export const ProfileKindSchema = z.enum(["owner", "managed"]);

export const ProfileDefaultVisibilitySchema = z.enum(["visible", "hidden"]);

export const ProfileVisibilityEffectSchema = z
  .enum(["include", "exclude"])
  .describe("include shows the subject although the default hides it; exclude hides it.");

export const ProfileVisibilitySubjectSchema = z.discriminatedUnion("subjectType", [
  z.object({
    subjectType: z.literal("album"),
    subjectId: AlbumIdSchema,
  }),
  z.object({
    subjectType: z.literal("track"),
    subjectId: TrackIdSchema,
  }),
  z.object({
    subjectType: z.literal("playlist"),
    subjectId: PlaylistIdSchema,
  }),
  z.object({
    subjectType: z.literal("tag"),
    subjectId: TagIdSchema,
  }),
]);

export type ProfileVisibilitySubjectType = ProfileVisibilitySubject["subjectType"];

export const ProfileSchema = z.object({
  id: ProfileIdSchema,
  name: z.string().trim().min(1).max(PROFILE_NAME_MAX_LENGTH),
  kind: ProfileKindSchema,
  defaultVisibility: ProfileDefaultVisibilitySchema,
  policyRevision: z.int().nonnegative(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});

export const ProfileVisibilityRuleSchema = ProfileVisibilitySubjectSchema.and(
  z.object({
    profileId: ProfileIdSchema,
    effect: ProfileVisibilityEffectSchema,
  }),
);

export const LibraryProfileCreateRequestSchema = z.object({
  name: lineInput(PROFILE_NAME_MAX_LENGTH),
  defaultVisibility: ProfileDefaultVisibilitySchema,
});

export const LibraryProfileUpdateRequestSchema = z
  .object({
    name: lineInput(PROFILE_NAME_MAX_LENGTH).optional(),
    defaultVisibility: ProfileDefaultVisibilitySchema.optional(),
  })
  .refine((patch) => Object.keys(patch).length > 0, "Patch cannot be empty");

export const LibraryProfileRulesReplaceRequestSchema = z.object({
  rules: z
    .array(
      ProfileVisibilitySubjectSchema.and(
        z.object({
          effect: ProfileVisibilityEffectSchema,
        }),
      ),
    )
    .max(20_000),
});

export const ProfilesResponseSchema = z.object({
  profiles: z.array(ProfileSchema),
  activeProfileId: ProfileIdSchema,
});

export type Profile = z.infer<typeof ProfileSchema>;

/** The word that names the owner's profile wherever a profile is chosen by name. */
export const OWNER_PROFILE_SELECTOR = "owner";

/**
 * Whether a managed profile may not take `name`: the word that names the owner's profile, in any
 * case, would name two profiles at once.
 */
export function isReservedProfileName(name: string): boolean {
  return name.trim().toLocaleLowerCase() === OWNER_PROFILE_SELECTOR;
}

/**
 * Whether another profile than `exceptId` has `name`, ignoring case: a name chooses a profile in
 * the CLI and the agent tools, so no two may share one.
 */
export function isProfileNameTaken(
  profiles: readonly Pick<Profile, "id" | "name">[],
  name: string,
  exceptId?: string,
): boolean {
  const wanted = name.trim().toLocaleLowerCase();
  return profiles.some(
    ({ id, name: other }) => id !== exceptId && other.trim().toLocaleLowerCase() === wanted,
  );
}

/**
 * The profile that `selector` names: `owner`, a profile ID, or a name, matched exactly or else
 * ignoring case. A name that several profiles share names none of them.
 */
export function selectProfile(
  profiles: readonly Profile[],
  selector: string,
): { profile: Profile } | { error: "not_found" | "ambiguous" } {
  const wanted = selector.trim();
  if (wanted === OWNER_PROFILE_SELECTOR) {
    const owner = profiles.find(({ kind }) => kind === "owner");
    if (!owner) {
      return {
        error: "not_found",
      };
    }
    return {
      profile: owner,
    };
  }
  const byId = profiles.find(({ id }) => id === wanted);
  if (byId) {
    return {
      profile: byId,
    };
  }
  for (const matches of [
    (name: string) => name === wanted,
    (name: string) => name.toLocaleLowerCase() === wanted.toLocaleLowerCase(),
  ]) {
    const found = profiles.filter(({ name }) => matches(name));
    if (found.length === 1) {
      return {
        profile: found[0]!,
      };
    }
    if (found.length > 1) {
      return {
        error: "ambiguous",
      };
    }
  }
  return {
    error: "not_found",
  };
}

export type ProfileVisibilityRule = z.infer<typeof ProfileVisibilityRuleSchema>;

export type ProfileVisibilitySubject = z.infer<typeof ProfileVisibilitySubjectSchema>;

export function effectiveProfileSubjectVisibility(input: {
  defaultVisibility: "visible" | "hidden";
  effect?: "include" | "exclude" | undefined;
}): boolean {
  return input.effect ? input.effect === "include" : input.defaultVisibility === "visible";
}

export function effectiveTrackVisibility(input: {
  defaultVisibility: "visible" | "hidden";
  albumEffect?: "include" | "exclude" | undefined;
  trackEffect?: "include" | "exclude" | undefined;
  tagEffect?: "include" | "exclude" | undefined;
}): boolean {
  return effectiveProfileSubjectVisibility({
    defaultVisibility: input.defaultVisibility,
    effect: input.trackEffect ?? input.albumEffect ?? input.tagEffect,
  });
}

/**
 * The combined effect of the rules on a track's effective tags: any exclusion wins, so a track
 * that matches both an excluded and an included tag stays hidden.
 */
export function effectiveTagRuleEffect(
  tagIds: Iterable<string>,
  effectFor: (tagId: string) => "include" | "exclude" | undefined,
): "include" | "exclude" | undefined {
  let effect: "include" | undefined;
  for (const tagId of tagIds) {
    const candidate = effectFor(tagId);
    if (candidate === "exclude") {
      return "exclude";
    }
    effect ??= candidate;
  }
  return effect;
}

/** The tags that apply to a track: its album's tags followed by its own. */
export function effectiveTrackTagIds(
  track: { tagIds?: readonly string[] | undefined },
  album: { tagIds?: readonly string[] | undefined } | undefined,
): string[] {
  return [...new Set([...(album?.tagIds ?? []), ...(track.tagIds ?? [])])];
}

export function albumIdsWithVisibleTracks(
  tracks: Iterable<{ id: string; albumId: string }>,
  visibleTrackIds: ReadonlySet<string>,
): Set<string> {
  return new Set(
    [...tracks].filter(({ id }) => visibleTrackIds.has(id)).map(({ albumId }) => albumId),
  );
}

export interface ProfileVisibilityProjectionInput {
  defaultVisibility: "visible" | "hidden";
  rules: Iterable<{
    subjectType: ProfileVisibilitySubjectType;
    subjectId: string;
    effect: "include" | "exclude";
  }>;
  tracks: Iterable<{ id: string; albumId?: string | null | undefined; tagIds?: readonly string[] }>;
  albumIds?: Iterable<string> | undefined;
  /** Tags of each album, which every track of the album inherits. */
  albumTagIds?: ReadonlyMap<string, readonly string[]> | undefined;
  playlistIds: Iterable<string>;
}

export type ProfileVisibilityReason =
  | "album-shown-by-explicit-track-despite-album-rule"
  | "album-shown-by-explicit-track-despite-profile-default"
  | "album-hidden-without-visible-tracks-despite-album-rule"
  | "album-hidden-without-visible-tracks-despite-profile-default"
  | "track-shown-by-album-rule-despite-profile-default"
  | "track-hidden-by-album-rule-despite-profile-default"
  | "track-shown-by-tag-rule-despite-profile-default"
  | "track-hidden-by-tag-rule-despite-profile-default";

export interface ProfileVisibilityProjection {
  visibleTrackIds: Set<string>;
  visibleAlbumIds: Set<string>;
  visiblePlaylistIds: Set<string>;
  visibilityReasons: Map<string, ProfileVisibilityReason>;
}

export function projectProfileVisibility(
  input: ProfileVisibilityProjectionInput,
): ProfileVisibilityProjection {
  const effects = new Map(
    [...input.rules].map((rule) => [`${rule.subjectType}:${rule.subjectId}`, rule.effect] as const),
  );
  const tracks = [...input.tracks];
  const tagEffect = (track: (typeof tracks)[number]) =>
    effectiveTagRuleEffect(
      effectiveTrackTagIds(track, {
        tagIds: track.albumId ? input.albumTagIds?.get(track.albumId) : undefined,
      }),
      (tagId) => effects.get(`tag:${tagId}`),
    );
  const tagEffects = new Map(tracks.map((track) => [track.id, tagEffect(track)] as const));
  const visibleTrackIds = new Set(
    tracks
      .filter((track) =>
        effectiveTrackVisibility({
          defaultVisibility: input.defaultVisibility,
          trackEffect: effects.get(`track:${track.id}`),
          albumEffect: track.albumId ? effects.get(`album:${track.albumId}`) : undefined,
          tagEffect: tagEffects.get(track.id),
        }),
      )
      .map(({ id }) => id),
  );
  const visibleAlbumIds = albumIdsWithVisibleTracks(
    tracks.flatMap((track) => (track.albumId ? [{ id: track.id, albumId: track.albumId }] : [])),
    visibleTrackIds,
  );
  const visiblePlaylistIds = new Set(
    [...input.playlistIds].filter((id) =>
      effectiveProfileSubjectVisibility({
        defaultVisibility: input.defaultVisibility,
        effect: effects.get(`playlist:${id}`),
      }),
    ),
  );
  const visibilityReasons = new Map<string, ProfileVisibilityReason>();
  for (const track of tracks) {
    const trackEffect = effects.get(`track:${track.id}`);
    const albumEffect = track.albumId ? effects.get(`album:${track.albumId}`) : undefined;
    if (
      !trackEffect &&
      albumEffect === "include" &&
      input.defaultVisibility === "hidden" &&
      visibleTrackIds.has(track.id)
    ) {
      visibilityReasons.set(
        `track:${track.id}`,
        "track-shown-by-album-rule-despite-profile-default",
      );
    }
    if (
      !trackEffect &&
      albumEffect === "exclude" &&
      input.defaultVisibility === "visible" &&
      !visibleTrackIds.has(track.id)
    ) {
      visibilityReasons.set(
        `track:${track.id}`,
        "track-hidden-by-album-rule-despite-profile-default",
      );
    }
    const trackTagEffect = tagEffects.get(track.id);
    if (!trackEffect && !albumEffect && trackTagEffect) {
      if (trackTagEffect === "include" && input.defaultVisibility === "hidden") {
        visibilityReasons.set(
          `track:${track.id}`,
          "track-shown-by-tag-rule-despite-profile-default",
        );
      } else if (trackTagEffect === "exclude" && input.defaultVisibility === "visible") {
        visibilityReasons.set(
          `track:${track.id}`,
          "track-hidden-by-tag-rule-despite-profile-default",
        );
      }
    }
  }
  const albumIds = new Set([
    ...(input.albumIds ?? []),
    ...tracks.flatMap((track) => (track.albumId ? [track.albumId] : [])),
  ]);
  const albumIdsWithExplicitlyVisibleTracks = new Set(
    tracks.flatMap((track) =>
      track.albumId && effects.get(`track:${track.id}`) === "include" ? [track.albumId] : [],
    ),
  );
  for (const albumId of albumIds) {
    const albumEffect = effects.get(`album:${albumId}`);
    const visible = visibleAlbumIds.has(albumId);
    const hasExplicitlyVisibleTrack = albumIdsWithExplicitlyVisibleTracks.has(albumId);
    if (visible && hasExplicitlyVisibleTrack && albumEffect === "exclude") {
      visibilityReasons.set(`album:${albumId}`, "album-shown-by-explicit-track-despite-album-rule");
    } else if (
      visible &&
      hasExplicitlyVisibleTrack &&
      !albumEffect &&
      input.defaultVisibility === "hidden"
    ) {
      visibilityReasons.set(
        `album:${albumId}`,
        "album-shown-by-explicit-track-despite-profile-default",
      );
    } else if (!visible && albumEffect === "include") {
      visibilityReasons.set(
        `album:${albumId}`,
        "album-hidden-without-visible-tracks-despite-album-rule",
      );
    } else if (!visible && !albumEffect && input.defaultVisibility === "visible") {
      visibilityReasons.set(
        `album:${albumId}`,
        "album-hidden-without-visible-tracks-despite-profile-default",
      );
    }
  }
  return {
    visibleTrackIds,
    visibleAlbumIds,
    visiblePlaylistIds,
    visibilityReasons,
  };
}
