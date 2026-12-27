import { msg } from "@lingui/core/macro";

import { uuidV7 } from "#lib/api.ts";
import type { ClientContext } from "#lib/client-context.svelte.ts";
import { LocalizedError, errorMessage, type UiMessage } from "#lib/i18n.ts";
import { databaseFor, type UploadIntent } from "#lib/offline/db.ts";

import type { ImportState } from "./import-state.svelte.ts";
import { completedUploadHistoryUpdate } from "./upload-history.ts";
import {
  nextUpload,
  plannedIntents,
  uploadedImports,
  waitsForCueSheet,
  type PlannedImport,
} from "./upload-plan.ts";
import {
  abortUpload,
  listPendingUploads,
  uploadFile,
  type UploadCheckpoint,
  type UploadProgress,
} from "./upload.ts";

/** Host dependencies required by `UploadQueue` from `AppState`. */
export interface UploadQueueHost {
  readonly client: ClientContext;
  readonly user: { id: string } | null;
  readonly imports: ImportState;
  readonly mediaTransformAvailable: boolean;
  sync(): Promise<void>;
  refreshJobs(): Promise<void>;
}

type PendingUpload = Awaited<ReturnType<typeof listPendingUploads>>[number];

const cloneCheckpoint = (checkpoint: UploadCheckpoint): UploadCheckpoint =>
  JSON.parse(JSON.stringify(checkpoint));

/** Cooldown (ms) before retrying a bundle commit that the server rejected. */
const REFUSED_FOR = 5 * 60_000;

/** Fraction of available browser storage quota that queued uploads may consume. */
const STORAGE_SHARE = 0.8;

/**
 * Persistent music import queue backed by IndexedDB. Persists all selected files before uploading
 * so imports resume across app restarts and only commit once every file in a bundle is uploaded.
 */
export class UploadQueue {
  /** All persisted upload intents (unsorted). */
  intents = $state.raw<UploadIntent[]>([]);
  /** Server-side pending uploads started on another device or cleared browser. */
  elsewhere = $state.raw<PendingUpload[]>([]);
  progress = $state<Record<string, UploadProgress>>({});
  failures = $state<Record<string, UiMessage>>({});
  /** True while selected files are being written to IndexedDB (closing now would drop unsaved files). */
  isStoring = $state(false);
  readonly #host: UploadQueueHost;
  readonly #controllers = new Map<string, AbortController>();
  readonly #runs = new Coalesced(() => this.#host.imports.uploading(() => this.#drain()));
  readonly #commits = new Coalesced(() => this.#commit());
  /** Timestamp of the last failed commit per sourceId, used to throttle commit retries. */
  readonly #refused = new Map<string, number>();

  constructor(host: UploadQueueHost) {
    this.#host = host;
  }

  get #uploads() {
    const user = this.#host.user;
    if (!user) {
      throw new LocalizedError(msg`Sign in before uploading`);
    }
    return databaseFor(this.#host.client, user.id).uploads;
  }

