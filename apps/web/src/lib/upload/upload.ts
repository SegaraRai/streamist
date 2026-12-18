import { msg } from "@lingui/core/macro";
import {
  AbortUploadResponseSchema,
  CheckpointUploadPartsResponseSchema,
  CommitUploadSourceResponseSchema,
  CompleteUploadResponseSchema,
  CreateUploadApiResponseSchema,
  GetPendingUploadResponseSchema,
  ListPendingUploadsResponseSchema,
  SignUploadPartsResponseSchema,
  uploadFormat,
  type CreateUploadResponse,
  type CueAudioBinding,
  type CueTextEncoding,
  type PublicJobSummary,
  type SourceFileId,
  type SourceFileKind,
  type SourceId,
} from "@streamist/core";
import { createSHA256 } from "hash-wasm";

import { requestJson } from "#lib/api.ts";
import type { ClientContext } from "#lib/client-context.svelte.ts";
import { LocalizedError } from "#lib/i18n.ts";

export interface UploadProgress {
  phase: "hashing" | "uploading" | "completing";
  loaded: number;
  total: number;
}

export function uploadProgressMessage({ phase, loaded, total }: UploadProgress) {
  const percent = Math.round((loaded / Math.max(1, total)) * 100);
  switch (phase) {
    case "hashing":
      return msg`Checking file… ${percent}%`;
    case "uploading":
      return msg`Uploading… ${percent}%`;
    default:
      return msg`Finalizing… ${percent}%`;
  }
}

export interface UploadPart {
  partNumber: number;
  offset: number;
  byteSize: number;
}

const HASH_CHUNK_SIZE = 8 * 1024 * 1024;
const SIGNING_BATCH_SIZE = 12;
const MAX_PARALLEL_UPLOADS = 3;
const MAX_PART_ATTEMPTS = 3;

function abortError(signal?: AbortSignal): Error {
  if (signal?.reason instanceof Error) {
    return signal.reason;
  }
  return new DOMException("Upload aborted", "AbortError");
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw abortError(signal);
  }
}

export interface UploadFileOptions {
  sourceId?: string;
  kind?: SourceFileKind;
  cueBinding?: CueAudioBinding;
  /** The encoding a CUE sheet upload is read in, as the person importing it confirmed. */
  textEncoding?: CueTextEncoding;
  imageOwner?: { type: "album" | "artist" | "playlist"; id: string };
  imageName?: string;
  imageRole?: "artwork" | "heroBackground" | null;
  resume?: UploadCheckpoint;
  onCheckpoint?: (checkpoint: UploadCheckpoint) => void | Promise<void>;
}

export interface UploadFileResult {
  sourceId: SourceId;
  sourceFileId: SourceFileId;
  outcome: "stored" | "queued";
  job: PublicJobSummary | null;
}

export interface UploadCheckpoint {
  sha256: string;
  created?: CreateUploadResponse;
  completedParts: { partNumber: number; etag: string; byteSize: number }[];
}

export async function listPendingUploads(client: ClientContext) {
  return unwrap(ListPendingUploadsResponseSchema.parse(await requestJson(client, "/uploads")))
    .uploads;
}

export async function abortUpload(client: ClientContext, sourceFileId: string): Promise<void> {
  unwrap(
    AbortUploadResponseSchema.parse(
      await requestJson(client, `/uploads/${sourceFileId}`, {
        method: "DELETE",
      }),
    ),
  );
}

export async function commitUploadSource(
  client: ClientContext,
  sourceId: string,
  sourceFileIds: string[],
  options: {
    targetAlbumId?: string;
    discNumber?: number;
    transcode?: "cloud" | "local";
  } = {},
): Promise<PublicJobSummary> {
  return unwrap(
    CommitUploadSourceResponseSchema.parse(
      await requestJson(client, `/uploads/${sourceId}/commit`, {
        method: "POST",
        body: JSON.stringify({
          sourceFileIds,
          ...options,
        }),
      }),
    ),
  ).job;
}

async function refreshPendingUpload(
  client: ClientContext,
  created: CreateUploadResponse,
): Promise<CreateUploadResponse> {
  if (created.mode === "existing") {
    return created;
  }
  const pending = unwrap(
    GetPendingUploadResponseSchema.parse(
      await requestJson(client, `/uploads/${created.sourceFileId}`),
    ),
  );
  if (pending.mode === "single") {
    return {
      mode: "single",
      sourceId: pending.sourceId,
      sourceFileId: pending.sourceFileId,
      uploadUrl: pending.uploadUrl!,
      expiresAt: pending.expiresAt!,
    };
  }
  return created;
}

