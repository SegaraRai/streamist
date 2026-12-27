import { crc32 } from "@streamist/core/crc32";
import { expect, it } from "vite-plus/test";

import { createZip, type ZipEntry } from "./zip.ts";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function entry(
  name: string,
  text: string,
  modifiedAt = new Date("2026-12-15T12:34:56Z"),
): ZipEntry {
  const bytes = encoder.encode(text);
  return {
    name,
    size: bytes.length,
    crc32: crc32(bytes),
    modifiedAt,
    open: async () =>
      new ReadableStream({
        start(controller) {
          // In two chunks, as a stored object may arrive.
          controller.enqueue(bytes.slice(0, 1));
          controller.enqueue(bytes.slice(1));
          controller.close();
        },
      }),
  };
}

async function collect(archive: { write(stream: WritableStream<Uint8Array>): Promise<void> }) {
  const chunks: Uint8Array[] = [];
  await archive.write(
    new WritableStream({
      write(chunk) {
        chunks.push(chunk);
      },
    }),
  );
  const result = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.length;
  }
  return result;
}

interface ReadEntry {
  name: string;
  flags: number;
  crc32: number;
  size: number;
  offset: number;
  data: string;
  modifiedAt: number;
}

/** A reader that follows the central directory, Zip64 records included, as unzip tools do. */
function readZip(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = (at: number) => view.getUint16(at, true);
  const u32 = (at: number) => view.getUint32(at, true);
  const u64 = (at: number) => Number(view.getBigUint64(at, true));
  const eocd = bytes.length - 22;
  expect(u32(eocd)).toBe(0x0605_4b50);
  let count = u16(eocd + 10);
  let directorySize = u32(eocd + 12);
  let directoryOffset = u32(eocd + 16);
  let zip64End = false;
  if (u32(eocd - 20) === 0x0706_4b50) {
    zip64End = true;
    const record = u64(eocd - 20 + 8);
    expect(u32(record)).toBe(0x0606_4b50);
    expect(u64(record + 4)).toBe(44);
    count = u64(record + 32);
    directorySize = u64(record + 40);
    directoryOffset = u64(record + 48);
  }
  const entries: ReadEntry[] = [];
  let at = directoryOffset;
  for (let index = 0; index < count; index++) {
    expect(u32(at)).toBe(0x0201_4b50);
    const flags = u16(at + 8);
    const nameLength = u16(at + 28);
    const extraLength = u16(at + 30);
    const commentLength = u16(at + 32);
    let size = u32(at + 24);
    let offset = u32(at + 42);
    const name = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength));
    let modifiedAt = 0;
    let extra = at + 46 + nameLength;
    const extraEnd = extra + extraLength;
    while (extra < extraEnd) {
      const id = u16(extra);
      const length = u16(extra + 2);
      let field = extra + 4;
      if (id === 0x0001) {
        if (size === 0xffff_ffff) {
          size = u64(field);
          expect(u64(field + 8)).toBe(size);
          field += 16;
        }
        if (offset === 0xffff_ffff) {
          offset = u64(field);
        }
      } else if (id === 0x5455) {
        modifiedAt = u32(field + 1);
      }
      extra += 4 + length;
    }
    // The local header names the same file and sizes, and its data follows it.
    expect(u32(offset)).toBe(0x0403_4b50);
    expect(u16(offset + 6)).toBe(flags);
    expect(u32(offset + 14)).toBe(u32(at + 16));
    const localName = u16(offset + 26);
    const localExtra = u16(offset + 28);
    expect(decoder.decode(bytes.subarray(offset + 30, offset + 30 + localName))).toBe(name);
    const dataStart = offset + 30 + localName + localExtra;
    const data = bytes.subarray(dataStart, dataStart + size);
    entries.push({
      name,
      flags,
      crc32: u32(at + 16),
      size,
      offset,
      data: decoder.decode(data),
      modifiedAt,
    });
    expect(crc32(data)).toBe(u32(at + 16));
    at += 46 + nameLength + extraLength + commentLength;
  }
  expect(at - directoryOffset).toBe(directorySize);
  return { entries, zip64End };
}

it("streams stored entries with UTF-8 names and an exact length", async () => {
  const archive = createZip([
    entry("Soft Circuits/01 Signal Bloom.flac", "first file"),
    entry("Soft Circuits/02 夜に駆ける.flac", "二つ目"),
    entry("Soft Circuits/cover.jpg", ""),
  ]);
  const bytes = await collect(archive);
  expect(bytes.length).toBe(archive.size);
  const { entries, zip64End } = readZip(bytes);
  expect(zip64End).toBe(false);
  expect(entries.map(({ name, data }) => [name, data])).toEqual([
    ["Soft Circuits/01 Signal Bloom.flac", "first file"],
    ["Soft Circuits/02 夜に駆ける.flac", "二つ目"],
    ["Soft Circuits/cover.jpg", ""],
  ]);
  expect(entries.every(({ flags }) => flags === 1 << 11)).toBe(true);
  expect(entries[0]?.modifiedAt).toBe(Date.parse("2026-12-15T12:34:56Z") / 1000);
});

it("writes the Zip64 records a reader needs where classic fields overflow", async () => {
  const archive = createZip([entry("a.flac", "alpha"), entry("b/β.flac", "beta")], {
    forceZip64: true,
  });
  const bytes = await collect(archive);
  expect(bytes.length).toBe(archive.size);
  const { entries, zip64End } = readZip(bytes);
  expect(zip64End).toBe(true);
  expect(entries.map(({ name, data, size }) => [name, data, size])).toEqual([
    ["a.flac", "alpha", 5],
    ["b/β.flac", "beta", 4],
  ]);
  // Version needed to extract: 4.5 for Zip64.
  expect(new DataView(bytes.buffer).getUint16(4, true)).toBe(45);
});

it("aborts the stream on entry failure instead of closing a truncated archive", async () => {
  const broken: ZipEntry = {
    ...entry("a.flac", "alpha"),
    open: async () =>
      new ReadableStream({
        pull(controller) {
          controller.error(new Error("object vanished"));
        },
      }),
  };
  let aborted: unknown;
  const archive = createZip([broken]);
  await expect(
    archive.write(
      new WritableStream({
        abort(reason) {
          aborted = reason;
        },
      }),
    ),
  ).rejects.toThrow("object vanished");
  expect(aborted).toBeInstanceOf(Error);
});
