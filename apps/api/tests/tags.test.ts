import { randomUUIDv7 } from "node:crypto";

import { LibrarySnapshotResponseSchema, PullChangesResponseSchema } from "@streamist/core/api";
import type { PublicLibraryEntity } from "@streamist/core/library";
import { LibraryCommandReceiptSchema } from "@streamist/core/management";
import { expect, it, vi } from "vite-plus/test";

import type { LibraryCaller } from "../src/library/types.ts";
import { createTrack, data, openLibrary } from "./library-fixtures.ts";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class {
    readonly ctx: DurableObjectState;
    constructor(ctx: DurableObjectState) {
      this.ctx = ctx;
    }
  },
}));

function unwrap<T>(result: { ok: true; data: T } | { ok: false; error: { message: string } }): T {
  if (!result.ok) {
    throw new Error(result.error.message);
  }
  return result.data;
}

const byType = <T extends PublicLibraryEntity["entityType"]>(
  entities: readonly PublicLibraryEntity[],
  entityType: T,
) =>
  entities.filter(
    (entity): entity is Extract<PublicLibraryEntity, { entityType: T }> =>
      entity.entityType === entityType,
  );

it("syncs tags, cascades their deletion and hides tracks by profile tag rules", async () => {
  const { db, library } = await openLibrary();
  try {
    const userId = randomUUIDv7();
    let revision = 0;
    const caller: LibraryCaller = {
      userId,
      ownerName: "Owner",
      profileId: null,
      mediaOrigin: null,
    };
    async function apply(command: unknown) {
      const response = library.execute(caller, {
        commandId: randomUUIDv7(),
        userId,
        baseRevision: revision,
        createdAt: new Date().toISOString(),
        command,
      });
      const receipt = LibraryCommandReceiptSchema.parse(data(response));
      revision = receipt.revision;
      return receipt;
    }
    function putTrack(trackId: string, tagIds: string[]) {
      revision = createTrack(library, {
        userId,
        revision,
        track: {
          id: trackId,
          albumId,
          artistId,
          tagIds,
        },
      });
    }
    async function pull(profileId?: string) {
      const response = library.sync(
        {
          ...caller,
          profileId: profileId ?? null,
        },
        {
          after: 0,
        },
      );
      return unwrap(PullChangesResponseSchema.parse(response)).entities;
    }

    const artistId = randomUUIDv7();
    const albumId = randomUUIDv7();
    const bgm = randomUUIDv7();
    const r18 = randomUUIDv7();
    const [plainTrack, ratedTrack] = [randomUUIDv7(), randomUUIDv7()];
    expect((await apply({ type: "artist.create", artistId, name: "Artist" })).outcome).toBe(
      "applied",
    );
    expect(
      (
        await apply({
          type: "album.create",
          albumId,
          title: "Album",
          credits: [{ artistId, role: "primary" }],
        })
      ).outcome,
    ).toBe("applied");
    expect((await apply({ type: "tag.create", tagId: bgm, name: "BGM" })).outcome).toBe("applied");
    expect((await apply({ type: "tag.create", tagId: r18, name: "R18" })).outcome).toBe("applied");
    expect(await apply({ type: "tag.create", tagId: randomUUIDv7(), name: "bgm" })).toMatchObject({
      outcome: "rejected",
      errorCode: "tag_name_conflict",
    });
    putTrack(plainTrack, []);
    putTrack(ratedTrack, [r18]);
    expect((await apply({ type: "album.update", albumId, patch: { tagIds: [bgm] } })).outcome).toBe(
      "applied",
    );

    const owned = await pull();
    expect(
      byType(owned, "tag")
        .map(({ name }) => name)
        .toSorted(),
    ).toEqual(["BGM", "R18"]);
    expect(byType(owned, "album")[0]?.tagIds).toEqual([bgm]);

    const created = library.createProfile(caller, {
      name: "Kids",
      defaultVisibility: "visible",
    });
    const profileId = data(created).id;
    const ruled = library.changeProfile(profileId, {
      type: "replaceRules",
      body: {
        rules: [
          { subjectType: "tag", subjectId: r18, effect: "exclude" },
          { subjectType: "tag", subjectId: bgm, effect: "include" },
        ],
      },
    });
    expect(ruled.ok).toBe(true);
    expect(db.prepare("SELECT subject_type FROM profile_visibility_rules").all()).toEqual([
      { subject_type: "tag" },
      { subject_type: "tag" },
    ]);

    const snapshot = await library.snapshot({ ...caller, profileId: profileId });
    const projected = unwrap(LibrarySnapshotResponseSchema.parse(await snapshot.json())).entities;
    expect(byType(projected, "track").map(({ id }) => id)).toEqual([plainTrack]);
    // A tag carried only by hidden music is not named to the profile.
    expect(byType(projected, "tag").map(({ name }) => name)).toEqual(["BGM"]);

    // Saving profile rules advances the library revision.
    revision = library.revision();
    expect((await apply({ type: "tag.delete", tagId: bgm })).outcome).toBe("applied");
    // Only the deleted tag's rules go with it.
    expect(db.prepare("SELECT subject_id FROM profile_visibility_rules").all()).toEqual([
      { subject_id: r18 },
    ]);
    const remaining = await pull();
    expect(byType(remaining, "tag").map(({ name }) => name)).toEqual(["R18"]);
    expect(byType(remaining, "album")[0]?.tagIds).toEqual([]);
    expect((await apply({ type: "tag.delete", tagId: r18 })).outcome).toBe("applied");
    expect(db.prepare("SELECT subject_id FROM profile_visibility_rules").all()).toEqual([]);
  } finally {
    db.close();
  }
});

