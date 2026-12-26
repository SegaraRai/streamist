import {
  cueFileForBinding,
  resolveCueReference,
  type CueFile,
  type CueSheet,
} from "@streamist/core/cue";
import {
  DEFAULT_IMAGE_PRESET,
  JobSchema,
  PublicJobSummarySchema,
  TransformCommandSchema,
  ingestContributors,
  type CueAudioBinding,
  type Job,
  type PublicJobSummary,
  type TransformCommand,
} from "@streamist/core/ingest";
import { releaseDateFromText } from "@streamist/core/library";
import { LIMITS } from "@streamist/core/limits";
import { nameFromFilename, type SourceFileKind } from "@streamist/core/media";
import { CATALOG_MAX_LENGTH, clipLine } from "@streamist/core/text";

import { numberAudioFiles } from "../uploads/file-numbers.ts";
import { sameDestination } from "../uploads/ingest-plan.ts";
import { planImageVariants, planUploadTracks } from "../uploads/transform-variants.ts";
import { uuidV7 } from "../utils.ts";
import type { LibraryDurableObject } from "./durable-object.ts";
import { createJob, jobFiles, publicJob } from "./jobs.ts";
import getJobByIdempotencyKey from "./queries/jobs/get-job-by-idempotency-key.sql";
import listJobCommands from "./queries/jobs/list-job-commands.sql";
import { fail, ok, type LibraryResult } from "./result.ts";
import { entityExists } from "./snapshot.ts";
import type { LibraryCaller } from "./types.ts";
import { recordCueBindings } from "./uploads.ts";

/** A finished upload of the source, as the Worker found it. */
export interface CommittedFile {
  sourceFileId: string;
  objectKey: string;
  filename: string;
  kind: SourceFileKind;
  /** What the upload declared, if anything. */
  sha256: string | null;
  cueBinding: CueAudioBinding | null;
  /** The words of an audio file, from a lyrics file with its name. */
  lyrics?: string | undefined;
  imageOwner: {
    type: "album" | "artist" | "playlist";
    id: string;
    name: string;
    role: "artwork" | "heroBackground" | null;
  } | null;
}

/**
 * Binds audio uploaded without a CUE binding to the FILE line of the source's CUE sheets that
 * names it, matching names as the web app does, so a client may upload a disc's files in any
 * order and leave the binding to the server. Audio no FILE line names stays unbound.
 */
export function bindCueReferences(
  audioFiles: readonly CommittedFile[],
  cueSheets: SourceCommit["cueSheets"],
): CommittedFile[] {
  const bound = audioFiles.map((file) => ({ ...file }));
  const taken = new Set(
    bound.flatMap(({ cueBinding }) =>
      cueBinding ? [`${cueBinding.cueSheetSourceFileId}:${String(cueBinding.cueFileIndex)}`] : [],
    ),
  );
  for (const { sourceFileId, sheet } of cueSheets) {
    for (const [cueFileIndex, section] of sheet.files.entries()) {
      if (taken.has(`${sourceFileId}:${String(cueFileIndex)}`)) {
        continue;
      }
      const unbound = bound
        .filter((file) => !file.cueBinding)
        .map((file) => ({
          name: file.filename,
          file,
        }));
      const resolution = resolveCueReference(section.filename, unbound);
      if (resolution.status === "matched") {
        resolution.file.file.cueBinding = {
          cueSheetSourceFileId: sourceFileId as CueAudioBinding["cueSheetSourceFileId"],
          cueFileIndex,
          cueFileName: section.filename,
        };
      }
    }
  }
  return bound;
}

/** Everything a source commit needs: its files, the CUE sheets they read, and where they go. */
export interface SourceCommit {
  sourceId: string;
  executor: "cloud" | "local";
  targetAlbumId?: string | undefined;
  discNumber?: number | undefined;
  files: CommittedFile[];
  /** Each uploaded CUE sheet, parsed and validated by the Worker. */
  cueSheets: Array<{ sourceFileId: string; sheet: CueSheet }>;
}

