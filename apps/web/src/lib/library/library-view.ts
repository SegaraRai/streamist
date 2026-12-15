import { resolveMediaUrl } from "@streamist/client/media";
import {
  isStreamingMediaType,
  releaseYear,
  primaryArtistId,
  type PublicLibraryEntity,
  type PublicLibraryTrack,
} from "@streamist/core";

import type { Collection, LibrarySnapshot, TagView, Track } from "#lib/types.ts";

import { displayCredits } from "./credits";

function isType<T extends PublicLibraryEntity["entityType"]>(
  entity: PublicLibraryEntity,
  entityType: T,
): entity is Extract<PublicLibraryEntity, { entityType: T }> {
  return entity.entityType === entityType;
}

export function viewLibrary(entities: PublicLibraryEntity[]): LibrarySnapshot {
  const artists = entities.filter((entity) => isType(entity, "artist"));
  const albums = entities.filter((entity) => isType(entity, "album"));
  const coreTracks = entities
    .filter((entity) => isType(entity, "track"))
    .toSorted(
      (left, right) =>
        left.albumId.localeCompare(right.albumId) ||
        left.discNumber - right.discNumber ||
        left.trackNumber - right.trackNumber ||
        left.title.localeCompare(right.title),
    );
  const playlists = entities.filter((entity) => isType(entity, "playlist"));
  const tags = entities
    .filter((entity) => isType(entity, "tag"))
    .map((tag) => ({ id: tag.id, name: tag.name }))
    .toSorted((left, right) => left.name.localeCompare(right.name));
  const tagMap = new Map<string, TagView>(tags.map((tag) => [tag.id, tag]));
  const tagViews = (ids: readonly string[] | undefined) =>
    (ids ?? []).flatMap((id) => tagMap.get(id) ?? []);
  const artistMap = new Map<string, (typeof artists)[number]>(
    artists.map((artist) => [artist.id, artist]),
  );
  const albumMap = new Map<string, (typeof albums)[number]>(
    albums.map((album) => [album.id, album]),
  );
  const colors = ["#84ccaf", "#8093d8", "#d68d72", "#c39bde", "#e9c46a"];
  const accent = (id: string) =>
    colors[
      Array.from(id).reduce((sum, character) => sum + character.charCodeAt(0), 0) % colors.length
    ];
  const credits = (value: PublicLibraryTrack["credits"]) =>
    value.map((credit) => ({
      ...credit,
      aliases: artistMap.get(credit.artistId)?.aliases,
      artistName: artistMap.get(credit.artistId)?.name ?? credit.artistId,
    }));
  const tracks: Track[] = coreTracks.map((track) => {
    const album = albumMap.get(track.albumId);
    const stream = preferredStream(track);
    return {
      id: track.id,
      title: track.title,
      sortTitle: track.sortTitle,
      artist: displayCredits(credits(track.credits), "Unknown artist"),
      primaryArtistId: primaryArtistId(track.credits) ?? undefined,
      credits: credits(track.credits),
      album: album?.title ?? "Unknown album",
      albumId: track.albumId,
      duration: Math.round(track.durationMs / 1_000),
      durationMs: track.durationMs,
      discNumber: track.discNumber,
      trackNumber: track.trackNumber,
      releaseDate: track.releaseDate,
      albumReleaseDate: album?.releaseDate ?? null,
      genre: track.genre,
      bpm: track.bpm,
      isrc: track.isrc,
      cueFlags: track.cueFlags,
      pregapFrames: track.pregapFrames,
      postgapFrames: track.postgapFrames,
      tags: tagViews(track.tagIds),
      albumTags: tagViews(album?.tagIds),
      sourceFile: track.sourceFile ?? undefined,
      createdAt: track.createdAt,
      updatedAt: track.updatedAt,
      accent: album?.artwork?.palette?.accent ?? accent(track.albumId),
      artwork: publicArtwork(album?.artwork),
      audioUrl: stream?.path,
      variants: track.variants.map((variant) => ({
        id: variant.path,
        label: `${variant.format.toUpperCase()} · ${variant.purpose}`,
        audioUrl: variant.path,
        format: variant.format,
        purpose: variant.purpose,
        mediaType: variant.mediaType,
        byteSize: variant.byteSize,
        createdAt: variant.createdAt,
        updatedAt: variant.updatedAt,
      })),
    };
  });
  const trackIdsByAlbum = new Map<string, string[]>();
  const trackIdsByArtist = new Map<string, string[]>();
  for (const track of coreTracks) {
    trackIdsByAlbum.set(track.albumId, [...(trackIdsByAlbum.get(track.albumId) ?? []), track.id]);
    for (const id of new Set(track.credits.map((c) => c.artistId))) {
      const ids = trackIdsByArtist.get(id) ?? [];
      ids.push(track.id);
      trackIdsByArtist.set(id, ids);
    }
  }
  const collections: Collection[] = [
    ...albums.map((album) => ({
      id: album.id,
      kind: "album" as const,
      title: album.title,
      subtitle: [
        displayCredits(credits(album.credits), "Unknown artist"),
        releaseYear(album.releaseDate),
      ]
        .filter(Boolean)
        .join(" · "),
      description: album.description,
      releaseDate: album.releaseDate,
      sortTitle: album.sortTitle,
      primaryArtistId: primaryArtistId(album.credits) ?? undefined,
      credits: credits(album.credits),
      accent: album.artwork?.palette?.accent ?? accent(album.id),
      artwork: publicArtwork(album.artwork),
      tags: tagViews(album.tagIds),
      createdAt: album.createdAt,
      updatedAt: album.updatedAt,
      trackIds: trackIdsByAlbum.get(album.id) ?? [],
    })),
    ...artists.map((artist) => ({
      id: artist.id,
      kind: "artist" as const,
      title: artist.name,
      aliases: artist.aliases,
      subtitle: `${trackIdsByArtist.get(artist.id)?.length ?? 0} tracks`,
      description: artist.description,
      sortName: artist.sortName,
      accent: artist.artwork?.palette?.accent ?? accent(artist.id),
      artwork: publicArtwork(artist.artwork),
      backgroundArtwork: publicArtwork(artist.heroBackground),
      createdAt: artist.createdAt,
      updatedAt: artist.updatedAt,
      trackIds: trackIdsByArtist.get(artist.id) ?? [],
    })),
    ...playlists.map((playlist) => ({
      id: playlist.id,
      kind: "playlist" as const,
      title: playlist.title,
      subtitle: `${playlist.entries.length} tracks`,
      description: playlist.description,
      accent: playlist.artwork?.palette?.accent ?? accent(playlist.id),
      artwork: publicArtwork(playlist.artwork),
      createdAt: playlist.createdAt,
      updatedAt: playlist.updatedAt,
      trackIds: playlist.entries.map(({ trackId }) => trackId),
      entries: playlist.entries.map(({ id, trackId }) => ({ id, trackId })),
    })),
  ];
  return { tracks, collections, tags, jobs: [], updatedAt: new Date().toISOString() };
}

function publicArtwork(
  artwork: Extract<PublicLibraryEntity, { entityType: "album" }>["artwork"] | undefined,
) {
  if (!artwork) {
    return undefined;
  }
  const sources = [...new Map(artwork.sources.map((source) => [source.width, source])).values()];
  const resolvedSrc = resolveMediaUrl(artwork.src, "image");
  return {
    src: resolvedSrc,
    canonicalSrc: resolvedSrc === artwork.src ? undefined : artwork.src,
    srcset: sources
      .map((source) => `${resolveMediaUrl(source.src, "image")} ${String(source.width)}w`)
      .join(", "),
    width: artwork.width,
    height: artwork.height,
    palette: artwork.palette,
  };
}

function preferredStream(track: PublicLibraryTrack) {
  return (
    track.variants.find(
      (variant) =>
        variant.purpose === "stream" &&
        variant.format === "opus" &&
        variant.mediaType.startsWith("audio/webm"),
    ) ??
    track.variants.find(
      (variant) => variant.purpose === "stream" && isStreamingMediaType(variant.mediaType),
    ) ??
    track.variants.find((variant) => isStreamingMediaType(variant.mediaType))
  );
}