export function createUploadSourceId(now = Date.now()): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  let timestamp = BigInt(now);
  for (let index = 5; index >= 0; index -= 1) {
    bytes[index] = Number(timestamp & 0xffn);
    timestamp >>= 8n;
  }
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x70;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function planUploadParts(byteSize: number, partSize: number): UploadPart[] {
  if (!Number.isSafeInteger(byteSize) || byteSize < 0) {
    throw new RangeError("byteSize must be a non-negative safe integer");
  }
  if (!Number.isSafeInteger(partSize) || partSize <= 0) {
    throw new RangeError("partSize must be a positive safe integer");
  }

  const parts: UploadPart[] = [];
  for (let offset = 0, partNumber = 1; offset < byteSize; offset += partSize, partNumber++) {
    parts.push({
      partNumber,
      offset,
      byteSize: Math.min(partSize, byteSize - offset),
    });
  }
  return parts;
}

export async function sha256Blob(
  blob: Blob,
  onProgress: (loaded: number) => void = () => undefined,
  signal?: AbortSignal,
  chunkSize = HASH_CHUNK_SIZE,
): Promise<string> {
  if (!Number.isSafeInteger(chunkSize) || chunkSize <= 0) {
    throw new RangeError("chunkSize must be a positive safe integer");
  }
  throwIfAborted(signal);
  const hasher = await createSHA256();
  throwIfAborted(signal);
  hasher.init();
  for (let offset = 0; offset < blob.size; offset += chunkSize) {
    throwIfAborted(signal);
    const end = Math.min(offset + chunkSize, blob.size);
    const chunk = await blob.slice(offset, end).arrayBuffer();
    throwIfAborted(signal);
    hasher.update(new Uint8Array(chunk));
    onProgress(end);
  }
  return hasher.digest("hex");
}

export class UploadHttpError extends LocalizedError {
  readonly status: number;

  constructor(status: number) {
    super(msg`Upload failed (${String(status)})`);

    this.status = status;
  }
}

function put(
  url: string,
  body: Blob,
  onProgress: (loaded: number) => void,
  signal?: AbortSignal,
): Promise<{ etag: string }> {
  return new Promise((resolve, reject) => {
    throwIfAborted(signal);
    const xhr = new XMLHttpRequest();
    const onAbort = () => xhr.abort();
    const cleanUp = () => signal?.removeEventListener("abort", onAbort);
    xhr.open("PUT", url);
    xhr.setRequestHeader("cache-control", "private, max-age=14400, immutable");
    xhr.upload.addEventListener("progress", (event) => onProgress(event.loaded));
    xhr.addEventListener("error", () => {
      cleanUp();
      reject(new LocalizedError(msg`Upload failed`));
    });
    xhr.addEventListener("abort", () => {
      cleanUp();
      reject(abortError(signal));
    });
    xhr.addEventListener("load", () => {
      cleanUp();
      if (xhr.status < 200 || xhr.status >= 300) {
        reject(new UploadHttpError(xhr.status));
        return;
      }
      resolve({ etag: xhr.getResponseHeader("etag")?.replace(/^"|"$/gu, "") ?? "" });
    });
    signal?.addEventListener("abort", onAbort, { once: true });
    xhr.send(body);
  });
}

function isRetryableUploadError(error: unknown): boolean {
  return (
    !(error instanceof DOMException && error.name === "AbortError") &&
    (!(error instanceof UploadHttpError) ||
      error.status === 408 ||
      error.status === 425 ||
      error.status === 429 ||
      error.status >= 500)
  );
}

export function delay(milliseconds: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    throwIfAborted(signal);
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError(signal));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, milliseconds);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export function uploadPartBatches(
  parts: readonly UploadPart[],
  batchSize = SIGNING_BATCH_SIZE,
): UploadPart[][] {
  if (!Number.isSafeInteger(batchSize) || batchSize <= 0) {
    throw new RangeError("batchSize must be a positive safe integer");
  }
  const batches: UploadPart[][] = [];
  for (let offset = 0; offset < parts.length; offset += batchSize) {
    batches.push(parts.slice(offset, offset + batchSize));
  }
  return batches;
}

