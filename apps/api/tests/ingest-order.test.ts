import { createHash, randomUUIDv7 } from "node:crypto";

import {
  DEFAULT_IMAGE_PRESET,
  TransformResultSchema,
  embeddedPicturePlan,
  type TransformCommand,
  type TransformResult,
  plannedArtifacts,
} from "@streamist/core/ingest";
import type { Entity } from "@streamist/core/library";
import { expect, it, vi } from "vite-plus/test";

import type { TransformQueueMessage } from "../src/env.ts";
import { dispatchTransforms } from "../src/jobs/queue.ts";
import { activeEntities, materializeEntities } from "../src/library/entities.ts";
import {
  materializeIngest,
  reconcileIngestIntegrity,
  recordIngestExpectations,
  recordSourceDigests,
} from "../src/library/ingest.ts";
import { migrate } from "../src/library/migrate.ts";
import type { LibraryCaller } from "../src/library/types.ts";
import {
  audioAnalysis,
  data,
  libraryObjectKeys,
  listedBucket,
  openLibrary,
} from "./library-fixtures.ts";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class {
    readonly ctx: DurableObjectState;
    readonly env: unknown;
    constructor(ctx: DurableObjectState, env: unknown) {
      this.ctx = ctx;
      this.env = env;
    }
  },
}));

type Tags = NonNullable<TransformResult["sourceMetadata"]>;

