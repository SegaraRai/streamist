import { constants, crc32, deflateRawSync } from "node:zlib";

/** How much text is compressed at a time. */
const CHUNK_CHARACTERS = 1024 * 1024;

const HEADER = new Uint8Array([0x1f, 0x8b, 8, 0, 0, 0, 0, 0, 0, 0xff]);

/**
 * Compresses text as it is written, without waiting: `CompressionStream` would let other work run
 * in between. Each chunk is flushed to a byte boundary, so the chunks make up one ordinary gzip
 * member; some readers, the Workers runtime's among them, refuse a file of several.
 */
export class GzipText {
  readonly #parts: Uint8Array<ArrayBuffer>[] = [HEADER];
  readonly #encoder = new TextEncoder();
  #text = "";
  #crc = 0;
  #size = 0;

  write(text: string): void {
    this.#text += text;
    if (this.#text.length >= CHUNK_CHARACTERS) {
      this.#compress(constants.Z_SYNC_FLUSH);
    }
  }

  finish(): Blob {
    this.#compress(constants.Z_FINISH);
    const trailer = new DataView(new ArrayBuffer(8));
    trailer.setUint32(0, this.#crc, true);
    trailer.setUint32(4, this.#size >>> 0, true);
    return new Blob([...this.#parts, trailer], {
      type: "application/gzip",
    });
  }

  #compress(finishFlush: number): void {
    const bytes = this.#encoder.encode(this.#text);
    this.#text = "";
    this.#crc = crc32(bytes, this.#crc);
    this.#size += bytes.byteLength;
    this.#parts.push(
      new Uint8Array(
        deflateRawSync(bytes, {
          level: 1,
          finishFlush,
        }),
      ),
    );
  }
}
