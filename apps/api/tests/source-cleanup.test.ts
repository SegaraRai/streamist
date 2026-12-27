import { randomUUIDv7 } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import { plannedArtifacts } from "@streamist/core/ingest";
import { EntitySchema, type ImagePalette } from "@streamist/core/library";
import type { SourceFileKind } from "@streamist/core/media";
import { expect, it, vi } from "vite-plus/test";

import { libraryEntity } from "../src/library/entities.ts";
import { persistEntity } from "../src/library/entity-writes.ts";
import { discardObjects, materializeIngest } from "../src/library/ingest.ts";
import { recomputeJob } from "../src/library/jobs.ts";
import { publicLibrarySnapshot } from "../src/library/public-library.ts";
import type { LibraryCaller } from "../src/library/types.ts";
import { audioAnalysis, createTrack, data, openLibrary } from "./library-fixtures.ts";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class {
    readonly ctx: DurableObjectState;
    constructor(ctx: DurableObjectState) {
      this.ctx = ctx;
    }
  },
}));

const palette: ImagePalette = {
  algorithm: "oklab-kmeans-v1",
  dominant: "#223344",
  accent: "#88ccaa",
  swatches: [
    {
      hex: "#88ccaa",
      population: 1,
      x: 0.5,
      y: 0.5,
      lightness: 0.7,
      chroma: 0.1,
      hue: 160,
    },
  ],
};

/**
 * Uploads one audio file with a log beside it and commits the source. With `ingest`, the
 * transcoder returns the track and its embedded artwork.
 */
async function importAlbum({
  ingest,
  executor = "cloud",
}: {
  ingest: boolean;
  executor?: "cloud" | "local";
}) {
  const { db, library } = await openLibrary();
  const userId = randomUUIDv7();
  const caller: LibraryCaller = {
    userId,
    ownerName: "Owner",
    profileId: null,
    mediaOrigin: null,
  };
  const sourceId = randomUUIDv7();
  const store = (kind: SourceFileKind, filename: string) => {
    const sourceFileId = randomUUIDv7();
    const objectKey = `users/${userId}/sources/${sourceId}/${sourceFileId}`;
    data(
      library.storeUploadedFile(caller, {
        sourceId,
        sourceFileId,
        kind,
        filename,
        mediaType: kind === "audio" ? "audio/flac" : "text/plain",
        byteSize: 4,
        sha256: "a".repeat(64),
        crc32: 0,
        objectKey,
        cueBinding: null,
      }),
    );
    return { sourceFileId, objectKey, filename, kind };
  };
  const audio = store("audio", "take.flac");
  const log = store("supplemental", "rip.log");
  const { job } = data(
    library.commitSource(caller, {
      sourceId,
      executor,
      files: [audio, log].map((file) => ({
        ...file,
        sha256: "a".repeat(64),
        cueBinding: null,
        imageOwner: null,
      })),
      cueSheets: [],
    }),
  );
  if (ingest) {
    const [item] = data(library.jobItems(job.id)).items;
    const command = item!.command;
    // The file embeds one picture: the outputs of the others are discarded.
    const artifacts = plannedArtifacts(command).map((artifact) =>
      artifact.spec.kind !== "audio" && artifact.spec.picture > 0
        ? {
            outcome: "discarded" as const,
            artifactId: artifact.artifactId,
          }
        : {
            outcome: "ready" as const,
            artifactId: artifact.artifactId,
            objectKey: artifact.destinationObjectKey,
            byteSize: 1,
            sha256: "b".repeat(64),
            crc32: 0,
            ...(artifact.spec.kind === "audio"
              ? { durationMs: 1_000, analysis: audioAnalysis() }
              : artifact.spec.kind === "image"
                ? { width: Math.min(artifact.spec.width, 600), height: 600, palette }
                : {}),
          },
    );
    library.ctx.storage.transactionSync(() =>
      materializeIngest(library, command, artifacts, undefined, undefined, [
        {
          picture: 0,
          sha256: "c".repeat(64),
          mediaType: "image/png",
          kind: "front_cover",
        },
      ]),
    );
  }
  return { db, library, caller, userId, sourceId, job, audio, log };
}

