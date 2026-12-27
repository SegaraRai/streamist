import type { CueTextEncoding } from "@streamist/core/cue";
import { uploadFormat, type SourceFileKind } from "@streamist/core/media";

import type { UploadIntent } from "#lib/offline/db.ts";

/** File selected for an import bundle, with optional CUE sheet reference and encoding. */
export interface PlannedFile {
  file: File;
  kind: SourceFileKind;
  cueReference?: {
    cueFileIndex: number;
    cueFileName: string;
  };
  textEncoding?: CueTextEncoding;
}

/** Group of files forming a single import bundle, in upload order. */
export interface PlannedImport {
  sourceId: string;
  files: PlannedFile[];
}

/** Builds `UploadIntent` records for a planned import so they can be persisted atomically. */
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

/** Comparator ordering imports chronologically and files within each import by `order`. */
export function inUploadOrder(left: UploadIntent, right: UploadIntent): number {
  if (left.createdAt !== right.createdAt) {
    return left.createdAt < right.createdAt ? -1 : 1;
  }
  return left.order - right.order;
}

/** Returns true if an audio intent is waiting for its CUE sheet to finish uploading and bind an ID. */
export function waitsForCueSheet(intent: UploadIntent): boolean {
  return Boolean(intent.cueReference) && !intent.cueBinding;
}

/** Returns the next uploadable queued intent in upload order, excluding `skipped` IDs. */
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
 * Returns uncommitted import bundles whose files have all completed uploading. Bundles missing
 * any file wait so partial albums are not committed.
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
