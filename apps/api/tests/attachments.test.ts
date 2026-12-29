import { randomUUIDv7 } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import { agentToolHandlers } from "@streamist/core/agent";
import { CompleteUploadResponseSchema, CreateUploadApiResponseSchema } from "@streamist/core/api";
import { crc32 } from "@streamist/core/crc32";
import { plannedArtifacts } from "@streamist/core/ingest";
import { EntitySchema, type PublicAttachment } from "@streamist/core/library";
import { LIMITS } from "@streamist/core/limits";
import { RepairReportSchema } from "@streamist/core/maintenance";
import { LibraryCommandReceiptSchema } from "@streamist/core/management";
import type { SourceFileKind } from "@streamist/core/media";
import { expect, it, vi } from "vite-plus/test";

import type { Env } from "../src/env.ts";
import { persistEntity } from "../src/library/entity-writes.ts";
import { materializeIngest } from "../src/library/ingest.ts";
import { canAccessMedia } from "../src/library/media.ts";
import { LibraryScope } from "../src/library/scope.ts";
import type { LibraryCaller } from "../src/library/types.ts";
import { sha256, sha256Hex } from "../src/utils.ts";
import { fakeD1, openAccountsDb } from "./d1-fixtures.ts";
import { audioAnalysis, createTrack, data, openLibrary } from "./library-fixtures.ts";
import { wholeLibrary } from "./whole-library.ts";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class {
    readonly ctx: DurableObjectState;
    readonly env: Env;
    constructor(ctx: DurableObjectState, env: Env) {
      this.ctx = ctx;
      this.env = env;
    }
  },
  WorkflowEntrypoint: Object,
}));
vi.mock("cloudflare:workflows", () => ({ NonRetryableError: Error }));

const { app } = await import("../src/index.ts");
const { cleanupStaleUploads } = await import("../src/uploads/uploads.ts");

/** An account whose library has two albums, each with one track. */
async function openAccount() {
  const opened = await openLibrary({
    env: {
      LIBRARY_CACHE: {
        get: async () => null,
        put: async () => {},
      } as unknown as Env["LIBRARY_CACHE"],
    },
  });
  const { library } = opened;
  const userId = randomUUIDv7();
  const caller: LibraryCaller = { userId, ownerName: "Owner", profileId: null, mediaOrigin: null };
  const execute = (command: object) => {
    const commandId = randomUUIDv7();
    const receipt = LibraryCommandReceiptSchema.parse(
      data(
        library.execute(caller, {
          commandId,
          userId,
          baseRevision: library.revision(),
          createdAt: new Date().toISOString(),
          command,
        }),
      ),
    );
    expect(receipt).toMatchObject({ outcome: "applied" });
    return commandId;
  };
  const artistId = randomUUIDv7();
  const albumId = randomUUIDv7();
  const otherAlbumId = randomUUIDv7();
  execute({ type: "artist.create", artistId, name: "Artist" });
  for (const id of [albumId, otherAlbumId]) {
    execute({
      type: "album.create",
      albumId: id,
      title: "Album",
      credits: [{ artistId, role: "primary" }],
    });
    createTrack(library, {
      userId,
      revision: library.revision(),
      track: { id: randomUUIDv7(), albumId: id, artistId },
    });
  }
  return { ...opened, userId, caller, execute, albumId, otherAlbumId };
}

const attachments = (library: Parameters<typeof wholeLibrary>[0]) =>
  wholeLibrary(library).filter(
    (entity): entity is PublicAttachment => entity.entityType === "attachment",
  );