export interface CommittedSource {
  /** False when the source had been committed before with the same files and destination. */
  created: boolean;
  job: PublicJobSummary;
  /** The commands Containers must transcode; empty when nothing new was planned. */
  queue: TransformCommand[];
}

function cueReleaseDate(cue: CueSheet | null) {
  return releaseDateFromText(cue?.rems.find(({ key }) => key === "DATE")?.value);
}

function jobSummary(lib: LibraryDurableObject, job: Job): PublicJobSummary {
  const { files: _files, ...summary } = publicJob(
    lib,
    job,
    jobFiles(lib, [job.id]).get(job.id) ?? [],
  );
  return PublicJobSummarySchema.parse(summary);
}

/**
 * Plans the transform job of an uploaded source and creates it, once per source. Committing again
 * with the same files, destination and transcoder answers with the job made the first time.
 */
export function commitSource(
  lib: LibraryDurableObject,
  caller: LibraryCaller,
  commit: SourceCommit,
): LibraryResult<CommittedSource> {
  const { userId } = caller;
  const destination = { targetAlbumId: commit.targetAlbumId, discNumber: commit.discNumber };
  const idempotencyKey = `bundle:${userId}:${commit.sourceId}`;
  const transformable = commit.files
    .filter((file) => file.kind === "audio" || file.kind === "image")
    .map((file) => file.sourceFileId)
    .toSorted();

  const existing = getJobByIdempotencyKey.runSync(lib.sql, {
    idempotencyKey,
  });
  if (existing) {
    const commands = listJobCommands
      .runSync(lib.sql, {
        jobId: existing.job_id,
      })
      .map((row) => TransformCommandSchema.parse(JSON.parse(row.command)));
    const committedIds = commands.map((command) => command.sourceFileId).toSorted();
    if (
      committedIds.length !== transformable.length ||
      committedIds.some((sourceFileId, index) => sourceFileId !== transformable[index])
    ) {
      return fail(409, "this source was already committed with another file set");
    }
    const original = commands.find((command) => command.ingestPlan?.tracks.length)?.ingestPlan;
    if (!sameDestination(original, destination)) {
      return fail(409, "this source was already committed to another destination");
    }
    if (commands.some((command) => command.executor !== commit.executor)) {
      return fail(409, "this source was already committed for another transcoder");
    }
    const job = JobSchema.parse({
      ...JSON.parse(existing.payload),
      status: existing.status,
    });
    return ok({
      created: false,
      job: jobSummary(lib, job),
      queue: [],
    });
  }

  const audioFiles = bindCueReferences(
    commit.files.filter((file) => file.kind === "audio"),
    commit.cueSheets,
  );
  const imageFiles = commit.files.filter((file) => file.kind === "image");
  if (audioFiles.length === 0 && imageFiles.some((file) => file.imageOwner === null)) {
    return fail(422, "an import source must contain at least one audio file");
  }
  if (!audioFiles.length && (commit.targetAlbumId || commit.discNumber)) {
    return fail(400, "album destination requires audio");
  }
  // The import checks the album again, in case it is deleted while the files transcode.
  if (commit.targetAlbumId && !entityExists(lib, "album", commit.targetAlbumId)) {
    return fail(404, "target album not found");
  }

  const cueSheets = new Map(
    commit.cueSheets.map(({ sourceFileId, sheet }) => [sourceFileId, sheet]),
  );
  const boundSections = new Set<string>();
  const audioPlans: Array<{
    file: CommittedFile;
    cueFile?: CueFile;
    cue: CueSheet | null;
    tracks: ReturnType<typeof planUploadTracks>;
  }> = [];
  for (const file of audioFiles) {
    const binding = file.cueBinding;
    if (!binding && cueSheets.size > 0) {
      return fail(422, `audio is missing a CUE binding: ${file.filename}`);
    }
    let cue: CueSheet | null = null;
    let cueFile: CueFile | undefined;
    if (binding) {
      cue = cueSheets.get(binding.cueSheetSourceFileId) ?? null;
      if (!cue) {
        return fail(422, "bound CUE source file was not found");
      }
      try {
        cueFile = cueFileForBinding(cue, binding);
      } catch {
        return fail(422, `CUE binding no longer matches: ${file.filename}`);
      }
      boundSections.add(`${binding.cueSheetSourceFileId}:${String(binding.cueFileIndex)}`);
    }
    audioPlans.push({
      file,
      cue,
      ...(cueFile ? { cueFile } : {}),
      tracks: planUploadTracks(userId, file.filename, cueFile, cue?.performer),
    });
  }
  for (const [sourceFileId, cue] of cueSheets) {
    for (const fileIndex of cue.files.keys()) {
      if (!boundSections.has(`${sourceFileId}:${String(fileIndex)}`)) {
        return fail(
          422,
          `CUE references audio that was not uploaded: ${cue.files[fileIndex]!.filename}`,
        );
      }
    }
  }

  const unboundIds = new Set(
    commit.files.filter((file) => !file.cueBinding).map((file) => file.sourceFileId),
  );
  const serverBound = audioFiles.flatMap(({ sourceFileId, cueBinding }) =>
    cueBinding && unboundIds.has(sourceFileId) ? [{ sourceFileId, cueBinding }] : [],
  );
  if (serverBound.length) {
    const recorded = recordCueBindings(lib, caller, serverBound);
    if (!recorded.ok) {
      return recorded;
    }
  }

  const firstCue = audioPlans.find((plan) => plan.cue)?.cue ?? null;
  const albumTitle =
    firstCue?.title ?? (audioFiles[0] ? nameFromFilename(audioFiles[0].filename) : "Artwork");
  const performers = audioPlans.flatMap((plan) => plan.tracks.map(({ artistName }) => artistName));
  const album = {
    id: commit.targetAlbumId ?? uuidV7(),
    title: albumTitle,
    artistNames: [firstCue?.performer ?? performers[0] ?? "Unknown Artist"],
  };
  const jobId = uuidV7();
  const now = new Date().toISOString();
  const commands: TransformCommand[] = [];
  const items: Array<Record<string, unknown>> = [];
  const artifacts: Array<Record<string, unknown>> = [];
  const addItem = (
    itemId: string,
    file: CommittedFile,
    variants: ReadonlyArray<{ artifactId: string; spec: { kind: "audio" | "image" | "picture" } }>,
  ) => {
    items.push({
      id: itemId,
      jobId,
      sourceFileId: file.sourceFileId,
      filename: file.filename,
      status: "pending",
      attempt: 0,
      artifactIds: variants.map(({ artifactId }) => artifactId),
      error: null,
      revision: 0,
      updatedAt: now,
    });
    artifacts.push(
      ...variants.map(({ artifactId, spec }) => ({
        id: artifactId,
        itemId,
        kind: spec.kind,
        status: "planned",
        objectKey: null,
        error: null,
        revision: 0,
        updatedAt: now,
      })),
    );
  };
  const commandBase = (itemId: string, file: CommittedFile) => ({
    schemaVersion: 1,
    idempotencyKey: `transform:${userId}:${file.sourceFileId}`,
    userId,
    jobId,
    itemId,
    sourceFileId: file.sourceFileId,
    sourceObjectKey: file.objectKey,
    ...(file.sha256 ? { expectedSourceSha256: file.sha256 } : {}),
    executor: commit.executor,
  });

  const fileNumbers = numberAudioFiles(audioPlans.map(({ file }) => file.filename));
  for (const [fileIndex, plan] of audioPlans.entries()) {
    const fileNumber = plan.cueFile ? undefined : fileNumbers[fileIndex];
    const itemId = uuidV7();
    const audioVariants = plan.tracks.flatMap(({ variants }) => variants);
    const command = TransformCommandSchema.parse({
      ...commandBase(itemId, plan.file),
      allowEmbeddedCue: !plan.cueFile,
      artifacts: audioVariants,
      ingestPlan: {
        useSourceMetadata: !plan.cueFile,
        ...destination,
        album,
        discCatalog: clipLine(plan.cue?.catalog ?? "", CATALOG_MAX_LENGTH) || null,
        tracks: plan.tracks.map((plannedTrack) => ({
          id: plannedTrack.id,
          title:
            plannedTrack.track.title ?? plan.cue?.title ?? nameFromFilename(plan.file.filename),
          artistNames: [plannedTrack.artistName],
          trackNumber: fileNumber?.trackNumber ?? plannedTrack.track.number,
          discNumber: fileNumber?.discNumber ?? 1,
          durationMs: plannedTrack.durationMs,
          artifactIds: plannedTrack.artifactIds,
          genre:
            plannedTrack.track.rems.find(({ key }) => key === "GENRE")?.value ??
            plan.cue?.rems.find(({ key }) => key === "GENRE")?.value ??
            null,
          releaseDate: cueReleaseDate(plan.cue),
          comment: plannedTrack.track.rems.find(({ key }) => key === "COMMENT")?.value ?? null,
          // A file that a CUE sheet divides has no lyrics for each of its tracks.
          ...(plan.file.lyrics && !plan.cueFile ? { lyrics: plan.file.lyrics } : {}),
          isrc: plannedTrack.track.isrc,
          contributors: ingestContributors({
            songwriter: plannedTrack.track.songwriter ?? plan.cue?.songwriter,
          }),
          cueFlags: plannedTrack.track.flags,
          pregapFrames: plannedTrack.track.pregapFrames,
          postgapFrames: plannedTrack.track.postgapFrames,
        })),
      },
      // Only room: the outputs of a picture are recorded once the file turns out to hold it.
      embeddedPictures: {
        // A CUE sheet of many tracks leaves less room in the transcoder's request.
        limit: Math.min(
          LIMITS.embeddedPictures,
          Math.floor(
            (LIMITS.transformOutputs - audioVariants.length) /
              (1 + DEFAULT_IMAGE_PRESET.widths.length),
          ),
        ),
        format: DEFAULT_IMAGE_PRESET.format,
        quality: DEFAULT_IMAGE_PRESET.quality,
        widths: [...DEFAULT_IMAGE_PRESET.widths],
      },
    });
    commands.push(command);
    addItem(itemId, plan.file, audioVariants);
  }

  for (const file of imageFiles) {
    const itemId = uuidV7();
    const imageId = uuidV7();
    const variants = planImageVariants(userId, imageId, "input");
    const owner = file.imageOwner;
    const command = TransformCommandSchema.parse({
      ...commandBase(itemId, file),
      artifacts: variants,
      ...(!owner
        ? { ingestPlan: { useSourceMetadata: false, ...destination, album, tracks: [] } }
        : {}),
      imageIngestPlan: {
        imageId,
        artifactIds: variants.map(({ artifactId }) => artifactId),
        owner: owner ? { type: owner.type, id: owner.id } : { type: "album", id: album.id },
        name: owner?.name ?? nameFromFilename(file.filename),
        role: owner ? owner.role : "artwork",
      },
    });
    commands.push(command);
    addItem(itemId, file, variants);
  }
  if (commands.length === 0) {
    return fail(422, "the source contains no transformable files");
  }

  const job = {
    id: jobId,
    userId,
    kind: "ingest",
    status: "queued",
    itemIds: items.map(({ id }) => id),
    requestedAt: now,
    startedAt: null,
    finishedAt: null,
    revision: 0,
    updatedAt: now,
  };
  const created = createJob(lib, {
    job,
    items,
    artifacts,
    commands,
    idempotencyKey,
  });
  if (!created.ok) {
    return created;
  }
  return ok({
    created: true,
    job: jobSummary(lib, created.data.job),
    queue: commit.executor === "cloud" ? created.data.commands : [],
  });
}
