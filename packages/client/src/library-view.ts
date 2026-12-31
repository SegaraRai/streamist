import {
  compareAlbums,
  compareArtists,
  compareLibraryTracks,
  comparePlaylists,
  creditedArtistIds,
  formatArtistCredits,
  isPerformingCredit,
  primaryArtistId,
  releaseYear,
  type ArtistCredit,
  type PublicArtwork,
  type PublicLibraryEntity,
} from "@streamist/core/library";
import { compareIds } from "@streamist/core/ordering";
import { compareNames, textLanguage } from "@streamist/core/text";

import type { ArtworkSource, Collection, LibrarySnapshot, TagView, Track } from "./library.ts";
import { resolveMediaUrl } from "./media.ts";

/** Deterministic name comparator so SSR and client-rendered lists keep the same order. */
function byName<T extends { id: string }>(name: (item: T) => string) {
  return (left: T, right: T) =>
    compareNames(name(left), name(right)) || compareIds(left.id, right.id);
}

function isType<T extends PublicLibraryEntity["entityType"]>(
  entity: PublicLibraryEntity,
  entityType: T,
): entity is Extract<PublicLibraryEntity, { entityType: T }> {
  return entity.entityType === entityType;
}

/** Builds the client-side library snapshot from public API entities. */
export function viewLibrary(entities: readonly PublicLibraryEntity[]): LibrarySnapshot {
  const artists = entities.filter((entity) => isType(entity, "artist"));
  const albums = entities.filter((entity) => isType(entity, "album"));
  const coreTracks = entities
    .filter((entity) => isType(entity, "track"))
    // Canonical track order used by library-derived playback contexts (e.g. all tracks).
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
    ] ?? "#84ccaf";
  const credits = (value: readonly ArtistCredit[]) =>
    value.map((credit) => {
      const artist = artistMap.get(credit.artistId);
      return {
        ...credit,
        aliases: artist?.aliases,
        sortName: artist?.sortName,
        artistName: artist?.name ?? credit.artistId,
      };
    });
  // Group an album's titles and artist names as context to disambiguate Han-only titles.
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
      titleLanguage: track.titleLanguage,
      // Explicit user language takes precedence: track language, then album language, then heuristic.
      lang: track.titleLanguage ?? album?.titleLanguage ?? guessLang(track.title, context),
      albumLang: album ? (album.titleLanguage ?? guessLang(album.title, context)) : undefined,
      sortTitle: track.sortTitle,
      artist: formatArtistCredits(credits(track.credits)) || "Unknown artist",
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
      loudness: {
        trackLufs: track.analysis.integratedLufs,
        albumLufs: album?.analysis.integratedLufs ?? null,
      },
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
  const creditedTrackCounts = new Map<string, number>();
  for (const artistIds of creditedArtistIds({ albums, tracks: coreTracks }).values()) {
    for (const id of artistIds) {
      creditedTrackCounts.set(id, (creditedTrackCounts.get(id) ?? 0) + 1);
    }
  }
  // Sorted in canonical list order, matching server-side pagination slices.
  const collections: Collection[] = [
    ...albums.toSorted(compareAlbums).map((album) => ({
      id: album.id,
      kind: "album" as const,
      title: album.title,
      titleLanguage: album.titleLanguage,
      lang: album.titleLanguage ?? guessLang(album.title, albumTexts.get(album.id)),
      artist: formatArtistCredits(credits(album.credits)) || "Unknown artist",
      year: releaseYear(album.releaseDate),
      description: album.description,
      releaseDate: album.releaseDate,
      discs: album.discs.map((disc) => ({
        ...disc,
        lang:
          album.titleLanguage ??
          (disc.title === null ? undefined : guessLang(disc.title, albumTexts.get(album.id))),
      })),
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
    ...artists.toSorted(compareArtists).map((artist) => ({
      id: artist.id,
      kind: "artist" as const,
      title: artist.name,
      nameLanguage: artist.nameLanguage,
      lang:
        artist.nameLanguage ??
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
      creditedTrackCount: creditedTrackCounts.get(artist.id) ?? 0,
    })),
    ...playlists.toSorted(comparePlaylists).map((playlist) => ({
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
    collections,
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
