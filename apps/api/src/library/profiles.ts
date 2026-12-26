import {
  LibraryProfileCreateRequestSchema,
  LibraryProfileRulesReplaceRequestSchema,
  LibraryProfileUpdateRequestSchema,
  OWNER_PROFILE_SELECTOR,
  ProfileSchema,
  isProfileNameTaken,
  isReservedProfileName,
  projectProfileVisibility,
  type Profile,
  type ProfileVisibilityRule,
  type ProfileVisibilitySubjectType,
  type PublicLibraryEntity,
} from "@streamist/core/library";
import { LIMITS } from "@streamist/core/limits";
import { PROFILE_NAME_MAX_LENGTH, clipLine } from "@streamist/core/text";
import { z } from "zod";

import { uuidV7 } from "../utils.ts";
import type { LibraryDurableObject } from "./durable-object.ts";
import { entitiesByKeys } from "./entities.ts";
import { deletePlaysOfProfile } from "./plays.ts";
import { publicLibrarySnapshot } from "./public-library.ts";
import bumpProfilePolicyRevision from "./queries/profiles/bump-profile-policy-revision.sql";
import countProfiles from "./queries/profiles/count-profiles.sql";
import deleteProfileRules from "./queries/profiles/delete-profile-rules.sql";
import deleteProfile from "./queries/profiles/delete-profile.sql";
import getOwnerProfile from "./queries/profiles/get-owner-profile.sql";
import getProfile from "./queries/profiles/get-profile.sql";
import insertManagedProfile from "./queries/profiles/insert-managed-profile.sql";
import insertOwnerProfile from "./queries/profiles/insert-owner-profile.sql";
import insertProfileRule from "./queries/profiles/insert-profile-rule.sql";
import listAlbumTrackIds from "./queries/profiles/list-album-track-ids.sql";
import listProfileRules from "./queries/profiles/list-profile-rules.sql";
import listProfilesQuery from "./queries/profiles/list-profiles.sql";
import updateProfile from "./queries/profiles/update-profile.sql";
import { fail, limitExceeded, ok } from "./result.ts";
import { entityExists } from "./snapshot.ts";
import { bumpLibraryRevision } from "./store.ts";
import type { LibraryCaller, ProfileRow } from "./types.ts";

const RESERVED_NAME = `"${OWNER_PROFILE_SELECTOR}" names the owner's profile; choose another name`;
const TAKEN_NAME = "Another profile has this name; choose another one";

export function profileFromRow(lib: LibraryDurableObject, row: ProfileRow): Profile {
  return ProfileSchema.parse({
    id: row.profile_id,
    name: row.name,
    kind: row.kind,
    defaultVisibility: row.default_visibility,
    policyRevision: row.policy_revision,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  });
}

export function ensureOwnerProfile(lib: LibraryDurableObject, ownerName = "Owner"): Profile {
  const existing = getOwnerProfile.runSync(lib.sql);
  if (existing) {
    return profileFromRow(lib, existing as ProfileRow);
  }
  const now = Date.now();
  const id = uuidV7();
  const name = clipLine(ownerName, PROFILE_NAME_MAX_LENGTH) || "Owner";
  insertOwnerProfile.runSync(lib.sql, {
    profileId: id,
    name,
    createdAt: now,
    updatedAt: now,
  });
  return ProfileSchema.parse({
    id,
    name,
    kind: "owner",
    defaultVisibility: "visible",
    policyRevision: 0,
    createdAt: new Date(now).toISOString(),
    updatedAt: new Date(now).toISOString(),
  });
}

export function ownerProfiles(lib: LibraryDurableObject, ownerName?: string): Profile[] {
  ensureOwnerProfile(lib, ownerName);
  return listProfilesQuery.runSync(lib.sql).map((row) => profileFromRow(lib, row as ProfileRow));
}

