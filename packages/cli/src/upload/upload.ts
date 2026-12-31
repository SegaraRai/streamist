import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, openAsBlob } from "node:fs";
import { open, readFile, readdir, stat } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";

import {
  CommitUploadSourceResponseSchema,
  CompleteUploadResponseSchema,
  CreateUploadApiResponseSchema,
  LocalTransformClaimResponseSchema,
  LocalTransformItemsResponseSchema,
  SignUploadPartsResponseSchema,
} from "@streamist/core/api";
import {
  decodeCueSheet,
  detectCueSheetEncoding,
  parseCueSheet,
  resolveCueReference,
  separateCueAudioCopies,
  validateCueSheet,
  type CueTextEncoding,
} from "@streamist/core/cue";
import { groupByAlbum, importOfCompanion, readAlbumTags } from "@streamist/core/import-plan";
import {
  companionFileLimit,
  planUploadParts,
  type CreateUploadRequestSchema,
  type CueAudioBinding,
} from "@streamist/core/ingest";
import {
  formatForFilename,
  isLyricsFile,
  uploadFormat,
  type SourceFileKind,
} from "@streamist/core/media";
import { ERROR_MESSAGE_MAX_LENGTH, clipText } from "@streamist/core/text";
import { z } from "zod";

import type { Api } from "../auth/session.ts";

export interface PlannedFile {
  path: string;
  kind: SourceFileKind;
  cueFileIndex?: number;
  cueFileName?: string;
  /** The encoding a CUE sheet is read in. */
  textEncoding?: CueTextEncoding;
}

/** One import source: a CUE sheet with its audio, or loose audio files for a single album. */
export interface PlannedSource {
  label: string;
  files: PlannedFile[];
}

export interface UploadPlan {
  sources: PlannedSource[];
  /**
   * Companion files of a directory that could not be assigned to a specific source.
   */
  leftOut: string[];
  /** Audio skipped as a copy, in another format, of audio that a CUE sheet uses. */
  copies: string[];
}

/**
 * Resolves the text encoding for a CUE sheet: uses `requested` if given, or the detected encoding
 * when confident. Throws with candidate decoded previews if detection is ambiguous.
 */
export function cueEncoding(
  name: string,
  bytes: Uint8Array,
  requested: CueTextEncoding | undefined,
): CueTextEncoding {
  if (requested) {
    return requested;
  }
  const decoding = detectCueSheetEncoding(bytes);
  if (decoding.confident) {
    return decoding.encoding;
  }
  const readings = decoding.readings.map(({ encoding, text }) => {
    let title: string;
    try {
      const sheet = parseCueSheet(text);
      title = [sheet.title, ...sheet.files.map((file) => file.filename)]
        .filter(Boolean)
        .join(" / ");
    } catch {
      title = "(not a CUE sheet)";
    }
    return `  ${encoding}: ${title}`;
  });
  throw new Error(
    `The text encoding of ${name} is unclear. Pass --cue-encoding with one of:\n${readings.join("\n")}`,
  );
}

/**
 * Groups a CUE sheet, audio file, or directory into import sources matching the web importer:
 * each CUE sheet claims its referenced audio files, and remaining loose audio, except copies of
 * those files in other formats, is grouped into one source per album using file tags. Images become
 * artwork, and logs/notes/booklets and lyrics files become album attachments, of the source with a
 * CUE sheet or audio file of the same name, or else of the only CUE sheet or the only source.
 */
