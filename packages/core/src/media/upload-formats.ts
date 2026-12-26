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

/** Whether a file holds lyrics, which go to the track of the audio beside it with the same name. */
export function isLyricsFile(name: string): boolean {
  return /\.lrc$/iu.test(name);
}

/** Whether an import keeps a file with the album it makes: one that is neither music nor used for it. */
export function isAttachable({ kind, filename }: { kind: string; filename: string }): boolean {
  return kind === "supplemental" && !isLyricsFile(filename);
}

/** What a file and its companions, such as its lyrics, have in common: its name without extension. */
export function fileStem(name: string): string {
  const filename = leafName(name);
  const dot = filename.lastIndexOf(".");
  return dot > 0 ? filename.slice(0, dot) : filename;
}

/** A file name without folders, as it compares with others. */
export function leafName(name: string): string {
  return (name.split(/[\\/]/u).at(-1) ?? name).normalize("NFC").toLocaleLowerCase("en-US");
}

/** Served for an upload whose name and declared type match no known format. */
export const UNKNOWN_MEDIA_TYPE = "application/octet-stream";

/**
 * The media type an upload is stored and served with: the type of the format its name or its
 * declared type names within its kind, never a type the client made up.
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

/** Whether a stored type is one an upload can have; older uploads kept the client's type. */
export function isUploadMediaType(mediaType: string): boolean {
  return mediaType === UNKNOWN_MEDIA_TYPE || byMediaType.has(mediaType);
}

/** The name an attachment takes from its file: without folders, and clipped before its extension. */
export function attachmentName(filename: string): string {
  const leaf = clipLine(filename.split(/[\\/]/u).at(-1) ?? "", FILENAME_MAX_LENGTH) || "_";
  const extension = /.\.([^.]{1,16})$/u.exec(leaf)?.[1];
  const suffix = extension ? `.${extension}` : "";
  return (
    clipLine(leaf.slice(0, leaf.length - suffix.length), TEXT_MAX_LENGTH - suffix.length) + suffix
  );
}

/**
 * The title or name that what a file holds takes from it when nothing else names it: the file name
 * without extension, of at most `limit` characters.
 */
export function nameFromFilename(filename: string, limit: number = TEXT_MAX_LENGTH): string {
  const leaf = filename.split(/[\\/]/u).at(-1) ?? filename;
  const dot = leaf.lastIndexOf(".");
  return clipLine(dot > 0 ? leaf.slice(0, dot) : leaf, limit) || clipLine(leaf, limit) || leaf;
}