const sha256 = "a".repeat(64);
const digest = (text: string) => createHash("sha256").update(text).digest("hex");
const palette = {
  algorithm: "oklab-kmeans-v1" as const,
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

/** Commits the files as one import; `finish` then delivers what transcoding one of them gave. */
async function importFiles(...filenames: string[]) {
  const { db, library } = await openLibrary();
  const userId = randomUUIDv7();
  const sourceId = randomUUIDv7();
  const caller: LibraryCaller = {
    userId,
    ownerName: "Owner",
    profileId: null,
    mediaOrigin: null,
  };
  const files = filenames.map((filename) => {
    const sourceFileId = randomUUIDv7();
    return {
      sourceFileId,
      objectKey: `users/${userId}/sources/${sourceId}/${sourceFileId}`,
      filename,
      kind: filename.endsWith(".jpg") ? ("image" as const) : ("audio" as const),
      sha256: null,
      cueBinding: null,
      imageOwner: null,
    };
  });
  for (const { sourceFileId, objectKey, filename, kind } of files) {
    data(
      library.storeUploadedFile(caller, {
        sourceId,
        sourceFileId,
        kind,
        filename,
        mediaType: kind === "image" ? "image/jpeg" : "audio/flac",
        byteSize: 4,
        sha256: null,
        crc32: null,
        objectKey,
        cueBinding: null,
      }),
    );
  }
  const { queue } = data(
    library.commitSource(caller, {
      sourceId,
      executor: "cloud",
      files,
      cueSheets: [],
    }),
  );
  const command = (filename: string): TransformCommand =>
    queue.find(
      ({ sourceFileId }) =>
        sourceFileId === files.find((file) => file.filename === filename)?.sourceFileId,
    )!;
  /** `pictures` names the picture an image file holds, or those an audio file embeds. */
  const finish = (filename: string, tags?: Tags, ...pictures: string[]) => {
    const { itemId } = command(filename);
    const artifacts = plannedArtifacts(command(filename));
    const audio = artifacts.some(({ spec }) => spec.kind === "audio");
    const results = artifacts.map(({ artifactId, destinationObjectKey, spec }) => {
      const ready = {
        outcome: "ready" as const,
        artifactId,
        objectKey: destinationObjectKey,
        byteSize: 1,
        sha256,
        crc32: 0,
      };
      if (spec.kind === "audio") {
        return {
          ...ready,
          durationMs: 1_000,
          analysis: audioAnalysis(),
        };
      }
      const content = audio ? pictures[spec.picture] : (pictures[0] ?? filename);
      if (content === undefined) {
        return {
          outcome: "discarded" as const,
          artifactId,
        };
      }
      if (spec.kind === "picture") {
        return {
          ...ready,
          sha256: digest(content),
        };
      }
      // The image is 500 px wide, so the widest sizes repeat it.
      const width = Math.min(500, spec.width);
      return {
        ...ready,
        sha256: digest(`${content}@${String(width)}`),
        width,
        height: width,
        palette,
      };
    });
    // An image file is its picture.
    const source = {
      byteSize: 1,
      crc32: 0,
      sha256: digest(audio ? filename : (pictures[0] ?? filename)),
    };
    library.ctx.storage.transactionSync(() => {
      materializeIngest(
        library,
        command(filename),
        results,
        tags,
        source,
        audio
          ? pictures.map((content, picture) => ({
              picture,
              sha256: digest(content),
              mediaType: "image/png",
              kind: picture === 0 ? "front_cover" : "back_cover",
            }))
          : undefined,
      );
      recordSourceDigests(library, command(filename), source);
      for (const { outcome, artifactId, ...rest } of results) {
        db.prepare("UPDATE artifacts SET status = ?, object_key = ? WHERE artifact_id = ?").run(
          outcome,
          "objectKey" in rest ? rest.objectKey : null,
          artifactId,
        );
      }
      db.prepare("UPDATE job_items SET status = 'succeeded' WHERE item_id = ?").run(itemId);
      db.exec("UPDATE jobs SET status = 'succeeded'");
      recordIngestExpectations(library, command(filename));
    });
  };
  const entities = () => activeEntities(library);
  const find = <T extends Entity["entityType"]>(type: T) =>
    entities().filter(
      (entity): entity is Extract<Entity, { entityType: T }> => entity.entityType === type,
    );
  const put = (entity: Entity) =>
    library.ctx.storage.transactionSync(() =>
      materializeEntities(library, queue[0]!, [entity], new Date().toISOString()),
    );
  const summary = () => {
    const names = new Map(find("artist").map(({ id, name }) => [id as string, name]));
    const [album] = find("album");
    return {
      title: album?.title,
      artists: album?.credits.map(({ artistId }) => names.get(artistId)),
      date: album?.releaseDate?.value.slice(0, 4),
      tracks: find("track")
        .map(({ trackNumber, releaseDate }) => [
          trackNumber,
          releaseDate?.value.slice(0, 4) ?? null,
        ])
        .toSorted(([left], [right]) => Number(left) - Number(right)),
      known: [...names.values()].toSorted(),
    };
  };
  /** Merges the only album into a new one, "Target", and returns the ID of that. */
  const mergeAlbum = () => {
    const [source] = find("album");
    const targetAlbumId = randomUUIDv7();
    for (const change of [
      {
        type: "album.create",
        albumId: targetAlbumId,
        title: "Target",
        credits: source!.credits,
      },
      {
        type: "album.merge",
        sourceAlbumId: source!.id,
        targetAlbumId,
      },
    ]) {
      expect(
        data(
          library.execute(caller, {
            commandId: randomUUIDv7(),
            userId,
            baseRevision: library.revision(),
            createdAt: new Date().toISOString(),
            command: change,
          }),
        ),
      ).toMatchObject({ outcome: "applied" });
    }
    return targetAlbumId;
  };
  return {
    db,
    library,
    caller,
    userId,
    mergeAlbum,
    command,
    finish,
    find,
    put,
    summary,
    entities,
  };
}

const year = (value: string) => ({
  value: `${value}-01-01`,
  precision: "year" as const,
});

it("derives album metadata from track tags even when standalone artwork finishes first", async () => {
  const tags = { title: "One", artist: "Band", albumArtist: "Band", album: "Album" };
  const expected = { title: "Album", artists: ["Band"], known: ["Band"] };
  for (const order of [
    ["01.flac", "cover.jpg"],
    ["cover.jpg", "01.flac"],
  ]) {
    const { finish, summary } = await importFiles("01.flac", "cover.jpg");
    for (const filename of order) {
      finish(filename, filename === "01.flac" ? tags : undefined);
    }
    expect(summary()).toMatchObject(expected);
  }
});

it("resolves to the same album regardless of track completion order", async () => {
  const tags: Record<string, Tags> = {
    "a.flac": { artist: "One", album: "Songs", trackNumber: 1, releaseDate: year("2001") },
    "b.flac": { artist: "Two", album: "Songs", trackNumber: 2, releaseDate: year("2002") },
    "c.flac": { artist: "Three", album: "Songs", trackNumber: 3, releaseDate: year("2001") },
  };
  for (const order of [
    ["a.flac", "b.flac", "c.flac"],
    ["c.flac", "b.flac", "a.flac"],
    ["b.flac", "a.flac", "c.flac"],
  ]) {
    const { finish, summary } = await importFiles(...Object.keys(tags));
    for (const filename of order) {
      finish(filename, tags[filename]);
    }
    expect(summary()).toEqual({
      title: "Songs",
      artists: ["Various Artists"],
      date: "2001",
      tracks: [
        [1, null],
        [2, "2002"],
        [3, null],
      ],
      known: ["One", "Three", "Two", "Various Artists"],
    });
  }
});

it("removes temporary album artists once later tracks determine the final album artist", async () => {
  const { finish, summary } = await importFiles("a.flac", "b.flac", "c.flac");
  finish("a.flac", { artist: "One", trackNumber: 1 });
  finish("b.flac", { artist: "Two", trackNumber: 2 });
  expect(summary().artists).toEqual(["Various Artists"]);
  finish("c.flac", { artist: "Three", albumArtist: "Label", trackNumber: 3 });
  expect(summary()).toMatchObject({ artists: ["Label"], known: ["Label", "One", "Three", "Two"] });
});

it("preserves an album title manually edited during import", async () => {
  const { finish, find, put, summary } = await importFiles("a.flac", "b.flac");
  finish("a.flac", { artist: "One", album: "Songs", trackNumber: 1 });
  put({ ...find("album")[0]!, title: "Mine" });
  finish("b.flac", { artist: "One", album: "Songs", trackNumber: 2 });
  expect(summary()).toMatchObject({ title: "Mine", artists: ["One"] });
});

it("adds files that finish after their album was merged to the merge target", async () => {
  const { finish, find, mergeAlbum, library, userId } = await importFiles(
    "a.flac",
    "b.flac",
    "cover.jpg",
  );
  finish("a.flac", {
    title: "A",
    artist: "One",
    album: "Songs",
    trackNumber: 1,
  });
  const targetId = mergeAlbum();
  finish(
    "b.flac",
    {
      title: "B",
      artist: "One",
      album: "Songs",
      trackNumber: 2,
    },
    "embedded",
  );
  finish("cover.jpg");
  // The tags of the late file do not rename the album that the user chose to keep.
  expect(find("album").map(({ id, title }) => [id, title])).toEqual([[targetId, "Target"]]);
  expect(find("track").map(({ title, albumId }) => [title, albumId])).toEqual(
    expect.arrayContaining([
      ["A", targetId],
      ["B", targetId],
    ]),
  );
  expect(find("track")).toHaveLength(2);
  expect(find("image").map(({ owner }) => owner.id)).toEqual([targetId, targetId]);
  expect(await reconcileIngestIntegrity(library, false, userId)).toMatchObject({
    terminalJobsMissingEntities: 0,
  });
});

it("keeps the merge target's artwork when a cover finishes after the merge", async () => {
  const { finish, find, mergeAlbum } = await importFiles("a.flac", "b.flac", "cover.jpg");
  finish(
    "a.flac",
    {
      artist: "One",
      album: "Songs",
      trackNumber: 1,
    },
    "embedded",
  );
  const targetId = mergeAlbum();
  const [artwork] = find("image");
  expect(artwork).toMatchObject({
    owner: {
      id: targetId,
    },
    role: "artwork",
  });
  finish("cover.jpg");
  expect(find("image")).toHaveLength(2);
  expect(find("image").filter(({ role }) => role === "artwork")).toEqual([artwork]);
});

it("restores an import album whose merge target no longer exists", async () => {
  const { finish, find, mergeAlbum, library, caller, userId } = await importFiles(
    "a.flac",
    "b.flac",
  );
  finish("a.flac", {
    artist: "One",
    album: "Songs",
    trackNumber: 1,
  });
  const albumId = mergeAlbum();
  data(
    library.execute(caller, {
      commandId: randomUUIDv7(),
      userId,
      baseRevision: library.revision(),
      createdAt: new Date().toISOString(),
      command: {
        type: "album.delete",
        albumId,
      },
    }),
  );
  finish("b.flac", {
    artist: "One",
    album: "Songs",
    trackNumber: 2,
  });
  expect(find("album").map(({ title }) => title)).toEqual(["Songs"]);
});

it("numbers untagged tracks by their filenames", async () => {
  const { finish, summary } = await importFiles("02 b.flac", "01 a.flac");
  finish("02 b.flac", {});
  finish("01 a.flac", {});
  expect(summary().tracks.map(([number]) => number)).toEqual([1, 2]);
});

it("finds nothing missing after an import without embedded artwork", async () => {
  const { library, userId, finish } = await importFiles("01.flac", "cover.jpg");
  finish("01.flac", { title: "One" });
  finish("cover.jpg");
  const send = vi.fn();
  Object.assign(library, {
    env: {
      ...library.env,
      TRANSFORM_QUEUE: {
        send,
      },
    },
  });
  expect(await reconcileIngestIntegrity(library, true, userId)).toMatchObject({
    terminalJobsMissingEntities: 0,
    unreferencedArtifactObjects: 0,
    requeuedJobs: 0,
  });
  expect(send).not.toHaveBeenCalled();
});

it("scans all user objects in R2 and requeues jobs with missing variant objects", async () => {
  const { db, library, userId, finish, find } = await importFiles("01.flac", "02.flac");
  finish("01.flac", { title: "One", album: "Album", trackNumber: 1 });
  finish("02.flac", { title: "Two", album: "Album", trackNumber: 2 });
  const variants = find("audioVariant");
  expect(variants).toHaveLength(4);
  const variant = variants[0];
  // Other objects of the user come before and after it, over several pages of the listing.
  const others = Array.from(
    { length: 250 },
    (_, index) => `users/${userId}/other/${String(index).padStart(3, "0")}`,
  );
  const send = vi.fn();
  Object.assign(library, {
    env: {
      ...library.env,
      MEDIA: listedBucket(() => [
        ...others,
        ...libraryObjectKeys(db).filter((key) => key !== variant!.objectKey),
      ]),
      TRANSFORM_QUEUE: { sendBatch: send },
    },
  });
  db.exec("UPDATE job_items SET cloud_retries = 3");
  expect(await reconcileIngestIntegrity(library, true, userId)).toMatchObject({
    missingVariantObjects: 1,
    requeuedJobs: 1,
    objectScanTruncated: false,
    jobScanTruncated: false,
  });
  expect(send).toHaveBeenCalledTimes(1);
  // Reset cloud retry counter so requeued items get a full retry budget.
  expect(db.prepare("SELECT cloud_retries FROM job_items WHERE status = 'pending'").all()).toEqual([
    { cloud_retries: 0 },
  ]);
  // Usage tells how much import history the library keeps.
  const { records } = data(library.usage());
  expect(records).toMatchObject({ jobItems: 2, artifacts: 4 });
  expect(records.commandBytes).toBeGreaterThan(1_000);
});

it("distinguishes orphaned artifacts of deleted variants from variants with external object keys", async () => {
  const { db, library, userId, finish, find } = await importFiles("01.flac");
  finish("01.flac", { title: "One", album: "Album", trackNumber: 1 });
  const [deleted, moved] = find("audioVariant");
  const listed = libraryObjectKeys(db);
  db.prepare("DELETE FROM audio_variants WHERE id = ?").run(deleted!.id);
  // Outside the user's bucket prefix listed by the integrity check.
  db.prepare("UPDATE audio_variants SET object_key = 'elsewhere' WHERE id = ?").run(moved!.id);
  Object.assign(library, {
    env: {
      ...library.env,
      MEDIA: listedBucket(() => listed),
      TRANSFORM_QUEUE: { sendBatch: vi.fn() },
    },
  });
  expect(await reconcileIngestIntegrity(library, true, userId)).toMatchObject({
    missingVariantObjects: 1,
    // The previous object key is also unreferenced.
    unreferencedArtifactObjects: 2,
    queuedArtifactDeletions: 1,
  });
  expect(
    db
      .prepare("SELECT object_key FROM deletion_outbox WHERE object_key = ?")
      .all(deleted!.objectKey),
  ).toHaveLength(1);
  db.close();
});

it("skips requeuing an item already requeued by a concurrent repair", async () => {
  const { db, library, userId, finish, find } = await importFiles("01.flac");
  try {
    finish("01.flac", {
      title: "One",
      album: "Album",
      trackNumber: 1,
    });
    const missing = find("audioVariant")[0]!.objectKey;
    const bucket = listedBucket(() => libraryObjectKeys(db).filter((key) => key !== missing));
    const repair = () => reconcileIngestIntegrity(library, true, userId);
    let started = false;
    let other: unknown;
    Object.assign(library, {
      env: {
        ...library.env,
        TRANSFORM_QUEUE: {
          sendBatch: async () => {},
        },
        MEDIA: {
          ...bucket,
          list: async (options: Parameters<typeof bucket.list>[0]) => {
            if (!started) {
              started = true;
              // The other repair ends first, and a computer begins on the file.
              other = await repair();
              db.exec("UPDATE job_items SET status = 'running', lease_owner = 'computer'");
            }
            return bucket.list(options);
          },
        },
      },
    });
    expect(await repair()).toMatchObject({
      missingVariantObjects: 1,
      requeuedJobs: 0,
    });
    expect(other).toMatchObject({
      requeuedJobs: 1,
    });
    expect(db.prepare("SELECT status, lease_owner FROM job_items").all()).toEqual([
      {
        status: "running",
        lease_owner: "computer",
      },
    ]);
  } finally {
    db.close();
  }
});

it("does not flag a file that finishes during the R2 listing as missing tracks", async () => {
  const { db, library, userId, finish } = await importFiles("01.flac", "02.flac");
  finish("01.flac", {
    title: "One",
    album: "Album",
    trackNumber: 1,
  });
  const bucket = listedBucket(() => libraryObjectKeys(db));
  const send = vi.fn();
  let finished = false;
  Object.assign(library, {
    env: {
      ...library.env,
      MEDIA: {
        ...bucket,
        // The other file finishes while the check waits for the bucket.
        async list(options: { prefix?: string; cursor?: string; limit?: number }) {
          if (!finished) {
            finished = true;
            finish("02.flac", {
              title: "Two",
              album: "Album",
              trackNumber: 2,
            });
          }
          return bucket.list(options);
        },
      },
      TRANSFORM_QUEUE: { sendBatch: send },
    },
  });
  expect(await reconcileIngestIntegrity(library, true, userId)).toMatchObject({
    terminalJobsMissingEntities: 0,
    unreferencedArtifactObjects: 0,
    requeuedJobs: 0,
  });
  expect(send).not.toHaveBeenCalled();
});

it("detects a completed item missing expected entities using ingest_expectations", async () => {
  const { db, library, userId, finish } = await importFiles("01.flac");
  finish("01.flac", { title: "One" });
  // The file says it made a track that is not there.
  db.exec(
    `UPDATE ingest_expectations SET entities = json_insert(entities, '$[#]', json('["track","gone"]'))`,
  );
  const send = vi.fn();
  Object.assign(library, { env: { ...library.env, TRANSFORM_QUEUE: { sendBatch: send } } });
  expect(await reconcileIngestIntegrity(library, true, userId)).toMatchObject({
    terminalJobsMissingEntities: 1,
    requeuedJobs: 1,
    jobScanTruncated: false,
  });
  expect(send).toHaveBeenCalledTimes(1);
});

it("backfills ingest_expectations for legacy completed items during integrity check", async () => {
  const { db, library, userId, finish } = await importFiles("01.flac", "cover.jpg");
  finish("01.flac", { title: "One", album: "Album" }, "front");
  finish("cover.jpg");
  const recorded = () =>
    db.prepare("SELECT item_id, entities FROM ingest_expectations ORDER BY item_id").all();
  const before = recorded();
  db.exec("DELETE FROM ingest_expectations");
  expect(await reconcileIngestIntegrity(library, false, userId)).toMatchObject({
    terminalJobsMissingEntities: 0,
    jobScanTruncated: false,
  });
  // The same as when they finished: the album, its track and variants, and the artwork.
  expect(recorded()).toEqual(before);
  expect(before.flatMap((row) => JSON.parse(String(row.entities)) as unknown[])).toEqual(
    expect.arrayContaining([
      ["album", expect.any(String)],
      ["track", expect.any(String)],
      ["audioVariant", expect.any(String)],
      ["image", expect.any(String)],
    ]),
  );
});

it("deduplicates identical artwork embedded across multiple files and folder cover", async () => {
  for (const order of [
    ["01.flac", "02.flac", "cover.jpg"],
    ["cover.jpg", "02.flac", "01.flac"],
  ]) {
    const { finish, find } = await importFiles("01.flac", "02.flac", "cover.jpg");
    for (const filename of order) {
      finish(filename, { album: "Album", trackNumber: filename === "01.flac" ? 1 : 2 }, "front");
    }
    const images = find("image");
    expect(images.map(({ role }) => role)).toEqual(["artwork"]);
    expect(find("imageVariant").every(({ imageId }) => imageId === images[0]!.id)).toBe(true);
  }
});

it("deletes duplicate embedded picture objects again when a file is re-ingested", async () => {
  const { db, library, finish } = await importFiles("01.flac", "02.flac");
  const deleted: string[] = [];
  Object.assign(library, {
    env: { ...library.env, MEDIA: { delete: async (key: string) => void deleted.push(key) } },
  });
  try {
    finish("01.flac", { album: "Album", trackNumber: 1 }, "front");
    await library.reconcileDeletions();
    deleted.length = 0;
    finish("02.flac", { album: "Album", trackNumber: 2 }, "front");
    await library.reconcileDeletions();
    const repeated = deleted.splice(0);
    expect(repeated.length).toBeGreaterThan(0);

    // A check that misses an output has the file made again, which writes every output again.
    finish("02.flac", { album: "Album", trackNumber: 2 }, "front");
    await library.reconcileDeletions();
    expect(deleted.toSorted()).toEqual(repeated.toSorted());
  } finally {
    db.close();
  }
});

it("queues metadata backfill once per audio file and image missing technical info", async () => {
  const { db, library, userId, finish } = await importFiles("01.flac", "02.flac");
  Object.assign(library, {
    env: { ...library.env, TRANSFORM_QUEUE: { sendBatch: vi.fn() } },
  });
  try {
    finish("01.flac", { album: "Album", trackNumber: 1 }, "front");
    finish("02.flac", { album: "Album", trackNumber: 2 }, "front");
    // Neither file came with its audio details, nor the image with its placeholder.
    expect(data(await library.repair(true, userId))).toMatchObject({
      outdatedMetadata: 3,
      queuedMetadataBackfills: 3,
    });
    expect(data(await library.repair(true, userId))).toMatchObject({
      outdatedMetadata: 3,
      queuedMetadataBackfills: 0,
    });
  } finally {
    db.close();
  }
});

it("assigns artwork role to folder image regardless of completion order relative to embedded art", async () => {
  for (const order of [
    ["01.flac", "cover.jpg"],
    ["cover.jpg", "01.flac"],
  ]) {
    const { finish, find } = await importFiles("01.flac", "cover.jpg");
    for (const filename of order) {
      finish(filename, { album: "Album" }, filename === "01.flac" ? "embedded" : "folder");
    }
    const roles = find("image")
      .map(({ name, role }) => [name, role])
      .toSorted(([left], [right]) => String(left).localeCompare(String(right)));
    expect(roles).toEqual([
      ["01 front cover", null],
      ["cover", "artwork"],
    ]);
  }
});

it("imports all embedded pictures as standalone images with their own source files", async () => {
  const { finish, find } = await importFiles("01.flac", "02.flac");
  finish("01.flac", { album: "Album", trackNumber: 1 }, "front", "back");
  finish("02.flac", { album: "Album", trackNumber: 2 }, "front", "booklet");
  const images = find("image").map(({ name, role, sourceFileId }) => ({
    name,
    role,
    sourceFileId,
  }));
  const named = images
    .map(({ name, role }) => [name, role])
    .toSorted(([left], [right]) => String(left).localeCompare(String(right)));
  expect(named).toEqual([
    ["01 back cover", null],
    ["01 front cover", "artwork"],
    ["02 back cover", null],
  ]);
  const sources = new Map(find("sourceFile").map((file) => [file.id as string, file]));
  for (const { sourceFileId } of images) {
    expect(sources.get(sourceFileId)).toMatchObject({ kind: "image", mediaType: "image/png" });
    expect(sources.get(sourceFileId)?.filename).toMatch(/^0[12] (front|back) cover\.png$/u);
  }
});

it("records artifacts only for embedded pictures actually present, not empty slots", async () => {
  const { db, library, command, find } = await importFiles("01.flac");
  const planned = command("01.flac");
  const stored = (sql: string) => db.prepare(sql).get() as Record<string, number>;
  // The command holds room for 48 pictures, but no outputs for them; all fit in one request.
  expect(planned.artifacts).toHaveLength(2);
  expect(planned.embeddedPictures?.limit).toBe(48);
  // Each picture has room for its original and a rendition at each width.
  const perPicture = 1 + DEFAULT_IMAGE_PRESET.widths.length;
  expect(plannedArtifacts(planned)).toHaveLength(2 + 48 * perPicture);
  expect(stored("SELECT length(command) AS bytes FROM job_commands").bytes).toBeLessThan(3_000);
  expect(stored("SELECT COUNT(*) AS rows FROM artifacts").rows).toBe(2);

  const claim = data(
    library.claimJobItem(planned.jobId, {
      itemId: planned.itemId,
      owner: "test",
      leaseMillis: 60_000,
    }),
  );
  const ready = (artifact: TransformCommand["artifacts"][number], extra: object) => ({
    outcome: "ready" as const,
    artifactId: artifact.artifactId,
    objectKey: artifact.destinationObjectKey,
    byteSize: 1,
    sha256,
    crc32: 0,
    ...extra,
  });
  const front = embeddedPicturePlan(planned, 0)!;
  data(
    library.completeJobItem(planned.jobId, {
      itemId: planned.itemId,
      owner: "test",
      fence: claim.fence,
      result: TransformResultSchema.parse({
        schemaVersion: 1,
        idempotencyKey: planned.idempotencyKey,
        jobId: planned.jobId,
        itemId: planned.itemId,
        sourceMetadata: { album: "Album" },
        source: { byteSize: 1, sha256, crc32: 0 },
        pictures: [{ picture: 0, sha256: digest("front"), mediaType: "image/jpeg", kind: null }],
        artifacts: [
          ...planned.artifacts.map((artifact) =>
            ready(artifact, { durationMs: 1_000, analysis: audioAnalysis() }),
          ),
          ready(front.original, {}),
          ...front.renditions.map((artifact) =>
            ready(artifact, { width: 64, height: 64, palette }),
          ),
        ],
      }),
    }),
  );
  // One picture: its original and its renditions are recorded.
  expect(stored("SELECT COUNT(*) AS rows FROM artifacts").rows).toBe(2 + perPicture);
  const [image] = find("image");
  expect(image).toMatchObject({ id: front.imageId, role: "artwork", name: "01 picture 1" });
  expect(find("sourceFile").find(({ id }) => id === front.sourceFileId)).toMatchObject({
    filename: "01 picture 1.jpg",
    mediaType: "image/jpeg",
    parentSourceFileId: planned.sourceFileId,
  });
  // The same command always names the same picture.
  expect(embeddedPicturePlan(planned, 0)).toEqual(front);
  expect(embeddedPicturePlan(planned, 1)?.imageId).not.toBe(front.imageId);
});

it("deletes uncredited artists with a deleted album unless they have user-authored metadata", async () => {
  const one = await importFiles("01.flac", "02.flac");
  one.finish("01.flac", { album: "Album", artist: "Solo", albumArtist: "Band", trackNumber: 1 });
  one.finish("02.flac", { album: "Album", artist: "Guest", albumArtist: "Band", trackNumber: 2 });
  const named = (name: string) => one.find("artist").find((artist) => artist.name === name)!;
  // Someone described the guest; another album credits the solo artist.
  one.put({
    ...named("Guest"),
    description: "Plays the cello.",
  });
  const album = one.find("album")[0]!;
  one.put({
    ...album,
    id: randomUUIDv7() as typeof album.id,
    title: "Elsewhere",
    credits: [{ ...album.credits[0]!, artistId: named("Solo").id }],
  });
  const { userId } = one.command("01.flac");
  data(
    one.library.execute(
      {
        userId,
        ownerName: "Owner",
        profileId: null,
        mediaOrigin: null,
      },
      {
        commandId: randomUUIDv7(),
        userId,
        baseRevision: one.library.revision(),
        createdAt: new Date().toISOString(),
        command: {
          type: "album.delete",
          albumId: album.id,
        },
      },
    ),
  );
  expect(
    one
      .find("artist")
      .map(({ name }) => name)
      .toSorted(),
  ).toEqual(["Guest", "Solo"]);
});

async function scheduledImport() {
  const { db, library, command } = await importFiles("01.flac");
  const sent: TransformQueueMessage[] = [];
  let status = "running";
  Object.assign(library.env, {
    TRANSFORM_QUEUE: {
      sendBatch: async (messages: { body: TransformQueueMessage }[]) => {
        sent.push(...messages.map((m) => m.body));
      },
    },
    TRANSFORM_WORKFLOW: { get: async () => ({ status: async () => ({ status }) }) },
  });
  const claim = (message: TransformQueueMessage, owner = "workflow:one") =>
    library.claimJobItem(message.jobId, {
      owner,
      itemId: message.itemId,
      dispatchToken: message.dispatchToken,
      leaseMillis: 1800000,
    });
  const check = async (next: string) => {
    status = next;
    db.exec("UPDATE cloud_dispatch SET checked_at=0");
    await library.alarm();
  };
  return { db, library, command: command("01.flac"), sent, claim, check };
}

it.each([8, 16, 32])(
  "limits 500 queued items with %i Containers and preserves a repair slot",
  async (size) => {
    const { db, library, command, sent, claim } = await scheduledImport();
    if (size !== 8) {
      library.env.TRANSCODER_CONCURRENCY = String(size);
    }
    const limit = size * 4;
    try {
      const job = randomUUIDv7();
      db.prepare(`INSERT INTO jobs(job_id,kind,executor,status,idempotency_key,created_at,updated_at)
      SELECT ?,'repair','cloud',status,?,created_at,updated_at FROM jobs`).run(job, job);
      const insert =
        db.prepare(`INSERT INTO job_items(item_id,job_id,cloud_priority,source_file_id,status,updated_at)
      SELECT ?,?,?,source_file_id,status,updated_at FROM job_items WHERE item_id=?`);
      const plan = db.prepare("INSERT INTO job_commands VALUES(?,?,?,?)");
      for (let i = 0; i < 500; i++) {
        const itemId = randomUUIDv7();
        const jobId = i < 350 ? job : command.jobId;
        insert.run(itemId, jobId, i === 499 ? null : Number(jobId === job), command.itemId);
        plan.run(itemId, jobId, JSON.stringify({ ...command, jobId, itemId }), itemId);
      }
      await Promise.all([library.dispatchCloud(), library.dispatchCloud()]);
      expect(sent).toHaveLength(limit);
      expect(sent.filter((m) => m.jobId === job)).toHaveLength(1);
      expect(sent.every((m) => m.executor === "cloud")).toBe(true);
      const slots = sent.map((m, i) => {
        const owner = "workflow:" + String(i);
        const { fence } = data(claim(m, owner));
        return library.takeSlot(m.itemId, owner, fence);
      });
      expect(slots.slice(0, size)).toEqual(Array.from({ length: size }, (_, i) => i));
      expect(slots.slice(size)).toEqual(Array(limit - size).fill(null));
      const first = sent[0]!;
      library.releaseSlot(first.itemId, "workflow:0", 1);
      expect(library.takeSlot(sent[size]!.itemId, "workflow:" + String(size), 1)).toBe(0);
      const background: Promise<unknown>[] = [];
      vi.spyOn(library.ctx, "waitUntil").mockImplementation((task) => {
        background.push(task);
      });
      data(
        library.failJobItem(first.jobId, {
          itemId: first.itemId,
          owner: "workflow:0",
          fence: 1,
          retryable: false,
          error: { code: "transform_failed", message: "test", retryable: false },
        }),
      );
      await Promise.all(background);
      expect(sent).toHaveLength(limit + 1);
      expect(sent[limit]?.jobId).toBe(job);
    } finally {
      db.close();
    }
  },
);

it("preserves a due alarm on wake and advances a later alarm for cloud work", async () => {
  const { db, library } = await scheduledImport();
  try {
    const storage = library.ctx.storage;
    const get = vi.spyOn(storage, "getAlarm").mockResolvedValue(Date.now() - 1000);
    const set = vi.spyOn(storage, "setAlarm");
    const clear = vi.spyOn(storage, "deleteAlarm");
    await library.scheduleMaintenance();
    expect(get).toHaveBeenCalled();
    expect(set).not.toHaveBeenCalled();
    expect(clear).not.toHaveBeenCalled();

    get.mockResolvedValue(Date.now() + 10_000);
    await library.scheduleMaintenance();
    expect(set).not.toHaveBeenCalled();

    get.mockResolvedValue(Date.now() + 3_600_000);
    await library.scheduleMaintenance();
    expect(set).toHaveBeenCalledTimes(1);
    expect(Number(set.mock.calls[0]![0])).toBeLessThanOrEqual(Date.now() + 60_000);

    get.mockResolvedValue(null);
    await library.scheduleMaintenance();
    expect(set).toHaveBeenCalledTimes(2);
  } finally {
    db.close();
  }
});

it("keeps retry capacity through a long deployment and rejects expired deliveries", async () => {
  const { db, library, sent, claim, check } = await scheduledImport();
  try {
    await library.dispatchCloud();
    await check("running");
    expect(sent).toHaveLength(1);
    for (let i = 0; i < 5; i++) {
      db.exec("UPDATE cloud_dispatch SET expires_at=0");
      await check("running");
      expect(sent).toHaveLength(i + 2);
      expect(claim(sent[i]!).ok).toBe(false);
    }
    expect(db.prepare("SELECT status, attempt, cloud_retries FROM job_items").get()).toEqual({
      status: "pending",
      attempt: 0,
      cloud_retries: 0,
    });
    expect(data(claim(sent[5]!)).claimed).toBe(true);
    db.exec("UPDATE cloud_dispatch SET expires_at=0");
    await check("running");
    expect(sent).toHaveLength(6);
    await check("errored");
    expect(sent).toHaveLength(7);
    expect(db.prepare("SELECT cloud_retries FROM job_items").get()).toEqual({ cloud_retries: 1 });
  } finally {
    db.close();
  }
});

it("recovers dead Workflows, fences late results and stops after three automatic restarts", async () => {
  const { db, library, sent, claim, check } = await scheduledImport();
  try {
    await library.dispatchCloud();
    const first = sent[0]!;
    expect(data(claim(first)).claimed).toBe(true);
    expect(data(claim(first, "workflow:duplicate")).claimed).toBe(false);
    db.exec("UPDATE job_items SET lease_expires_at=0");
    await check("running");
    expect(sent).toHaveLength(1);
    await check("errored");
    expect(claim(first).ok).toBe(false);
    for (let i = 1; i <= 3; i++) {
      expect(data(claim(sent[i]!, "workflow:" + String(i))).fence).toBe(i + 1);
      expect(library.takeSlot(first.itemId, "workflow:one", 1)).toBe(-1);
      await check("errored");
    }
    expect(sent).toHaveLength(4);
    expect(db.prepare("SELECT status FROM jobs").get()).toEqual({ status: "failed" });
    expect(db.prepare("SELECT * FROM cloud_dispatch").all()).toHaveLength(0);
  } finally {
    db.close();
  }
});

it("adopts the four stopped pre-scheduler Workflows on upgrade without resending completed items", async () => {
  const { db, library, command, sent, check } = await scheduledImport();
  try {
    // Recreate the pre-scheduler schema where jobs were stored as JSON.
    const { jobId } = command;
    const now = new Date().toISOString();
    const old = db.prepare(
      "SELECT type, name FROM sqlite_schema WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite%'",
    );
    db.exec("PRAGMA foreign_keys = OFF");
    for (const { type, name } of old.all()) {
      db.exec(`DROP ${String(type)} "${String(name)}"`);
    }
    db.exec("PRAGMA foreign_keys = ON");
    migrate(library, 22);
    db.prepare(
      `INSERT INTO jobs(job_id, payload, command, status, idempotency_key, created_at, updated_at)
        VALUES (?, ?, ?, 'running', ?, 0, 0)`,
    ).run(
      jobId,
      JSON.stringify({ kind: "repair", requestedAt: now, updatedAt: now }),
      JSON.stringify(command),
      jobId,
    );
    const insert = db.prepare(
      `INSERT INTO job_items(item_id, job_id, payload, status, attempt, lease_owner,
          lease_expires_at, updated_at)
        VALUES (?, ?, ?, ?, 1, ?, 0, 0)`,
    );
    const plan = db.prepare("INSERT INTO job_commands VALUES (?, ?, ?, ?)");
    for (let i = 0; i < 500; i++) {
      const itemId = i === 0 ? command.itemId : randomUUIDv7();
      const running = i >= 1 && i <= 4;
      insert.run(
        itemId,
        jobId,
        JSON.stringify({ sourceFileId: command.sourceFileId, updatedAt: now }),
        running ? "running" : "succeeded",
        running ? "workflow:" + String(i) : null,
      );
      plan.run(itemId, jobId, JSON.stringify({ ...command, itemId }), itemId);
    }
    migrate(library);
    await check("errored");
    expect(sent).toHaveLength(4);
    expect(
      db.prepare("SELECT count(*) AS n FROM job_items WHERE status='succeeded'").get(),
    ).toEqual({ n: 496 });
    await library.dispatchCloud();
    expect(sent).toHaveLength(4);
  } finally {
    db.close();
  }
});

it("uses one Workflow ID per reservation even if Queue delivery repeats after a lost response", async () => {
  const { db, library, sent } = await scheduledImport();
  try {
    await library.dispatchCloud();
    const body = sent[0]!;
    const ack = vi.fn(),
      retry = vi.fn();
    const create = vi.fn().mockRejectedValue(new Error("response lost"));
    const get = vi.fn().mockResolvedValue({ status: async () => ({ status: "running" }) });
    Object.assign(library.env, { STAGE: "local", TRANSFORM_WORKFLOW: { create, get } });
    const messages = [body, body, { ...body, dispatchExpiresAt: 0 }].map((message) => ({
      body: message,
      ack,
      retry,
    }));
    await dispatchTransforms(
      { messages } as unknown as MessageBatch<TransformQueueMessage>,
      library.env,
    );
    expect(create.mock.calls.map(([options]) => options.id)).toEqual([
      body.dispatchToken,
      body.dispatchToken,
    ]);
    expect(get).toHaveBeenCalledWith(body.dispatchToken);
    expect(ack).toHaveBeenCalledTimes(3);
    expect(retry).not.toHaveBeenCalled();
  } finally {
    db.close();
  }
});