export async function planSources(
  input: string,
  options: {
    cueEncoding?: CueTextEncoding | undefined;
    /** Group all loose audio into a single source without reading album tags. */
    oneAlbum?: boolean;
  } = {},
): Promise<UploadPlan> {
  const target = resolve(input);
  const info = await stat(target);
  const directory = info.isDirectory() ? target : dirname(target);
  const siblings = (await readdir(directory, { withFileTypes: true }))
    .filter((entry) => entry.isFile() && !entry.name.startsWith("."))
    .map((entry) => ({ name: entry.name, path: join(directory, entry.name) }));
  const cueFiles = info.isDirectory()
    ? siblings.filter(({ name }) => formatForFilename(name)?.kind === "cueSheet")
    : formatForFilename(target)?.kind === "cueSheet"
      ? [{ name: basename(target), path: target }]
      : [];
  const claimed = new Set<string>(cueFiles.map(({ path }) => path));
  const sources: PlannedSource[] = [];
  for (const cueFile of cueFiles) {
    const bytes = await readFile(cueFile.path);
    const textEncoding = cueEncoding(cueFile.name, bytes, options.cueEncoding);
    const cue = parseCueSheet(decodeCueSheet(bytes, textEncoding));
    validateCueSheet(cue);
    const files: PlannedFile[] = [
      {
        path: cueFile.path,
        kind: "cueSheet",
        textEncoding,
      },
    ];
    for (const [cueFileIndex, section] of cue.files.entries()) {
      const match = resolveCueReference(
        section.filename,
        siblings.filter(({ path }) => !claimed.has(path)),
      );
      if (match.status !== "matched") {
        throw new Error(`${match.status} audio for ${section.filename} in ${cueFile.name}`);
      }
      claimed.add(match.file.path);
      files.push({
        path: match.file.path,
        kind: "audio",
        cueFileIndex,
        cueFileName: section.filename,
      });
    }
    sources.push({
      label: cue.title ?? cueFile.name,
      files,
    });
  }
  const unclaimed = (
    info.isDirectory() ? siblings : [{ name: basename(target), path: target }]
  ).filter(({ name, path }) => formatForFilename(name)?.kind === "audio" && !claimed.has(path));
  const { loose: audio, copies } = separateCueAudioCopies(
    unclaimed,
    sources.flatMap(({ files }) =>
      files.filter(({ kind }) => kind === "audio").map(({ path }) => basename(path)),
    ),
  );
  if (!sources.length && !audio.length) {
    throw new Error("No CUE sheet or audio file to import");
  }
  const albums =
    options.oneAlbum && audio.length > 0
      ? [{ title: null, files: audio }]
      : await groupByAlbum(audio, async ({ name, path }) =>
          readAlbumTags({
            name,
            content: await openAsBlob(path),
          }),
        );
  const [cueSource, ...otherCueSources] = sources;
  sources.push(
    ...albums.map((album) => ({
      label: (albums.length > 1 && album.title) || basename(target),
      files: album.files.map(({ path }): PlannedFile => ({
        path,
        kind: "audio",
      })),
    })),
  );
  // Assign companion files without a matching name to a single CUE sheet even when the directory
  // also has loose audio.
  const companionSource =
    cueSource && !otherCueSources.length
      ? cueSource
      : sources.length === 1
        ? sources[0]
        : undefined;
  const sourceOf = (name: string) => importOfCompanion(sources, name, ({ path }) => path);
  // An audio file on its own brings only its lyrics, and a CUE sheet on its own only its audio.
  const candidates = info.isDirectory()
    ? siblings
    : siblings.filter(({ name }) => audio.length > 0 && isLyricsFile(name) && sourceOf(name));
  const companions: PlannedFile[] = [];
  const leftOut: string[] = [];
  for (const { name, path } of candidates) {
    const kind = formatForFilename(name)?.kind;
    if (kind !== "image" && kind !== "supplemental") {
      continue;
    }
    const { size } = await stat(path);
    // Skip empty text files, which cannot be uploaded and would abort the import.
    if (claimed.has(path) || (kind === "supplemental" && size === 0)) {
      continue;
    }
    if (!sourceOf(name) && !companionSource) {
      leftOut.push(path);
      continue;
    }
    const limit = companionFileLimit({
      kind,
      filename: path,
    });
    if (limit !== null && size > limit) {
      // Fail before uploading anything, since the server would reject it mid-import.
      throw new Error(
        `${name} exceeds the ${String(limit / (1024 * 1024))} MiB attachment limit. Move it elsewhere to import the remaining files.`,
      );
    }
    companions.push({
      path,
      kind,
    });
  }
  for (const companion of companions.toSorted(byKind)) {
    (sourceOf(companion.path) ?? companionSource)?.files.push(companion);
  }
  return {
    sources,
    leftOut,
    copies: copies.map(({ path }) => path),
  };
}

/** Artwork before notes. */
const byKind = (left: PlannedFile, right: PlannedFile) =>
  Number(left.kind === "supplemental") - Number(right.kind === "supplemental");

export async function sha256File(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) {
    hash.update(chunk as Buffer);
  }
  return hash.digest("hex");
}

function data<T>(result: { ok: boolean; data?: T }): T {
  if (!result.ok || result.data === undefined) {
    throw new Error("Streamist rejected the request");
  }
  return result.data;
}