/** Serves the API to the account, with a bucket that holds `objects`. */
async function serve(account: Awaited<ReturnType<typeof openAccount>>) {
  const objects = new Map<string, Uint8Array>();
  const accounts = openAccountsDb();
  const bearer = "a".repeat(43);
  const now = Date.now();
  accounts
    .prepare(
      `INSERT INTO users (id, username, display_name, durable_object_name, created_at, updated_at, locale, is_owner)
       VALUES (?, 'owner', 'Owner', 'owner', 0, 0, 'en', 1)`,
    )
    .run(account.userId);
  accounts
    .prepare(
      `INSERT INTO oauth_grants (id, user_id, client_id, scope, created_at)
       VALUES ('grant', ?, 'streamist-cli', 'library:read library:write uploads', 0)`,
    )
    .run(account.userId);
  accounts
    .prepare(
      "INSERT INTO oauth_access_tokens (token_hash, grant_id, expires_at) VALUES (?, 'grant', ?)",
    )
    .run(await sha256(bearer), now + 60_000);
  const env = {
    APP_ORIGIN: "https://streamist.example",
    R2_ACCOUNT_ID: "account",
    R2_ACCESS_KEY_ID: "key",
    R2_SECRET_ACCESS_KEY: "secret",
    R2_BUCKET_NAME: "media",
    ACCOUNTS: fakeD1(accounts),
    LIBRARIES: { getByName: () => account.library },
    MEDIA: {
      head: async (key: string) => {
        const bytes = objects.get(key);
        return bytes ? { size: bytes.length } : null;
      },
      get: async (key: string) => {
        const bytes = objects.get(key);
        return bytes ? { size: bytes.length, body: new Blob([bytes.slice()]).stream() } : null;
      },
      delete: async (key: string) => void objects.delete(key),
    },
  } as unknown as Env;
  const post = async (path: string, body: object) => {
    const response = await app.request(
      `https://streamist.example/api${path}`,
      {
        method: "POST",
        headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" },
        body: JSON.stringify(body),
      },
      env,
    );
    return { status: response.status, body: await response.json() };
  };
  /** Stages a file for an album and puts its bytes where the upload URL would. */
  const stage = async (filename: string, bytes: Uint8Array, albumId: string = account.albumId) => {
    const staged = await post("/uploads", {
      filename,
      byteSize: bytes.length,
      attachmentAlbumId: albumId,
    });
    if (staged.status !== 200) {
      return { ...staged, key: "", complete: null };
    }
    const created = CreateUploadApiResponseSchema.parse(staged.body);
    if (!created.ok) {
      throw new Error("The upload was refused");
    }
    const { sourceId, sourceFileId } = created.data;
    const key = `users/${account.userId}/sources/${sourceId}/${sourceFileId}`;
    objects.set(key, bytes);
    return {
      ...staged,
      key,
      complete: () => post(`/uploads/${sourceId}/${sourceFileId}/complete`, { sourceFileId }),
    };
  };
  /** The tools that agents use over MCP, with the token of the account. */
  const tools = agentToolHandlers({
    fetch: async (path, init) =>
      app.request(
        `https://streamist.example/api${path}`,
        {
          ...init,
          headers: {
            ...Object.fromEntries(new Headers(init.headers)),
            authorization: `Bearer ${bearer}`,
          },
        },
        env,
      ),
    userId: account.userId,
    newId: () => randomUUIDv7(),
    scopes: new Set(["library:read", "library:write", "uploads"]),
    previewSecret: "secret",
  });
  return {
    accounts,
    env,
    objects,
    post,
    stage,
    tools,
  };
}

