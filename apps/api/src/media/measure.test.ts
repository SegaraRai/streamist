import { createHash } from "node:crypto";

import { crc32 } from "@streamist/core/crc32";
import { expect, it } from "vite-plus/test";

import { measureStream } from "./measure.ts";

it("measures a file in chunks as it measures it whole", async () => {
  const bytes = new Uint8Array(100_000).map((_, index) => index * 31);
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (let start = 0; start < bytes.length; start += 7_001) {
        controller.enqueue(bytes.subarray(start, start + 7_001));
      }
      controller.close();
    },
  });
  expect(await measureStream(stream)).toEqual({
    sha256: createHash("sha256").update(bytes).digest("hex"),
    crc32: crc32(bytes),
  });
});
