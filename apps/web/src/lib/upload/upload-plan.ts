import type { CueTextEncoding } from "@streamist/core/cue";
import { uploadFormat, type SourceFileKind } from "@streamist/core/media";

import type { UploadIntent } from "#lib/offline/db.ts";

/** A file chosen for an import, and its place in a CUE sheet of the same import. */
export interface PlannedFile {
  file: File;
  kind: SourceFileKind;
  cueReference?: {
    cueFileIndex: number;
    cueFileName: string;
  };
  textEncoding?: CueTextEncoding;
}

/** Files that become one import, in the order they are uploaded. */
export interface PlannedImport {
  sourceId: string;
  files: PlannedFile[];
}

/** The records of a planned import. They are stored together, so that none of it is forgotten. */
export function plannedIntents(
  { sourceId, files }: PlannedImport,
  newId: () => string,
  createdAt: string,
): UploadIntent[] {
  return files.map(({ file, kind, cueReference, textEncoding }, order) => ({
    id: newId(),
    filename: file.name,
    mediaType: uploadFormat(file).mediaType,
    file,
    status: "queued",
    loaded: 0,
    total: file.size,
    error: null,
    sourceId,
    sourceFileId: null,
    bundleCommitted: false,
    kind,
    cueBinding: null,
    cueReference: cueReference ?? null,
    textEncoding: textEncoding ?? null,
    checkpoint: null,
    createdAt,
    order,
  }));
}

/** Imports as they were added, and the files of each in their order. */
export function inUploadOrder(left: UploadIntent, right: UploadIntent): number {
  if (left.createdAt !== right.createdAt) {
    return left.createdAt < right.createdAt ? -1 : 1;
  }
  return left.order - right.order;
}

/** Whether an audio file waits for the CUE sheet it belongs to, which is uploaded first. */
export function waitsForCueSheet(intent: UploadIntent): boolean {
  return Boolean(intent.cueReference) && !intent.cueBinding;
}

/** The next file to upload, leaving out those in `skipped`. */
export function nextUpload(
  intents: readonly UploadIntent[],
  skipped: ReadonlySet<string>,
): UploadIntent | undefined {
  return intents
    .filter(
      (intent) =>
        intent.status === "queued" && !skipped.has(intent.id) && !waitsForCueSheet(intent),
    )
    .toSorted(inUploadOrder)[0];
}

/**
 * The imports whose files are all uploaded and which are not committed yet. One that still lacks a
 * file waits, as it would become an album with gaps.
 */
export function uploadedImports(
  intents: readonly UploadIntent[],
): { sourceId: string; sourceFileIds: string[] }[] {
  const imports = Map.groupBy(
    intents.filter(({ sourceId, bundleCommitted }) => sourceId && !bundleCommitted),
    ({ sourceId }) => sourceId!,
  );
  return [...imports].flatMap(([sourceId, files]) =>
    files.some(({ kind }) => kind === "audio") &&
    files.every(({ status, sourceFileId }) => status === "completed" && sourceFileId)
      ? [{ sourceId, sourceFileIds: files.map(({ sourceFileId }) => sourceFileId!) }]
      : [],
  );
}
