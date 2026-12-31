import type { ArtworkSource, Collection, LibrarySnapshot } from "@streamist/client";
import type { PublicArtwork, PublicLibraryEntity } from "@streamist/core/library";

import {
  fixtureAttachments,
  fixtureImageEntities,
  fixtureLibraryFor,
  fixtureTrackText,
  type FixtureProfileId,
} from "./profiles.ts";

const EPOCH = "2026-07-31T12:00:00.000Z";

function fnv1a32(input: string, seed: number): number {
  let hash = seed >>> 0;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 0x0100_0193) >>> 0;
  }
  return hash;
}

/** Deterministic UUIDv7 derived from a fixture key so every entity satisfies core schemas. */
export function fixtureUuid(namespace: string, key: string): string {
  const input = `${namespace}:${key}`;
  const a = fnv1a32(input, 0x811c_9dc5).toString(16).padStart(8, "0");
  const b = fnv1a32(input, 0x9e37_79b9).toString(16).padStart(8, "0");
  const c = fnv1a32(input, 0x85eb_ca6b).toString(16).padStart(8, "0");
  const d = fnv1a32(input, 0xc2b2_ae35).toString(16).padStart(8, "0");
  const variant = ((Number.parseInt(c.slice(0, 2), 16) & 0x3f) | 0x80)
    .toString(16)
    .padStart(2, "0");
  return `${a}-${b.slice(0, 4)}-7${b.slice(5, 8)}-${variant}${c.slice(2, 4)}-${c.slice(4, 8)}${d}`;
}

function toPublicArtwork(
  ownerId: string,
  role: "artwork" | "heroBackground",
  artwork: ArtworkSource | undefined,
): PublicArtwork | null {
  if (!artwork) {
    return null;
  }
  return {
    id: fixtureUuid("image", `${ownerId}-fixture-${role}`) as PublicArtwork["id"],
    sources: artwork.sources.map((source) => ({
      src: source.src,
      width: source.width,
      height: source.height,
    })),
    width: artwork.width ?? 768,
    height: artwork.height ?? 768,
    palette: artwork.palette,
  };
}

function toReleaseDate(year: string | null | undefined) {
  if (!year || !/^\d{4}$/u.test(year)) {
    return null;
  }
  return {
    value: `${year}-01-01`,
    precision: "year" as const,
  };
}

function toPublicCredits(
  credits:
    | readonly {
        artistId: string;
        role: string;
        join?: string | null;
        roleLabel?: string | null | undefined;
      }[]
    | undefined,
  fallbackArtistId: string | undefined,
) {
  const list =
    credits && credits.length > 0
      ? credits
      : fallbackArtistId
        ? [{ artistId: fallbackArtistId, role: "primary" }]
        : [];
  return list.map((credit) => ({
    artistId: fixtureUuid("artist", credit.artistId),
    role: credit.role,
    ...(credit.join ? { join: credit.join } : {}),
    ...(credit.roleLabel ? { roleLabel: credit.roleLabel } : {}),
  }));
}

