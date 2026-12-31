import { fileStem, leafName, uploadKind } from "../media/upload-formats.ts";

type CueReferenceResolution<T> =
  | { status: "matched"; file: T }
  | { status: "missing" }
  | { status: "ambiguous"; candidates: T[] };

export function resolveCueReference<T extends { name: string; type?: string }>(
  reference: string,
  files: readonly T[],
): CueReferenceResolution<T> {
  const audioFiles = files.filter((file) => uploadKind(file) === "audio");
  const exact = audioFiles.filter((file) => leafName(file.name) === leafName(reference));
  if (exact.length === 1) {
    return {
      status: "matched",
      file: exact[0]!,
    };
  }
  if (exact.length > 1) {
    return {
      status: "ambiguous",
      candidates: exact,
    };
  }

  const sameStem = audioFiles.filter((file) => fileStem(file.name) === fileStem(reference));
  if (sameStem.length === 1) {
    return {
      status: "matched",
      file: sameStem[0]!,
    };
  }
  if (sameStem.length > 1) {
    return {
      status: "ambiguous",
      candidates: sameStem,
    };
  }
  return {
    status: "missing",
  };
}

/**
 * Separates loose audio from copies of the audio that CUE sheets use: files with the same name in
 * another format, such as `disc.flac` beside the `disc.wav` that a sheet references. Importing a copy
 * would add the same recording again as one long track.
 */
export function separateCueAudioCopies<T extends { name: string }>(
  audioFiles: readonly T[],
  cueAudioNames: readonly string[],
): { loose: T[]; copies: T[] } {
  const stems = new Set(cueAudioNames.map(fileStem));
  const { loose = [], copies = [] } = Object.groupBy(audioFiles, ({ name }) =>
    stems.has(fileStem(name)) ? "copies" : "loose",
  );
  return { loose, copies };
}
