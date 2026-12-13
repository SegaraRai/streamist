import { describe, expect, it } from "vite-plus/test";

import {
  UploadHttpError,
  createUploadSourceId,
  createMultipartProgress,
  mapConcurrent,
  planUploadParts,
  sha256Blob,
  uploadPartBatches,
  withUploadRetry,
} from "./upload";

describe("multipart upload planning", () => {
  it("covers a file exactly without overlap or gaps", () => {
    expect(planUploadParts(25, 10)).toEqual([
      { partNumber: 1, offset: 0, byteSize: 10 },
      { partNumber: 2, offset: 10, byteSize: 10 },
      { partNumber: 3, offset: 20, byteSize: 5 },
    ]);
  });

  it("does not create an empty trailing part for exact multiples", () => {
    expect(planUploadParts(20, 10)).toHaveLength(2);
  });

  it("returns no parts for an empty file", () => {
    expect(planUploadParts(0, 10)).toEqual([]);
  });

  it.each([
    [-1, 10],
    [10.5, 10],
    [10, 0],
    [10, -1],
    [10, 2.5],
  ])("rejects invalid byte and part sizes (%s, %s)", (byteSize, partSize) => {
    expect(() => planUploadParts(byteSize, partSize)).toThrow(RangeError);
  });
});

describe("upload source identity", () => {
  it("creates a UUIDv7 identifier for paired uploads", () => {
    expect(createUploadSourceId(1_722_470_400_000)).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u,
    );
  });
});

describe("incremental upload hashing", () => {
  it("hashes a Blob incrementally and reports chunk progress", async () => {
    const progress: number[] = [];
    const hash = await sha256Blob(
      new Blob(["streamist"]),
      (loaded) => progress.push(loaded),
      undefined,
      3,
    );
    expect(hash).toBe("01ad834a6826955a1a4cb01be96d229f0bd52f640f3e29e441de7c896c716802");
    expect(progress).toEqual([3, 6, 9]);
  });

  it("stops between chunks when aborted", async () => {
    const controller = new AbortController();
    const hashing = sha256Blob(
      new Blob(["streamist"]),
      () => controller.abort(),
      controller.signal,
      3,
    );
    await expect(hashing).rejects.toMatchObject({ name: "AbortError" });
  });
});

describe("multipart scheduling", () => {
  it("signs parts in bounded batches", () => {
    const parts = planUploadParts(10, 1);
    expect(uploadPartBatches(parts, 4).map((batch) => batch.length)).toEqual([4, 4, 2]);
  });

  it("runs no more than three part uploads concurrently and preserves order", async () => {
    let running = 0;
    let maximum = 0;
    const result = await mapConcurrent([1, 2, 3, 4, 5, 6], 3, async (value) => {
      running++;
      maximum = Math.max(maximum, running);
      await new Promise((resolve) => setTimeout(resolve, 2));
      running--;
      return value * 2;
    });
    expect(maximum).toBe(3);
    expect(result).toEqual([2, 4, 6, 8, 10, 12]);
  });

  it("does not start work with an aborted signal", async () => {
    const controller = new AbortController();
    controller.abort();
    let calls = 0;
    await expect(
      mapConcurrent(
        [1],
        3,
        async () => {
          calls++;
        },
        controller.signal,
      ),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(calls).toBe(0);
  });

  it("stops assigning new parts after a worker fails", async () => {
    let calls = 0;
    await expect(
      mapConcurrent([1, 2, 3, 4, 5, 6], 3, async (value) => {
        calls++;
        if (value === 1) {
          throw new Error("part failed");
        }
        await new Promise((resolve) => setTimeout(resolve, 2));
        return value;
      }),
    ).rejects.toThrow("part failed");
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(calls).toBe(3);
  });

  it("keeps aggregate progress monotonic across retries", () => {
    const progress: number[] = [];
    const report = createMultipartProgress(20, (loaded) => progress.push(loaded));
    report(1, 7);
    report(2, 4);
    report(1, 2);
    report(2, 10);
    report(1, 10);
    expect(progress).toEqual([7, 11, 11, 17, 20]);
  });
});

describe("part upload retries", () => {
  it("retries transient failures with exponential delays", async () => {
    let calls = 0;
    const waits: number[] = [];
    const result = await withUploadRetry(
      async () => {
        calls++;
        if (calls < 3) {
          throw new UploadHttpError(503);
        }
        return "etag";
      },
      undefined,
      3,
      async (milliseconds) => {
        waits.push(milliseconds);
      },
    );
    expect(result).toBe("etag");
    expect(calls).toBe(3);
    expect(waits).toEqual([250, 500]);
  });

  it("does not retry permanent HTTP failures", async () => {
    let calls = 0;
    await expect(
      withUploadRetry(
        async () => {
          calls++;
          throw new UploadHttpError(400);
        },
        undefined,
        3,
        async () => undefined,
      ),
    ).rejects.toMatchObject({ status: 400 });
    expect(calls).toBe(1);
  });
});
