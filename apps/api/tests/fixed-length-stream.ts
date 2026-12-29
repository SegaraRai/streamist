import { vi } from "vite-plus/test";

/** Polyfill of the Workers runtime FixedLengthStream for tests; errors if the byte count does not match the declared length. */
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
