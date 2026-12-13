import {
  LibraryProfileCreateRequestSchema,
  LibraryProfileRulesReplaceRequestSchema,
  LibraryProfileUpdateRequestSchema,
  ProfileSchema,
  projectProfileVisibility,
  type Profile,
  type ProfileVisibilityRule,
  type ProfileVisibilitySubjectType,
  type PublicLibraryEntity,
} from "@streamist/core";

import { jsonError } from "../utils.ts";
import type { LibraryDurableObject } from "./durable-object.ts";
import { publicLibraryEntities } from "./public-library.ts";
import { entityExists } from "./snapshot.ts";
import { bumpLibraryRevision } from "./store.ts";
import type { ProfileRow } from "./types.ts";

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
  const existing = [
    ...lib.sql.exec<ProfileRow>("SELECT * FROM profiles WHERE kind = 'owner' LIMIT 1"),
  ][0];
  if (existing) {
    return profileFromRow(lib, existing);
  }
  const now = Date.now();
  const id = crypto.randomUUID();
  lib.sql.exec(
    `INSERT INTO profiles(
       profile_id, name, kind, default_visibility, policy_revision, created_at, updated_at
     ) VALUES (?, ?, 'owner', 'visible', 0, ?, ?)`,
    id,
    ownerName.trim().slice(0, 80) || "Owner",
    now,
    now,
  );
  return ProfileSchema.parse({
    id,
    name: ownerName.trim().slice(0, 80) || "Owner",
    kind: "owner",
    defaultVisibility: "visible",
    policyRevision: 0,
    createdAt: new Date(now).toISOString(),
    updatedAt: new Date(now).toISOString(),
  });
}

export function ownerProfiles(lib: LibraryDurableObject, ownerName?: string): Profile[] {
  ensureOwnerProfile(lib, ownerName);
  return [...lib.sql.exec<ProfileRow>("SELECT * FROM profiles ORDER BY kind, created_at")].map(
    (row) => profileFromRow(lib, row),
  );
}