function snapshotToEntities(library: LibrarySnapshot): PublicLibraryEntity[] {
  const entities: PublicLibraryEntity[] = [];

  for (const tag of library.tags) {
    entities.push({
      entityType: "tag",
      id: fixtureUuid("tag", tag.id),
      name: tag.name,
      revision: 1,
      createdAt: EPOCH,
      updatedAt: EPOCH,
    } as unknown as PublicLibraryEntity);
  }

  const albumPrimaryArtist = new Map<string, string>();
  for (const collection of library.collections) {
    if (collection.kind === "album" && collection.primaryArtistId) {
      albumPrimaryArtist.set(collection.id, collection.primaryArtistId);
    }
  }
  for (const track of library.tracks) {
    if (track.albumId && track.primaryArtistId && !albumPrimaryArtist.has(track.albumId)) {
      albumPrimaryArtist.set(track.albumId, track.primaryArtistId);
    }
  }

  for (const collection of library.collections) {
    const createdAt = collection.createdAt ?? EPOCH;
    if (collection.kind === "artist") {
      entities.push({
        entityType: "artist",
        id: fixtureUuid("artist", collection.id),
        name: collection.title,
        sortName: collection.sortName ?? null,
        aliases: collection.aliases ?? [],
        description: collection.description ?? "",
        artwork: toPublicArtwork(collection.id, "artwork", collection.artwork),
        heroBackground: toPublicArtwork(
          collection.id,
          "heroBackground",
          collection.backgroundArtwork,
        ),
        revision: 1,
        createdAt,
        updatedAt: createdAt,
      } as unknown as PublicLibraryEntity);
    } else if (collection.kind === "album") {
      entities.push({
        entityType: "album",
        id: fixtureUuid("album", collection.id),
        title: collection.title,
        sortTitle: collection.sortTitle ?? null,
        description: collection.description ?? "",
        releaseDate: toReleaseDate(collection.year),
        discs: (collection.discs ?? []).map(({ discNumber, title, catalog }) => ({
          discNumber,
          title,
          catalog,
        })),
        credits: toPublicCredits(
          collection.credits,
          collection.primaryArtistId ?? albumPrimaryArtist.get(collection.id),
        ),
        tagIds: (collection.tags ?? []).map((tag) => fixtureUuid("tag", tag.id)),
        artwork: toPublicArtwork(collection.id, "artwork", collection.artwork),
        analysis: {
          integratedLufs: -14,
          truePeakDbtp: -1,
          trackCount: collection.trackIds.length,
        },
        revision: 1,
        createdAt,
        updatedAt: createdAt,
      } as unknown as PublicLibraryEntity);
    } else if (collection.kind === "playlist") {
      const entries = (collection.entries ?? []).map((entry) => ({
        id: fixtureUuid("playlist-entry", entry.id),
        trackId: fixtureUuid("track", entry.trackId),
      }));
      entities.push({
        entityType: "playlist",
        id: fixtureUuid("playlist", collection.id),
        title: collection.title,
        description: collection.description ?? "",
        entries,
        artwork: toPublicArtwork(collection.id, "artwork", collection.artwork),
        revision: 1,
        createdAt,
        updatedAt: createdAt,
      } as unknown as PublicLibraryEntity);
    }
  }

  for (const track of library.tracks) {
    const createdAt = track.createdAt ?? EPOCH;
    const durationMs = Math.max(0, Math.round(track.duration * 1_000));
    const fallbackArtistId = track.primaryArtistId ?? albumPrimaryArtist.get(track.albumId ?? "");
    entities.push({
      entityType: "track",
      id: fixtureUuid("track", track.id),
      title: track.title,
      sortTitle: track.sortTitle ?? null,
      albumId: fixtureUuid("album", track.albumId ?? "a1"),
      credits: toPublicCredits(track.credits, fallbackArtistId),
      discNumber: track.discNumber ?? 1,
      trackNumber: track.trackNumber ?? 1,
      durationMs,
      releaseDate: track.releaseDate ?? null,
      genre: track.genre ?? null,
      bpm: track.bpm ?? null,
      isrc: track.isrc ?? null,
      cueRange: null,
      cueFlags: track.cueFlags ?? [],
      pregapFrames: track.pregapFrames ?? null,
      postgapFrames: track.postgapFrames ?? null,
      tagIds: (track.tags ?? []).map((tag) => fixtureUuid("tag", tag.id)),
      sourceFile: track.sourceFile ?? null,
      variants: [
        {
          purpose: "stream",
          format: "opus",
          mediaType: "audio/webm; codecs=opus",
          byteSize: 1_539,
          durationMs,
          bitrateKbps: 192,
          path: "/media/fixtures/silence.webm",
          createdAt,
          updatedAt: createdAt,
        },
        {
          purpose: "stream",
          format: "opus",
          mediaType: "audio/webm; codecs=opus",
          byteSize: 1_539,
          durationMs,
          bitrateKbps: 96,
          path: "/media/fixtures/silence.webm",
          createdAt,
          updatedAt: createdAt,
        },
      ],
      analysis: {
        algorithm: "bs1770-v1",
        integratedLufs: -14,
        truePeakDbtp: -1,
        loudnessRangeLu: 6,
        audibleStartMs: 0,
        audibleEndMs: durationMs,
        mono: false,
      },
      revision: 1,
      createdAt,
      updatedAt: createdAt,
    } as unknown as PublicLibraryEntity);
  }

  for (const image of fixtureImageEntities(library)) {
    if (image.entityType !== "image") {
      continue;
    }
    const imageId = fixtureUuid("image", image.id);
    const ownerKind: Collection["kind"] = image.owner.type;
    entities.push({
      ...image,
      id: imageId,
      owner: {
        type: ownerKind,
        id: fixtureUuid(ownerKind, image.owner.id),
      },
      preview: {
        ...image.preview,
        id: imageId,
      },
      downloadPath: null,
    } as unknown as PublicLibraryEntity);
  }

  for (const { id: albumId, kind, createdAt = EPOCH } of library.collections) {
    if (kind !== "album") {
      continue;
    }
    for (const { name, mediaType, byteSize } of fixtureAttachments[albumId] ?? []) {
      const id = fixtureUuid("attachment", `${albumId}-${name}`);
      const dates = { createdAt, updatedAt: createdAt };
      entities.push({
        entityType: "attachment",
        id,
        name,
        albumId: fixtureUuid("album", albumId),
        sourceFile: {
          filename: name,
          kind: "supplemental",
          mediaType,
          byteSize,
          downloadPath: `/media/source/${id}`,
          ...dates,
        },
        revision: 1,
        ...dates,
      } as unknown as PublicLibraryEntity);
    }
  }

  return entities;
}

const cachedEntities = new Map<FixtureProfileId, PublicLibraryEntity[]>();

/** Schema-valid public library entities for a fixture profile. */
export function fixtureEntitiesFor(profile: FixtureProfileId): PublicLibraryEntity[] {
  const existing = cachedEntities.get(profile);
  if (existing) {
    return existing;
  }
  const entities = snapshotToEntities(fixtureLibraryFor(profile));
  cachedEntities.set(profile, entities);
  return entities;
}

const trackTextByUuid = new Map<string, { comment: string | null; lyrics: string | null }>(
  Object.entries(fixtureTrackText).map(([id, text]) => [fixtureUuid("track", id), text]),
);

export function fixtureTrackTextForId(trackId: string): {
  comment: string | null;
  lyrics: string | null;
} {
  return (
    trackTextByUuid.get(trackId) ?? fixtureTrackText[trackId] ?? { comment: null, lyrics: null }
  );
}