function liveSourceFiles(db: DatabaseSync) {
  return db
    .prepare("SELECT id FROM source_files ORDER BY id")
    .all()
    .map(({ id }) => id);
}

function queuedDeletions(db: DatabaseSync) {
  return db
    .prepare("SELECT object_key AS objectKey FROM deletion_outbox")
    .all()
    .map(({ objectKey }) => objectKey);
}

const entityId = (db: DatabaseSync, entityType: string) =>
  db.prepare("SELECT id FROM records WHERE type = ? AND deleted = 0").get(entityType)?.id as string;

it("deletes a track's original with the track and the log with the album, once the trash is purged", async () => {
  const { db, library, caller, userId, audio, log } = await importAlbum({
    ingest: true,
  });
  try {
    // The album keeps its embedded artwork, which does not keep the audio file.
    expect(entityId(db, "image")).toBeTruthy();
    const uploaded = new Set<unknown>([audio.sourceFileId, log.sourceFileId]);
    const picture = liveSourceFiles(db).find((id) => !uploaded.has(id));
    const execute = (command: object) =>
      data(
        library.execute(caller, {
          commandId: randomUUIDv7(),
          userId,
          baseRevision: library.revision(),
          createdAt: new Date().toISOString(),
          command,
        }),
      );
    execute({ type: "track.delete", trackId: entityId(db, "track") });
    // The album keeps its log too, as an attachment.
    expect(new Set(liveSourceFiles(db))).toEqual(new Set([picture, log.sourceFileId]));
    expect(entityId(db, "image")).toBeTruthy();
    execute({ type: "album.delete", albumId: entityId(db, "album") });
    expect(liveSourceFiles(db)).toEqual([]);
    // The trash keeps the files until it is purged.
    expect(queuedDeletions(db)).not.toContain(audio.objectKey);
    expect(data(await library.purgeTrash(caller, null))).toEqual({ purged: 2 });
    expect(queuedDeletions(db)).toEqual(expect.arrayContaining([audio.objectKey, log.objectKey]));
  } finally {
    db.close();
  }
});

it("plans a trash originals archive for a deleted album excluding extracted embedded pictures", async () => {
  const { db, library, caller, userId, audio, log } = await importAlbum({
    ingest: true,
  });
  try {
    const trashId = randomUUIDv7();
    data(
      library.execute(caller, {
        commandId: trashId,
        userId,
        baseRevision: library.revision(),
        createdAt: new Date().toISOString(),
        command: {
          type: "album.delete",
          albumId: entityId(db, "album"),
        },
      }),
    );
    const plan = data(library.trashOriginals(caller, trashId));
    expect(
      plan.files
        .map(({ name, objectKey }) => ({
          name,
          objectKey,
        }))
        .toSorted((a, b) => a.name.localeCompare(b.name)),
    ).toEqual([
      { name: "rip.log", objectKey: log.objectKey },
      { name: "take.flac", objectKey: audio.objectKey },
    ]);
    expect(plan.missing).toEqual([]);
    expect(plan.filename).toMatch(/\.zip$/u);

    data(await library.purgeTrash(caller, trashId));
    expect(library.trashOriginals(caller, trashId)).toMatchObject({
      ok: false,
      status: 404,
    });
  } finally {
    db.close();
  }
});

it("exposes an audio file's embedded picture as the image's downloadable original", async () => {
  const { db, library } = await importAlbum({
    ingest: true,
  });
  try {
    const image = publicLibrarySnapshot(library).entities.find(
      (entity) => entity.entityType === "image",
    );
    expect(image).toMatchObject({ entityType: "image", downloadPath: expect.any(String) });
    const track = publicLibrarySnapshot(library).entities.find(
      (entity) => entity.entityType === "track",
    );
    expect(track).toMatchObject({
      sourceFile: {
        downloadPath: expect.any(String),
      },
    });
  } finally {
    db.close();
  }
});