it.each<{
  name: string;
  defaultVisibility: "visible" | "hidden";
  rules: ["source" | "target", "album" | "tag", "include" | "exclude"][];
  visible: "source" | "target";
}>([
  {
    name: "an album without a rule into one that is shown",
    defaultVisibility: "hidden",
    rules: [["target", "album", "include"]],
    visible: "target",
  },
  {
    name: "an album without a rule into one that its tag shows",
    defaultVisibility: "hidden",
    rules: [["target", "tag", "include"]],
    visible: "target",
  },
  {
    name: "an album that its tag shows into one without a rule",
    defaultVisibility: "hidden",
    rules: [["source", "tag", "include"]],
    visible: "source",
  },
  {
    name: "an album that its tag hides into one that is shown",
    defaultVisibility: "visible",
    rules: [
      ["source", "tag", "exclude"],
      ["target", "album", "include"],
    ],
    visible: "target",
  },
])(
  "shows a profile nothing new by merging $name",
  async ({ defaultVisibility, rules, visible }) => {
    const { db, library } = await openLibrary();
    try {
      const userId = randomUUIDv7();
      const caller: LibraryCaller = {
        userId,
        ownerName: "Owner",
        profileId: null,
        mediaOrigin: null,
      };
      const apply = (command: unknown) =>
        expect(
          data(
            library.execute(caller, {
              commandId: randomUUIDv7(),
              userId,
              baseRevision: library.revision(),
              createdAt: new Date().toISOString(),
              command,
            }),
          ),
        ).toMatchObject({
          outcome: "applied",
        });
      const artistId = randomUUIDv7();
      apply({ type: "artist.create", artistId, name: "Artist" });
      const album = (name: string) => {
        const ids = {
          album: randomUUIDv7(),
          tag: randomUUIDv7(),
          track: randomUUIDv7(),
        };
        apply({
          type: "tag.create",
          tagId: ids.tag,
          name,
        });
        apply({
          type: "album.create",
          albumId: ids.album,
          title: name,
          credits: [{ artistId, role: "primary" }],
        });
        apply({
          type: "album.update",
          albumId: ids.album,
          patch: {
            tagIds: [ids.tag],
          },
        });
        createTrack(library, {
          userId,
          revision: library.revision(),
          track: {
            id: ids.track,
            albumId: ids.album,
            artistId,
          },
        });
        return ids;
      };
      const albums = { source: album("Source"), target: album("Target") };
      const profileId = data(
        library.createProfile(caller, {
          name: "Kids",
          defaultVisibility,
        }),
      ).id;
      data(
        library.changeProfile(profileId, {
          type: "replaceRules",
          body: {
            rules: rules.map(([which, subjectType, effect]) => ({
              subjectType,
              subjectId: albums[which][subjectType],
              effect,
            })),
          },
        }),
      );
      const visibleTracks = async () => {
        const snapshot = await library.snapshot({ ...caller, profileId });
        return byType(
          unwrap(LibrarySnapshotResponseSchema.parse(await snapshot.json())).entities,
          "track",
        ).map(({ id }) => id);
      };
      expect(await visibleTracks()).toEqual([albums[visible].track]);
      apply({
        type: "album.merge",
        sourceAlbumId: albums.source.album,
        targetAlbumId: albums.target.album,
      });
      expect(await visibleTracks()).toEqual([albums[visible].track]);
    } finally {
      db.close();
    }
  },
);

