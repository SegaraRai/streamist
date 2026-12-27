import { randomUUIDv7 } from "node:crypto";

import { TransformResultSchema, type JobStatus } from "@streamist/core/ingest";
import { expect, it, vi } from "vite-plus/test";

import { recomputeJob } from "../src/library/jobs.ts";
import type { LibraryCaller } from "../src/library/types.ts";
import { audioAnalysis, data, openLibrary } from "./library-fixtures.ts";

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

const sha256 = "a".repeat(64);

/** An import of `count` audio files, each an item of one job. */
async function importJob(count: number) {
  const { db, library } = await openLibrary();
  const userId = randomUUIDv7();
  const sourceId = randomUUIDv7();
  const caller: LibraryCaller = {
    userId,
    ownerName: "Owner",
    profileId: null,
    mediaOrigin: null,
  };
  const files = Array.from({ length: count }, (_, index) => {
    const sourceFileId = randomUUIDv7();
    return {
      sourceFileId,
      objectKey: `users/${userId}/sources/${sourceId}/${sourceFileId}`,
      filename: `${String(index + 1)}.flac`,
      kind: "audio" as const,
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
        mediaType: "audio/flac",
        byteSize: 4,
        sha256: null,
        crc32: null,
        objectKey,
        cueBinding: null,
      }),
    );
  }
  const { queue: commands } = data(
    library.commitSource(caller, {
      sourceId,
      executor: "cloud",
      files,
      cueSheets: [],
    }),
  );
  const { jobId } = commands[0]!;
  const claim = (index: number) => {
    const { itemId } = commands[index]!;
    const { claimed, fence } = data(
      library.claimJobItem(jobId, {
        itemId,
        owner: "test",
      }),
    );
    expect(claimed).toBe(true);
    return {
      itemId,
      owner: "test",
      fence,
    };
  };
  return {
    db,
    library,
    jobId,
    commands,
    job: () => data(library.job(caller, jobId)),
    complete: (index: number) => {
      const lease = claim(index);
      const command = commands[index]!;
      data(
        library.completeJobItem(jobId, {
          ...lease,
          result: TransformResultSchema.parse({
            schemaVersion: 1,
            idempotencyKey: command.idempotencyKey,
            jobId,
            itemId: command.itemId,
            source: { byteSize: 1, sha256, crc32: 0 },
            artifacts: command.artifacts.map(({ artifactId, destinationObjectKey }) => ({
              outcome: "ready",
              artifactId,
              objectKey: destinationObjectKey,
              byteSize: 1,
              sha256,
              crc32: 0,
              durationMs: 1_000,
              analysis: audioAnalysis(),
            })),
          }),
        }),
      );
    },
    fail: (index: number, retryable: boolean) => {
      const lease = claim(index);
      const error = {
        code: "transform_failed",
        message: "test",
        retryable,
      };
      data(
        library.failJobItem(jobId, {
          ...lease,
          retryable,
          error,
        }),
      );
    },
  };
}

it.each<[items: string[], job: JobStatus, finished: boolean]>([
  [["pending", "pending"], "queued", false],
  [["running", "pending"], "running", false],
  [["succeeded", "pending"], "running", false],
  [["failed", "running"], "running", false],
  [["succeeded", "succeeded"], "succeeded", true],
  [["succeeded", "failed"], "partially_succeeded", true],
  [["succeeded", "skipped"], "partially_succeeded", true],
  [["succeeded", "cancelled"], "partially_succeeded", true],
  [["failed", "failed"], "failed", true],
  [["failed", "skipped"], "failed", true],
  [["failed", "cancelled"], "failed", true],
  [["cancelled", "cancelled"], "cancelled", true],
])("makes a job of files that are %j %s", async (items, status, finished) => {
  const { db, library, jobId, commands, job } = await importJob(items.length);
  try {
    for (const [index, item] of items.entries()) {
      db.prepare("UPDATE job_items SET status = ? WHERE item_id = ?").run(
        item,
        commands[index]!.itemId,
      );
    }
    recomputeJob(library, jobId);
    expect(job().status).toBe(status);
    expect(job().finishedAt !== null).toBe(finished);
    // Queries read the column, and pages the payload.
    expect(db.prepare("SELECT status FROM jobs").get()).toEqual({ status });
  } finally {
    db.close();
  }
});

it("finishes an import in part when a file fails, and whole once its retry succeeds", async () => {
  const { db, library, jobId, job, complete, fail } = await importJob(2);
  try {
    expect(job()).toMatchObject({
      status: "queued",
      startedAt: null,
      finishedAt: null,
    });

    complete(0);
    expect(job()).toMatchObject({
      status: "running",
      finishedAt: null,
      progress: { processed: 1, total: 2 },
    });
    const { startedAt } = job();
    expect(startedAt).not.toBeNull();

    // A failure worth another attempt leaves the file waiting, and the job unfinished.
    fail(1, true);
    expect(job()).toMatchObject({
      status: "running",
      finishedAt: null,
    });

    fail(1, false);
    expect(job()).toMatchObject({
      status: "partially_succeeded",
      startedAt,
      finishedAt: expect.any(String),
      progress: {
        processed: 2,
        total: 2,
      },
    });

    data(library.retryJob(jobId));
    expect(job()).toMatchObject({
      status: "running",
      finishedAt: null,
      progress: {
        processed: 1,
        total: 2,
      },
    });

    complete(1);
    expect(job()).toMatchObject({
      status: "succeeded",
      startedAt,
      finishedAt: expect.any(String),
    });
  } finally {
    db.close();
  }
});
