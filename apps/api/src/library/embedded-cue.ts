import {
  cueFramesToMilliseconds,
  decodeCueSheet,
  detectCueSheetEncoding,
  parseCueSheet,
  planCueFileTrackRanges,
  validateCueSheet,
  type CueFile,
  type CueSheet,
  type CueSheetDecoding,
  type CueTextEncoding,
} from "@streamist/core/cue";
import {
  ArtifactSchema,
  DEFAULT_IMAGE_PRESET,
  JobItemSchema,
  TransformCommandSchema,
  ingestContributors,
  type EmbeddedCueAmbiguity,
  type PendingEmbeddedCue,
  type TransformCommand,
  type TransformResult,
} from "@streamist/core/ingest";
import { releaseDateFromText } from "@streamist/core/library";
import { LIMITS } from "@streamist/core/limits";
import { nameFromFilename } from "@streamist/core/media";
import { CATALOG_MAX_LENGTH, clipLine } from "@streamist/core/text";

import { finalizeLeaseDecision } from "../jobs/job-lease.ts";
import { planUploadTracks } from "../uploads/transform-variants.ts";
import type { LibraryDurableObject } from "./durable-object.ts";
import { recomputeJob } from "./jobs.ts";
import deleteItemArtifacts from "./queries/embedded-cue/delete-item-artifacts.sql";
import failJobItemLeased from "./queries/embedded-cue/fail-job-item-leased.sql";
import getJobCommand from "./queries/embedded-cue/get-job-command.sql";
import getJobItemLease from "./queries/embedded-cue/get-job-item-lease.sql";
import getJobItemPayload from "./queries/embedded-cue/get-job-item-payload.sql";
import insertPlannedArtifact from "./queries/embedded-cue/insert-planned-artifact.sql";
import resetJobItemPending from "./queries/embedded-cue/reset-job-item-pending.sql";
import updateJobCommand from "./queries/embedded-cue/update-job-command.sql";
import updateJobItemRunning from "./queries/embedded-cue/update-job-item-running.sql";
import { fail, ok, type LibraryResult } from "./result.ts";

export const EMBEDDED_CUE_AMBIGUOUS = "embedded_cue_encoding_ambiguous";
export const EMBEDDED_CUE_INVALID = "embedded_cue_invalid";
export const EMBEDDED_CUE_OUT_OF_RANGE = "embedded_cue_out_of_range";

