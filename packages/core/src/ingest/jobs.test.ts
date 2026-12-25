import { describe, expect, it } from "vite-plus/test";

import {
  deriveJobStatus,
  InvalidTransitionError,
  PublicJobDetailSchema,
  PublicJobSummarySchema,
  retryJobItem,
  transitionArtifact,
  transitionJob,
  transitionJobItem,
  type JobItem,
} from "../index.ts";

describe("job state machine", () => {
  it("accepts the complete successful path", () => {
    expect(transitionJob("queued", "running")).toBe("running");
    expect(transitionJob("running", "succeeded")).toBe("succeeded");
    expect(transitionJobItem("pending", "running")).toBe("running");
    expect(transitionJobItem("running", "succeeded")).toBe("succeeded");
    expect(transitionArtifact("planned", "processing")).toBe("processing");
    expect(transitionArtifact("processing", "ready")).toBe("ready");
  });

  it("is idempotent when the state is unchanged", () => {
    expect(transitionJob("running", "running")).toBe("running");
    expect(transitionArtifact("ready", "ready")).toBe("ready");
  });

  it("rejects regression and terminal-state escape", () => {
    expect(() => transitionJob("succeeded", "running")).toThrow(InvalidTransitionError);
    expect(() => transitionJobItem("running", "pending")).toThrow(InvalidTransitionError);
    expect(() => transitionArtifact("ready", "processing")).toThrow(InvalidTransitionError);
  });

  it.each([
    [["pending", "pending"], "queued"],
    [["pending", "running"], "running"],
    [["succeeded", "succeeded"], "succeeded"],
    [["succeeded", "failed"], "partially_succeeded"],
    [["succeeded", "skipped"], "partially_succeeded"],
    [["failed", "skipped"], "failed"],
    [["cancelled", "cancelled"], "cancelled"],
  ] as const)("derives aggregate state for %j", (items, expected) => {
    expect(deriveJobStatus(items)).toBe(expected);
  });

  it("retries a failed item as a new attempt", () => {
    const item = {
      status: "failed",
      attempt: 2,
      revision: 7,
      error: { code: "FFMPEG", message: "failed", retryable: true },
    } as JobItem;
    expect(retryJobItem(item)).toMatchObject({
      status: "pending",
      attempt: 3,
      revision: 8,
      error: null,
    });
  });
});

describe("public job contracts", () => {
  const summary = {
    id: "0198f4ec-7bb9-7000-8000-000000000002",
    label: "live-set.flac",
    firstFilename: "live-set.flac",
    fileCount: 1,
    kind: "ingest",
    status: "running",
    executor: "cloud",
    progress: { processed: 0, total: 1, percent: 0 },
    requestedAt: "2025-08-31T00:00:00.000Z",
    startedAt: "2025-08-31T00:00:01.000Z",
    finishedAt: null,
    updatedAt: "2025-08-31T00:00:01.000Z",
  } as const;
  const itemId = "0198f4ec-7bb9-7000-8000-000000000009";

  it("describes a job using its file instead of exposing workflow payloads", () => {
    expect(
      PublicJobDetailSchema.parse({
        ...summary,
        files: [
          {
            itemId,
            filename: "live-set.flac",
            kind: "audio",
            status: "running",
            attempt: 1,
            failure: null,
            updatedAt: "2025-08-31T00:00:01.000Z",
          },
        ],
        importedTracks: [],
      }),
    ).toMatchObject({
      label: "live-set.flac",
      files: [{ filename: "live-set.flac", status: "running" }],
    });
  });

  it("strips internal fields at the public API boundary", () => {
    expect(
      PublicJobSummarySchema.parse({
        ...summary,
        userId: "0198f4ec-7bb9-7000-8000-000000000001",
        itemIds: ["0198f4ec-7bb9-7000-8000-000000000003"],
        idempotencyKey: "internal-idempotency-key",
        plan: { objectKey: "private/source/key" },
      }),
    ).toEqual(summary);
  });

  it("does not expose diagnostic messages or source identifiers for files", () => {
    const parsed = PublicJobDetailSchema.parse({
      ...summary,
      idempotencyKey: "internal-idempotency-key",
      plan: { objectKey: "private/source/key" },
      artifacts: [{ objectKey: "private/output/key", checksum: "secret-checksum" }],
      files: [
        {
          itemId,
          filename: "live-set.flac",
          kind: "audio",
          status: "failed",
          attempt: 1,
          failure: {
            code: "decode_failed",
            retryable: true,
            message: "ffmpeg failed at /private/source/key",
          },
          sourceFileId: "0198f4ec-7bb9-7000-8000-000000000004",
          leased: true,
          leaseExpiresAt: "2025-08-31T00:01:01.000Z",
          updatedAt: "2025-08-31T00:00:01.000Z",
        },
      ],
      importedTracks: [],
    });
    expect(parsed.files[0]).toEqual({
      itemId,
      filename: "live-set.flac",
      kind: "audio",
      status: "failed",
      attempt: 1,
      failure: { code: "decode_failed", retryable: true },
      updatedAt: "2025-08-31T00:00:01.000Z",
    });
    const serialized = JSON.stringify(parsed);
    for (const internalField of [
      "idempotencyKey",
      "plan",
      "objectKey",
      "checksum",
      "leased",
      "leaseExpiresAt",
      "message",
      "sourceFileId",
    ]) {
      expect(serialized).not.toContain(internalField);
    }
  });
});
