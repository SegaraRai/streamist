import type { IAudioMetadata } from "music-metadata";

import { uploadFormat } from "../media/upload-formats.ts";

const APE_PREAMBLE = "APETAGEX";
const APE_FOOTER_BYTES = 32;
const APE_IS_HEADER = 0x2000_0000;
const ID3V1_BYTES = 128;
const ID3V2_HEADER_BYTES = 10;

/** Album-grouping tags extracted from an audio file; null when absent. */
export interface AlbumTags {
  album: string | null;
  albumArtist: string | null;
}

/**
 * Reads album tags from an audio file without loading the full file. Used only for client-side
 * grouping (the server re-reads tags on import); unreadable files are treated as untagged.
 */
export async function readAlbumTags(file: { name: string; content: Blob }): Promise<AlbumTags> {
  const { mediaType } = uploadFormat({
    name: file.name,
    type: file.content.type,
  });
  const blocks =
    mediaType === "audio/x-tak" || mediaType === "audio/x-tta"
      ? await tagBlocks(file.content)
      : // Browsers may omit MIME types for some audio formats, so attach the detected mediaType for the parser.
        [file.content.slice(0, file.content.size, mediaType)];
  const tags: AlbumTags = { album: null, albumArtist: null };
  for (const block of blocks) {
    const common = await parse(block);
    tags.album ??= common?.album?.trim() || null;
    tags.albumArtist ??=
      common?.albumArtists?.join("; ").trim() || common?.albumArtist?.trim() || null;
  }
  return tags;
}

async function parse(block: Blob): Promise<IAudioMetadata["common"] | null> {
  const { parseBlob } = await import("music-metadata");
  try {
    return (
      await parseBlob(block, {
        duration: false,
        skipCovers: true,
      })
    ).common;
  } catch {
    return null;
  }
}

/**
 * Extracts raw tag blocks from TAK or TTA files (whose audio containers music-metadata does not
 * recognize): trailing APEv2 (taking precedence, matching the server) and leading ID3v2.
 */
async function tagBlocks(file: Blob): Promise<Blob[]> {
  const blocks: Blob[] = [];
  const tail = await bytes(file.slice(-(APE_FOOTER_BYTES + ID3V1_BYTES)));
  // An ID3v1 tag may follow the APEv2 tag.
  for (const trailing of [0, ID3V1_BYTES]) {
    const at = tail.byteLength - trailing - APE_FOOTER_BYTES;
    if (at < 0 || ascii(tail, at, APE_PREAMBLE.length) !== APE_PREAMBLE) {
      continue;
    }
    const footer = tail.slice(at, at + APE_FOOTER_BYTES);
    const view = new DataView(footer.buffer);
    // The size covers the items and this footer, but not the optional header.
    const itemBytes = view.getUint32(12, true) - APE_FOOTER_BYTES;
    const end = file.size - trailing - APE_FOOTER_BYTES;
    if (itemBytes > 0 && itemBytes <= end) {
      // Standalone APEv2 parsing requires a header, constructed by copying the footer and setting the header flag.
      view.setUint32(20, (view.getUint32(20, true) | APE_IS_HEADER) >>> 0, true);
      blocks.push(new Blob([footer, file.slice(end - itemBytes, end)]));
    }
    break;
  }
  const head = await bytes(file.slice(0, ID3V2_HEADER_BYTES));
  if (head.byteLength === ID3V2_HEADER_BYTES && ascii(head, 0, 3) === "ID3") {
    const size = head.subarray(6).reduce((total, byte) => total * 128 + (byte & 0x7f), 0);
    blocks.push(file.slice(0, ID3V2_HEADER_BYTES + size));
  }
  return blocks;
}

async function bytes(blob: Blob): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await blob.arrayBuffer());
}

function ascii(data: Uint8Array, offset: number, length: number): string {
  return String.fromCharCode(...data.subarray(offset, offset + length));
}
