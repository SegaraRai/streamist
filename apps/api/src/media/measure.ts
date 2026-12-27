import { createHash } from "node:crypto";

import { crc32 } from "@streamist/core/crc32";

/** Computes SHA-256 and CRC-32 incrementally from a stream to avoid buffering large files in a Worker. */
export async function measureStream(
  stream: ReadableStream<Uint8Array>,
): Promise<{ sha256: string; crc32: number }> {
  const sha256 = createHash("sha256");
  let checksum = 0;
  for await (const chunk of stream) {
    sha256.update(chunk);
    checksum = crc32(chunk, checksum);
  }
  return {
    sha256: sha256.digest("hex"),
    crc32: checksum,
  };
}