export function createMultipartProgress(
  total: number,
  onProgress: (loaded: number) => void,
): (partNumber: number, loaded: number) => void {
  const partProgress = new Map<number, number>();
  let lastReported = 0;
  return (partNumber, loaded) => {
    partProgress.set(partNumber, Math.max(partProgress.get(partNumber) ?? 0, loaded));
    const aggregate = Math.min(
      total,
      [...partProgress.values()].reduce((sum, value) => sum + value, 0),
    );
    lastReported = Math.max(lastReported, aggregate);
    onProgress(lastReported);
  };
}

export async function mapConcurrent<T, R>(
  values: readonly T[],
  concurrency: number,
  task: (value: T, index: number) => Promise<R>,
  signal?: AbortSignal,
): Promise<R[]> {
  if (!Number.isSafeInteger(concurrency) || concurrency <= 0) {
    throw new RangeError("concurrency must be a positive safe integer");
  }
  const results = Array.from<R>({ length: values.length });
  let nextIndex = 0;
  let stopped = false;
  const worker = async () => {
    while (!stopped && nextIndex < values.length) {
      throwIfAborted(signal);
      const index = nextIndex++;
      try {
        results[index] = await task(values[index], index);
      } catch (error) {
        stopped = true;
        throw error;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, values.length) }, () => worker()));
  return results;
}

export async function withUploadRetry<T>(
  task: () => Promise<T>,
  signal?: AbortSignal,
  attempts = MAX_PART_ATTEMPTS,
  wait: (milliseconds: number, signal?: AbortSignal) => Promise<void> = delay,
): Promise<T> {
  if (!Number.isSafeInteger(attempts) || attempts <= 0) {
    throw new RangeError("attempts must be a positive safe integer");
  }
  let lastError: unknown;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    throwIfAborted(signal);
    try {
      return await task();
    } catch (error) {
      lastError = error;
      if (attempt === attempts || !isRetryableUploadError(error)) {
        throw error;
      }
      await wait(250 * 2 ** (attempt - 1), signal);
    }
  }
  throw lastError;
}

async function putWithRetry(
  url: string,
  body: Blob,
  onProgress: (loaded: number) => void,
  signal?: AbortSignal,
  attempts = MAX_PART_ATTEMPTS,
): Promise<{ etag: string }> {
  return withUploadRetry(() => put(url, body, onProgress, signal), signal, attempts);
}

function unwrap<T>(result: { ok: boolean; data?: T; error?: unknown }): T {
  if (!result.ok || result.data === undefined) {
    throw new LocalizedError(msg`The server returned an invalid response.`);
  }
  return result.data;
}

