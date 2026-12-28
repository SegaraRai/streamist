import { vi } from "vite-plus/test";

/** Gives tests the stream of the Workers runtime that fails unless exactly its length passes. */
export function stubFixedLengthStream(): void {
  vi.stubGlobal(
    "FixedLengthStream",
    class {
      readonly readable: ReadableStream;
      readonly writable: WritableStream;
      constructor(length: number) {
        let left = length;
        const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>({
          transform(chunk, controller) {
            left -= chunk.byteLength;
            controller.enqueue(chunk);
          },
          flush() {
            if (left !== 0) {
              throw new TypeError("FixedLengthStream did not see all expected bytes");
            }
          },
        });
        this.readable = readable;
        this.writable = writable;
      }
    },
  );
}