it("attaches a file to an album and supports listing, renaming, exporting, and downloading", async () => {
  const account = await openAccount();
  const { library, caller, albumId, execute } = account;
  const { accounts, env, objects, stage } = await serve(account);
  const bytes = new TextEncoder().encode("booklet");
  const staged = await stage("Scans/Booklet.pdf", bytes);
  const completed = await staged.complete!();
  expect(completed.status).toBe(200);
  const [attachment] = attachments(library);
  expect(CompleteUploadResponseSchema.parse(completed.body)).toEqual({
    ok: true,
    data: { outcome: "attached", attachmentId: attachment!.id },
  });
  expect(attachment).toMatchObject({
    albumId,
    name: "Booklet.pdf",
    sourceFile: { mediaType: "application/pdf", byteSize: bytes.length, kind: "supplemental" },
  });
  expect(
    account.db
      .prepare("SELECT sha256, crc32 FROM source_files WHERE object_key = ?")
      .get(staged.key),
  ).toEqual({ sha256: await sha256Hex(bytes), crc32: crc32(bytes) });

  // Stale and uncommitted upload cleanup both preserve direct album attachments.
  accounts.exec("UPDATE uploads SET completed_at = 1, last_activity_at = 1");
  await cleanupStaleUploads(env);
  expect(objects.has(staged.key)).toBe(true);
  expect(attachments(library)).toHaveLength(1);
  const [{ source_id }] = accounts.prepare("SELECT source_id FROM uploads").all() as [
    { source_id: string },
  ];
  expect(library.discardUncommittedSource(caller.userId, source_id)).toEqual({
    committed: true,
    discarded: 0,
  });

  execute({
    type: "attachment.update",
    attachmentId: attachment!.id,
    patch: { name: "Notes.pdf" },
  });
  const path = attachment!.sourceFile!.downloadPath!;
  expect(data(library.mediaLinks(caller, { paths: [path] })).links).toEqual([
    expect.objectContaining({ filename: "Notes.pdf", objectKey: staged.key }),
  ]);
});

it("lets an agent add, find, rename, move and delete an attachment", async () => {
  const account = await openAccount();
  const { library, albumId, otherAlbumId } = account;
  const { objects, tools } = await serve(account);
  const value = ({ value: answer, isError }: { value: unknown; isError: boolean }) => {
    expect(isError).toBe(false);
    return answer as {
      sourceId: never;
      sourceFileId: never;
      attachmentId: never;
      attachments: object[];
    };
  };
  const prepare = (id: string, filename: string) =>
    tools.prepare_attachment_upload({ albumId: id as never, filename, byteSize: 3 });
  expect(await prepare(randomUUIDv7(), "rip.log")).toMatchObject({
    isError: true,
    value: { missing: true },
  });
  expect(await prepare(albumId, "song.flac")).toMatchObject({
    isError: true,
    value: { outcome: "invalid_file" },
  });

  const staged = value(await prepare(albumId, "rip.log"));
  objects.set(
    `users/${account.userId}/sources/${String(staged.sourceId)}/${String(staged.sourceFileId)}`,
    new Uint8Array([1, 2, 3]),
  );
  const { attachmentId } = value(
    await tools.finish_attachment_upload({
      sourceId: staged.sourceId,
      sourceFileId: staged.sourceFileId,
    }),
  );
  const listed = async (id: string) =>
    value(await tools.get_collection({ id: id as never, kind: "album" })).attachments;
  expect(await listed(albumId)).toEqual([
    { id: attachmentId, name: "rip.log", mediaType: "text/plain", byteSize: 3 },
  ]);

  const revision = () => library.revision() as never;
  value(
    await tools.update_attachment({
      attachmentId,
      baseRevision: revision(),
      patch: { name: "EAC.log" },
    }),
  );
  value(
    await tools.move_attachment({
      attachmentId,
      albumId: otherAlbumId as never,
      baseRevision: revision(),
    }),
  );
  expect(await listed(albumId)).toEqual([]);
  expect(await listed(otherAlbumId)).toMatchObject([{ name: "EAC.log" }]);
  value(await tools.delete_attachment({ attachmentId, baseRevision: revision() }));
  expect(await listed(otherAlbumId)).toEqual([]);
});