export function requestedProfile(lib: LibraryDurableObject, caller: LibraryCaller): Profile {
  const profiles = ownerProfiles(lib, caller.ownerName);
  const requested = caller.profileId;
  const selected = profiles.find(({ id }) => id === requested);
  if (selected) {
    return selected;
  }
  if (requested) {
    const now = new Date(0).toISOString();
    return ProfileSchema.parse({
      id: requested,
      name: "Unavailable profile",
      kind: "managed",
      defaultVisibility: "hidden",
      policyRevision: 0,
      createdAt: now,
      updatedAt: now,
    });
  }
  return profiles.find(({ kind }) => kind === "owner")!;
}

export function listProfiles(lib: LibraryDurableObject, caller: LibraryCaller) {
  const profiles = ownerProfiles(lib, caller.ownerName);
  const requested = caller.profileId;
  const active =
    profiles.find(({ id }) => id === requested) ?? profiles.find(({ kind }) => kind === "owner")!;
  return ok({ profiles, activeProfileId: active.id });
}

export function createProfile(lib: LibraryDurableObject, caller: LibraryCaller, body: unknown) {
  ensureOwnerProfile(lib, caller.ownerName);
  const parsed = LibraryProfileCreateRequestSchema.safeParse(body);
  if (!parsed.success) {
    return fail(400, "Invalid request", z.treeifyError(parsed.error));
  }
  if (isReservedProfileName(parsed.data.name)) {
    return fail(400, RESERVED_NAME);
  }
  if (isProfileNameTaken(ownerProfiles(lib, caller.ownerName), parsed.data.name)) {
    return fail(409, TAKEN_NAME);
  }
  const count = countProfiles.runSync(lib.sql)?.count ?? 0;
  if (count >= LIMITS.profiles) {
    return limitExceeded(`A library has at most ${String(LIMITS.profiles)} profiles`);
  }
  const now = Date.now();
  const id = uuidV7();
  insertManagedProfile.runSync(lib.sql, {
    profileId: id,
    name: parsed.data.name,
    defaultVisibility: parsed.data.defaultVisibility,
    createdAt: now,
    updatedAt: now,
  });
  return ok(
    profileFromRow(
      lib,
      getProfile.runSync(lib.sql, {
        profileId: id,
      })! as ProfileRow,
    ),
  );
}

export type ProfileOperation =
  | { type: "rules" }
  | { type: "replaceRules"; body: unknown }
  | { type: "update"; body: unknown }
  | { type: "delete" };