export async function uploadFile(
  client: ClientContext,
  file: File,
  onProgress: (progress: UploadProgress) => void,
  signal?: AbortSignal,
  options: UploadFileOptions = {},
): Promise<UploadFileResult> {
  onProgress({
    phase: "hashing",
    loaded: 0,
    total: file.size,
  });
  const hash = await sha256Blob(
    file,
    (loaded) =>
      onProgress({
        phase: "hashing",
        loaded,
        total: file.size,
      }),
    signal,
  );
  let checkpoint: UploadCheckpoint = options.resume ?? {
    sha256: hash,
    completedParts: [],
  };
  if (checkpoint.sha256 !== hash) {
    throw new LocalizedError(msg`Saved upload checksum no longer matches`);
  }
  await options.onCheckpoint?.(checkpoint);
  onProgress({
    phase: "hashing",
    loaded: file.size,
    total: file.size,
  });
  throwIfAborted(signal);
  const format = uploadFormat(file);
  let created =
    checkpoint.created ??
    unwrap(
      CreateUploadApiResponseSchema.parse(
        await requestJson(client, "/uploads", {
          method: "POST",
          signal,
          body: JSON.stringify({
            filename: file.name,
            sourceId: options.sourceId,
            mediaType: format.mediaType,
            byteSize: file.size,
            sha256: hash,
            kind: options.kind ?? format.kind,
            cueBinding: options.cueBinding,
            textEncoding: options.textEncoding,
            imageOwner: options.imageOwner,
            imageName: options.imageName,
            imageRole: options.imageRole,
          }),
        }),
      ),
    );
  if (checkpoint.created && checkpoint.created.mode !== "existing") {
    created = await refreshPendingUpload(client, checkpoint.created);
  }
  checkpoint = {
    ...checkpoint,
    created,
  };
  await options.onCheckpoint?.(checkpoint);

  const completedParts = checkpoint.completedParts.map((part) => ({
    ...part,
    byteSize:
      part.byteSize ??
      (created.mode === "multipart"
        ? (planUploadParts(file.size, created.partSize).find(
            ({ partNumber }) => partNumber === part.partNumber,
          )?.byteSize ?? 0)
        : file.size),
  }));
  if (created.mode === "single") {
    let lastReported = 0;
    await putWithRetry(
      created.uploadUrl,
      file,
      (loaded) => {
        lastReported = Math.max(lastReported, loaded);
        onProgress({
          phase: "uploading",
          loaded: lastReported,
          total: file.size,
        });
      },
      signal,
    );
  } else if (created.mode === "multipart") {
    const completedNumbers = new Set(completedParts.map(({ partNumber }) => partNumber));
    const parts = planUploadParts(file.size, created.partSize).filter(
      ({ partNumber }) => !completedNumbers.has(partNumber),
    );
    const reportPartProgress = createMultipartProgress(file.size, (loaded) =>
      onProgress({ phase: "uploading", loaded, total: file.size }),
    );
    for (const batch of uploadPartBatches(parts)) {
      throwIfAborted(signal);
      const signed = unwrap(
        SignUploadPartsResponseSchema.parse(
          await requestJson(client, "/uploads/parts", {
            method: "POST",
            signal,
            body: JSON.stringify({
              sourceFileId: created.sourceFileId,
              uploadId: created.uploadId,
              parts: batch.map(({ partNumber, byteSize }) => ({
                partNumber,
                byteSize,
              })),
            }),
          }),
        ),
      );
      const targets = new Map(signed.parts.map((part) => [part.partNumber, part.uploadUrl]));
      const uploadedParts = await mapConcurrent(
        batch,
        MAX_PARALLEL_UPLOADS,
        async (part) => {
          const uploadUrl = targets.get(part.partNumber);
          if (!uploadUrl) {
            throw new LocalizedError(
              msg`The server did not return an upload link for part ${String(part.partNumber)}.`,
            );
          }
          const blob = file.slice(part.offset, part.offset + part.byteSize);
          const result = await putWithRetry(
            uploadUrl,
            blob,
            (loaded) => reportPartProgress(part.partNumber, loaded),
            signal,
          );
          if (!result.etag) {
            throw new LocalizedError(
              msg`The server did not confirm part ${String(part.partNumber)} of the upload.`,
            );
          }
          reportPartProgress(part.partNumber, part.byteSize);
          return {
            partNumber: part.partNumber,
            etag: result.etag,
            byteSize: part.byteSize,
          };
        },
        signal,
      );
      completedParts.push(...uploadedParts);
      const serverCheckpoint = unwrap(
        CheckpointUploadPartsResponseSchema.parse(
          await requestJson(client, `/uploads/${created.sourceFileId}/parts`, {
            method: "PUT",
            signal,
            body: JSON.stringify({
              uploadId: created.uploadId,
              parts: uploadedParts,
            }),
          }),
        ),
      );
      completedParts.splice(0, completedParts.length, ...serverCheckpoint.checkpointedParts);
      checkpoint = {
        ...checkpoint,
        completedParts: [...completedParts],
      };
      await options.onCheckpoint?.(checkpoint);
    }
  }

  throwIfAborted(signal);
  onProgress({
    phase: "completing",
    loaded: file.size,
    total: file.size,
  });
  const completed = unwrap(
    CompleteUploadResponseSchema.parse(
      await requestJson(client, `/uploads/${created.sourceId}/${created.sourceFileId}/complete`, {
        method: "POST",
        signal,
        body: JSON.stringify({
          sourceFileId: created.sourceFileId,
          uploadId: created.mode === "multipart" ? created.uploadId : undefined,
          parts: completedParts.map(({ partNumber, etag }) => ({
            partNumber,
            etag,
          })),
          sha256: hash,
        }),
      }),
    ),
  );
  return {
    sourceId: created.sourceId,
    sourceFileId: created.sourceFileId,
    outcome: completed.outcome,
    job: completed.outcome === "queued" ? completed.job : null,
  };
}
