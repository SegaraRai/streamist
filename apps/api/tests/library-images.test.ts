import { randomUUIDv7 } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import { PublicJobSummarySchema, type TransformCommand } from "@streamist/core/ingest";
import type { ImagePalette } from "@streamist/core/library";
import { expect, it, vi } from "vite-plus/test";

import type { Env } from "../src/env.ts";
import { materializeIngest, recordSourceDigests } from "../src/library/ingest.ts";
import type { LibraryCaller } from "../src/library/types.ts";
import { data, openLibrary } from "./library-fixtures.ts";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class {
    readonly ctx: DurableObjectState;
    readonly env: Env;
    constructor(ctx: DurableObjectState, env: Env) {
      this.ctx = ctx;
      this.env = env;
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
 * Uploads an image of `width` × `height` for an artist and ingests it as the transcoder would
 * render it: each planned width fitted to the source, never enlarged.
 */
async function ingestArtistImage(
  width: number,
  height: number,
  options: {
    /** Render at these widths instead of the current ones, as an older server did. */
    widths?: readonly number[];
    env?: Partial<Env>;
    /** Merge the artist into another while the image transcodes. */
    merged?: boolean;
  } = {},
) {
  const { db, library } = await openLibrary(options.env ? { env: options.env } : {});
  const userId = randomUUIDv7();
  const caller: LibraryCaller = {
    userId,
    ownerName: "Owner",
    profileId: null,
    mediaOrigin: null,
  };
  const artistId = randomUUIDv7();
  data(
    library.execute(caller, {
      commandId: randomUUIDv7(),
      userId,
      baseRevision: library.revision(),
      createdAt: new Date().toISOString(),
      command: {
        type: "artist.create",
        artistId,
        name: "Artist",
      },
    }),
  );
  const sourceId = randomUUIDv7();
  const sourceFileId = randomUUIDv7();
  const objectKey = `users/${userId}/sources/${sourceId}/${sourceFileId}`;
  data(
    library.storeUploadedFile(caller, {
      sourceId,
      sourceFileId,
      kind: "image",
      filename: "portrait.png",
      mediaType: "image/png",
      byteSize: 4,
      sha256: "a".repeat(64),
      crc32: 0,
      objectKey,
      cueBinding: null,
    }),
  );
  const { job } = data(
    library.commitSource(caller, {
      sourceId,
      executor: "cloud",
      files: [
        {
          sourceFileId,
          objectKey,
          filename: "portrait.png",
          kind: "image",
          sha256: "a".repeat(64),
          cueBinding: null,
          imageOwner: {
            type: "artist",
            id: artistId,
            name: "Portrait",
            role: "artwork",
          },
        },
      ],
      cueSheets: [],
    }),
  );
  const [item] = data(library.jobItems(job.id)).items;
  let command = item!.command;
  if (options.widths) {
    const { widths } = options;
    command = {
      ...command,
      artifacts: command.artifacts.slice(0, widths.length).map((artifact, index) => ({
        ...artifact,
        destinationObjectKey: artifact.destinationObjectKey.replace(
          /\d+\.avif$/u,
          `${String(widths[index])}.avif`,
        ),
        spec: {
          ...artifact.spec,
          width: widths[index]!,
          height: widths[index]!,
        },
      })) as typeof command.artifacts,
    };
  }
  const otherArtistId = randomUUIDv7();
  if (options.merged) {
    for (const change of [
      { type: "artist.create", artistId: otherArtistId, name: "Other" },
      { type: "artist.merge", sourceArtistId: artistId, targetArtistId: otherArtistId },
    ]) {
      data(
        library.execute(caller, {
          commandId: randomUUIDv7(),
          userId,
          baseRevision: library.revision(),
          createdAt: new Date().toISOString(),
          command: change,
        }),
      );
    }
  }
  const artifacts = render(command, width, height);
  const source = {
    byteSize: 4,
    sha256: "a".repeat(64),
    crc32: 0,
    image: {
      width,
      height,
      format: "png",
      bitDepth: 8,
      colorFormat: "rgb",
      colorSpace: "srgb",
      hasAlpha: false,
    },
  };
  library.ctx.storage.transactionSync(() => {
    materializeIngest(library, command, artifacts, undefined, source);
    recordSourceDigests(library, command, source);
    // The fixture materializes the original directly, bypassing completeJobItem.
    db.prepare("UPDATE job_items SET status='succeeded' WHERE item_id=?").run(command.itemId);
    db.prepare("UPDATE jobs SET status='succeeded' WHERE job_id=?").run(job.id);
  });
  return {
    db,
    library,
    caller,
    userId,
    artistId,
    otherArtistId,
    sourceFileId,
    objectKey,
    artifacts,
  };
}

/** What the transcoder makes of a source `width` × `height`: each width fitted, never enlarged. */
function render(command: TransformCommand, width: number, height: number) {
  return command.artifacts.map((artifact) => {
    const planned = artifact.spec.kind === "image" ? artifact.spec.width : 0;
    const fitted = Math.min(planned, width);
    return {
      outcome: "ready" as const,
      artifactId: artifact.artifactId,
      objectKey: artifact.destinationObjectKey,
      byteSize: 1,
      sha256: "b".repeat(64),
      crc32: 0,
      width: fitted,
      height: Math.max(1, Math.round((height * fitted) / width)),
      palette,
      placeholder: `v1:${"A".repeat(54)}`,
    };
  });
}

function imageVariants(db: DatabaseSync) {
  return db
    .prepare("SELECT width, purpose, object_key AS objectKey FROM image_variants ORDER BY width")
    .all();
}

function queuedDeletions(db: DatabaseSync) {
  return db
    .prepare("SELECT object_key AS objectKey FROM deletion_outbox ORDER BY object_key")
    .all()
    .map(({ objectKey }) => objectKey);
}

it("keeps one variant of each size when the source is narrower than the planned widths", async () => {
  const { db, artifacts } = await ingestArtistImage(600, 300);
  try {
    expect(imageVariants(db).map(({ width, purpose }) => ({ width, purpose }))).toEqual([
      { width: 80, purpose: "thumbnail" },
      { width: 160, purpose: "thumbnail" },
      { width: 320, purpose: "thumbnail" },
      { width: 600, purpose: "artwork" },
    ]);
    // The plans from 640 to 2,560 wide rendered the same 600 × 300 as the 4,096-wide one, which
    // is kept.
    const copies = [640, 960, 1600, 2560].map((width) =>
      artifacts.find(({ objectKey }) => objectKey.endsWith(`/${String(width)}.avif`))!,
    );
    expect(queuedDeletions(db)).toEqual(copies.map(({ objectKey }) => objectKey).toSorted());
  } finally {
    db.close();
  }
});

it("adds an image to the artist that its own was merged into while it transcoded", async () => {
  const { db, otherArtistId } = await ingestArtistImage(600, 300, {
    merged: true,
  });
  try {
    expect(db.prepare("SELECT artist_id, role FROM images").all()).toEqual([
      {
        artist_id: otherArtistId,
        role: "artwork",
      },
    ]);
  } finally {
    db.close();
  }
});

it("keeps every variant of a source wider than all planned widths", async () => {
  const { db } = await ingestArtistImage(5_000, 5_000);
  try {
    expect(imageVariants(db).map(({ width }) => width)).toEqual([
      80, 160, 320, 640, 960, 1_600, 2_560, 4_096,
    ]);
    expect(queuedDeletions(db)).toEqual([]);
  } finally {
    db.close();
  }
});

it("deletes an uploaded original with its image, restorably until the trash is purged", async () => {
  const { db, library, caller, userId, sourceFileId, objectKey } = await ingestArtistImage(
    600,
    300,
  );
  try {
    const imageId = db.prepare("SELECT id FROM images").get()?.id as string;
    const deleteImage = () => {
      const commandId = randomUUIDv7();
      data(
        library.execute(caller, {
          commandId,
          userId,
          baseRevision: library.revision(),
          createdAt: new Date().toISOString(),
          command: { type: "image.delete", imageId },
        }),
      );
      return commandId;
    };
    const sourceDeleted = () =>
      db.prepare("SELECT deleted FROM records WHERE id = ?").get(sourceFileId)?.deleted;
    const variants = imageVariants(db);
    const trashId = deleteImage();
    expect(sourceDeleted()).toBe(1);
    expect(imageVariants(db)).toEqual([]);
    expect(queuedDeletions(db)).not.toContain(objectKey);

    data(library.restoreTrash(caller, trashId));
    expect(sourceDeleted()).toBe(0);
    expect(imageVariants(db)).toEqual(variants);
    expect(db.prepare("SELECT 1 AS present FROM images WHERE id = ?").get(imageId)).toBeDefined();

    deleteImage();
    data(await library.purgeTrash(caller, null));
    expect(queuedDeletions(db)).toContain(objectKey);
    expect(imageVariants(db)).toEqual([]);
  } finally {
    db.close();
  }
});

/** A library whose queue and storage the repair can use, recording what it queues. */
function refreshEnv() {
  const queued: TransformCommand[] = [];
  const env = {
    TRANSFORM_QUEUE: {
      send: async (body: TransformCommand) => {
        queued.push(body);
      },
      sendBatch: async (messages: { body: TransformCommand }[]) => {
        queued.push(...messages.map(({ body }) => body));
      },
    },
  } as unknown as Partial<Env>;
  return { env, queued };
}

const OLD_WIDTHS = [80, 160, 480, 1_280, 4_200];

it("re-renders an image with legacy variant widths and replaces its variants", async () => {
  const { env, queued } = refreshEnv();
  const { db, library, artifacts, userId } = await ingestArtistImage(5_000, 2_500, {
    widths: OLD_WIDTHS,
    env,
  });
  try {
    const before = imageVariants(db);
    expect(before.map(({ width }) => width)).toEqual(OLD_WIDTHS);
    expect(data(await library.repair(false, userId))).toMatchObject({
      outdatedImages: 1,
      queuedImageRefreshes: 0,
    });
    expect(data(await library.repair(true, userId))).toMatchObject({
      outdatedImages: 1,
      queuedImageRefreshes: 1,
    });
    // A refresh that is waiting is not queued twice.
    expect(data(await library.repair(true, userId))).toMatchObject({
      queuedImageRefreshes: 0,
    });
    expect(queued).toHaveLength(1);
    const command = queued[0]!;
    // Each new object is named after its variant, apart from the old one of the same width.
    expect(command.artifacts.map(({ destinationObjectKey }) => destinationObjectKey)).not.toContain(
      artifacts[0]!.objectKey,
    );

    library.ctx.storage.transactionSync(() =>
      materializeIngest(library, command, render(command, 4_200, 2_100)),
    );
    const after = imageVariants(db);
    expect(after.map(({ width }) => width)).toEqual([80, 160, 320, 640, 960, 1_600, 2_560, 4_096]);
    for (const { objectKey } of before) {
      expect(queuedDeletions(db)).toContain(objectKey);
    }
    const image = db.prepare("SELECT width, height FROM images").get();
    expect(image).toEqual({ width: 4_096, height: 2_048 });
    expect(data(await library.repair(false, userId))).toMatchObject({
      outdatedImages: 0,
    });
  } finally {
    db.close();
  }
});

it("lists only refreshed images in the repair job, excluding other files from their imports", async () => {
  const { env } = refreshEnv();
  const { db, library, userId } = await ingestArtistImage(600, 300, { widths: OLD_WIDTHS, env });
  try {
    // The image came with a song, as an album's cover does.
    const { source_id: sourceId } = db
      .prepare("SELECT source_id FROM source_files WHERE kind = 'image'")
      .get() as { source_id: string };
    const songId = randomUUIDv7();
    db.prepare(
      "INSERT INTO records(id, type, revision, deleted, updated_at) VALUES (?, 'sourceFile', 1, 0, ?)",
    ).run(songId, Date.now());
    db.prepare(
      "INSERT INTO source_files(id, source_id, kind, filename, media_type, byte_size, created_at) VALUES (?, ?, 'audio', 'song.flac', 'audio/flac', 1, ?)",
    ).run(songId, sourceId, new Date().toISOString());
    expect(data(await library.repair(true, userId))).toMatchObject({ queuedImageRefreshes: 1 });

    const listed = PublicJobSummarySchema.array()
      .parse((data(library.jobs({})) as { jobs: unknown }).jobs)
      .find((job) => job.kind === "repair");
    expect(listed).toMatchObject({ fileCount: 1, progress: { processed: 0, total: 1 } });
  } finally {
    db.close();
  }
});

it("re-dispatches an image refresh job whose initial queue send failed", async () => {
  const { env, queued } = refreshEnv();
  const { db, library, userId } = await ingestArtistImage(600, 300, { widths: OLD_WIDTHS, env });
  try {
    vi.spyOn(env.TRANSFORM_QUEUE!, "sendBatch").mockRejectedValueOnce(
      new Error("Queue sendBatch failed: Payload Too Large"),
    );
    await expect(library.repair(true, userId)).rejects.toThrow("Payload Too Large");
    db.exec("UPDATE cloud_dispatch SET checked_at=0, expires_at=0");
    await library.alarm();
    expect(queued).toHaveLength(1);
  } finally {
    db.close();
  }
});

it("lists a repair job with more files than the SQLite parameter limit", async () => {
  const { env, queued } = refreshEnv();
  const { db, library, caller, userId } = await ingestArtistImage(600, 300, {
    widths: OLD_WIDTHS,
    env,
  });
  try {
    data(await library.repair(true, userId));
    for (let index = 0; index < 120; index += 1) {
      const sourceId = randomUUIDv7();
      const sourceFileId = randomUUIDv7();
      data(
        library.storeUploadedFile(caller, {
          sourceId,
          sourceFileId,
          kind: "image",
          filename: `${String(index)}.png`,
          mediaType: "image/png",
          byteSize: 4,
          sha256: "b".repeat(64),
          crc32: 0,
          objectKey: `sources/${sourceFileId}`,
          cueBinding: null,
        }),
      );
      db.prepare(
        "INSERT INTO job_items(item_id, job_id, source_file_id, status, updated_at) VALUES (?, ?, ?, 'pending', 0)",
      ).run(randomUUIDv7(), queued[0]!.jobId, sourceFileId);
    }
    const { jobs } = data(library.jobs({}));
    expect(jobs.find(({ id }) => id === queued[0]!.jobId)?.fileCount).toBe(121);
  } finally {
    db.close();
  }
});

it("skips images that already match the current variant width preset", async () => {
  const { env, queued } = refreshEnv();
  const { db, library, userId } = await ingestArtistImage(600, 300, { env });
  try {
    expect(data(await library.repair(true, userId))).toMatchObject({
      outdatedImages: 0,
      queuedImageRefreshes: 0,
    });
    expect(queued).toEqual([]);
  } finally {
    db.close();
  }
});

it("queues rendered objects for deletion when an image is deleted before refresh completes", async () => {
  const { env, queued } = refreshEnv();
  const { db, library, caller, userId } = await ingestArtistImage(600, 300, {
    widths: OLD_WIDTHS,
    env,
  });
  try {
    data(await library.repair(true, userId));
    const command = queued[0]!;
    data(
      library.execute(caller, {
        commandId: randomUUIDv7(),
        userId,
        baseRevision: library.revision(),
        createdAt: new Date().toISOString(),
        command: {
          type: "image.delete",
          imageId: command.imageRefreshPlan!.imageId,
        },
      }),
    );
    library.ctx.storage.transactionSync(() =>
      materializeIngest(library, command, render(command, 600, 300)),
    );
    expect(imageVariants(db)).toEqual([]);
    for (const { destinationObjectKey } of command.artifacts) {
      expect(queuedDeletions(db)).toContain(destinationObjectKey);
    }
  } finally {
    db.close();
  }
});

it("records the last repair summary and active local repair job progress in usage", async () => {
  const { env } = refreshEnv();
  const { db, library, userId } = await ingestArtistImage(600, 300, {
    widths: OLD_WIDTHS,
    env,
  });
  try {
    const checkReport = data(await library.repair(false, userId, "cloud", "scheduled"));
    expect(checkReport.outdatedImages).toBe(1);
    const afterCheck = data(library.usage());
    expect(afterCheck.lastRepair).toMatchObject({
      applied: false,
      trigger: "scheduled",
      report: {
        outdatedImages: 1,
      },
    });
    expect(afterCheck.activeRepairJob).toBeNull();

    const localReport = data(await library.repair(true, userId, "local", "manual"));
    expect(localReport.localRepairJobIds).toHaveLength(1);
    const afterLocal = data(library.usage());
    expect(afterLocal.lastRepair).toMatchObject({
      applied: true,
      trigger: "manual",
      report: {
        queuedImageRefreshes: 1,
      },
    });
    expect(afterLocal.activeRepairJob).toMatchObject({
      jobId: localReport.localRepairJobIds[0],
      totalItems: 1,
      pendingItems: 1,
      completedItems: 0,
    });
  } finally {
    db.close();
  }
});

it("lets browsers cache original files", async () => {
  const { library } = await openLibrary({
    env: {
      MEDIA: {
        get: async () => ({
          size: 4,
          body: new Blob(["file"]).stream(),
          httpEtag: '"etag"',
          writeHttpMetadata() {},
        }),
      } as unknown as Env["MEDIA"],
    },
  });
  const userId = randomUUIDv7();
  const caller: LibraryCaller = { userId, ownerName: "Owner", profileId: null, mediaOrigin: null };
  const sourceId = randomUUIDv7();
  const sourceFileId = randomUUIDv7();
  data(
    library.storeUploadedFile(caller, {
      sourceId,
      sourceFileId,
      kind: "image",
      filename: "scan.png",
      mediaType: "image/png",
      byteSize: 4,
      sha256: "a".repeat(64),
      crc32: 0,
      objectKey: `users/${userId}/sources/${sourceId}/${sourceFileId}`,
      cueBinding: null,
    }),
  );
  const response = await library.media(caller, `/media/source/${sourceFileId}`, null);
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("private, max-age=31536000, immutable");
  // Session cookies change every few minutes, so varying by them would defeat the cache.
  expect(response.headers.get("vary")).toBeNull();
});