export function requestedProfile(
  lib: LibraryDurableObject,
  request: Request,
  ownerName?: string,
): Profile {
  const profiles = ownerProfiles(lib, ownerName);
  const requested = request.headers.get("x-streamist-profile");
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

export function listProfiles(lib: LibraryDurableObject, request: Request, url: URL): Response {
  const profiles = ownerProfiles(lib, url.searchParams.get("ownerName") ?? undefined);
  const requested = request.headers.get("x-streamist-profile");
  const active =
    profiles.find(({ id }) => id === requested) ?? profiles.find(({ kind }) => kind === "owner")!;
  return Response.json({ ok: true, data: { profiles, activeProfileId: active.id } });
}

export async function createProfile(
  lib: LibraryDurableObject,
  request: Request,
  url: URL,
): Promise<Response> {
  ensureOwnerProfile(lib, url.searchParams.get("ownerName") ?? undefined);
  const parsed = LibraryProfileCreateRequestSchema.safeParse(await request.json());
  if (!parsed.success) {
    return Response.json({ error: parsed.error.flatten() }, { status: 400 });
  }
  const now = Date.now();
  const id = crypto.randomUUID();
  lib.sql.exec(
    `INSERT INTO profiles(
       profile_id, name, kind, default_visibility, policy_revision, created_at, updated_at
     ) VALUES (?, ?, 'managed', ?, 0, ?, ?)`,
    id,
    parsed.data.name,
    parsed.data.defaultVisibility,
    now,
    now,
  );
  return Response.json(
    {
      ok: true,
      data: profileFromRow(
        lib,
        [...lib.sql.exec<ProfileRow>("SELECT * FROM profiles WHERE profile_id = ?", id)][0]!,
      ),
    },
    { status: 201 },
  );
}

export async function handleProfileRequest(
  lib: LibraryDurableObject,
  request: Request,
  url: URL,
): Promise<Response> {
  const parts = url.pathname.split("/").filter(Boolean);
  const profileId = parts[1];
  const row = [
    ...lib.sql.exec<ProfileRow>("SELECT * FROM profiles WHERE profile_id = ?", profileId),
  ][0];
  if (!row) {
    return jsonError("Not found", 404);
  }
  if (request.method === "GET" && parts.length === 3 && parts[2] === "rules") {
    const rules = [
      ...lib.sql.exec<{
        profile_id: string;
        subject_type: ProfileVisibilitySubjectType;
        subject_id: string;
        effect: "include" | "exclude";
      }>(
        "SELECT profile_id, subject_type, subject_id, effect FROM profile_visibility_rules WHERE profile_id = ? ORDER BY subject_type, subject_id",
        profileId,
      ),
    ].map((rule) => ({
      profileId: rule.profile_id,
      subjectType: rule.subject_type,
      subjectId: rule.subject_id,
      effect: rule.effect,
    }));
    return Response.json({ ok: true, data: { rules } });
  }
  if (request.method === "PUT" && parts.length === 3 && parts[2] === "rules") {
    if (row.kind === "owner") {
      return jsonError("Owner visibility cannot be restricted", 409);
    }
    const parsed = LibraryProfileRulesReplaceRequestSchema.safeParse(await request.json());
    if (!parsed.success) {
      return Response.json({ error: parsed.error.flatten() }, { status: 400 });
    }
    const now = Date.now();
    lib.ctx.storage.transactionSync(() => {
      lib.sql.exec("DELETE FROM profile_visibility_rules WHERE profile_id = ?", profileId);
      for (const rule of parsed.data.rules) {
        if (!entityExists(lib, rule.subjectType, rule.subjectId)) {
          continue;
        }
        lib.sql.exec(
          "INSERT INTO profile_visibility_rules(profile_id, subject_type, subject_id, effect, updated_at) VALUES (?, ?, ?, ?, ?)",
          profileId,
          rule.subjectType,
          rule.subjectId,
          rule.effect,
          now,
        );
      }
      lib.sql.exec(
        "UPDATE profiles SET policy_revision = policy_revision + 1, updated_at = ? WHERE profile_id = ?",
        now,
        profileId,
      );
      bumpLibraryRevision(lib, now);
    });
    return Response.json({
      ok: true,
      data: {
        profile: profileFromRow(
          lib,
          [
            ...lib.sql.exec<ProfileRow>("SELECT * FROM profiles WHERE profile_id = ?", profileId),
          ][0]!,
        ),
      },
    });
  }
  if (request.method === "PATCH" && parts.length === 2) {
    const parsed = LibraryProfileUpdateRequestSchema.safeParse(await request.json());
    if (!parsed.success) {
      return Response.json({ error: parsed.error.flatten() }, { status: 400 });
    }
    if (row.kind === "owner" && parsed.data.defaultVisibility === "hidden") {
      return jsonError("Owner visibility cannot be restricted", 409);
    }
    const name = parsed.data.name ?? row.name;
    const visibility = parsed.data.defaultVisibility ?? row.default_visibility;
    const now = Date.now();
    lib.ctx.storage.transactionSync(() => {
      lib.sql.exec(
        "UPDATE profiles SET name = ?, default_visibility = ?, policy_revision = policy_revision + 1, updated_at = ? WHERE profile_id = ?",
        name,
        visibility,
        now,
        profileId,
      );
      if (visibility !== row.default_visibility) {
        bumpLibraryRevision(lib, now);
      }
    });
    return Response.json({
      ok: true,
      data: profileFromRow(
        lib,
        [...lib.sql.exec<ProfileRow>("SELECT * FROM profiles WHERE profile_id = ?", profileId)][0]!,
      ),
    });
  }
  if (request.method === "DELETE" && parts.length === 2) {
    if (row.kind === "owner") {
      return jsonError("Owner profile cannot be deleted", 409);
    }
    lib.ctx.storage.transactionSync(() => {
      lib.sql.exec("DELETE FROM profiles WHERE profile_id = ?", profileId);
      bumpLibraryRevision(lib);
    });
    return new Response(null, { status: 204 });
  }
  return jsonError("Not found", 404);
}

export function profileRules(
  lib: LibraryDurableObject,
  profileId: string,
): ProfileVisibilityRule[] {
  return [
    ...lib.sql.exec<{
      profile_id: string;
      subject_type: ProfileVisibilitySubjectType;
      subject_id: string;
      effect: "include" | "exclude";
    }>(
      "SELECT profile_id, subject_type, subject_id, effect FROM profile_visibility_rules WHERE profile_id = ?",
      profileId,
    ),
  ].map((row) => ({
    profileId: row.profile_id,
    subjectType: row.subject_type,
    subjectId: row.subject_id,
    effect: row.effect,
  })) as ProfileVisibilityRule[];
}

export function projectedLibrary(
  lib: LibraryDurableObject,
  profile: Profile,
): PublicLibraryEntity[] {
  const entities = publicLibraryEntities(lib);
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
      visibleArtistIds.add(track.primaryArtistId);
      for (const credit of track.credits) {
        visibleArtistIds.add(credit.artistId);
      }
    }
  }
  for (const entity of entities) {
    if (entity.entityType === "album" && visibleAlbumIds.has(entity.id)) {
      visibleArtistIds.add(entity.primaryArtistId);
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
        trackIds: entity.trackIds.filter((id) => visibleTrackIds.has(id)),
      });
    } else if (entity.entityType === "image" && ownerVisible(entity.owner)) {
      projected.push(entity);
    } else if (entity.entityType === "tag" && visibleTagIds.has(entity.id)) {
      projected.push(entity);
    }
  }
  return projected;
}
