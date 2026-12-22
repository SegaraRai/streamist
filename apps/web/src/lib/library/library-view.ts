import { resolveMediaUrl } from "@streamist/client/media";
import {
  compareLibraryTracks,
  compareNames,
  isPerformingCredit,
  primaryArtistId,
  releaseYear,
  textLanguage,
  type PublicArtwork,
  type PublicLibraryEntity,
  type PublicLibraryTrack,
} from "@streamist/core";

import type { ArtworkSource, Collection, LibrarySnapshot, TagView, Track } from "#lib/types.ts";

import { displayCredits } from "./credits";

/** Pages rendered on the server keep their order once the browser takes over. */
function byName<T extends { id: string }>(name: (item: T) => string) {
  return (left: T, right: T) =>
    compareNames(name(left), name(right)) || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0);
}

/**
 * Albums newest first, as their list says; artists by sort name and playlists by title. The order
 * depends only on the collections, so a page rendered on the server keeps it in the browser.
 */
export function orderCollections(collections: readonly Collection[]): Collection[] {
  const tie = (left: Collection, right: Collection) =>
    left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
  const rank = { album: 0, artist: 1, playlist: 2 } as Record<string, number>;
  return collections.toSorted((left, right) => {
    if (left.kind !== right.kind) {
      return (rank[left.kind] ?? 3) - (rank[right.kind] ?? 3);
    }
    if (left.kind === "album") {
      const [a, b] = [left.createdAt ?? "", right.createdAt ?? ""];
      return a < b ? 1 : a > b ? -1 : -tie(left, right);
    }
    const name = (collection: Collection) =>
      collection.kind === "artist" ? (collection.sortName ?? collection.title) : collection.title;
    return compareNames(name(left), name(right)) || tie(left, right);
  });
}

function isType<T extends PublicLibraryEntity["entityType"]>(
  entity: PublicLibraryEntity,
  entityType: T,
): entity is Extract<PublicLibraryEntity, { entityType: T }> {
  return entity.entityType === entityType;
}

export function viewLibrary(entities: readonly PublicLibraryEntity[]): LibrarySnapshot {
  const artists = entities.filter((entity) => isType(entity, "artist"));
  const albums = entities.filter((entity) => isType(entity, "album"));
  const coreTracks = entities
    .filter((entity) => isType(entity, "track"))
    // The order every device gives a context built from the library, such as all tracks.
    .toSorted(compareLibraryTracks);
  const playlists = entities.filter((entity) => isType(entity, "playlist"));
  const tags = entities
    .filter((entity) => isType(entity, "tag"))
    .map((tag) => ({ id: tag.id, name: tag.name }))
    .toSorted(byName((tag) => tag.name));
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
  // An album's titles and names are written in one language more often than not: together they
  // settle the language of a title in Han characters alone.
  const albumTexts = new Map<string, string[]>();
  const artistTexts = new Map<string, string[]>();
  for (const album of albums) {
    albumTexts.set(album.id, [
      album.title,
      ...album.credits.map((credit) => artistMap.get(credit.artistId)?.name ?? ""),
    ]);
    for (const credit of album.credits) {
      artistTexts.set(credit.artistId, [...(artistTexts.get(credit.artistId) ?? []), album.title]);
    }
  }
  for (const track of coreTracks) {
    albumTexts.get(track.albumId)?.push(track.title);
  }
  const guessLang = (text: string, context: readonly string[] | undefined) =>
    textLanguage(text, context) ?? undefined;
  const tracks: Track[] = coreTracks.map((track) => {
    const album = albumMap.get(track.albumId);
    const context = albumTexts.get(track.albumId);
    return {
      id: track.id,
      title: track.title,
      language: track.language,
      // The language the user set wins: the track's own, else its album's.
      lang: track.language ?? album?.language ?? guessLang(track.title, context),
      albumLang: album ? (album.language ?? guessLang(album.title, context)) : undefined,
      sortTitle: track.sortTitle,
      artist: displayCredits(credits(track.credits), "Unknown artist"),
      primaryArtistId: primaryArtistId(track.credits) ?? undefined,
      credits: credits(track.credits),
      albumPrimaryArtistIds: album
        ? album.credits
            .filter((credit) => credit.role === "primary")
            .map((credit) => credit.artistId)
        : undefined,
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
      variants: track.variants.map((variant) => ({
        id: variant.path,
        label: variant.format.toUpperCase(),
        audioUrl: variant.path,
        format: variant.format,
        purpose: variant.purpose,
        mediaType: variant.mediaType,
        byteSize: variant.byteSize,
        ...(variant.bitrateKbps ? { bitrateKbps: variant.bitrateKbps } : {}),
        createdAt: variant.createdAt,
        updatedAt: variant.updatedAt,
      })),
    };
  });
  const trackIdsByAlbum = new Map<string, string[]>();
  const trackIdsByArtist = new Map<string, string[]>();
  for (const track of coreTracks) {
    trackIdsByAlbum.set(track.albumId, [...(trackIdsByAlbum.get(track.albumId) ?? []), track.id]);
    const album = albumMap.get(track.albumId);
    const playableArtistIds = new Set([
      ...(album?.credits
        .filter((credit) => credit.role === "primary")
        .map((credit) => credit.artistId) ?? []),
      ...track.credits.filter(isPerformingCredit).map((credit) => credit.artistId),
    ]);
    for (const id of playableArtistIds) {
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
      language: album.language,
      lang: album.language ?? guessLang(album.title, albumTexts.get(album.id)),
      artist: displayCredits(credits(album.credits), "Unknown artist"),
      year: releaseYear(album.releaseDate),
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
      language: artist.language,
      lang:
        artist.language ??
        guessLang(artist.name, [...artist.aliases, ...(artistTexts.get(artist.id) ?? [])]),
      aliases: artist.aliases,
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
      lang: guessLang(playlist.title, undefined),
      description: playlist.description,
      accent: playlist.artwork?.palette?.accent ?? accent(playlist.id),
      artwork: publicArtwork(playlist.artwork),
      createdAt: playlist.createdAt,
      updatedAt: playlist.updatedAt,
      trackIds: playlist.entries.map(({ trackId }) => trackId),
      entries: playlist.entries.map(({ id, trackId }) => ({ id, trackId })),
    })),
  ];
  return {
    tracks,
    collections: orderCollections(collections),
    tags,
    jobs: [],
    updatedAt: new Date().toISOString(),
  };
}

function publicArtwork(artwork: PublicArtwork | null | undefined): ArtworkSource | undefined {
  if (!artwork) {
    return undefined;
  }
  const uniqueByWidth = [
    ...new Map(artwork.sources.map((source) => [source.width, source])).values(),
  ].toSorted((left, right) => left.width - right.width);
  return {
    id: artwork.id,
    sources: uniqueByWidth.map((source) => {
      const resolvedSrc = resolveMediaUrl(source.src, "image");
      return {
        src: resolvedSrc,
        ...(resolvedSrc === source.src ? {} : { canonicalSrc: source.src }),
        width: source.width,
        height: source.height,
      };
    }),
    width: artwork.width,
    height: artwork.height,
    palette: artwork.palette,
    ...(artwork.placeholder ? { placeholder: artwork.placeholder } : {}),
  };
}
