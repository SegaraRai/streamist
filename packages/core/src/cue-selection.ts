import { uploadKind } from "./upload-formats.ts";

export type CueReferenceResolution<T> =
  | { status: "matched"; file: T }
  | { status: "missing" }
  | { status: "ambiguous"; candidates: T[] };

function leafName(value: string): string {
  return (value.split(/[\\/]/u).at(-1) ?? value).normalize("NFC").toLocaleLowerCase("en-US");
}

function stem(value: string): string {
  const filename = leafName(value);
  const extensionIndex = filename.lastIndexOf(".");
  return extensionIndex > 0 ? filename.slice(0, extensionIndex) : filename;
}

export function resolveCueReference<T extends { name: string; type?: string }>(
  reference: string,
  files: readonly T[],
): CueReferenceResolution<T> {
  const audioFiles = files.filter((file) => uploadKind(file) === "audio");
  const exact = audioFiles.filter((file) => leafName(file.name) === leafName(reference));
  if (exact.length === 1) {
    return { status: "matched", file: exact[0]! };
  }
  if (exact.length > 1) {
    return { status: "ambiguous", candidates: exact };
  }

  const sameStem = audioFiles.filter((file) => stem(file.name) === stem(reference));
  if (sameStem.length === 1) {
    return { status: "matched", file: sameStem[0]! };
  }
  if (sameStem.length > 1) {
    return { status: "ambiguous", candidates: sameStem };
  }
  return { status: "missing" };
}
