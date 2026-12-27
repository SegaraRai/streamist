import { z } from "zod";

import { FILENAME_MAX_LENGTH, TEXT_MAX_LENGTH, clipLine } from "../text/text.ts";
import { mediaTypeForFormat } from "./media-types.ts";

export const SourceFileKindSchema = z.enum(["audio", "image", "cueSheet", "supplemental"]);

export type SourceFileKind = z.infer<typeof SourceFileKindSchema>;

// Import hints only. The transcoder identifies containers and codecs from the bytes.
const audio = {
  aac: "audio/aac",
  aif: "audio/aiff",
  aiff: "audio/aiff",
  aifc: "audio/aiff",
  alac: "audio/mp4",
  ape: "audio/x-ape",
  caf: "audio/x-caf",
  flac: "audio/flac",
  m4a: "audio/mp4",
  mka: "audio/x-matroska",
  mp3: "audio/mpeg",
  oga: "audio/ogg",
  ogg: "audio/ogg",
  opus: "audio/ogg",
  tak: "audio/x-tak",
  tta: "audio/x-tta",
  wav: "audio/wav",
  wave: "audio/wav",
  weba: "audio/webm",
  webm: "audio/webm",
  wv: "audio/x-wavpack",
} as const;

const images = {
  avif: mediaTypeForFormat("avif"),
  bmp: "image/bmp",
  gif: "image/gif",
  heic: "image/heic",
  heif: "image/heif",
  ico: "image/x-icon",
  jpeg: mediaTypeForFormat("jpeg"),
  jpg: mediaTypeForFormat("jpeg"),
  jxl: "image/jxl",
  pam: "image/x-portable-arbitrarymap",
  pbm: "image/x-portable-bitmap",
  pgm: "image/x-portable-graymap",
  png: mediaTypeForFormat("png"),
  pnm: "image/x-portable-anymap",
  ppm: "image/x-portable-pixmap",
  qoi: "image/qoi",
  tif: "image/tiff",
  tiff: "image/tiff",
  webp: mediaTypeForFormat("webp"),
} as const;

const formats = {
  audio,
  image: images,
  cueSheet: {
    cue: "application/x-cue",
  },
  supplemental: {
    log: "text/plain",
    lrc: "text/plain",
    txt: "text/plain",
    nfo: "text/plain",
    md: "text/markdown",
    pdf: "application/pdf",
  },
} as const satisfies Record<SourceFileKind, Record<string, string>>;

interface UploadFormat {
  kind: SourceFileKind;
  mediaType: string;
}

const byExtension = new Map<string, UploadFormat>();
const byMediaType = new Map<string, UploadFormat>();
for (const kind of Object.keys(formats) as SourceFileKind[]) {
  for (const [extension, mediaType] of Object.entries(formats[kind])) {
    const format = { kind, mediaType };
    byExtension.set(extension, format);
    byMediaType.set(mediaType, format);
  }
}

export const imageMediaTypes = [...new Set(Object.values(images))];

export const imageFileAccept = Object.keys(images)
  .map((ext) => "." + ext)
  .join(",");

export const uploadFileAccept = [...byExtension.keys()].map((ext) => "." + ext).join(",");

export function formatForFilename(name: string): UploadFormat | undefined {
  const ext = /\.([^.\\/]+)$/u.exec(name)?.[1];
  return ext ? byExtension.get(ext.toLowerCase()) : undefined;
}

interface UploadFile {
  name: string;
  type?: string;
}

export function uploadFormat(file: UploadFile): UploadFormat {
  const known = formatForFilename(file.name);
  if (known) {
    return known;
  }
  const mediaType = file.type?.split(";", 1)[0]?.trim().toLowerCase();
  return (
    byMediaType.get(mediaType ?? "") ?? {
      kind: "supplemental",
      mediaType: file.type || "application/octet-stream",
    }
  );
}

export function uploadKind(file: UploadFile): SourceFileKind {
  return uploadFormat(file).kind;
}

/** Returns true if `name` is an `.lrc` sidecar lyrics file. */
export function isLyricsFile(name: string): boolean {
  return /\.lrc$/iu.test(name);
}

/** Returns the normalized filename stem (without directory path or extension) used to match companion files. */
export function fileStem(name: string): string {
  const filename = leafName(name);
  const dot = filename.lastIndexOf(".");
  return dot > 0 ? filename.slice(0, dot) : filename;
}

/** Returns the NFC-normalized, lowercased basename of a file path. */
export function leafName(name: string): string {
  return (name.split(/[\\/]/u).at(-1) ?? name).normalize("NFC").toLocaleLowerCase("en-US");
}

/** Fallback MIME type for uploads matching no known extension or declared format. */
export const UNKNOWN_MEDIA_TYPE = "application/octet-stream";

/**
 * Resolves the canonical MIME type for an upload from its extension or declared MIME type,
 * restricted to formats registered for `kind` (never trusting arbitrary client MIME strings).
 */
export function uploadMediaType(
  kind: SourceFileKind,
  filename: string,
  declared: string | undefined,
): string {
  const named = formatForFilename(filename);
  if (named?.kind === kind) {
    return named.mediaType;
  }
  const claimed = byMediaType.get(declared?.split(";", 1)[0]?.trim().toLowerCase() ?? "");
  return claimed?.kind === kind ? claimed.mediaType : UNKNOWN_MEDIA_TYPE;
}

/** Returns true if `mediaType` is a recognized upload MIME type or `UNKNOWN_MEDIA_TYPE`. */
export function isUploadMediaType(mediaType: string): boolean {
  return mediaType === UNKNOWN_MEDIA_TYPE || byMediaType.has(mediaType);
}

/** Derives a display filename for an attachment (basename only, truncated before the extension to fit `TEXT_MAX_LENGTH`). */
export function attachmentName(filename: string): string {
  const leaf = clipLine(filename.split(/[\\/]/u).at(-1) ?? "", FILENAME_MAX_LENGTH) || "_";
  const extension = /.\.([^.]{1,16})$/u.exec(leaf)?.[1];
  const suffix = extension ? `.${extension}` : "";
  return (
    clipLine(leaf.slice(0, leaf.length - suffix.length), TEXT_MAX_LENGTH - suffix.length) + suffix
  );
}

/** Derives a default entity title from `filename` (basename without extension, truncated to `limit` characters). */
export function nameFromFilename(filename: string, limit: number = TEXT_MAX_LENGTH): string {
  const leaf = filename.split(/[\\/]/u).at(-1) ?? filename;
  const dot = leaf.lastIndexOf(".");
  return clipLine(dot > 0 ? leaf.slice(0, dot) : leaf, limit) || clipLine(leaf, limit) || leaf;
}
