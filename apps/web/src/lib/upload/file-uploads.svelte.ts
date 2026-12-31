import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import type { PublicJobSummary } from "@streamist/core/ingest";
import { LIMITS, imageLimit } from "@streamist/core/limits";
import { attachmentName, nameFromFilename, uploadKind } from "@streamist/core/media";

import { getJob, getJobs, retryJob, uuidV7 } from "#lib/api.ts";
import type { ClientContext } from "#lib/client-context.svelte.ts";
import { LocalizedError, errorMessage, type UiMessage } from "#lib/i18n.ts";

import type { ImportState } from "./import-state.svelte.ts";
import { refusedAttachment } from "./refused-attachment.ts";
import { abortUpload, delay, uploadFile, type UploadCheckpoint } from "./upload.ts";

/** Target collection for a file upload (only albums support non-image attachments). */
export interface FileOwner {
  type: "album" | "artist" | "playlist";
  id: string;
}

export type FileUploadStatus =
  | "queued"
  | "hashing"
  | "uploading"
  | "completing"
  | "processing"
  | "done"
  | "failed";

/** State of a single image or attachment upload for a library item. */
export interface FileUpload {
  readonly id: string;
  readonly owner: FileOwner;
  readonly kind: "image" | "attachment";
  readonly file: File;
  /** Display name assigned to the file in the library. */
  readonly name: string;
  readonly role: "artwork" | null;
  /** Object URL for local image preview (may fail to decode for formats like HEIC). */
  readonly preview: string | null;
  readonly status: FileUploadStatus;
  /** Normalized progress (0 to 1) for the active phase; indeterminate during server conversion. */
  readonly progress: number;
  readonly error: UiMessage | null;
  /** Whether retrying this failed upload can succeed (false for validation rejections). */
  readonly retryable: boolean;
  readonly checkpoint: UploadCheckpoint | null;
  /** Upload source ID and source file ID used to match the resulting library image after conversion. */
  readonly sourceId: string | null;
  readonly sourceFileId: string | null;
  readonly jobId: string | null;
  readonly attachmentId: string | null;
}

/** Host dependencies required by `FileUploads` from `AppState`. */
export interface FileUploadsHost {
  readonly client: ClientContext;
  readonly user: { id: string } | null;
  readonly imports: Pick<
    ImportState,
    "uploading" | "commit" | "handOver" | "resume" | "convertsLocally"
  >;
  readonly library: {
    collectionImages(owner: FileOwner): readonly unknown[];
    albumAttachments(albumId: string): readonly unknown[];
    imageOfFile(sourceFileId: string): { id: string } | undefined;
    attachment(id: string): { id: string } | undefined;
    /** Fetches images for the given collections, or those they were merged into, so `imageOfFile` can resolve them when their pages are closed. */
    lookForImages(owners: readonly FileOwner[]): Promise<void>;
  };
  sync(): Promise<void>;
  refreshMediaReadiness(): Promise<boolean>;
}

/** Default upload/job API functions, injectable for tests. */
const server = {
  abortUpload,
  getJob,
  getJobs,
  retryJob,
  uploadFile,
};

export type FileUploadServer = typeof server;

/** Maximum concurrent file uploads (large files already upload multiple parts in parallel). */
const PARALLEL_UPLOADS = 2;

const FIRST_CHECK_MS = 1_000;
const LONGEST_CHECK_MS = 5_000;

const SENDING: ReadonlySet<FileUploadStatus> = new Set([
  "queued",
  "hashing",
  "uploading",
  "completing",
]);

/**
 * Manages in-memory image and attachment uploads for the lifetime of the page. Files are not
 * persisted to IndexedDB, so closing the page discards uploads that have not finished sending.
 */
export class FileUploads {
  /** Upload entries in insertion order. */
  entries = $state.raw<readonly FileUpload[]>([]);
  readonly #host: FileUploadsHost;
  readonly #server: FileUploadServer;
  readonly #controllers = new Map<string, AbortController>();
  #workers = 0;
  #watching = false;

