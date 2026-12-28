import { gunzipSync } from "node:zlib";

import { expect, it } from "vite-plus/test";

import { GzipText } from "./gzip-text.ts";

const unzipped = async (blob: Blob) => ({
  node: gunzipSync(Buffer.from(await blob.arrayBuffer())).toString("utf8"),
  stream: await new Response(blob.stream().pipeThrough(new DecompressionStream("gzip"))).text(),
});

it("produces a single gzip member from incrementally written text", async () => {
  const parts: Uint8Array<ArrayBuffer>[] = [];
  const gzip = new GzipText((part) => parts.push(part));
  const lines = Array.from(
    { length: 60_000 },
    (_, index) => `${String(index)} 音楽を整理する 🎵\n`,
  );
  for (const line of lines) {
    gzip.write(line);
  }
  const text = lines.join("");
  gzip.finish();
  expect(await unzipped(new Blob(parts))).toEqual({
    node: text,
    stream: text,
  });
});

it("produces a valid empty gzip member when no text is written", async () => {
  const parts: Uint8Array<ArrayBuffer>[] = [];
  new GzipText((part) => parts.push(part)).finish();
  expect(await unzipped(new Blob(parts))).toEqual({
    node: "",
    stream: "",
  });
});
