import { createHash, randomUUIDv7 } from "node:crypto";

import {
  DEFAULT_IMAGE_PRESET,
  TransformResultSchema,
  embeddedPicturePlan,
  type Entity,
  type TransformCommand,
  type TransformResult,
  plannedArtifacts,
} from "@streamist/core";
import { expect, it, vi } from "vite-plus/test";

import { activeEntities, materializeEntities } from "../src/library/entities.ts";
import {
  materializeIngest,
  reconcileIngestIntegrity,
  recordIngestExpectations,
  recordSourceDigests,
} from "../src/library/ingest.ts";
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
  return {
    db,
    library,
    userId,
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

it("names the album by its tags even when the artwork finishes first", async () => {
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

it("settles the same album whichever track finishes first", async () => {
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

it("removes the artist an album was filed under only until its other files finished", async () => {
  const { finish, summary } = await importFiles("a.flac", "b.flac", "c.flac");
  finish("a.flac", { artist: "One", trackNumber: 1 });
  finish("b.flac", { artist: "Two", trackNumber: 2 });
  expect(summary().artists).toEqual(["Various Artists"]);
  finish("c.flac", { artist: "Three", albumArtist: "Label", trackNumber: 3 });
  expect(summary()).toMatchObject({ artists: ["Label"], known: ["Label", "One", "Three", "Two"] });
});

it("leaves an album title edited during the import as it is", async () => {
  const { finish, find, put, summary } = await importFiles("a.flac", "b.flac");
  finish("a.flac", { artist: "One", album: "Songs", trackNumber: 1 });
  put({ ...find("album")[0]!, title: "Mine" });
  finish("b.flac", { artist: "One", album: "Songs", trackNumber: 2 });
  expect(summary()).toMatchObject({ title: "Mine", artists: ["One"] });
});

it("numbers untagged tracks by their filenames", async () => {
  const { finish, summary } = await importFiles("02 b.flac", "01 a.flac");
  finish("02 b.flac", {});
  finish("01 a.flac", {});
  expect(summary().tracks.map(([number]) => number)).toEqual([1, 2]);
});

it("finds nothing missing after an import without embedded artwork", async () => {
  const { library, userId, finish, entities } = await importFiles("01.flac", "cover.jpg");
  finish("01.flac", { title: "One" });
  finish("cover.jpg");
  const send = vi.fn();
  Object.assign(library, {
    env: { ...library.env, TRANSFORM_QUEUE: { send } },
  });
  expect(await reconcileIngestIntegrity(library, true, entities(), userId)).toMatchObject({
    terminalJobsMissingEntities: 0,
    unreferencedArtifactObjects: 0,
    requeuedJobs: 0,
  });
  expect(send).not.toHaveBeenCalled();
});

it("looks at every object in the bucket and makes again what went missing", async () => {
  const { db, library, userId, finish, find, entities } = await importFiles("01.flac", "02.flac");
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
  expect(await reconcileIngestIntegrity(library, true, entities(), userId)).toMatchObject({
    missingVariantObjects: 1,
    requeuedJobs: 1,
    objectScanTruncated: false,
    jobScanTruncated: false,
  });
  expect(send).toHaveBeenCalledTimes(1);
  // Usage tells how much import history the library keeps.
  const { records } = data(library.usage());
  expect(records).toMatchObject({ jobItems: 2, artifacts: 4 });
  expect(records.commandBytes).toBeGreaterThan(1_000);
  expect(records.syncEvents).toBeGreaterThan(0);
});

it("does not take a file that finishes during a check for one that is missing its tracks", async () => {
  const { db, library, userId, finish, entities } = await importFiles("01.flac", "02.flac");
  finish("01.flac", {
    title: "One",
    album: "Album",
    trackNumber: 1,
  });
  const before = entities();
  const bucket = listedBucket(() => libraryObjectKeys(db));
  const send = vi.fn();
  let finished = false;
  Object.assign(library, {
    env: {
      ...library.env,
      MEDIA: {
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
  expect(await reconcileIngestIntegrity(library, true, before, userId)).toMatchObject({
    terminalJobsMissingEntities: 0,
    unreferencedArtifactObjects: 0,
    requeuedJobs: 0,
  });
  expect(send).not.toHaveBeenCalled();
});

it("finds a finished file that is missing what it made, from what it recorded", async () => {
  const { db, library, userId, finish, entities } = await importFiles("01.flac");
  finish("01.flac", { title: "One" });
  // The file says it made a track that is not there.
  db.exec(
    `UPDATE ingest_expectations SET entities = json_insert(entities, '$[#]', json('["track","gone"]'))`,
  );
  const send = vi.fn();
  Object.assign(library, { env: { ...library.env, TRANSFORM_QUEUE: { sendBatch: send } } });
  expect(await reconcileIngestIntegrity(library, true, entities(), userId)).toMatchObject({
    terminalJobsMissingEntities: 1,
    requeuedJobs: 1,
    jobScanTruncated: false,
  });
  expect(send).toHaveBeenCalledTimes(1);
});

it("records what files finished before the record began made, when it checks them", async () => {
  const { db, library, userId, finish, entities } = await importFiles("01.flac", "cover.jpg");
  finish("01.flac", { title: "One", album: "Album" }, "front");
  finish("cover.jpg");
  const recorded = () =>
    db.prepare("SELECT item_id, entities FROM ingest_expectations ORDER BY item_id").all();
  const before = recorded();
  db.exec("DELETE FROM ingest_expectations");
  expect(await reconcileIngestIntegrity(library, false, entities(), userId)).toMatchObject({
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

it("keeps one image of a picture that several files embed and the folder holds", async () => {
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

it("makes the folder image the artwork whether it finishes before or after embedded art", async () => {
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
      ["cover.jpg", "artwork"],
    ]);
  }
});

it("imports every picture a file embeds as an image with its own original", async () => {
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

it("records the outputs of the pictures a file holds, and nothing for the room it leaves", async () => {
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

it("deletes the artists only a deleted album credited, unless someone described them", async () => {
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
