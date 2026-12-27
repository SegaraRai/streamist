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

/** What a file is added to: only an album keeps other files than images. */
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

/** A file being added to the images or the attachments of an item. */
export interface FileUpload {
  readonly id: string;
  readonly owner: FileOwner;
  readonly kind: "image" | "attachment";
  readonly file: File;
  /** The name that it is given in the library. */
  readonly name: string;
  readonly role: "artwork" | null;
  /** A URL of the chosen image, which this browser may be unable to show. */
  readonly preview: string | null;
  readonly status: FileUploadStatus;
  /** How much of the step it is at is done, from 0 to 1; the server does not say while it converts. */
  readonly progress: number;
  readonly error: UiMessage | null;
  /** Whether trying again can help, unlike with a file that is refused as it is. */
  readonly retryable: boolean;
  readonly checkpoint: UploadCheckpoint | null;
  /** An uploaded image's own file, by which its image is found once it is converted. */
  readonly sourceId: string | null;
  readonly sourceFileId: string | null;
  readonly jobId: string | null;
  readonly attachmentId: string | null;
}

/** What the uploads need from the app they belong to. */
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
  };
  sync(): Promise<void>;
  refreshMediaReadiness(): Promise<boolean>;
}

/** The server's side of an upload, which tests stand in for. */
const server = {
  abortUpload,
  getJob,
  getJobs,
  retryJob,
  uploadFile,
};

export type FileUploadServer = typeof server;

/** Files uploaded at once; each large one goes in several parts at once already. */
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
 * The images and attachments being added, on whichever page. They live as long as the page does:
 * the chosen files are not stored, so closing it loses those that are not uploaded yet.
 */
export class FileUploads {
  /** In the order they were added. */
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

  /** Whether closing the page now would lose files. */
  get isUploading(): boolean {
    return this.entries.some(({ status }) => SENDING.has(status));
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

  /** The record that an upload became, once the library has it. */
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

  /** How many more files of a kind an item takes, those on their way included. */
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
   * Starts adding files: images to the images, and what else an album keeps to its attachments.
   * One that cannot be added is listed as failed, saying why. Those that the item has no room for
   * are left out and counted.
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

  /** Goes on with a failed one from the step that failed. */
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

  /** Whether an upload can still be called off: once it is sent, the server goes on with it. */
  isCancellable({ status }: FileUpload): boolean {
    return status === "queued" || status === "hashing" || status === "uploading";
  }

  /** Calls off an upload, or takes a failed one off the list. */
  async remove(id: string): Promise<void> {
    const entry = this.find(id);
    if (!entry || !(this.isCancellable(entry) || entry.status === "failed")) {
      return;
    }
    this.#forget(new Set([id]));
    this.#controllers.get(id)?.abort();
    const created = entry.checkpoint?.created;
    if (created && created.mode !== "existing" && !entry.sourceFileId) {
      // The server gives up on what is left there by itself, only later.
      await this.#server.abortUpload(this.#host.client, created.sourceFileId).catch(() => {});
    }
  }

  /** Lets go of those that are done: the item lists what they became. */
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
          // One may have been added as this worker found nothing more to do.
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
      // Taken before anything is awaited, so that no other worker takes it.
      this.#update(entry.id, { status: "hashing" });
      try {
        await this.#send(entry);
      } catch (error) {
        // One that was called off is off the list already.
        this.#fail(entry.id, error, msg`Upload failed`);
        if (entry.checkpoint) {
          // Going on with it did not work, so the next try starts over.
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
    // An image converted on this device does not need the server's media processing.
    if (
      kind === "image" &&
      !imports.convertsLocally &&
      !(await this.#host.refreshMediaReadiness())
    ) {
      throw new LocalizedError(msg`Media processing is temporarily unavailable.`);
    }
    if (!this.find(id)) {
      // Called off meanwhile.
      return;
    }
    if (entry.sourceId && entry.sourceFileId) {
      // It is uploaded, and only its conversion could not be started.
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
        // Shown from the next sync if this one does not work.
        await this.#host.sync().catch(() => {});
        this.#update(id, { status: "done" });
        return;
      }
      this.#update(id, { sourceId: result.sourceId, sourceFileId: result.sourceFileId });
      if (!result.job) {
        // Converted where this device converts imports, as music is.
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

  /** Asks how the conversions are going, less and less often, until all have ended. */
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
        // A failed request says nothing about the conversions; the next one asks again.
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
    // A notice of the hub may have brought the images before this asks for them.
    this.#finish();
    const waiting = this.#processing;
    if (waiting.length === 0) {
      return;
    }
    // One request tells of all but those that many newer jobs came after.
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
    for (const id of succeeded) {
      if (this.find(id)?.status === "processing") {
        // The server keeps one of a picture, and gives up the copy.
        this.#update(id, {
          status: "failed",
          error: msg`The same image is already here`,
          retryable: false,
        });
      }
    }
  }

  /** Ends those whose image the library has. */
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