export function changeProfile(
  lib: LibraryDurableObject,
  profileId: string,
  operation: ProfileOperation,
) {
  const row = getProfile.runSync(lib.sql, {
    profileId,
  });
  if (!row) {
    return fail(404, "Not found");
  }
  if (operation.type === "rules") {
    const rules = listProfileRules
      .runSync(lib.sql, {
        profileId,
      })
      .map((rule) => ({
        profileId: rule.profile_id,
        subjectType: rule.subject_type as ProfileVisibilitySubjectType,
        subjectId: rule.subject_id,
        effect: rule.effect as "include" | "exclude",
      }));
    return ok({
      rules,
    });
  }
  if (operation.type === "replaceRules") {
    if (row.kind === "owner") {
      return fail(409, "Owner visibility cannot be restricted");
    }
    const parsed = LibraryProfileRulesReplaceRequestSchema.safeParse(operation.body);
    if (!parsed.success) {
      return fail(400, "Invalid request", z.treeifyError(parsed.error));
    }
    const now = Date.now();
    lib.ctx.storage.transactionSync(() => {
      deleteProfileRules.runSync(lib.sql, {
        profileId,
      });
      for (const rule of parsed.data.rules) {
        if (!entityExists(lib, rule.subjectType, rule.subjectId)) {
          continue;
        }
        insertProfileRule.runSync(lib.sql, {
          profileId,
          subjectType: rule.subjectType,
          subjectId: rule.subjectId,
          effect: rule.effect,
          updatedAt: now,
        });
      }
      bumpProfilePolicyRevision.runSync(lib.sql, {
        updatedAt: now,
        profileId,
      });
      bumpLibraryRevision(lib, now);
    });
    return ok({
      profile: profileFromRow(
        lib,
        getProfile.runSync(lib.sql, {
          profileId,
        })! as ProfileRow,
      ),
    });
  }
  if (operation.type === "update") {
    const parsed = LibraryProfileUpdateRequestSchema.safeParse(operation.body);
    if (!parsed.success) {
      return fail(400, "Invalid request", z.treeifyError(parsed.error));
    }
    if (row.kind === "owner" && parsed.data.defaultVisibility === "hidden") {
      return fail(409, "Owner visibility cannot be restricted");
    }
    // A profile that took the name before it was reserved may keep it.
    if (
      row.kind === "managed" &&
      parsed.data.name !== undefined &&
      parsed.data.name !== row.name &&
      isReservedProfileName(parsed.data.name)
    ) {
      return fail(400, RESERVED_NAME);
    }
    // Profiles that shared a name before names were unique may keep it.
    if (
      parsed.data.name !== undefined &&
      parsed.data.name !== row.name &&
      isProfileNameTaken(ownerProfiles(lib), parsed.data.name, profileId)
    ) {
      return fail(409, TAKEN_NAME);
    }
    const name = parsed.data.name ?? row.name;
    const visibility = parsed.data.defaultVisibility ?? row.default_visibility;
    const now = Date.now();
    lib.ctx.storage.transactionSync(() => {
      updateProfile.runSync(lib.sql, {
        name,
        defaultVisibility: visibility,
        updatedAt: now,
        profileId,
      });
      if (visibility !== row.default_visibility) {
        bumpLibraryRevision(lib, now);
      }
    });
    return ok(
      profileFromRow(
        lib,
        getProfile.runSync(lib.sql, {
          profileId,
        })! as ProfileRow,
      ),
    );
  }
  if (row.kind === "owner") {
    return fail(409, "Owner profile cannot be deleted");
  }
  lib.ctx.storage.transactionSync(() => {
    deleteProfile.runSync(lib.sql, {
      profileId,
    });
    deletePlaysOfProfile(lib, profileId);
    bumpLibraryRevision(lib);
  });
  return ok(null);
}

export function profileRules(
  lib: LibraryDurableObject,
  profileId: string,
): ProfileVisibilityRule[] {
  return listProfileRules
    .runSync(lib.sql, {
      profileId,
    })
    .map((row) => ({
      profileId: row.profile_id,
      subjectType: row.subject_type as ProfileVisibilitySubjectType,
      subjectId: row.subject_id,
      effect: row.effect as "include" | "exclude",
    })) as ProfileVisibilityRule[];
}

/** The tracks of the albums that each managed profile sees, by the profile's ID. */
export function visibleAlbumTracks(
  lib: LibraryDurableObject,
  albumIds: readonly string[],
): Map<string, Set<string>> {
  const profiles = ownerProfiles(lib).filter(({ kind }) => kind === "managed");
  if (profiles.length === 0) {
    return new Map();
  }
  const trackIds = albumIds.flatMap((albumId) =>
    listAlbumTrackIds.runSync(lib.sql, { albumId }).map(({ id }) => id),
  );
  const entities = entitiesByKeys(lib, [
    ...albumIds.map((entityId) => ({
      entityType: "album" as const,
      entityId,
    })),
    ...trackIds.map((entityId) => ({
      entityType: "track" as const,
      entityId,
    })),
  ]);
  const tracks = entities.filter((entity) => entity.entityType === "track");
  const albumTagIds = new Map(
    entities.flatMap((entity) =>
      entity.entityType === "album" ? [[entity.id, entity.tagIds] as const] : [],
    ),
  );
  return new Map(
    profiles.map((profile) => [
      profile.id,
      projectProfileVisibility({
        defaultVisibility: profile.defaultVisibility,
        rules: profileRules(lib, profile.id),
        tracks,
        albumTagIds,
        playlistIds: [],
      }).visibleTrackIds,
    ]),
  );
}