  constructor(host: FileUploadsHost, stand: Partial<FileUploadServer> = {}) {
    this.#host = host;
    this.#server = { ...server, ...stand };
  }

  /** True while any file is still queued or transmitting and would be lost if the page closed. */
  get isUploading(): boolean {
    return this.entries.some(({ status }) => SENDING.has(status));
  }

  /** The first failed file without a job on the server, which only this page can try again. */
  get unsent(): FileUpload | undefined {
    return this.entries.find(
      ({ status, retryable, jobId }) => status === "failed" && retryable && !jobId,
    );
  }

  find(id: string | null): FileUpload | undefined {
    return this.entries.find((entry) => entry.id === id);
  }

  of(owner: FileOwner, kind?: FileUpload["kind"]): FileUpload[] {
    return this.entries.filter(
      (entry) =>
        entry.owner.type === owner.type &&
        entry.owner.id === owner.id &&
        (!kind || entry.kind === kind),
    );
  }

  /** Returns the created library image or attachment record once synced, or `undefined`. */
  result(entry: FileUpload): { id: string } | undefined {
    const { library } = this.#host;
    return entry.kind === "image"
      ? entry.sourceFileId
        ? library.imageOfFile(entry.sourceFileId)
        : undefined
      : entry.attachmentId
        ? library.attachment(entry.attachmentId)
        : undefined;
  }

  /** Returns remaining capacity for `kind` on `owner`, counting both stored items and active uploads. */
  room(owner: FileOwner, kind: FileUpload["kind"]): number {
    const { library } = this.#host;
    const [limit, stored] =
      kind === "image"
        ? [imageLimit(owner.type), library.collectionImages(owner).length]
        : [LIMITS.albumAttachments, library.albumAttachments(owner.id).length];
    const coming = this.of(owner, kind).filter(
      (entry) => entry.status !== "failed" && entry.status !== "done" && !this.result(entry),
    );
    return Math.max(0, limit - stored - coming.length);
  }

  /**
   * Enqueues files as images or (for albums) attachments. Invalid files are recorded as failed
   * with a reason; files exceeding capacity are omitted and counted in `leftOut`.
   */
  add(
    owner: FileOwner,
    files: readonly File[],
    role: FileUpload["role"] = null,
  ): { added: FileUpload[]; leftOut: number } {
    const room = {
      image: this.room(owner, "image"),
      attachment: owner.type === "album" ? this.room(owner, "attachment") : 0,
    };
    const added: FileUpload[] = [];
    let leftOut = 0;
    for (const file of files) {
      const isImage = uploadKind(file) === "image";
      const kind = isImage || owner.type !== "album" ? "image" : "attachment";
      const refused = isImage
        ? file.size === 0
          ? msg`This file is empty`
          : null
        : kind === "image"
          ? msg`This is not an image`
          : refusedAttachment(file);
      if (!refused) {
        if (room[kind] === 0) {
          leftOut += 1;
          continue;
        }
        room[kind] -= 1;
      }
      added.push({
        id: uuidV7(),
        owner,
        kind,
        file,
        name: kind === "image" ? nameFromFilename(file.name) : attachmentName(file.name),
        role,
        preview: isImage && !refused ? URL.createObjectURL(file) : null,
        status: refused ? "failed" : "queued",
        progress: 0,
        error: refused,
        retryable: false,
        checkpoint: null,
        sourceId: null,
        sourceFileId: null,
        jobId: null,
        attachmentId: null,
      });
    }
    this.entries = [...this.entries, ...added];
    this.#run();
    return { added, leftOut };
  }

  /** Retries a failed upload from the step that failed (upload, commit, or conversion job). */
  async retry(id: string): Promise<void> {
    const entry = this.find(id);
    if (entry?.status !== "failed" || !entry.retryable) {
      return;
    }
    if (!entry.jobId) {
      this.#update(id, { status: "queued", error: null, retryable: false, progress: 0 });
      this.#run();
      return;
    }
    this.#update(id, { status: "processing", error: null, retryable: false });
    try {
      await this.#server.retryJob(this.#host.client, entry.jobId);
      await this.#host.imports.resume(entry.jobId);
    } catch (error) {
      this.#fail(id, error, msg`Retry failed`);
      return;
    }
    void this.#watch();
  }

