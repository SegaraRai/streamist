import { describe, expect, it } from "vite-plus/test";

import {
  LibraryProfileRulesReplaceRequestSchema,
  albumIdsWithVisibleTracks,
  effectiveProfileSubjectVisibility,
  effectiveTagRuleEffect,
  effectiveTrackTagIds,
  effectiveTrackVisibility,
  projectProfileVisibility,
  isProfileNameTaken,
  isReservedProfileName,
  selectProfile,
  type Profile,
} from "./profiles.ts";

describe("profile visibility", () => {
  it("uses one direct visibility rule for playlists and other direct subjects", () => {
    expect(effectiveProfileSubjectVisibility({ defaultVisibility: "visible" })).toBe(true);
    expect(
      effectiveProfileSubjectVisibility({ defaultVisibility: "visible", effect: "exclude" }),
    ).toBe(false);
    expect(
      effectiveProfileSubjectVisibility({ defaultVisibility: "hidden", effect: "include" }),
    ).toBe(true);
  });

  it("uses the profile default when no rule exists", () => {
    expect(effectiveTrackVisibility({ defaultVisibility: "visible" })).toBe(true);
    expect(effectiveTrackVisibility({ defaultVisibility: "hidden" })).toBe(false);
  });

  it("lets an album rule override the profile default", () => {
    expect(effectiveTrackVisibility({ defaultVisibility: "hidden", albumEffect: "include" })).toBe(
      true,
    );
  });

  it("lets a track rule override its album rule", () => {
    expect(
      effectiveTrackVisibility({
        defaultVisibility: "visible",
        albumEffect: "exclude",
        trackEffect: "include",
      }),
    ).toBe(true);
  });

  it("supports explicit playlist visibility rules", () => {
    expect(
      LibraryProfileRulesReplaceRequestSchema.parse({
        rules: [
          {
            subjectType: "playlist",
            subjectId: "019432f0-7d89-7000-8000-000000000001",
            effect: "exclude",
          },
        ],
      }).rules,
    ).toHaveLength(1);
  });

  it("derives albums only from visible tracks", () => {
    const tracks = [
      { id: "track-a", albumId: "album-a" },
      { id: "track-b", albumId: "album-b" },
    ];
    expect([...albumIdsWithVisibleTracks(tracks, new Set(["track-a"]))]).toEqual(["album-a"]);
    expect([...albumIdsWithVisibleTracks(tracks, new Set())]).toEqual([]);
  });

  it("projects track, album, and playlist visibility with one precedence model", () => {
    const projection = projectProfileVisibility({
      defaultVisibility: "hidden",
      rules: [
        { subjectType: "album", subjectId: "album-a", effect: "include" },
        { subjectType: "track", subjectId: "track-b", effect: "exclude" },
        { subjectType: "track", subjectId: "track-c", effect: "include" },
        { subjectType: "playlist", subjectId: "playlist-a", effect: "include" },
      ],
      tracks: [
        { id: "track-a", albumId: "album-a" },
        { id: "track-b", albumId: "album-a" },
        { id: "track-c", albumId: "album-b" },
        { id: "track-d", albumId: "album-b" },
      ],
      playlistIds: ["playlist-a", "playlist-b"],
    });

    expect([...projection.visibleTrackIds]).toEqual(["track-a", "track-c"]);
    expect([...projection.visibleAlbumIds]).toEqual(["album-a", "album-b"]);
    expect([...projection.visiblePlaylistIds]).toEqual(["playlist-a"]);
  });

  it("lets a track include keep an otherwise excluded album visible", () => {
    const projection = projectProfileVisibility({
      defaultVisibility: "visible",
      rules: [
        { subjectType: "album", subjectId: "album-a", effect: "exclude" },
        { subjectType: "track", subjectId: "track-a", effect: "include" },
      ],
      tracks: [
        { id: "track-a", albumId: "album-a" },
        { id: "track-b", albumId: "album-a" },
      ],
      playlistIds: [],
    });

    expect([...projection.visibleTrackIds]).toEqual(["track-a"]);
    expect([...projection.visibleAlbumIds]).toEqual(["album-a"]);
  });

  it("explains visibility inherited from albums and explicitly shown tracks", () => {
    const projection = projectProfileVisibility({
      defaultVisibility: "hidden",
      rules: [
        { subjectType: "album", subjectId: "album-a", effect: "include" },
        { subjectType: "album", subjectId: "album-b", effect: "exclude" },
        { subjectType: "track", subjectId: "track-b", effect: "include" },
        { subjectType: "track", subjectId: "track-c", effect: "include" },
      ],
      tracks: [
        { id: "track-a", albumId: "album-a" },
        { id: "track-b", albumId: "album-b" },
        { id: "track-c", albumId: "album-c" },
      ],
      albumIds: ["album-a", "album-b", "album-c"],
      playlistIds: [],
    });

    expect(projection.visibilityReasons.get("track:track-a")).toBe(
      "track-shown-by-album-rule-despite-profile-default",
    );
    expect(projection.visibilityReasons.get("album:album-b")).toBe(
      "album-shown-by-explicit-track-despite-album-rule",
    );
    expect(projection.visibilityReasons.get("album:album-c")).toBe(
      "album-shown-by-explicit-track-despite-profile-default",
    );
  });

  it("explains inherited hiding and albums hidden without visible tracks", () => {
    const projection = projectProfileVisibility({
      defaultVisibility: "visible",
      rules: [
        { subjectType: "album", subjectId: "album-a", effect: "exclude" },
        { subjectType: "album", subjectId: "album-b", effect: "include" },
        { subjectType: "track", subjectId: "track-b", effect: "exclude" },
      ],
      tracks: [
        { id: "track-a", albumId: "album-a" },
        { id: "track-b", albumId: "album-b" },
      ],
      albumIds: ["album-a", "album-b", "album-c"],
      playlistIds: [],
    });

    expect(projection.visibilityReasons.get("track:track-a")).toBe(
      "track-hidden-by-album-rule-despite-profile-default",
    );
    expect(projection.visibilityReasons.get("album:album-b")).toBe(
      "album-hidden-without-visible-tracks-despite-album-rule",
    );
    expect(projection.visibilityReasons.get("album:album-c")).toBe(
      "album-hidden-without-visible-tracks-despite-profile-default",
    );
  });

  it("applies tag rules after track and album rules, letting exclusions win", () => {
    const projection = projectProfileVisibility({
      defaultVisibility: "hidden",
      rules: [
        { subjectType: "tag", subjectId: "bgm", effect: "include" },
        { subjectType: "tag", subjectId: "r18", effect: "exclude" },
        { subjectType: "track", subjectId: "track-d", effect: "include" },
        { subjectType: "album", subjectId: "album-c", effect: "exclude" },
      ],
      tracks: [
        { id: "track-a", albumId: "album-a" },
        { id: "track-b", albumId: "album-a", tagIds: ["r18"] },
        { id: "track-c", albumId: "album-b", tagIds: ["bgm"] },
        { id: "track-d", albumId: "album-a", tagIds: ["r18"] },
        { id: "track-e", albumId: "album-c" },
      ],
      albumIds: ["album-a", "album-b", "album-c"],
      albumTagIds: new Map([
        ["album-a", ["bgm"]],
        ["album-c", ["bgm"]],
      ]),
      playlistIds: [],
    });

    expect([...projection.visibleTrackIds].toSorted()).toEqual(["track-a", "track-c", "track-d"]);
    expect([...projection.visibleAlbumIds].toSorted()).toEqual(["album-a", "album-b"]);
    expect(projection.visibilityReasons.get("track:track-a")).toBe(
      "track-shown-by-tag-rule-despite-profile-default",
    );
  });

  it("combines tag rules with exclusions taking precedence", () => {
    const effects = new Map([
      ["a", "include"],
      ["b", "exclude"],
    ] as const);
    expect(effectiveTagRuleEffect(["a", "b"], (tag) => effects.get(tag as "a"))).toBe("exclude");
    expect(effectiveTagRuleEffect(["a", "c"], (tag) => effects.get(tag as "a"))).toBe("include");
    expect(effectiveTagRuleEffect(["c"], (tag) => effects.get(tag as "a"))).toBeUndefined();
    expect(effectiveTrackTagIds({ tagIds: ["b", "c"] }, { tagIds: ["a", "b"] })).toEqual([
      "a",
      "b",
      "c",
    ]);
  });
});