it("removes a failed import with its files", async () => {
  const { db, library, job, audio, log } = await importAlbum({
    ingest: false,
  });
  try {
    db.prepare("UPDATE job_items SET status = 'failed' WHERE job_id = ?").run(job.id);
    library.ctx.storage.transactionSync(() => recomputeJob(library, job.id));
    expect(data(library.removeJob(job.id))).toEqual({
      removed: true,
      deletedSourceFileIds: expect.arrayContaining([audio.sourceFileId, log.sourceFileId]),
    });
    expect(liveSourceFiles(db)).toEqual([]);
    expect(queuedDeletions(db)).toEqual(expect.arrayContaining([audio.objectKey, log.objectKey]));
    expect(library.removeJob(job.id)).toMatchObject({
      ok: false,
      status: 404,
    });
  } finally {
    db.close();
  }
});

it("removes a finished job from import history while preserving imported files", async () => {
  const { db, library, caller, userId, sourceId, job, audio, log } = await importAlbum({
    ingest: false,
  });
  try {
    db.prepare("UPDATE job_items SET status = 'succeeded' WHERE job_id = ?").run(job.id);
    library.ctx.storage.transactionSync(() => recomputeJob(library, job.id));
    expect(data(library.removeJob(job.id))).toEqual({
      removed: true,
      deletedSourceFileIds: [],
    });
    expect(data(library.jobs({})).jobs).toEqual([]);
    expect(library.job(caller, job.id)).toMatchObject({
      ok: false,
      status: 404,
    });
    expect(library.removeJob(job.id)).toMatchObject({
      ok: false,
      status: 404,
    });
    expect(liveSourceFiles(db)).toHaveLength(2);
    // A later commit of the same source still finds the job, so nothing is imported or
    // discarded again.
    expect(library.discardUncommittedSource(userId, sourceId)).toEqual({
      committed: true,
      discarded: 0,
    });
    expect(
      data(
        library.commitSource(caller, {
          sourceId,
          executor: "cloud",
          files: [audio, log].map((file) => ({
            ...file,
            sha256: "a".repeat(64),
            cueBinding: null,
            imageOwner: null,
          })),
          cueSheets: [],
        }),
      ),
    ).toMatchObject({
      created: false,
    });
  } finally {
    db.close();
  }
});

it("rejects removing an in-progress cloud job", async () => {
  const { db, library, job } = await importAlbum({
    ingest: false,
  });
  try {
    expect(library.removeJob(job.id)).toMatchObject({ ok: false, status: 409 });
    expect(data(library.jobs({})).jobs).toHaveLength(1);
  } finally {
    db.close();
  }
});

it("reassigns a local-transcode job to cloud execution and fences stale local leases", async () => {
  const { db, library, caller, job } = await importAlbum({
    ingest: false,
    executor: "local",
  });
  try {
    expect(data(library.job(caller, job.id))).toMatchObject({
      executor: "local",
    });
    const [item] = data(library.jobItems(job.id)).items;
    const itemId = item!.command.itemId;
    const claim = data(
      library.claimJobItem(job.id, {
        itemId,
        owner: "local:gone",
      }),
    );

    const moved = data(library.moveJobToCloud(job.id));
    expect(moved.commands).toMatchObject([
      {
        itemId,
        executor: "cloud",
      },
    ]);
    expect(data(library.job(caller, job.id))).toMatchObject({
      executor: "cloud",
      status: "queued",
    });
    // Stale local transcoder cannot fail or complete an item already moved to cloud.
    expect(
      library.failJobItem(job.id, {
        itemId,
        owner: "local:gone",
        fence: claim.fence,
        retryable: false,
        error: {
          code: "local_transform_failed",
          message: "late",
          retryable: false,
        },
      }),
    ).toMatchObject({ ok: false, status: 409 });
    expect(
      data(
        library.claimJobItem(job.id, {
          itemId,
          owner: "workflow",
        }),
      ),
    ).toMatchObject({
      claimed: true,
    });
    expect(library.moveJobToCloud(job.id)).toMatchObject({
      ok: false,
      status: 409,
    });
  } finally {
    db.close();
  }
});