/** Uploads a file (using multipart upload when large) with metadata from `request` plus filename, size, and SHA-256. */
export async function uploadFile(
  api: Api,
  path: string,
  request: Omit<z.input<typeof CreateUploadRequestSchema>, "filename" | "byteSize" | "sha256">,
) {
  const { size } = await stat(path);
  const sha256 = await sha256File(path);
  const created = data(
    CreateUploadApiResponseSchema.parse(
      await api.json("/api/uploads", {
        method: "POST",
        body: {
          ...request,
          filename: basename(path),
          mediaType: uploadFormat({ name: path }).mediaType,
          byteSize: size,
          sha256,
        },
      }),
    ),
  );
  const parts: Array<{ partNumber: number; etag: string }> = [];
  const handle = await open(path);
  try {
    if (created.mode === "single") {
      const body = new Uint8Array(size);
      await handle.read(body, 0, size, 0);
      await api.put(created.uploadUrl, body);
    } else if (created.mode === "multipart") {
      for (const { partNumber, offset, byteSize } of planUploadParts(size, created.partSize)) {
        const signed = data(
          SignUploadPartsResponseSchema.parse(
            await api.json("/api/uploads/parts", {
              method: "POST",
              body: {
                sourceFileId: created.sourceFileId,
                uploadId: created.uploadId,
                parts: [{ partNumber, byteSize }],
              },
            }),
          ),
        );
        const body = new Uint8Array(byteSize);
        await handle.read(body, 0, byteSize, offset);
        const { etag } = await api.put(signed.parts[0]!.uploadUrl, body);
        if (!etag) {
          throw new Error("Missing ETag for an uploaded part");
        }
        parts.push({ partNumber, etag });
      }
    } else {
      throw new Error("Unexpected upload mode");
    }
  } finally {
    await handle.close();
  }
  const completed = data(
    CompleteUploadResponseSchema.parse(
      await api.json(`/api/uploads/${created.sourceId}/${created.sourceFileId}/complete`, {
        method: "POST",
        body: {
          sourceFileId: created.sourceFileId,
          uploadId: created.mode === "multipart" ? created.uploadId : undefined,
          parts,
          sha256,
        },
      }),
    ),
  );
  return {
    sourceFileId: created.sourceFileId,
    completed,
  };
}

export interface Transcoder {
  /** Run `streamist-transcoder local [INPUT]` with a request; `null` downloads `request.input.url`. */
  run(input: string | null, request: unknown): Promise<unknown>;
}

/** Run the transcoder and return what it prints. */
export function runTranscoder(command: string, args: string[], stdin = ""): Promise<string> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => err.push(chunk));
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) {
        resolvePromise(Buffer.concat(out).toString("utf8"));
      } else {
        const detail = Buffer.concat(err).toString("utf8").trim().split("\n").at(-1);
        reject(new Error(`Local transcoder exited with ${String(code)}: ${detail ?? ""}`));
      }
    });
    child.stdin.end(stdin);
  });
}

/** Run `streamist-transcoder local`; its codecs are compiled in, as in the Containers image. */
export function binaryTranscoder(binary: string): Transcoder {
  return {
    async run(input, request) {
      const args = input === null ? ["local"] : ["local", input];
      return JSON.parse(await runTranscoder(binary, args, JSON.stringify(request)));
    },
  };
}

export interface UploadOptions {
  transcode: "cloud" | "local";
  targetAlbumId?: string | undefined;
  discNumber?: number | undefined;
  transcoder?: Transcoder;
  log?: (message: string) => void;
}

export interface UploadOutcome {
  label: string;
  sourceId: string;
  jobId: string;
  status: string;
  transcoded: number;
}

export async function uploadSource(
  api: Api,
  source: PlannedSource,
  sourceId: string,
  options: UploadOptions,
): Promise<UploadOutcome> {
  const log = options.log ?? (() => undefined);
  const paths = new Map<string, string>();
  let cueSheetSourceFileId: CueAudioBinding["cueSheetSourceFileId"] | undefined;
  for (const file of source.files) {
    log(`Uploading ${basename(file.path)}`);
    const { sourceFileId } = await uploadFile(api, file.path, {
      sourceId,
      kind: file.kind,
      cueBinding:
        file.kind === "audio" && cueSheetSourceFileId && file.cueFileName !== undefined
          ? {
              cueSheetSourceFileId,
              cueFileIndex: file.cueFileIndex!,
              cueFileName: file.cueFileName,
            }
          : undefined,
      textEncoding: file.textEncoding,
    });
    if (file.kind === "cueSheet") {
      cueSheetSourceFileId = sourceFileId;
    }
    paths.set(sourceFileId, file.path);
  }
  const { job } = data(
    CommitUploadSourceResponseSchema.parse(
      await api.json(`/api/uploads/${sourceId}/commit`, {
        method: "POST",
        body: {
          sourceFileIds: [...paths.keys()],
          transcode: options.transcode,
          targetAlbumId: options.targetAlbumId,
          discNumber: options.discNumber,
        },
      }),
    ),
  );
  let transcoded = 0;
  if (options.transcode === "local") {
    if (!options.transcoder) {
      throw new Error("Local transcoding needs a transcoder");
    }
    transcoded = await transcodeLocally(api, job.id, paths, options.transcoder, log);
  }
  const status = z
    .object({
      ok: z.literal(true),
      data: z.object({
        job: z.object({
          status: z.string(),
        }),
      }),
    })
    .safeParse(await api.json(`/api/library/jobs/${job.id}`));
  return {
    label: source.label,
    sourceId,
    jobId: job.id,
    status: status.success ? status.data.data.job.status : job.status,
    transcoded,
  };
}

