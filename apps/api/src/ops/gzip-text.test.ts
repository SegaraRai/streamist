import { gunzipSync } from "node:zlib";

import { expect, it } from "vite-plus/test";

import { GzipText } from "./gzip-text.ts";

const unzipped = async (blob: Blob) => ({
  node: gunzipSync(Buffer.from(await blob.arrayBuffer())).toString("utf8"),
  stream: await new Response(blob.stream().pipeThrough(new DecompressionStream("gzip"))).text(),
});

it("makes one gzip member of text written in pieces", async () => {
  const gzip = new GzipText();
  const lines = Array.from(
    { length: 60_000 },
    (_, index) => `${String(index)} 音楽を整理する 🎵\n`,
  );
  for (const line of lines) {
    gzip.write(line);
  }
  const text = lines.join("");
  expect(await unzipped(gzip.finish())).toEqual({
    node: text,
    stream: text,
  });
});

it("makes an empty file of nothing", async () => {
  expect(await unzipped(new GzipText().finish())).toEqual({
    node: "",
    stream: "",
  });
});