  /** Loads persisted upload intents, reconciles server checkpoints, and resumes uploading. */
  async start(): Promise<void> {
    // Release blobs and checkpoints from completed entries, keeping metadata-only history.
    await this.#uploads.where("status").equals("completed").modify({
      file: null,
      checkpoint: null,
    });
    this.intents = await this.#uploads.toArray();
    for (const intent of this.intents.filter(({ status }) => status === "uploading")) {
      // Reset orphaned "uploading" intents to "queued" unless another tab holds their Web Lock.
      await this.#holding(intent, () => this.#update(intent.id, { status: "queued" }));
    }
    try {
      await this.#reconcile();
    } catch (error) {
      console.error("The uploads could not be compared with the server's", error);
    }
    window.addEventListener("online", () => void this.run());
    void this.commitUploaded();
    void this.run();
  }

  /** Reconciles local checkpoints against server pending uploads, resetting expired checkpoints. */
  async #reconcile(): Promise<void> {
    const pending = await listPendingUploads(this.#host.client);
    const known = new Set<string>();
    for (const { id, checkpoint } of this.intents) {
      const created = checkpoint?.created;
      if (!created || created.mode === "existing") {
        continue;
      }
      known.add(created.sourceFileId);
      const remote = pending.find(({ sourceFileId }) => sourceFileId === created.sourceFileId);
      if (!remote) {
        await this.#update(id, { checkpoint: null, loaded: 0 });
      } else if (remote.mode === "multipart") {
        await this.#update(id, {
          checkpoint: { ...cloneCheckpoint(checkpoint), completedParts: remote.checkpointedParts },
          loaded: remote.checkpointedParts.reduce((sum, part) => sum + part.byteSize, 0),
        });
      }
    }
    this.elsewhere = pending.filter(({ sourceFileId }) => !known.has(sourceFileId));
  }

  /** Persists planned import bundles to IndexedDB and starts uploading them. */
  async add(imports: readonly PlannedImport[]): Promise<void> {
    await this.#host.imports.uploading(async () => {
      this.isStoring = true;
      try {
        for (const [index, planned] of imports.entries()) {
          const size = planned.files.reduce((sum, { file }) => sum + file.size, 0);
          if (!(await hasRoomFor(size))) {
            // Flush existing uploads first to free IndexedDB quota before checking space again.
            await this.run();
            if (!(await hasRoomFor(size))) {
              throw new LocalizedError(
                msg`Not enough browser storage to save this upload so it can resume later`,
              );
            }
          }
          // Offset timestamp by index to preserve bundle order when added within the same millisecond.
          const createdAt = new Date(Date.now() + index).toISOString();
          const intents = plannedIntents(planned, uuidV7, createdAt);
          await this.#uploads.bulkPut(intents);
          this.intents = [...this.intents, ...intents];
          void this.run();
        }
      } finally {
        this.isStoring = false;
      }
      await this.run();
    });
  }

  /** Sequentially uploads queued files until none remain. */
  run(): Promise<void> {
    return nextUpload(this.intents, new Set()) ? this.#runs.run() : this.#runs.current;
  }

  async #drain(): Promise<void> {
    const skipped = new Set<string>();
    while (this.#host.user && navigator.onLine) {
      const intent = nextUpload(this.intents, skipped);
      if (!intent) {
        return;
      }
      // Skip intents currently locked by another browser tab.
      if (!(await this.#holding(intent, () => this.#upload(intent)))) {
        skipped.add(intent.id);
      }
      await this.commitUploaded();
    }
  }

  /** Runs `work` under an exclusive per-intent Web Lock; returns false if another tab holds it. */
  async #holding(intent: UploadIntent, work: () => Promise<void>): Promise<boolean> {
    if (!navigator.locks) {
      await work();
      return true;
    }
    return navigator.locks.request(
      `streamist-upload:${intent.id}`,
      { ifAvailable: true },
      async (lock) => {
        if (lock) {
          await work();
        }
        return lock !== null;
      },
    );
  }

  async #upload({ id }: UploadIntent): Promise<void> {
    // Re-read from IndexedDB in case another tab already uploaded or removed this intent.
    const intent = await this.#uploads.get(id);
    if (intent?.status !== "queued") {
      this.intents = this.intents.flatMap((known) =>
        known.id === id ? (intent ? [intent] : []) : [known],
      );
      return;
    }
    if (!intent.file) {
      await this.#update(id, {
        status: "failed",
        error: msg`The local file is no longer available. Remove this entry and select the file again.`,
        checkpoint: null,
      });
      return;
    }
    const controller = new AbortController();
    this.#controllers.set(id, controller);
    await this.#update(id, { status: "uploading", error: null });
    try {
      const file = new File([intent.file], intent.filename, { type: intent.mediaType });
      const result = await uploadFile(
        this.#host.client,
        file,
        (next) => {
          this.progress[id] = next;
        },
        controller.signal,
        {
          sourceId: intent.sourceId ?? undefined,
          kind: intent.kind,
          cueBinding: intent.cueBinding ?? undefined,
          textEncoding: intent.textEncoding ?? undefined,
          resume: intent.checkpoint ? cloneCheckpoint(intent.checkpoint) : undefined,
          onCheckpoint: (checkpoint) =>
            this.#update(id, { checkpoint: cloneCheckpoint(checkpoint) }),
        },
      );
      if (intent.kind === "audio" || intent.kind === "image") {
        await this.#host.imports.handOver(result.sourceFileId, file);
      }
      if (intent.kind === "cueSheet") {
        await this.#bindAudio(intent, result.sourceFileId);
      }
      await this.#update(id, {
        ...completedUploadHistoryUpdate(intent.total),
        sourceId: result.sourceId,
        sourceFileId: result.sourceFileId,
        bundleCommitted: false,
      });
    } catch (error) {
      const loaded = this.progress[id]?.phase === "uploading" ? this.progress[id].loaded : 0;
      await this.#update(id, {
        loaded,
        // Re-queue on network errors while offline so upload resumes automatically when online.
        ...(controller.signal.aborted
          ? { status: "paused" }
          : navigator.onLine
            ? { status: "failed", error: errorMessage(error, msg`Upload failed`) }
            : { status: "queued" }),
      });
    } finally {
      delete this.progress[id];
      this.#controllers.delete(id);
    }
  }

  /** Populates `cueBinding` on waiting audio intents once their CUE sheet receives a `sourceFileId`. */
  async #bindAudio(
    cue: UploadIntent,
    cueSheetSourceFileId: NonNullable<UploadIntent["cueBinding"]>["cueSheetSourceFileId"],
  ): Promise<void> {
    for (const { id, sourceId, cueReference } of this.intents) {
      if (sourceId === cue.sourceId && cueReference) {
        await this.#update(id, { cueBinding: { ...cueReference, cueSheetSourceFileId } });
      }
    }
  }

  /** True when at least one fully uploaded import bundle is waiting to be committed. */
  get awaitingCommit(): boolean {
    return uploadedImports(this.intents).length > 0;
  }

  /** Commits all fully uploaded import bundles into jobs once conversion is available. */
  commitUploaded(): Promise<void> {
    return uploadedImports(this.intents).length ? this.#commits.run() : this.#commits.current;
  }

  async #commit(): Promise<void> {
    const { imports } = this.#host;
    if (!this.#host.user || !(this.#host.mediaTransformAvailable || imports.convertsLocally)) {
      return;
    }
    let committed = false;
    for (const { sourceId, sourceFileIds } of uploadedImports(this.intents)) {
      const files = this.intents.filter((intent) => intent.sourceId === sourceId);
      const [first] = files;
      // Skip if the bundle was removed while an earlier bundle was committing.
      if (!first) {
        continue;
      }
      if (Date.now() - (this.#refused.get(sourceId) ?? 0) < REFUSED_FOR) {
        continue;
      }
      const name = files.find(({ kind }) => kind === "cueSheet")?.filename ?? first.filename;
      try {
        await imports.commit(sourceId, sourceFileIds);
        for (const { id } of files) {
          await this.#update(id, { bundleCommitted: true });
        }
        delete this.failures[name];
        committed = true;
      } catch (error) {
        this.#refused.set(sourceId, Date.now());
        this.failures[name] = errorMessage(error, msg`Import commit failed`);
      }
    }
    if (committed) {
      try {
        await this.#host.sync();
      } catch (error) {
        console.error("The library could not be read after an import", error);
      }
      await this.#host.refreshJobs().catch(() => {});
    }
  }

  async pause(id: string): Promise<void> {
    const controller = this.#controllers.get(id);
    if (controller) {
      controller.abort();
    } else {
      await this.#update(id, { status: "paused" });
    }
  }

  async resume(id: string): Promise<void> {
    await this.#update(id, { status: "queued", error: null });
    await this.run();
  }

  /** Aborts any server checkpoint and restarts uploading the file from byte 0. */
  async restart(id: string): Promise<void> {
    const intent = this.intents.find((known) => known.id === id);
    if (!intent) {
      return;
    }
    try {
      await this.#abort(intent);
    } catch (error) {
      this.failures[intent.filename] = errorMessage(
        error,
        msg`Could not abort the previous upload`,
      );
      return;
    }
    await this.#update(id, { checkpoint: null, loaded: 0 });
    await this.resume(id);
  }

  /**
   * Returns true if `intent` can be removed. Completed files in an uncommitted bundle remain
   * locked until the bundle commits, since the server expects them.
   */
  isRemovable(intent: UploadIntent): boolean {
    return (
      intent.status !== "uploading" &&
      (intent.status !== "completed" || intent.bundleCommitted || !intent.sourceFileId)
    );
  }

  /** Removes an upload intent (and any waiting audio files if removing an uncommitted CUE sheet). */
  async remove(id: string): Promise<void> {
    const intent = this.intents.find((known) => known.id === id);
    if (!intent) {
      return;
    }
    if (intent.status !== "completed") {
      try {
        await this.#abort(intent);
      } catch (error) {
        this.failures[intent.filename] = errorMessage(
          error,
          msg`Could not abort the server upload`,
        );
        return;
      }
    }
    const gone = this.intents.filter(
      (known) =>
        known.id === id ||
        (intent.kind === "cueSheet" &&
          intent.status !== "completed" &&
          known.sourceId === intent.sourceId &&
          waitsForCueSheet(known)),
    );
    await this.#uploads.bulkDelete(gone.map((known) => known.id));
    this.intents = this.intents.filter((known) => !gone.includes(known));
    await this.commitUploaded();
  }

  async discardElsewhere(sourceFileId: string): Promise<void> {
    await abortUpload(this.#host.client, sourceFileId);
    this.elsewhere = this.elsewhere.filter((upload) => upload.sourceFileId !== sourceFileId);
  }

  async #abort({ checkpoint }: UploadIntent): Promise<void> {
    const created = checkpoint?.created;
    if (created && created.mode !== "existing") {
      await abortUpload(this.#host.client, created.sourceFileId);
    }
  }

  async #update(id: string, changes: Partial<UploadIntent>): Promise<void> {
    await this.#uploads.update(id, changes);
    this.intents = this.intents.map((intent) =>
      intent.id === id ? { ...intent, ...changes } : intent,
    );
  }
}

/** Serializes async executions and coalesces concurrent triggers into at most one trailing run. */
class Coalesced {
  readonly #work: () => Promise<void>;
  #current: Promise<void> | null = null;
  #again = false;

  constructor(work: () => Promise<void>) {
    this.#work = work;
  }

  /** Resolves when the currently active run finishes (or immediately if idle). */
  get current(): Promise<void> {
    return this.#current ?? Promise.resolve();
  }

  run(): Promise<void> {
    this.#again = true;
    return (this.#current ??= this.#loop());
  }

  async #loop(): Promise<void> {
    try {
      while (this.#again) {
        this.#again = false;
        await this.#work();
      }
    } finally {
      this.#current = null;
    }
  }
}

async function hasRoomFor(bytes: number): Promise<boolean> {
  const estimate = await navigator.storage?.estimate();
  if (!estimate?.quota) {
    return true;
  }
  return bytes <= Math.max(0, estimate.quota - (estimate.usage ?? 0)) * STORAGE_SHARE;
}