it("completes an upload whose attachment already exists in the library instead of deleting its file", async () => {
  const account = await openAccount();
  const { accounts, env, objects, stage } = await serve(account);
  const staged = await stage("rip.log", new Uint8Array([1]));
  await staged.complete!();
  const abandoned = await stage("other.log", new Uint8Array([2]));
  // Simulate a lost completion response after the library already stored the attachment.
  accounts.exec(
    "UPDATE uploads SET completed_at = NULL, last_activity_at = 1; UPDATE upload_sources SET committed_at = NULL",
  );
  expect(await cleanupStaleUploads(env)).toMatchObject({ aborted: 1, failed: 0 });
  expect([staged.key, abandoned.key].map((key) => objects.has(key))).toEqual([true, false]);
  expect(
    accounts
      .prepare(
        `SELECT filename, completed_at IS NOT NULL AS completed, committed_at IS NOT NULL AS committed
         FROM uploads JOIN upload_sources ON upload_sources.id = source_id`,
      )
      .all(),
  ).toEqual([{ filename: "rip.log", completed: 1, committed: 1 }]);
  expect(accounts.prepare("SELECT COUNT(*) AS n FROM upload_sources").get()).toEqual({ n: 1 });
});

it("rejects audio and image files as attachments and missing target albums", async () => {
  const account = await openAccount();
  const { stage } = await serve(account);
  const bytes = new Uint8Array([1]);
  expect((await stage("song.flac", bytes)).status).toBe(400);
  expect((await stage("cover.png", bytes)).status).toBe(400);
  expect((await stage("rip.log", bytes, randomUUIDv7())).status).toBe(404);
  const orphaned = await stage("rip.log", bytes);
  account.execute({ type: "album.delete", albumId: account.albumId });
  expect((await orphaned.complete!()).status).toBe(404);
  expect(attachments(account.library)).toEqual([]);
});

it("moves, trashes and restores an attachment with its file", async () => {
  const account = await openAccount();
  const { library, caller, albumId, otherAlbumId, execute } = account;
  const { stage } = await serve(account);
  await (
    await stage("rip.log", new Uint8Array([1]))
  ).complete!();
  const { id: attachmentId } = attachments(library)[0]!;

  execute({ type: "attachment.move", attachmentId, albumId: otherAlbumId });
  expect(attachments(library)).toMatchObject([{ albumId: otherAlbumId }]);
  execute({ type: "album.merge", sourceAlbumId: otherAlbumId, targetAlbumId: albumId });
  expect(attachments(library)).toMatchObject([{ albumId }]);

  const deleted = execute({ type: "attachment.delete", attachmentId });
  expect(attachments(library)).toEqual([]);
  expect(data(library.trashOriginals(caller, deleted)).files).toMatchObject([{ name: "rip.log" }]);
  expect(data(library.trash(caller)).entries).toMatchObject([
    { kind: "attachment", name: "rip.log", byteSize: 1 },
  ]);
  const album = execute({ type: "album.delete", albumId });
  // Restoring the attachment requires its parent album and restores its source file.
  expect(library.restoreTrash(caller, deleted)).toMatchObject({ ok: false, requires: [album] });
  data(library.restoreTrash(caller, album));
  data(library.restoreTrash(caller, deleted));
  expect(attachments(library)).toMatchObject([
    { id: attachmentId, albumId, sourceFile: { filename: "rip.log" } },
  ]);
});

it("shows an attachment to a managed profile only with its album", async () => {
  const account = await openAccount();
  const { library, caller, albumId } = account;
  const { stage } = await serve(account);
  await (
    await stage("rip.log", new Uint8Array([1]))
  ).complete!();
  const sourceFileId = attachments(library)[0]!.sourceFile!.downloadPath!.split("/").at(-1)!;
  const profile = (visibleAlbum: string | null) => {
    const id = randomUUIDv7();
    account.db
      .prepare(
        `INSERT INTO profiles(profile_id, name, kind, default_visibility, created_at, updated_at)
         VALUES (?, 'Guest', 'managed', 'hidden', 0, 0)`,
      )
      .run(id);
    if (visibleAlbum) {
      account.db
        .prepare(
          `INSERT INTO profile_visibility_rules(profile_id, subject_type, subject_id, effect, updated_at)
           VALUES (?, 'album', ?, 'include', 0)`,
        )
        .run(id, visibleAlbum);
    }
    return new LibraryScope(library, { ...caller, profileId: id });
  };
  expect(canAccessMedia(profile(albumId), "source", sourceFileId)).toBe(true);
  expect(canAccessMedia(profile(account.otherAlbumId), "source", sourceFileId)).toBe(false);
});