describe("selectProfile", () => {
  const profile = (id: string, name: string, kind: Profile["kind"] = "managed"): Profile => ({
    id: `019b2b6c-0000-7000-8000-00000000000${id}`,
    name,
    kind,
    defaultVisibility: "visible",
    policyRevision: 0,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  });
  const profiles = [
    profile("1", "Me", "owner"),
    profile("2", "Kids"),
    profile("3", "kids"),
    profile("4", "Guests"),
  ];

  it("resolves owner by 'owner', any profile by ID, and names by exact then case-insensitive match", () => {
    expect(selectProfile(profiles, "owner")).toEqual({ profile: profiles[0] });
    expect(selectProfile(profiles, profiles[3]!.id)).toEqual({ profile: profiles[3] });
    expect(selectProfile(profiles, " Kids ")).toEqual({ profile: profiles[1] });
    expect(selectProfile(profiles, "GUESTS")).toEqual({ profile: profiles[3] });
  });

  it("returns not_found for unknown selectors and ambiguous for duplicate names", () => {
    expect(selectProfile(profiles, "KIDS")).toEqual({ error: "ambiguous" });
    expect(selectProfile(profiles, "Work")).toEqual({ error: "not_found" });
  });
});

it("reserves 'owner' case-insensitively as a profile name", () => {
  expect(isReservedProfileName("owner")).toBe(true);
  expect(isReservedProfileName(" Owner ")).toBe(true);
  expect(isReservedProfileName("Owners")).toBe(false);
});

it("detects duplicate profile names case-insensitively while excluding the target ID", () => {
  const profiles = [
    { id: "a", name: "Kids" },
    { id: "b", name: "Guests" },
  ];
  expect(isProfileNameTaken(profiles, " kids ")).toBe(true);
  expect(isProfileNameTaken(profiles, "Kids", "a")).toBe(false);
  expect(isProfileNameTaken(profiles, "Work")).toBe(false);
});
