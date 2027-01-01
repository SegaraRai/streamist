import { fileStem, leafName, uploadKind } from "../media/upload-formats.ts";
import type { CueSheet } from "./cue.ts";

type CueReferenceResolution<T> =
  | {
      status: "matched";
      file: T;
    }
  | {
      status: "missing";
    }
  | {
      status: "ambiguous";
      candidates: T[];
    };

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
 * Sorts CUE sheets of the same audio from the most detailed to the least. Index points and gaps
 * count first because, unlike metadata, they cannot be added in the library later.
 */
export function compareCueDetail(left: CueSheet, right: CueSheet): number {
  return positionCount(right) - positionCount(left) || metadataCount(right) - metadataCount(left);
}

function positionCount({ files }: CueSheet): number {
  return files
    .flatMap(({ tracks }) => tracks)
    .reduce(
      (count, { indexes, pregapFrames, postgapFrames }) =>
        count + indexes.length + countPresent([pregapFrames, postgapFrames]),
      0,
    );
}

function metadataCount(sheet: CueSheet): number {
  return [sheet, ...sheet.files.flatMap(({ tracks }) => tracks)].reduce(
    (count, { title, performer, songwriter, rems, ...own }) =>
      count +
      countPresent([
        title,
        performer,
        songwriter,
        "isrc" in own ? own.isrc : own.catalog,
        ...rems.map(({ value }) => value),
      ]),
    0,
  );
}

function countPresent(values: readonly (string | number | null)[]): number {
  return values.filter((value) => value !== null && value !== "").length;
}