/** Imports one audio file with a log, a booklet and its lyrics beside it. */
async function importWithFiles() {
  const { db, library } = await openLibrary({
    env: {
      TRANSFORM_QUEUE: { sendBatch: async () => {} } as unknown as Env["TRANSFORM_QUEUE"],
    },
  });
  const userId = randomUUIDv7();
  const caller: LibraryCaller = { userId, ownerName: "Owner", profileId: null, mediaOrigin: null };
  const sourceId = randomUUIDv7();
  const files = (
    [
      ["audio", "take.flac"],
      ["supplemental", "rip.log"],
      ["supplemental", "Booklet.pdf"],
      ["supplemental", "take.lrc"],
    ] satisfies [SourceFileKind, string][]
  ).map(([kind, filename]) => {
    const sourceFileId = randomUUIDv7();
    const objectKey = `users/${userId}/sources/${sourceId}/${sourceFileId}`;
    const file = { sourceFileId, objectKey, filename, kind };
    data(
      library.storeUploadedFile(caller, {
        ...file,
        sourceId,
        mediaType: "application/octet-stream",
        byteSize: 4,
        sha256: "a".repeat(64),
        crc32: 0,
        cueBinding: null,
      }),
    );
    return { ...file, sha256: "a".repeat(64), cueBinding: null, imageOwner: null };
  });
  const { job } = data(
    library.commitSource(caller, { sourceId, executor: "cloud", files, cueSheets: [] }),
  );
  const { command } = data(library.jobItems(job.id)).items[0]!;
  const finish = () =>
    library.ctx.storage.transactionSync(() =>
      materializeIngest(
        library,
        command,
        plannedArtifacts(command).map((artifact) =>
          artifact.spec.kind === "audio"
            ? {
                outcome: "ready" as const,
                artifactId: artifact.artifactId,
                objectKey: artifact.destinationObjectKey,
                byteSize: 1,
                sha256: "b".repeat(64),
                crc32: 0,
                durationMs: 1_000,
                analysis: audioAnalysis(),
              }
            : { outcome: "discarded" as const, artifactId: artifact.artifactId },
        ),
      ),
    );
  finish();
  return { db, library, caller, userId, finish };
}

const names = (library: Parameters<typeof wholeLibrary>[0]) =>
  attachments(library)
    .map(({ name }) => name)
    .toSorted();

it("attaches files uploaded for a merged album to the merge target", async () => {
  const account = await openAccount();
  const { library, albumId, otherAlbumId, execute } = account;
  const { stage } = await serve(account);
  const bytes = new TextEncoder().encode("log");
  const before = await stage("before.log", bytes);
  execute({
    type: "album.merge",
    sourceAlbumId: albumId,
    targetAlbumId: otherAlbumId,
  });
  const after = await stage("after.log", bytes);
  expect((await before.complete!()).status).toBe(200);
  expect((await after.complete!()).status).toBe(200);
  expect(attachments(library).map((attachment) => [attachment.name, attachment.albumId])).toEqual(
    expect.arrayContaining([
      ["before.log", otherAlbumId],
      ["after.log", otherAlbumId],
    ]),
  );
});

it("attaches supplemental import files (including lyrics) to the imported album", async () => {
  const { library, caller, userId, finish } = await importWithFiles();
  expect(names(library)).toEqual(["Booklet.pdf", "rip.log", "take.lrc"]);
  const album = wholeLibrary(library).find(({ entityType }) => entityType === "album")!;
  expect(attachments(library).every(({ albumId }) => albumId === album.id)).toBe(true);
  const exported = (quality: "original" | "encoded") =>
    data(library.mediaArchive(caller, { ids: [album.id], quality })).files.map(({ name }) =>
      name.split("/").at(-1),
    );
  expect(exported("original")).toEqual(
    expect.arrayContaining(["Booklet.pdf", "rip.log", "take.lrc"]),
  );
  expect(exported("encoded")).toHaveLength(1);

  // Re-materializing an import file neither recreates deleted attachments nor duplicates existing ones.
  const { id } = attachments(library).find(({ name }) => name === "rip.log")!;
  data(
    library.execute(caller, {
      commandId: randomUUIDv7(),
      userId,
      baseRevision: library.revision(),
      createdAt: new Date().toISOString(),
      command: { type: "attachment.delete", attachmentId: id },
    }),
  );
  finish();
  expect(names(library)).toEqual(["Booklet.pdf", "take.lrc"]);
});

