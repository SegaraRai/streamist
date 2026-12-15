import { randomUUIDv7 } from "node:crypto";

import {
  LibraryCommandReceiptSchema,
  LibrarySnapshotResponseSchema,
  PullChangesResponseSchema,
  type PublicLibraryEntity,
} from "@streamist/core";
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
      const response = library.sync({ ...caller, profileId: profileId ?? null }, { after: "0" });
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