export function decodeBase64Bytes(encoded: string): Uint8Array {
  const binary = atob(encoded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

export type EmbeddedCueResolutionOutcome =
  | {
      status: "ok";
      sheet: CueSheet;
      cueFile: CueFile;
    }
  | {
      status: "ambiguous";
      decoding: CueSheetDecoding;
    }
  | {
      status: "invalid";
      code: string;
      message: string;
    };

/**
 * Decodes, parses, and validates an embedded CUE sheet against the audio file's duration.
 * Single-file embedded CUE sheets ignore the FILE command's filename and bind to the audio itself.
 */
export function resolveEmbeddedCueBytes(
  bytes: Uint8Array,
  audioDurationMs: number | null | undefined,
  explicitEncoding?: CueTextEncoding,
): EmbeddedCueResolutionOutcome {
  let text: string;
  if (explicitEncoding) {
    try {
      text = decodeCueSheet(bytes, explicitEncoding);
    } catch {
      return {
        status: "invalid",
        code: EMBEDDED_CUE_INVALID,
        message: `Embedded CUE sheet could not be decoded as ${explicitEncoding}`,
      };
    }
  } else {
    const decoding = detectCueSheetEncoding(bytes);
    if (!decoding.confident) {
      return {
        status: "ambiguous",
        decoding,
      };
    }
    text = decoding.text;
  }

  let sheet: CueSheet;
  try {
    sheet = parseCueSheet(text);
    validateCueSheet(sheet, {
      allowMultipleFiles: false,
      audioOnly: true,
    });
  } catch (error) {
    return {
      status: "invalid",
      code: EMBEDDED_CUE_INVALID,
      message: error instanceof Error ? error.message : "Embedded CUE sheet is invalid",
    };
  }

  const cueFile = sheet.files[0]!;
  if (typeof audioDurationMs === "number" && audioDurationMs > 0) {
    for (const range of planCueFileTrackRanges(cueFile)) {
      if (cueFramesToMilliseconds(range.startFrame) >= audioDurationMs) {
        return {
          status: "invalid",
          code: EMBEDDED_CUE_OUT_OF_RANGE,
          message: `Track ${String(range.track.number)} starts past the end of the audio`,
        };
      }
    }
  }

  return {
    status: "ok",
    sheet,
    cueFile,
  };
}

/** Candidate readings for a pending embedded CUE whose text encoding needs confirmation. */
export function embeddedCueAmbiguity(
  pending: PendingEmbeddedCue | undefined,
): EmbeddedCueAmbiguity | undefined {
  if (!pending) {
    return undefined;
  }
  try {
    const decoding = detectCueSheetEncoding(decodeBase64Bytes(pending.rawBase64));
    if (!decoding.readings.length) {
      return undefined;
    }
    return {
      encoding: decoding.encoding,
      readings: decoding.readings,
    };
  } catch {
    return undefined;
  }
}

function cueDiscNumber(sheet: CueSheet): number | null {
  const raw = sheet.rems.find(({ key }) => key === "DISCNUMBER")?.value.trim();
  if (!raw) {
    return null;
  }
  const parsed = Number.parseInt(raw.split("/", 1)[0] ?? "", 10);
  return parsed > 0 && parsed <= LIMITS.trackNumber ? parsed : null;
}

/**
 * Rebuilds a single-file audio command into a CUE-split command using the detected embedded CUE
 * sheet, falling back to container tags for album-level fields the sheet omits.
 */
export function replanCommandForEmbeddedCue(
  command: TransformCommand,
  filename: string,
  sheet: CueSheet,
  cueFile: CueFile,
  sourceMetadata?: TransformResult["sourceMetadata"],
): TransformCommand {
  const plan = command.ingestPlan;
  if (!plan) {
    throw new Error("Embedded CUE replan requires an ingestPlan");
  }
  const fallbackPerformer =
    sheet.performer ??
    sourceMetadata?.albumArtist ??
    sourceMetadata?.albumArtists?.[0] ??
    sourceMetadata?.artist ??
    sourceMetadata?.artists?.[0] ??
    null;
  const tracks = planUploadTracks(command.userId, filename, cueFile, fallbackPerformer);
  const audioVariants = tracks.flatMap(({ variants }) => variants);
  const albumTitle =
    sheet.title ?? sourceMetadata?.album ?? plan.album.title ?? nameFromFilename(filename);
  const albumArtists = sheet.performer
    ? [sheet.performer]
    : sourceMetadata?.albumArtists?.length
      ? sourceMetadata.albumArtists
      : sourceMetadata?.albumArtist
        ? [sourceMetadata.albumArtist]
        : tracks[0]?.artistName
          ? [tracks[0].artistName]
          : plan.album.artistNames;
  const discNumber =
    plan.discNumber ??
    sourceMetadata?.discNumber ??
    cueDiscNumber(sheet) ??
    plan.tracks[0]?.discNumber ??
    1;
  const cueDate =
    releaseDateFromText(sheet.rems.find(({ key }) => key === "DATE")?.value) ??
    sourceMetadata?.releaseDate ??
    null;
  const sheetGenre =
    sheet.rems.find(({ key }) => key === "GENRE")?.value ?? sourceMetadata?.genre ?? null;
  const widths = command.embeddedPictures?.widths ?? [...DEFAULT_IMAGE_PRESET.widths];
  const pictureLimit = Math.max(
    0,
    Math.min(
      LIMITS.embeddedPictures,
      Math.floor((LIMITS.transformOutputs - audioVariants.length) / (1 + widths.length)),
    ),
  );

  return TransformCommandSchema.parse({
    ...command,
    allowEmbeddedCue: false,
    artifacts: audioVariants,
    ingestPlan: {
      useSourceMetadata: false,
      ...(plan.targetAlbumId ? { targetAlbumId: plan.targetAlbumId } : {}),
      ...(plan.discNumber ? { discNumber: plan.discNumber } : {}),
      album: {
        id: plan.album.id,
        title: albumTitle,
        artistNames: albumArtists,
      },
      discCatalog: clipLine(sheet.catalog ?? "", CATALOG_MAX_LENGTH) || null,
      tracks: tracks.map((plannedTrack) => ({
        id: plannedTrack.id,
        title: plannedTrack.track.title ?? sheet.title ?? nameFromFilename(filename),
        artistNames: [plannedTrack.artistName],
        trackNumber: plannedTrack.track.number,
        discNumber,
        durationMs: plannedTrack.durationMs,
        artifactIds: plannedTrack.artifactIds,
        genre: plannedTrack.track.rems.find(({ key }) => key === "GENRE")?.value ?? sheetGenre,
        releaseDate: cueDate,
        comment: plannedTrack.track.rems.find(({ key }) => key === "COMMENT")?.value ?? null,
        isrc: plannedTrack.track.isrc,
        contributors: ingestContributors({
          songwriter: plannedTrack.track.songwriter ?? sheet.songwriter,
        }),
        cueFlags: plannedTrack.track.flags,
        pregapFrames: plannedTrack.track.pregapFrames,
        postgapFrames: plannedTrack.track.postgapFrames,
      })),
    },
    ...(command.embeddedPictures
      ? {
          embeddedPictures: {
            ...command.embeddedPictures,
            limit: pictureLimit,
          },
        }
      : {}),
  });
}

/** Replaces the planned artifacts and command for an item after embedded CUE resolution. */
export function applyReplannedCommand(
  lib: LibraryDurableObject,
  jobId: string,
  itemId: string,
  command: TransformCommand,
  options: {
    keepRunning: boolean;
  },
): void {
  const now = Date.now();
  const iso = new Date(now).toISOString();
  const row = getJobItemPayload.runSync(lib.sql, {
    jobId,
    itemId,
  });
  if (!row) {
    throw new Error("Job item was not found");
  }
  const existing = JobItemSchema.parse(JSON.parse(row.payload));
  const nextStatus = options.keepRunning ? "running" : "pending";
  const updatedItem = JobItemSchema.parse({
    ...existing,
    pendingEmbeddedCue: undefined,
    status: nextStatus,
    artifactIds: command.artifacts.map(({ artifactId }) => artifactId),
    error: null,
    updatedAt: iso,
  });

  deleteItemArtifacts.runSync(lib.sql, {
    itemId,
  });
  for (const artifact of command.artifacts) {
    insertPlannedArtifact.runSync(lib.sql, {
      artifactId: artifact.artifactId,
      itemId,
      payload: JSON.stringify(
        ArtifactSchema.parse({
          id: artifact.artifactId,
          itemId,
          kind: artifact.spec.kind,
          status: "planned",
          objectKey: null,
          error: null,
          revision: 0,
          updatedAt: iso,
        }),
      ),
      updatedAt: now,
    });
  }
  updateJobCommand.runSync(lib.sql, {
    command: JSON.stringify(command),
    jobId,
    itemId,
  });
  if (options.keepRunning) {
    updateJobItemRunning.runSync(lib.sql, {
      payload: JSON.stringify(updatedItem),
      updatedAt: now,
      jobId,
      itemId,
    });
  } else {
    resetJobItemPending.runSync(lib.sql, {
      payload: JSON.stringify(updatedItem),
      updatedAt: now,
      jobId,
      itemId,
    });
    recomputeJob(lib, jobId);
  }
}

export interface EmbeddedCueReport {
  itemId: string;
  owner: string;
  fence: number;
  embeddedCueBase64: string;
  audioDurationMs?: number | null | undefined;
  sourceMetadata?: TransformResult["sourceMetadata"];
}

export type EmbeddedCueReportResult =
  | { outcome: "duplicate" }
  | { outcome: "replanned"; command: TransformCommand }
  | { outcome: "failed"; code: string; message: string };

/**
 * Handles a `cue_detected` response from the transcoder. When the embedded CUE sheet decodes and
 * validates unambiguously, the item is replanned immediately; otherwise the item fails with a
 * structured code and keeps the raw sheet so the user can choose an encoding or ignore it.
 */
export function handleEmbeddedCue(
  lib: LibraryDurableObject,
  jobId: string,
  report: EmbeddedCueReport,
): LibraryResult<EmbeddedCueReportResult> {
  const itemRow = getJobItemLease.runSync(lib.sql, {
    jobId,
    itemId: report.itemId,
  });
  const leaseDecision = finalizeLeaseDecision(
    itemRow
      ? {
          status: itemRow.status,
          leaseOwner: itemRow.lease_owner,
          attempt: itemRow.attempt,
        }
      : undefined,
    report.owner,
    report.fence,
  );
  if (leaseDecision === "duplicate") {
    return ok({
      outcome: "duplicate",
    });
  }
  if (leaseDecision === "reject" || !itemRow) {
    return fail(409, "Job item lease is not owned by this workflow");
  }
  const commandRow = getJobCommand.runSync(lib.sql, {
    jobId,
    itemId: report.itemId,
  });
  if (!commandRow) {
    return fail(404, "Transform job was not found");
  }
  const command = TransformCommandSchema.parse(JSON.parse(commandRow.command));
  const item = JobItemSchema.parse(JSON.parse(itemRow.payload));
  const filename = item.filename ?? "audio";

  let bytes: Uint8Array;
  try {
    bytes = decodeBase64Bytes(report.embeddedCueBase64);
  } catch {
    return fail(422, "Invalid embedded CUE encoding");
  }

  const resolved = resolveEmbeddedCueBytes(bytes, report.audioDurationMs);
  if (resolved.status === "ok") {
    const replanned = replanCommandForEmbeddedCue(
      command,
      filename,
      resolved.sheet,
      resolved.cueFile,
      report.sourceMetadata,
    );
    lib.ctx.storage.transactionSync(() => {
      applyReplannedCommand(lib, jobId, report.itemId, replanned, {
        keepRunning: command.executor === "cloud",
      });
    });
    return ok({
      outcome: "replanned",
      command: replanned,
    });
  }

  const error =
    resolved.status === "ambiguous"
      ? {
          code: EMBEDDED_CUE_AMBIGUOUS,
          message: "The embedded CUE sheet text encoding needs confirmation",
          retryable: true,
        }
      : {
          code: resolved.code,
          message: resolved.message,
          retryable: true,
        };
  const now = Date.now();
  const iso = new Date(now).toISOString();
  const updatedItem = JobItemSchema.parse({
    ...item,
    status: "failed",
    error,
    pendingEmbeddedCue: {
      rawBase64: report.embeddedCueBase64,
      audioDurationMs: report.audioDurationMs ?? null,
      ...(report.sourceMetadata
        ? { sourceMetadata: report.sourceMetadata as Record<string, unknown> }
        : {}),
    },
    updatedAt: iso,
  });
  lib.ctx.storage.transactionSync(() => {
    failJobItemLeased.runSync(lib.sql, {
      payload: JSON.stringify(updatedItem),
      updatedAt: now,
      jobId,
      itemId: report.itemId,
      leaseOwner: report.owner,
      attempt: report.fence,
    });
    recomputeJob(lib, jobId);
  });
  return ok({
    outcome: "failed",
    code: error.code,
    message: error.message,
  });
}