it("removes a local-transcode job along with its source files", async () => {
  const { db, library, job, audio, log } = await importAlbum({
    ingest: false,
    executor: "local",
  });
  try {
    expect(data(library.removeJob(job.id))).toEqual({
      removed: true,
      deletedSourceFileIds: expect.arrayContaining([audio.sourceFileId, log.sourceFileId]),
    });
    expect(liveSourceFiles(db)).toEqual([]);
    expect(data(library.jobItems(job.id)).items).toEqual([]);
    expect(library.moveJobToCloud(job.id)).toMatchObject({
      ok: false,
      status: 404,
    });
  } finally {
    db.close();
  }
});

it("schedules deletion of late local-transcoder uploads after their signed URLs expire", async () => {
  const { db, library, job } = await importAlbum({ ingest: false, executor: "local" });
  try {
    const planned = data(library.jobItems(job.id)).items.flatMap(({ command }) =>
      command.artifacts.map(({ destinationObjectKey }) => destinationObjectKey),
    );
    expect(planned.length).toBeGreaterThan(0);
    const removedAt = Date.now();
    data(library.removeJob(job.id));
    const queued = db
      .prepare("SELECT object_key AS objectKey, next_attempt_at AS at FROM deletion_outbox")
      .all() as { objectKey: string; at: number }[];
    for (const objectKey of planned) {
      const entry = queued.find((row) => row.objectKey === objectKey);
      // The computer may still upload it for six hours; it goes after that.
      expect(entry?.at).toBeGreaterThan(removedAt + 6 * 60 * 60 * 1_000);
    }
  } finally {
    db.close();
  }
});

it("preserves deferred late-upload deletion when a job is removed during active object cleanup", async () => {
  const { db, library, job } = await importAlbum({ ingest: false, executor: "local" });
  try {
    const [objectKey] = data(library.jobItems(job.id)).items.flatMap(({ command }) =>
      command.artifacts.map(({ destinationObjectKey }) => destinationObjectKey),
    );
    discardObjects(library, [objectKey!], "unusable_picture");
    const removedAt = Date.now();
    Object.assign(library, {
      env: { MEDIA: { delete: async () => void library.removeJob(job.id) } },
    });
    await library.reconcileDeletions();
    const entry = db
      .prepare(
        "SELECT completed_at, next_attempt_at AS at FROM deletion_outbox WHERE object_key = ?",
      )
      .get(objectKey!);
    expect(entry?.completed_at).toBeNull();
    expect(entry?.at).toBeGreaterThan(removedAt + 6 * 60 * 60 * 1_000);
  } finally {
    db.close();
  }
});

it("re-enqueues deletion for objects rewritten under a previously deleted key", async () => {
  const { db, library, job } = await importAlbum({ ingest: false });
  try {
    db.prepare("UPDATE job_items SET status = 'failed' WHERE job_id = ?").run(job.id);
    db.exec(`UPDATE artifacts SET status = 'ready', object_key = 'users/u/tracks/' || artifact_id;
      INSERT INTO deletion_outbox(object_key, reason, next_attempt_at, completed_at)
        SELECT object_key, 'unreferenced_failed_artifact', 1, 1 FROM artifacts`);
    const written = db.prepare("SELECT object_key FROM artifacts").all();
    expect(written.length).toBeGreaterThan(0);
    library.ctx.storage.transactionSync(() => recomputeJob(library, job.id));
    data(library.removeJob(job.id));
    expect(
      db
        .prepare(
          `SELECT object_key FROM deletion_outbox
            WHERE completed_at IS NULL AND object_key LIKE 'users/u/tracks/%'`,
        )
        .all(),
    ).toHaveLength(written.length);
  } finally {
    db.close();
  }
});