it("keeps a merged album's profile rules on its tracks", async () => {
  const { db, library } = await openLibrary();
  try {
    const userId = randomUUIDv7();
    const caller: LibraryCaller = {
      userId,
      ownerName: "Owner",
      profileId: null,
      mediaOrigin: null,
    };
    let revision = 0;
    const apply = (command: unknown) => {
      const receipt = LibraryCommandReceiptSchema.parse(
        data(
          library.execute(caller, {
            commandId: randomUUIDv7(),
            userId,
            baseRevision: revision,
            createdAt: new Date().toISOString(),
            command,
          }),
        ),
      );
      revision = receipt.revision;
      return receipt.outcome;
    };
    const artistId = randomUUIDv7();
    const [hidden, shown, plain] = [randomUUIDv7(), randomUUIDv7(), randomUUIDv7()];
    expect(apply({ type: "artist.create", artistId, name: "Artist" })).toBe("applied");
    for (const albumId of [hidden, shown, plain]) {
      apply({
        type: "album.create",
        albumId,
        title: "Album",
        credits: [{ artistId, role: "primary" }],
      });
    }
    const [hiddenTrack, ruledTrack, shownTrack] = [randomUUIDv7(), randomUUIDv7(), randomUUIDv7()];
    revision = createTrack(library, {
      userId,
      revision,
      track: { id: hiddenTrack, albumId: hidden, artistId },
    });
    revision = createTrack(library, {
      userId,
      revision,
      track: { id: ruledTrack, albumId: hidden, artistId },
    });
    revision = createTrack(library, {
      userId,
      revision,
      track: { id: shownTrack, albumId: shown, artistId },
    });
    const profileId = data(
      library.createProfile(caller, { name: "Kids", defaultVisibility: "visible" }),
    ).id;
    data(
      library.changeProfile(profileId, {
        type: "replaceRules",
        body: {
          rules: [
            { subjectType: "album", subjectId: hidden, effect: "exclude" },
            { subjectType: "track", subjectId: ruledTrack, effect: "include" },
            { subjectType: "album", subjectId: shown, effect: "exclude" },
          ],
        },
      }),
    );
    revision = library.revision();
    const visibleTracks = async () => {
      const snapshot = await library.snapshot({ ...caller, profileId });
      return byType(
        unwrap(LibrarySnapshotResponseSchema.parse(await snapshot.json())).entities,
        "track",
      )
        .map(({ id }) => id)
        .toSorted();
    };
    expect(await visibleTracks()).toEqual([ruledTrack]);

    expect(apply({ type: "album.merge", sourceAlbumId: hidden, targetAlbumId: plain })).toBe(
      "applied",
    );
    // The hidden album's track stays hidden; the track with its own rule keeps it.
    expect(await visibleTracks()).toEqual([ruledTrack]);
    // A target with the same rule needs no track rules.
    expect(apply({ type: "album.merge", sourceAlbumId: shown, targetAlbumId: plain })).toBe(
      "applied",
    );
    expect(await visibleTracks()).toEqual([ruledTrack]);
    expect(
      db
        .prepare(
          "SELECT subject_type, subject_id, effect FROM profile_visibility_rules ORDER BY subject_id",
        )
        .all(),
    ).toEqual(
      [
        { subject_type: "track", subject_id: hiddenTrack, effect: "exclude" },
        { subject_type: "track", subject_id: ruledTrack, effect: "include" },
        { subject_type: "track", subject_id: shownTrack, effect: "exclude" },
      ].toSorted((left, right) => left.subject_id.localeCompare(right.subject_id)),
    );
  } finally {
    db.close();
  }
});
