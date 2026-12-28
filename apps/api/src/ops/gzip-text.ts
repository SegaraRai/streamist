import { constants, crc32, deflateRawSync } from "node:zlib";

/** Number of UTF-16 characters buffered before flushing a compressed chunk. */
const CHUNK_CHARACTERS = 1024 * 1024;

const HEADER = new Uint8Array([0x1f, 0x8b, 8, 0, 0, 0, 0, 0, 0, 0xff]);

/**
 * Synchronously compresses text incrementally without yielding to the event loop (unlike
 * `CompressionStream`). Flushing each chunk to a byte boundary produces a single standard gzip
 * member, avoiding multi-member files that some readers (including workerd) reject.
 */
export class GzipText {
  readonly #write: (part: Uint8Array<ArrayBuffer>) => void;
  readonly #encoder = new TextEncoder();
  #text = "";
  #crc = 0;
  #size = 0;

  /** `write` receives the compressed file in parts, in order. */
  constructor(write: (part: Uint8Array<ArrayBuffer>) => void) {
    this.#write = write;
    write(HEADER);
  }

  write(text: string): void {
    this.#text += text;
    if (this.#text.length >= CHUNK_CHARACTERS) {
      this.#compress(constants.Z_SYNC_FLUSH);
    }
  }

  finish(): void {
    this.#compress(constants.Z_FINISH);
    const trailer = new DataView(new ArrayBuffer(8));
    trailer.setUint32(0, this.#crc, true);
    trailer.setUint32(4, this.#size >>> 0, true);
    this.#write(new Uint8Array(trailer.buffer));
  }

  #compress(finishFlush: number): void {
    const bytes = this.#encoder.encode(this.#text);
    this.#text = "";
    this.#crc = crc32(bytes, this.#crc);
    this.#size += bytes.byteLength;
    this.#write(
      new Uint8Array(
        deflateRawSync(bytes, {
          level: 1,
          finishFlush,
        }),
      ),
    );
  }
}
