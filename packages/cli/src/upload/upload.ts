import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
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
  validateCueSheet,
  type CueTextEncoding,
} from "@streamist/core/cue";
import {
  planUploadParts,
  type CreateUploadRequestSchema,
  type CueAudioBinding,
} from "@streamist/core/ingest";
import { LIMITS } from "@streamist/core/limits";
import {
  fileStem,
  formatForFilename,
  isAttachable,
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

/** One import source: a CUE sheet with its audio, or loose audio from one directory. */
export interface PlannedSource {
  label: string;
  files: PlannedFile[];
}

/**
 * The encoding to read a CUE sheet in: the one asked for, or the detected one when detection is
 * sure. When it is not, the choice is the caller's, so this fails with what each encoding reads.
 */
function cueEncoding(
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
 * Group a CUE sheet, an audio file or a directory into import sources the same way the web
 * importer does: each CUE sheet claims the audio it references, and images in a directory with
 * a single source become its artwork, and its logs, notes and booklets the attachments of its
 * album. Lyrics files go along with the loose audio of their name.
 */
export async function planSources(
  input: string,
  options: {
    cueEncoding?: CueTextEncoding;
  } = {},
): Promise<PlannedSource[]> {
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
  if (!cueFiles.length) {
    const audio = info.isDirectory()
      ? siblings.filter(({ name }) => formatForFilename(name)?.kind === "audio")
      : formatForFilename(target)?.kind === "audio"
        ? [{ name: basename(target), path: target }]
        : [];
    if (!audio.length) {
      throw new Error("No CUE sheet or audio file to import");
    }
    const stems = new Set(audio.map(({ name }) => fileStem(name)));
    const lyrics: typeof siblings = [];
    for (const file of siblings) {
      // An empty file cannot be uploaded, and would stop the import for nothing.
      if (
        isLyricsFile(file.name) &&
        stems.has(fileStem(file.name)) &&
        (await stat(file.path)).size > 0
      ) {
        lyrics.push(file);
      }
    }
    sources.push({
      label: basename(info.isDirectory() ? target : audio[0]!.path),
      files: [
        ...audio.map(({ path }) => ({
          path,
          kind: "audio" as const,
        })),
        ...lyrics.map(({ path }) => ({
          path,
          kind: "supplemental" as const,
        })),
      ],
    });
  }
  if (info.isDirectory() && sources.length === 1) {
    sources[0]!.files.push(
      ...siblings
        .filter(({ name, path }) => formatForFilename(name)?.kind === "image" && !claimed.has(path))
        .map(({ path }) => ({
          path,
          kind: "image" as const,
        })),
    );
    for (const { name, path } of siblings) {
      const kind = formatForFilename(name)?.kind;
      if (
        kind !== "supplemental" ||
        !isAttachable({
          kind,
          filename: name,
        })
      ) {
        continue;
      }
      const { size } = await stat(path);
      if (size > LIMITS.attachmentBytes) {
        // Said before anything is sent, as the server would refuse it in the middle of the import.
        throw new Error(
          `${name} is larger than ${String(LIMITS.attachmentBytes / (1024 * 1024))} MiB, so the album cannot keep it. Move it elsewhere to import the rest.`,
        );
      }
      if (size > 0) {
        sources[0]!.files.push({
          path,
          kind,
        });
      }
    }
  }
  return sources;
}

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

/** Uploads a file, in parts when it is large, as `request` says beyond its name, size and digest. */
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

function collect(command: string, args: string[], stdin: string): Promise<string> {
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
      return JSON.parse(await collect(binary, args, JSON.stringify(request)));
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

/** Claim every pending item of a local job, transcode it here and report the result. */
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
