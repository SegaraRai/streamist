import { expect, it } from "vite-plus/test";

import { readAlbumTags } from "./album-tags.ts";

const encoder = new TextEncoder();

function uint32(value: number, littleEndian: boolean) {
  const data = new Uint8Array(4);
  new DataView(data.buffer).setUint32(0, value, littleEndian);
  return data;
}

async function ape(tags: Record<string, string>) {
  const items = Object.entries(tags).flatMap(([key, value]) => {
    const text = encoder.encode(value);
    return [uint32(text.length, true), uint32(0, true), encoder.encode(`${key}\0`), text];
  });
  const { size } = new Blob(items);
  return new Blob([
    ...items,
    "APETAGEX",
    uint32(2000, true),
    uint32(size + 32, true),
    uint32(Object.keys(tags).length, true),
    new Uint8Array(12),
  ]);
}

function id3v2(frames: Record<string, string>) {
  const body = new Blob(
    Object.entries(frames).flatMap(([id, value]) => {
      const text = encoder.encode(value);
      return [id, uint32(text.length + 1, false), new Uint8Array([0, 0, 3]), text];
    }),
  );
  return new Blob(["ID3", new Uint8Array([4, 0, 0]), uint32(body.size, false), body]);
}

const id3v1 = new Blob(["TAG", new Uint8Array(125)]);
const tags = {
  Album: "Songs",
  "Album Artist": "Label",
};

it("reads trailing APEv2 tags from TAK and TTA files, including before an ID3v1 tag", async () => {
  const tag = await ape(tags);
  for (const [name, content] of [
    ["1.tak", new Blob(["tBaK", new Uint8Array(500), tag])],
    ["1.tta", new Blob(["TTA1", new Uint8Array(500), tag, id3v1])],
  ] as const) {
    expect(
      await readAlbumTags({
        name,
        content,
      }),
    ).toEqual({
      album: "Songs",
      albumArtist: "Label",
    });
  }
});

it("reads ID3v2 tags from TTA files while preferring APEv2 tags", async () => {
  const leading = id3v2({
    TALB: "Old",
    TPE2: "Label",
  });
  const audio = ["TTA1", new Uint8Array(500)];
  expect(
    await readAlbumTags({
      name: "1.tta",
      content: new Blob([leading, ...audio]),
    }),
  ).toEqual({
    album: "Old",
    albumArtist: "Label",
  });
  expect(
    await readAlbumTags({
      name: "1.tta",
      content: new Blob([leading, ...audio, await ape({ Album: "New" })]),
    }),
  ).toEqual({ album: "New", albumArtist: "Label" });
});

it("treats unreadable files as untagged", async () => {
  const untagged = { album: null, albumArtist: null };
  for (const name of ["1.flac", "1.mp3", "1.tak", "1.tta"]) {
    for (const content of [new Blob([]), new Blob(["not audio"])]) {
      expect(await readAlbumTags({ name, content })).toEqual(untagged);
    }
  }
  const broken = new Blob(["APETAGEX", uint32(2000, true), uint32(0xffff_ffff, true)]);
  expect(
    await readAlbumTags({
      name: "1.tak",
      content: new Blob([broken, new Uint8Array(16)]),
    }),
  ).toEqual(untagged);
});
