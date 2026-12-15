import { randomUUIDv7 } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import type { ImagePalette } from "@streamist/core";
import { expect, it, vi } from "vite-plus/test";

import { materializeIngest } from "../src/library/ingest.ts";
import type { LibraryCaller } from "../src/library/types.ts";
import { data, openLibrary } from "./library-fixtures.ts";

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
 * Uploads an image of `width` × `height` for an artist and ingests it as the transcoder would
 * render it: each planned width fitted to the source, never enlarged.
 */
async function ingestArtistImage(width: number, height: number) {
  const { db, library } = await openLibrary();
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
  const command = item!.command;
  const artifacts = command.artifacts.map((artifact) => {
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
    };
  });
  library.ctx.storage.transactionSync(() => materializeIngest(library, command, artifacts));
  return { db, library, caller, userId, artistId, sourceFileId, objectKey, artifacts };
}

function imageVariants(db: DatabaseSync) {
  return db
    .prepare(
      `SELECT variant.width, variant.purpose
         FROM image_variants AS variant
         JOIN entities AS entity
           ON entity.entity_type = 'imageVariant' AND entity.entity_id = variant.variant_id
        WHERE entity.deleted = 0
        ORDER BY variant.width`,
    )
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
    expect(imageVariants(db)).toEqual([
      { width: 80, purpose: "thumbnail" },
      { width: 160, purpose: "thumbnail" },
      { width: 480, purpose: "thumbnail" },
      { width: 600, purpose: "artwork" },
    ]);
    // The 1,280-wide plan rendered the same 600 × 300 as the 4,200-wide one, which is kept.
    const copy = artifacts.find(({ objectKey }) => objectKey.endsWith("/1280.avif"));
    expect(queuedDeletions(db)).toEqual([copy!.objectKey]);
  } finally {
    db.close();
  }
});

it("keeps every variant of a source wider than all planned widths", async () => {
  const { db } = await ingestArtistImage(5_000, 5_000);
  try {
    expect(imageVariants(db).map(({ width }) => width)).toEqual([80, 160, 480, 1_280, 4_200]);
    expect(queuedDeletions(db)).toEqual([]);
  } finally {
    db.close();
  }
});

it("deletes an uploaded original with its image", async () => {
  const { db, library, caller, userId, sourceFileId, objectKey } = await ingestArtistImage(
    600,
    300,
  );
  try {
    const imageId = db
      .prepare("SELECT entity_id AS id FROM entities WHERE entity_type = 'image'")
      .get()?.id as string;
    data(
      library.execute(caller, {
        commandId: randomUUIDv7(),
        userId,
        baseRevision: library.revision(),
        createdAt: new Date().toISOString(),
        command: { type: "image.delete", imageId },
      }),
    );
    expect(
      db
        .prepare("SELECT deleted FROM entities WHERE entity_type = 'sourceFile' AND entity_id = ?")
        .get(sourceFileId)?.deleted,
    ).toBe(1);
    expect(queuedDeletions(db)).toContain(objectKey);
    expect(imageVariants(db)).toEqual([]);
  } finally {
    db.close();
  }
});