it("discards uncommitted upload sources while preserving committed ones", async () => {
  const committed = await importAlbum({
    ingest: false,
  });
  try {
    expect(
      committed.library.discardUncommittedSource(committed.userId, committed.sourceId),
    ).toEqual({ committed: true, discarded: 0 });
    expect(liveSourceFiles(committed.db)).toHaveLength(2);
  } finally {
    committed.db.close();
  }

  const { db, library } = await openLibrary();
  try {
    const userId = randomUUIDv7();
    const caller: LibraryCaller = {
      userId,
      ownerName: "Owner",
      profileId: null,
      mediaOrigin: null,
    };
    const sourceId = randomUUIDv7();
    const sourceFileId = randomUUIDv7();
    const objectKey = `users/${userId}/sources/${sourceId}/${sourceFileId}`;
    data(
      library.storeUploadedFile(caller, {
        sourceId,
        sourceFileId,
        kind: "audio",
        filename: "take.flac",
        mediaType: "audio/flac",
        byteSize: 4,
        sha256: "a".repeat(64),
        crc32: 0,
        objectKey,
        cueBinding: null,
      }),
    );
    expect(library.discardUncommittedSource(userId, sourceId)).toEqual({
      committed: false,
      discarded: 1,
    });
    expect(liveSourceFiles(db)).toEqual([]);
    expect(queuedDeletions(db)).toEqual([objectKey]);
  } finally {
    db.close();
  }
});

it("deletes a CUE sheet with its last referencing audio file while keeping unrelated scans", async () => {
  const { db, library } = await openLibrary();
  try {
    const userId = randomUUIDv7();
    const caller: LibraryCaller = {
      userId,
      ownerName: "Owner",
      profileId: null,
      mediaOrigin: null,
    };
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
    const [artistId, albumId, cueSheetFileId, scan] = [1, 2, 3, 4].map(() => randomUUIDv7()) as [
      string,
      string,
      string,
      string,
    ];
    execute({
      type: "artist.create",
      artistId,
      name: "Artist",
    });
    execute({
      type: "album.create",
      albumId,
      title: "Album",
      credits: [{ artistId, role: "primary" }],
    });
    const discs = [randomUUIDv7(), randomUUIDv7()];
    for (const id of discs) {
      createTrack(library, {
        userId,
        revision: library.revision(),
        track: { id, albumId, artistId, cueSheetFileId },
      });
    }
    const { sourceId } = libraryEntity(library, "sourceFile", cueSheetFileId)!;
    const now = new Date().toISOString();
    const record = { userId, revision: 0, createdAt: now, updatedAt: now };
    for (const entity of [
      {
        entityType: "sourceFile",
        id: scan,
        sourceId,
        kind: "image",
        filename: "scan.png",
        mediaType: "image/png",
        byteSize: 1,
        ...record,
      },
      {
        entityType: "image",
        id: randomUUIDv7(),
        name: "scan",
        owner: { type: "album", id: albumId },
        sourceFileId: scan,
        width: 1,
        height: 1,
        palette,
        ...record,
      },
    ]) {
      persistEntity(library, EntitySchema.parse(entity), library.revision(), Date.now());
    }
    execute({ type: "track.delete", trackId: discs[0] });
    expect(liveSourceFiles(db)).toContain(cueSheetFileId);
    execute({ type: "track.delete", trackId: discs[1] });
    expect(liveSourceFiles(db)).toEqual([scan]);
  } finally {
    db.close();
  }
});