  /** Returns true if an upload can still be cancelled before server processing begins. */
  isCancellable({ status }: FileUpload): boolean {
    return status === "queued" || status === "hashing" || status === "uploading";
  }

  /** Cancels an in-progress upload (aborting server state if needed) or dismisses a failed entry. */
  async remove(id: string): Promise<void> {
    const entry = this.find(id);
    if (!entry || !(this.isCancellable(entry) || entry.status === "failed")) {
      return;
    }
    this.#forget(new Set([id]));
    this.#controllers.get(id)?.abort();
    const created = entry.checkpoint?.created;
    if (created && created.mode !== "existing" && !entry.sourceFileId) {
      // Best-effort server abort; orphaned server uploads are eventually garbage-collected.
      await this.#server.abortUpload(this.#host.client, created.sourceFileId).catch(() => {});
    }
  }

  /** Removes completed upload entries for `owner` once the UI no longer needs their pinned slots. */
  settle(owner: FileOwner): void {
    this.#forget(
      new Set(this.of(owner).flatMap(({ id, status }) => (status === "done" ? [id] : []))),
    );
  }

  #forget(ids: ReadonlySet<string>): void {
    for (const { id, preview } of this.entries) {
      if (preview && ids.has(id)) {
        URL.revokeObjectURL(preview);
      }
    }
    this.entries = this.entries.filter(({ id }) => !ids.has(id));
  }

  #update(id: string, changes: Partial<FileUpload>): void {
    this.entries = this.entries.map((entry) =>
      entry.id === id ? { ...entry, ...changes } : entry,
    );
  }

  #fail(id: string, error: unknown, fallback: MessageDescriptor): void {
    this.#update(id, { status: "failed", error: errorMessage(error, fallback), retryable: true });
  }

  #run(): void {
    const waiting = this.entries.filter(({ status }) => status === "queued").length;
    for (let started = 0; started < waiting && this.#workers < PARALLEL_UPLOADS; started += 1) {
      this.#workers += 1;
      void this.#host.imports
        .uploading(() => this.#drain())
        .finally(() => {
          this.#workers -= 1;
          // Re-check queue in case another file was added while this worker was exiting.
          this.#run();
        });
    }
  }

  async #drain(): Promise<void> {
    for (;;) {
      const entry = this.entries.find(({ status }) => status === "queued");
      if (!entry) {
        return;
      }
      // Claim entry synchronously before awaiting so no other worker picks it up.
      this.#update(entry.id, { status: "hashing" });
      try {
        await this.#send(entry);
      } catch (error) {
        // Update is a no-op if the entry was already removed/cancelled.
        this.#fail(entry.id, error, msg`Upload failed`);
        if (entry.checkpoint) {
          // Clear checkpoint after a resume failure so the next retry uploads from scratch.
          this.#update(entry.id, { checkpoint: null });
        }
      }
    }
  }

  async #send(entry: FileUpload): Promise<void> {
    const { client, imports, user } = this.#host;
    const { id, file, owner, kind } = entry;
    if (!user) {
      throw new LocalizedError(msg`Sign in before uploading`);
    }
    // Skip server readiness check when converting images locally on this device.
    if (
      kind === "image" &&
      !imports.convertsLocally &&
      !(await this.#host.refreshMediaReadiness())
    ) {
      throw new LocalizedError(msg`Media processing is temporarily unavailable.`);
    }
    if (!this.find(id)) {
      // Entry was cancelled while awaiting readiness check.
      return;
    }
    if (entry.sourceId && entry.sourceFileId) {
      // File is already uploaded; retry only the conversion commit step.
      this.#update(id, { status: "completing" });
      await this.#convert(id, await imports.commit(entry.sourceId, [entry.sourceFileId]));
      return;
    }
    const controller = new AbortController();
    this.#controllers.set(id, controller);
    try {
      const result = await this.#server.uploadFile(
        client,
        file,
        ({ phase, loaded, total }) => {
          this.#update(id, { status: phase, progress: total > 0 ? loaded / total : 0 });
        },
        controller.signal,
        {
          ...(kind === "image"
            ? { kind, imageOwner: owner, imageRole: entry.role }
            : { attachmentAlbumId: owner.id }),
          resume: entry.checkpoint ?? undefined,
          onCheckpoint: (checkpoint) => {
            this.#update(id, { checkpoint: structuredClone(checkpoint) });
          },
        },
      );
      if (kind === "attachment") {
        this.#update(id, { attachmentId: result.attachmentId, sourceFileId: result.sourceFileId });
        // Ignore transient sync errors; the attachment will appear on the next sync.
        await this.#host.sync().catch(() => {});
        this.#update(id, { status: "done" });
        return;
      }
      this.#update(id, { sourceId: result.sourceId, sourceFileId: result.sourceFileId });
      if (!result.job) {
        // Hand off original for local conversion if configured, matching audio imports.
        await imports.handOver(result.sourceFileId, file);
      }
      await this.#convert(
        id,
        result.job ?? (await imports.commit(result.sourceId, [result.sourceFileId])),
      );
    } finally {
      this.#controllers.delete(id);
    }
  }

  async #convert(id: string, job: PublicJobSummary): Promise<void> {
    this.#update(id, { status: "processing", jobId: job.id });
    void this.#watch();
  }

  /** Polls active image conversion jobs with exponential backoff until none remain. */
  async #watch(): Promise<void> {
    if (this.#watching) {
      return;
    }
    this.#watching = true;
    try {
      let pause = FIRST_CHECK_MS;
      while (this.#processing.length > 0) {
        await delay(pause);
        const before = this.#processing.length;
        // Ignore transient polling failures and retry on the next interval.
        await this.#check().catch(() => {});
        pause =
          this.#processing.length < before
            ? FIRST_CHECK_MS
            : Math.min(pause * 1.5, LONGEST_CHECK_MS);
      }
    } finally {
      this.#watching = false;
    }
  }

  get #processing(): FileUpload[] {
    return this.entries.filter(({ status }) => status === "processing");
  }

  async #check(): Promise<void> {
    const { client } = this.#host;
    // Reconcile first in case a hub notification already synced the converted image.
    this.#finish();
    const waiting = this.#processing;
    if (waiting.length === 0) {
      return;
    }
    // Fetch recent jobs in a single batch; fall back to per-job lookup only if pushed off the first page.
    const { jobs } = await this.#server.getJobs(client, { limit: LIMITS.jobPage });
    const statuses = new Map<string, string>(jobs.map(({ id, status }) => [id, status]));
    const succeeded: string[] = [];
    for (const { id, jobId } of waiting) {
      const status = statuses.get(jobId!) ?? (await this.#server.getJob(client, jobId!)).status;
      if (status === "failed" || status === "cancelled") {
        this.#update(id, {
          status: "failed",
          error: msg`Image processing failed`,
          retryable: true,
        });
      } else if (status !== "queued" && status !== "running") {
        succeeded.push(id);
      }
    }
    if (succeeded.length === 0) {
      return;
    }
    await this.#host.sync();
    this.#finish();
    const left = this.#processing.filter(({ id }) => succeeded.includes(id));
    if (left.length) {
      await this.#host.library.lookForImages(left.map(({ owner }) => owner));
      this.#finish();
    }
    for (const id of succeeded) {
      if (this.find(id)?.status === "processing") {
        // Job succeeded without creating a new image entity, indicating the server deduplicated it.
        this.#update(id, {
          status: "failed",
          error: msg`The same image is already here`,
          retryable: false,
        });
      }
    }
  }

  /** Marks processing entries as `"done"` once their resulting image exists in the library. */
  #finish(): void {
    for (const entry of this.#processing) {
      if (this.result(entry)) {
        if (entry.preview) {
          URL.revokeObjectURL(entry.preview);
        }
        this.#update(entry.id, { status: "done", preview: null });
      }
    }
  }
}
