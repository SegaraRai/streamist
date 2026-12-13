import { randomUUIDv7 } from "node:crypto";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import {
  LibraryCommandReceiptSchema,
  LibrarySnapshotResponseSchema,
  PullChangesResponseSchema,
  type PublicLibraryEntity,
} from "@streamist/core";
import { expect, it, vi } from "vite-plus/test";

import type { Env } from "../src/env.ts";
import { LibraryDurableObject } from "../src/library/durable-object.ts";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class {
    readonly ctx: DurableObjectState;
    constructor(ctx: DurableObjectState) {
      this.ctx = ctx;
    }
  },
}));

async function openLibrary() {
  const db = new DatabaseSync(":memory:");
  let ready: Promise<void> | undefined;
  const state = {
    blockConcurrencyWhile(init: () => Promise<void>) {
      ready = init();
      return ready;
    },
    storage: {
      deleteAlarm: async () => {},
      transactionSync(fn: () => void) {
        db.exec("BEGIN");
        try {
          fn();
          db.exec("COMMIT");
        } catch (error) {
          db.exec("ROLLBACK");
          throw error;
        }
      },
      sql: {
        exec(sql: string, ...args: SQLInputValue[]) {
          if (!args.length && !/^\s*(SELECT|WITH|PRAGMA)/iu.test(sql)) {
            db.exec(sql);
            return [];
          }
          return db.prepare(sql).all(...args);
        },
      },
    },
  } as unknown as DurableObjectState;
  const library = new LibraryDurableObject(state, {} as Env);
  await ready;
  return { db, library };
}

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
    const origin = "https://library.internal";
    async function apply(command: unknown) {
      const response = await library.fetch(
        new Request(`${origin}/commands?userId=${userId}`, {
          method: "POST",
          body: JSON.stringify({
            commandId: randomUUIDv7(),
            userId,
            baseRevision: revision,
            createdAt: new Date().toISOString(),
            command,
          }),
        }),
      );
      const receipt = LibraryCommandReceiptSchema.parse(
        (await response.json<{ data: unknown }>()).data,
      );
      revision = receipt.revision;
      return receipt;
    }
    async function putTrack(trackId: string, tagIds: string[]) {
      const now = new Date().toISOString();
      const response = await library.fetch(
        new Request(`${origin}/mutations?userId=${userId}`, {
          method: "POST",
          body: JSON.stringify({
            mutations: [
              {
                mutationId: randomUUIDv7(),
                deviceId: randomUUIDv7(),
                userId,
                baseRevision: revision,
                createdAt: now,
                operation: {
                  type: "put",
                  entityType: "track",
                  entityId: trackId,
                  value: {
                    entityType: "track",
                    id: trackId,
                    userId,
                    title: trackId,
                    albumId,
                    primaryArtistId: artistId,
                    sourceFileId: randomUUIDv7(),
                    trackNumber: 1,
                    durationMs: 1_000,
                    tagIds,
                    revision: 0,
                    createdAt: now,
                    updatedAt: now,
                  },
                },
              },
            ],
          }),
        }),
      );
      revision = (await response.json<{ data: { revision: number } }>()).data.revision;
    }
    async function pull(profileId?: string) {
      const response = await library.fetch(
        new Request(`${origin}/sync?after=0&userId=${userId}`, {
          headers: profileId ? { "x-streamist-profile": profileId } : {},
        }),
      );
      return unwrap(PullChangesResponseSchema.parse(await response.json())).entities;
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
    await putTrack(plainTrack, []);
    await putTrack(ratedTrack, [r18]);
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

    const created = await library.fetch(
      new Request(`${origin}/profiles?userId=${userId}`, {
        method: "POST",
        body: JSON.stringify({ name: "Kids", defaultVisibility: "visible" }),
      }),
    );
    const profileId = (await created.json<{ data: { id: string } }>()).data.id;
    const ruled = await library.fetch(
      new Request(`${origin}/profiles/${profileId}/rules?userId=${userId}`, {
        method: "PUT",
        body: JSON.stringify({
          rules: [{ subjectType: "tag", subjectId: r18, effect: "exclude" }],
        }),
      }),
    );
    expect(ruled.status).toBe(200);
    expect(db.prepare("SELECT subject_type FROM profile_visibility_rules").all()).toEqual([
      { subject_type: "tag" },
    ]);

    const snapshot = await library.fetch(
      new Request(`${origin}/snapshot?userId=${userId}`, {
        headers: { "x-streamist-profile": profileId },
      }),
    );
    const projected = unwrap(LibrarySnapshotResponseSchema.parse(await snapshot.json())).entities;
    expect(byType(projected, "track").map(({ id }) => id)).toEqual([plainTrack]);
    // A tag carried only by hidden music is not named to the profile.
    expect(byType(projected, "tag").map(({ name }) => name)).toEqual(["BGM"]);

    // Saving profile rules advances the library revision.
    const current = await library.fetch(new Request(`${origin}/revision?userId=${userId}`));
    revision = (await current.json<{ data: { revision: number } }>()).data.revision;
    expect((await apply({ type: "tag.delete", tagId: bgm })).outcome).toBe("applied");
    const remaining = await pull();
    expect(byType(remaining, "tag").map(({ name }) => name)).toEqual(["R18"]);
    expect(byType(remaining, "album")[0]?.tagIds).toEqual([]);
  } finally {
    db.close();
  }
});