/** Hides the tracks of an album that a profile sees now but did not see `before`. */
export function hideRevealedTracks(
  lib: LibraryDurableObject,
  albumId: string,
  before: ReadonlyMap<string, ReadonlySet<string>>,
): void {
  const updatedAt = Date.now();
  for (const [profileId, trackIds] of visibleAlbumTracks(lib, [albumId])) {
    for (const subjectId of trackIds) {
      if (!before.get(profileId)?.has(subjectId)) {
        // Such a track has no rule of its own, which would have decided before and after alike.
        insertProfileRule.runSync(lib.sql, {
          profileId,
          subjectType: "track",
          subjectId,
          effect: "exclude",
          updatedAt,
        });
      }
    }
  }
}

export function projectedLibrary(
  lib: LibraryDurableObject,
  profile: Profile,
): PublicLibraryEntity[] {
  const { entities } = publicLibrarySnapshot(lib);
  if (profile.kind === "owner") {
    return entities;
  }
  const tracks = entities.filter((entity) => entity.entityType === "track");
  const albums = entities.filter((entity) => entity.entityType === "album");
  const { visibleTrackIds, visibleAlbumIds, visiblePlaylistIds } = projectProfileVisibility({
    defaultVisibility: profile.defaultVisibility,
    rules: profileRules(lib, profile.id),
    tracks,
    albumIds: albums.map(({ id }) => id),
    albumTagIds: new Map(albums.map((album) => [album.id, album.tagIds])),
    playlistIds: entities.filter((entity) => entity.entityType === "playlist").map(({ id }) => id),
  });
  // Album and artist rows are derived navigation. Do not expose an empty
  // collection after track-level overrides remove its final visible track.
  const visibleArtistIds = new Set<string>();
  for (const track of tracks) {
    if (visibleTrackIds.has(track.id)) {
      for (const credit of track.credits) {
        visibleArtistIds.add(credit.artistId);
      }
    }
  }
  for (const entity of entities) {
    if (entity.entityType === "album" && visibleAlbumIds.has(entity.id)) {
      for (const credit of entity.credits) {
        visibleArtistIds.add(credit.artistId);
      }
    }
  }
  // Name only the tags that something visible carries.
  const visibleTagIds = new Set<string>();
  for (const entity of entities) {
    if (
      (entity.entityType === "track" && visibleTrackIds.has(entity.id)) ||
      (entity.entityType === "album" && visibleAlbumIds.has(entity.id))
    ) {
      for (const tagId of entity.tagIds) {
        visibleTagIds.add(tagId);
      }
    }
  }
  const ownerVisible = (owner: { type: "album" | "artist" | "playlist"; id: string }) =>
    owner.type === "album"
      ? visibleAlbumIds.has(owner.id)
      : owner.type === "artist"
        ? visibleArtistIds.has(owner.id)
        : visiblePlaylistIds.has(owner.id);
  const projected: PublicLibraryEntity[] = [];
  for (const entity of entities) {
    if (entity.entityType === "track" && visibleTrackIds.has(entity.id)) {
      projected.push(entity);
    } else if (entity.entityType === "album" && visibleAlbumIds.has(entity.id)) {
      projected.push(entity);
    } else if (entity.entityType === "artist" && visibleArtistIds.has(entity.id)) {
      projected.push(entity);
    } else if (entity.entityType === "playlist" && visiblePlaylistIds.has(entity.id)) {
      projected.push({
        ...entity,
        entries: entity.entries.filter(({ trackId }) => visibleTrackIds.has(trackId)),
      });
    } else if (entity.entityType === "image" && ownerVisible(entity.owner)) {
      projected.push(entity);
    } else if (entity.entityType === "attachment" && visibleAlbumIds.has(entity.albumId)) {
      projected.push(entity);
    } else if (entity.entityType === "tag" && visibleTagIds.has(entity.id)) {
      projected.push(entity);
    }
  }
  return projected;
}
