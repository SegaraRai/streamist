import type { Collection, LibrarySnapshot, Track } from "@streamist/client";
import { describe, expect, it } from "vite-plus/test";

import { artistPageSections } from "./artist-page.ts";

function album(overrides: Partial<Collection> & { id: string; title: string }): Collection {
  return {
    kind: "album",
    accent: "#8093d8",
    trackIds: [],
    ...overrides,
  };
}

function track(overrides: Partial<Track> & { id: string; title: string }): Track {
  return {
    artist: "Artist",
    album: "Album",
    duration: 180,
    accent: "#8093d8",
    ...overrides,
  };
}

describe("artistPageSections", () => {
  it("separates primary albums, appears-on albums, performing tracks, and non-performing credits", () => {
    const library: LibrarySnapshot = {
      collections: [
        album({
          id: "album-own",
          title: "Own Album",
          releaseDate: { value: "2024-05-01", precision: "day" },
          credits: [{ artistId: "a1", artistName: "A1", role: "primary" }],
          trackIds: ["t-own-uncredited", "t-own-song"],
        }),
        album({
          id: "album-co",
          title: "Co-Primary Album",
          releaseDate: { value: "2025-01-01", precision: "day" },
          credits: [
            { artistId: "a2", artistName: "A2", role: "primary" },
            { artistId: "a1", artistName: "A1", role: "primary" },
          ],
          trackIds: ["t-co"],
        }),
        album({
          id: "album-feat",
          title: "Guest Album",
          credits: [{ artistId: "a2", artistName: "A2", role: "primary" }],
          trackIds: ["t-feat"],
        }),
        album({
          id: "album-composed",
          title: "Composed Album",
          credits: [{ artistId: "a2", artistName: "A2", role: "primary" }],
          trackIds: ["t-composed"],
        }),
        album({
          id: "album-produced",
          title: "Produced Album",
          credits: [
            { artistId: "a2", artistName: "A2", role: "primary" },
            { artistId: "a1", artistName: "A1", role: "producer" },
          ],
        }),
      ],
      tracks: [
        // On a1's album, even though a1 is not credited on the track itself.
        track({
          id: "t-own-uncredited",
          title: "Intro",
          albumId: "album-own",
          albumPrimaryArtistIds: ["a1"],
          credits: [{ artistId: "a2", artistName: "A2", role: "primary" }],
        }),
        // Primary performer and composer on own album: stays in Tracks, not duplicated in Credits.
        track({
          id: "t-own-song",
          title: "Lead Single",
          albumId: "album-own",
          albumPrimaryArtistIds: ["a1"],
          credits: [
            { artistId: "a1", artistName: "A1", role: "primary" },
            { artistId: "a1", artistName: "A1", role: "composer" },
          ],
        }),
        // Co-primary album track.
        track({
          id: "t-co",
          title: "Duet",
          albumId: "album-co",
          albumPrimaryArtistIds: ["a2", "a1"],
          credits: [{ artistId: "a1", artistName: "A1", role: "primary" }],
        }),
        // Featured on another artist's album.
        track({
          id: "t-feat",
          title: "Guest Verse",
          albumId: "album-feat",
          albumPrimaryArtistIds: ["a2"],
          credits: [
            { artistId: "a2", artistName: "A2", role: "primary" },
            { artistId: "a1", artistName: "A1", role: "featured" },
          ],
        }),
        // Only composer + arranger on another artist's album: Credits only, excluded from Play.
        track({
          id: "t-composed",
          title: "Written For Someone Else",
          albumId: "album-composed",
          albumPrimaryArtistIds: ["a2"],
          credits: [
            { artistId: "a2", artistName: "A2", role: "primary" },
            { artistId: "a1", artistName: "A1", role: "composer" },
            { artistId: "a1", artistName: "A1", role: "arranger", roleLabel: "Strings" },
          ],
        }),
      ],
      tags: [],
      jobs: [],
      updatedAt: "2026-01-01T00:00:00.000Z",
    };

    const sections = artistPageSections(library, "a1");
    expect(sections.albums.map((item) => item.id)).toEqual(["album-co", "album-own"]);
    expect(sections.appearsOn.map((item) => item.id)).toEqual(["album-feat"]);
    expect(sections.creditedAlbums.map((item) => item.id)).toEqual(["album-produced"]);
    expect(sections.tracks.map((item) => item.id)).toEqual(["t-own-song", "t-co", "t-feat"]);
    expect(sections.creditedTracks.map((item) => item.track.id)).toEqual(["t-composed"]);
    expect(sections.creditedTracks[0]?.credits.map((credit) => credit.role)).toEqual([
      "composer",
      "arranger",
    ]);
    expect(sections.playableTracks.map((item) => item.id)).toEqual([
      "t-own-uncredited",
      "t-own-song",
      "t-co",
      "t-feat",
    ]);
  });
});