/** Claims every pending item in a local job, transcodes it locally, and reports the result. */
export async function transcodeLocally(
  api: Api,
  jobId: string,
  paths: ReadonlyMap<string, string>,
  transcoder: Transcoder,
  log: (message: string) => void = () => undefined,
): Promise<number> {
  let completed = 0;
  for (;;) {
    const { items } = data(
      LocalTransformItemsResponseSchema.parse(await api.json(`/api/uploads/local-jobs/${jobId}`)),
    );
    const pending = items.filter(({ status }) => status === "pending");
    let replanned = false;
    for (const item of pending) {
      const input = paths.get(item.sourceFileId);
      if (!input) {
        throw new Error(`No local file for source file ${item.sourceFileId}`);
      }
      const base = `/api/uploads/local-jobs/${jobId}/items/${item.itemId}`;
      const claim = data(
        LocalTransformClaimResponseSchema.parse(
          await api.json(`${base}/claim`, {
            method: "POST",
          }),
        ),
      );
      const lease = {
        owner: claim.owner,
        fence: claim.fence,
      };
      log(`Transcoding ${basename(input)}`);
      let result: unknown;
      try {
        result = await transcoder.run(input, claim.request);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        await api.json(`${base}/fail`, {
          method: "POST",
          body: {
            ...lease,
            message: clipText(message, ERROR_MESSAGE_MAX_LENGTH) || "Local transcoder failed",
          },
        });
        throw error;
      }
      const response = (await api.json(`${base}/result`, {
        method: "POST",
        body: {
          ...lease,
          result,
        },
      })) as { data?: { outcome?: string } };
      if (response?.data?.outcome === "replanned") {
        replanned = true;
      } else if (response?.data?.outcome !== "failed") {
        completed += 1;
      }
    }
    if (!replanned) {
      return completed;
    }
  }
}

/**
 * Claims and executes every pending item of a local repair/backfill job whose originals already
 * live in R2 (so the local transcoder downloads `request.input.url` instead of reading a local
 * file). Runs items with bounded concurrency and continues past individual failures.
 */
export async function runLocalRemoteJob(
  api: Api,
  jobId: string,
  transcoder: Transcoder,
  options: {
    concurrency?: number;
    log?: (message: string) => void;
  } = {},
): Promise<{
  completed: number;
  failed: number;
}> {
  const concurrency = Math.max(1, options.concurrency ?? 2);
  const log = options.log ?? (() => undefined);
  const { items } = data(
    LocalTransformItemsResponseSchema.parse(await api.json(`/api/uploads/local-jobs/${jobId}`)),
  );
  const pending = items.filter(({ status }) => status === "pending");
  const total = pending.length;
  let cursor = 0;
  let completed = 0;
  let failed = 0;
  let done = 0;

  async function worker() {
    while (cursor < pending.length) {
      const item = pending[cursor++]!;
      const base = `/api/uploads/local-jobs/${jobId}/items/${item.itemId}`;
      const claim = data(
        LocalTransformClaimResponseSchema.parse(
          await api.json(`${base}/claim`, {
            method: "POST",
          }),
        ),
      );
      const lease = {
        owner: claim.owner,
        fence: claim.fence,
      };
      try {
        const result = await transcoder.run(null, claim.request);
        await api.json(`${base}/result`, {
          method: "POST",
          body: {
            ...lease,
            result,
          },
        });
        completed += 1;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        failed += 1;
        await api
          .json(`${base}/fail`, {
            method: "POST",
            body: {
              ...lease,
              message: clipText(message, ERROR_MESSAGE_MAX_LENGTH) || "Local transcoder failed",
            },
          })
          .catch(() => undefined);
        log(`Failed ${item.itemId}: ${message}`);
      } finally {
        done += 1;
        log(`[${String(done)}/${String(total)}] processed ${item.itemId}`);
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, total) }, () => worker()));
  return {
    completed,
    failed,
  };
}