/** Removes attachment rows to simulate a library migrated from before album attachments existed. */
function forgetAttachments(db: DatabaseSync) {
  db.exec(`DELETE FROM attachments; DELETE FROM records WHERE type = 'attachment'`);
}

it("backfills attachments for earlier imports during repair", async () => {
  const { db, library, userId } = await importWithFiles();
  forgetAttachments(db);
  const repair = async (apply: boolean) =>
    RepairReportSchema.parse(data(await library.repair(apply, userId))).unattachedFiles;
  expect(await repair(false)).toBe(3);
  expect(names(library)).toEqual([]);
  expect(await repair(true)).toBe(3);
  expect(names(library)).toEqual(["Booklet.pdf", "rip.log", "take.lrc"]);
  expect(await repair(true)).toBe(0);
});

it("retains imported supplemental files until their album is deleted, not when tracks are deleted", async () => {
  const { db, library, caller, userId } = await importWithFiles();
  const execute = (command: object) =>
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
    ).toMatchObject({ outcome: "applied" });
  const idOf = (type: string) =>
    wholeLibrary(library).find(({ entityType }) => entityType === type)!.id;
  const files = () =>
    db
      .prepare("SELECT filename FROM source_files ORDER BY filename")
      .all()
      .map(({ filename }) => filename);
  execute({
    type: "track.delete",
    trackId: idOf("track"),
  });
  expect(files()).toEqual(["Booklet.pdf", "rip.log", "take.lrc"]);
  execute({
    type: "album.delete",
    albumId: idOf("album"),
  });
  expect(files()).toEqual([]);
});

it("attaches all supplemental files from an import even when the album is at the manual attachment limit", async () => {
  const { db, library, userId, finish } = await importWithFiles();
  forgetAttachments(db);
  const { id: albumId } = db.prepare("SELECT id FROM albums").get() as { id: string };
  const { id: sourceId } = db.prepare("SELECT id FROM sources").get() as { id: string };
  const record = {
    userId,
    revision: 0,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
  const attachment = () => {
    const sourceFileId = randomUUIDv7();
    return [
      {
        entityType: "sourceFile",
        id: sourceFileId,
        sourceId,
        kind: "supplemental",
        filename: "more.log",
        mediaType: "text/plain",
        byteSize: 1,
        ...record,
      },
      {
        entityType: "attachment",
        id: randomUUIDv7(),
        name: "more.log",
        albumId,
        sourceFileId,
        ...record,
      },
    ];
  };
  library.ctx.storage.transactionSync(() => {
    for (const entity of Array.from({ length: LIMITS.albumAttachments }, attachment).flat()) {
      persistEntity(library, EntitySchema.parse(entity), library.revision(), Date.now());
    }
  });
  finish();
  expect(names(library)).toHaveLength(LIMITS.albumAttachments + 3);
  expect(library.attachmentRoom(albumId)).toBe(0);

  // It holds up no import of anything else, but takes no more from one.
  const importBatch = (batchId: string, entities: object[]) =>
    library.importLibraryBatch({
      batchId,
      userId,
      batch: {
        entities,
      },
    });
  expect(
    await importBatch("tag", [{ entityType: "tag", id: randomUUIDv7(), name: "Tag", ...record }]),
  ).toMatchObject({ ok: true });
  expect(JSON.stringify(await importBatch("more", attachment()))).toContain(
    `the limit is ${String(LIMITS.albumAttachments)}`,
  );
});
