import { describe, expect, it } from "vite-plus/test";

import { fixtureLibraryFor, fixtureProfileCounts, fixtureProfileIds } from "./fixtures";

describe("fixture library profiles", () => {
  it("provides standard, empty, and large deterministic profiles", () => {
    expect(fixtureProfileIds).toEqual(["standard", "empty", "large"]);
    expect(fixtureProfileCounts.empty).toEqual({
      tracks: 0,
      albums: 0,
      artists: 0,
      playlists: 0,
    });
    expect(fixtureProfileCounts.large).toEqual({
      tracks: 6480,
      albums: 360,
      artists: 180,
      playlists: 140,
    });
  });

  it("includes long-form and multi-disc standard fixtures", () => {
    const library = fixtureLibraryFor("standard");
    const longAlbum = library.collections.find(({ id }) => id === "a-long");
    const longPlaylist = library.collections.find(({ id }) => id === "p-long");
    const multiDiscAlbum = library.collections.find(({ id }) => id === "a-multi");
    const multiDiscTracks = library.tracks.filter(({ albumId }) => albumId === "a-multi");

    expect(longAlbum?.trackIds).toHaveLength(84);
    expect(longPlaylist?.trackIds).toHaveLength(160);
    expect(multiDiscAlbum?.trackIds).toHaveLength(42);
    expect(new Set(multiDiscTracks.map(({ discNumber }) => discNumber))).toEqual(
      new Set([1, 2, 3]),
    );
  });

  it("includes long title examples for collection and playback layout checks", () => {
    const library = fixtureLibraryFor("standard");
    const longTitleAlbum = library.collections.find(({ id }) => id === "a-long");
    const longTitleArtist = library.collections.find(({ id }) => id === "r7");
    const longTitlePlaylist = library.collections.find(({ id }) => id === "p-long");
    const tracks = library.tracks
      .filter(({ albumId }) => longTitleAlbum?.id === albumId)
      .slice(0, 2);

    expect(longTitleAlbum?.title.length).toBeGreaterThan(60);
    expect(longTitleArtist?.title.length).toBeGreaterThan(40);
    expect(longTitlePlaylist?.title.length).toBeGreaterThan(30);
    expect(tracks).toHaveLength(2);
    expect(tracks.every(({ title }) => title.length > 40)).toBe(true);
    expect(tracks.every(({ album }) => album === longTitleAlbum?.title)).toBe(true);
    expect(tracks.every(({ artist }) => artist === longTitleArtist?.title)).toBe(true);

    const largeLibrary = fixtureLibraryFor("large");
    const largeAlbum = largeLibrary.collections.find(({ id }) => id === "large-album-001");
    const largeArtist = largeLibrary.collections.find(({ id }) => id === "large-artist-001");
    const largePlaylist = largeLibrary.collections.find(({ id }) => id === "large-playlist-001");
    const largeTracks = largeLibrary.tracks.slice(0, 2);

    expect(largeAlbum?.title).toBe(longTitleAlbum?.title);
    expect(largeArtist?.title).toBe(longTitleArtist?.title);
    expect(largePlaylist?.title).toBe(longTitlePlaylist?.title);
    expect(largeTracks.every(({ title }) => title.length > 40)).toBe(true);
    expect(largeTracks.every(({ album }) => album === largeAlbum?.title)).toBe(true);
    expect(largeTracks.every(({ artist }) => artist === largeArtist?.title)).toBe(true);
  });

  it.each(fixtureProfileIds)("keeps %s collection references valid and isolated", (profile) => {
    const first = fixtureLibraryFor(profile);
    const second = fixtureLibraryFor(profile);
    const trackIds = new Set(first.tracks.map(({ id }) => id));
    const collectionIds = first.collections.map(({ id }) => id);

    expect(new Set(collectionIds).size).toBe(collectionIds.length);
    for (const collection of first.collections) {
      expect(collection.trackIds.every((id) => trackIds.has(id))).toBe(true);
    }
    expect(first).not.toBe(second);
    expect(first.tracks).not.toBe(second.tracks);
  });
});
