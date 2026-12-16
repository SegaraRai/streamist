<script lang="ts">
  import { dev } from "$app/env";
  import { goto } from "$app/navigation";
  import {
    decodeCueSheet,
    detectCueSheetEncoding,
    parseCueSheet,
    resolveCueReference,
    uploadFormat,
    uploadKind,
    validateCueSheet,
    type CueAudioBinding,
    type CueSheetDecoding,
    type CueTextEncoding,
  } from "@streamist/core";
  import { msg, plural, t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";
  import { onMount } from "svelte";

  import {
    fixturesEnabled,
    getJob,
    getSystemReadiness,
    removeJob,
    retryJob,
    uuidV7,
  } from "#lib/api.ts";
  import { errorCodeMessage, errorMessage, LocalizedError, type UiMessage } from "#lib/i18n.ts";
  import { databaseFor, type UploadIntent } from "#lib/offline/db.ts";
  import PageIntro from "#lib/shell/PageIntro.svelte";
  import { useApp } from "#lib/state.svelte.ts";
  import ConfirmDialog from "#lib/ui/ConfirmDialog.svelte";
  import FileKindIcon from "#lib/ui/FileKindIcon.svelte";
  import CueEncodingDialog from "#lib/upload/CueEncodingDialog.svelte";
  import { JobRefreshLoop } from "#lib/upload/job-refresh.ts";
  import { groupUploadSelection } from "#lib/upload/upload-groups.ts";
  import {
    completedUploadHistoryUpdate,
    hiddenCompletedUploadCount,
    visibleUploadIntents,
  } from "#lib/upload/upload-history.ts";
  import {
    abortUpload,
    createUploadSourceId,
    listPendingUploads,
    uploadFile,
    type UploadCheckpoint,
    type UploadFileResult,
    type UploadProgress,
  } from "#lib/upload/upload.ts";
  import UploadDropZone from "#lib/upload/UploadDropZone.svelte";

  const app = useApp();
  const client = app.client;

  let dragging = $state(false);
  let progress = $state<Record<string, UploadProgress>>({});
  let failures = $state<Record<string, UiMessage>>({});
  let retrying = $state<Record<string, boolean>>({});
  let selectionError = $state<UiMessage | null>(null);
  let showAllCompletedUploads = $state(false);
  let intents = $state<UploadIntent[]>([]);
  const displayedIntents = $derived(visibleUploadIntents(intents, showAllCompletedUploads));
  const hiddenCompletedUploads = $derived(hiddenCompletedUploadCount(intents));
  let serverPending = $state<Awaited<ReturnType<typeof listPendingUploads>>>([]);
  let jobDetails = $state<Record<string, Awaited<ReturnType<typeof getJob>> | undefined>>({});
  let loadingJobDetails = $state<Record<string, boolean>>({});
  let loadingMoreJobs = $state(false);
  let reconciledUserId = $state<string | null>(null);
  let mediaTransformAvailable = $state(fixturesEnabled);
  let readinessMessage = $state<UiMessage | null>(null);
  // Converting on this computer needs nothing of the server's.
  const canImport = $derived(mediaTransformAvailable || app.imports.convertsLocally);

  let reconcilingBundles = false;
  const controllers = new Map<string, AbortController>();

  onMount(() => {
    if (dev && import.meta.env.VITE_USE_FIXTURES === "true") {
      void import("#fixtures").then(({ fixtureUploadIntents }) => {
        intents = fixtureUploadIntents;
      });
    }
  });

  function statusLabel(status: string): string {
    switch (status) {
      case "queued":
        return $t`Queued`;
      case "hashing":
        return $t`Checking file`;
      case "uploading":
        return $t`Uploading`;
      case "completing":
        return $t`Finalizing`;
      case "paused":
        return $t`Paused`;
      case "pending":
        return $t`Waiting`;
      case "running":
        return $t`Processing`;
      case "completed":
      case "succeeded":
        return $t`Completed`;
      case "partially_succeeded":
        return $t`Partly completed`;
      case "skipped":
        return $t`Skipped`;
      case "cancelled":
        return $t`Cancelled`;
      case "failed":
      default:
        return $t`Failed`;
    }
  }

  type UploadKind = UploadIntent["kind"];

  function formatJobDate(value: string): string | null {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date.toLocaleString(app.user?.locale);
  }

  function cloneCheckpoint(
    checkpoint: UploadCheckpoint | null | undefined,
  ): UploadCheckpoint | undefined {
    return checkpoint ? JSON.parse(JSON.stringify(checkpoint)) : undefined;
  }

  async function refreshIntents() {
    if (app.user) {
      intents = (
        await databaseFor(client, app.user.id).uploads.orderBy("createdAt").toArray()
      ).toReversed();
    }
  }

  $effect(() => {
    if (app.user && reconciledUserId !== app.user.id) {
      reconciledUserId = app.user.id;
      void reconcilePending();
    }
  });

  $effect(() => {
    if (!app.user || fixturesEnabled) {
      return;
    }
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refresh = async () => {
      try {
        const readiness = await getSystemReadiness(client);
        if (stopped) {
          return;
        }
        mediaTransformAvailable = readiness.capabilities.mediaTransform.available;
        readinessMessage = readiness.capabilities.mediaTransform.message;
        if (canImport) {
          void reconcileStagedBundles();
        }
      } catch {
        if (!stopped) {
          mediaTransformAvailable = false;
          readinessMessage = msg`Media processing status could not be confirmed.`;
        }
      }
      if (!stopped) {
        timer = setTimeout(refresh, mediaTransformAvailable ? 30_000 : 5_000);
      }
    };
    void refresh();
    return () => {
      stopped = true;
      if (timer) {
        clearTimeout(timer);
      }
    };
  });

  $effect(() => {
    if (!app.user) {
      return;
    }
    const loop = new JobRefreshLoop(
      async () => {
        await app.refreshJobs();
        await refreshOpenJobDetails();
        return {
          active: app.library.jobs.some(
            ({ status }) => status === "queued" || status === "running",
          ),
        };
      },
      {
        isPaused: () => document.hidden || !navigator.onLine,
      },
    );
    const wake = () => loop.wake();
    document.addEventListener("visibilitychange", wake);
    window.addEventListener("online", wake);
    loop.start();
    return () => {
      loop.stop();
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("online", wake);
    };
  });

  async function reconcilePending() {
    if (!app.user) {
      return;
    }
    const db = databaseFor(client, app.user.id);
    // Completed entries are metadata-only history. Also release Blobs retained
    // by clients that completed uploads before this cleanup existed.
    await db.uploads.where("status").equals("completed").modify({
      file: null,
      checkpoint: null,
    });
    const [local, pending] = await Promise.all([
      db.uploads
        .orderBy("createdAt")
        .toArray()
        .then((items) => items.toReversed()),
      listPendingUploads(client),
    ]);
    const localSourceFiles = new Set<string>();
    for (const intent of local) {
      const created = intent.checkpoint?.created;
      if (!created || created.mode === "existing") {
        continue;
      }
      localSourceFiles.add(created.sourceFileId);
      const remote = pending.find(({ sourceFileId }) => sourceFileId === created.sourceFileId);
      if (!remote) {
        if (intent.status !== "completed") {
          await db.uploads.update(intent.id, {
            status: "failed",
            error: msg`The server no longer has this pending upload. Restart it.`,
            checkpoint: null,
          });
        }
        continue;
      }
      if (created.mode === "multipart" && remote.mode === "multipart") {
        await db.uploads.update(intent.id, {
          checkpoint: {
            ...cloneCheckpoint(intent.checkpoint)!,
            completedParts: remote.checkpointedParts,
          },
          loaded: remote.checkpointedParts.reduce((sum, part) => sum + part.byteSize, 0),
        });
      }
    }
    serverPending = pending.filter(({ sourceFileId }) => !localSourceFiles.has(sourceFileId));
    await refreshIntents();
  }

  async function reconcileStagedBundles() {
    if (!app.user || reconcilingBundles || !canImport) {
      return;
    }
    reconcilingBundles = true;
    try {
      const db = databaseFor(client, app.user.id);
      const all = await db.uploads.toArray();
      const sourceIds = new Set(
        all
          .filter(
            (intent) =>
              intent.status === "completed" &&
              !intent.bundleCommitted &&
              intent.sourceId &&
              intent.sourceFileId,
          )
          .map((intent) => intent.sourceId!),
      );
      let committedAny = false;
      for (const sourceId of sourceIds) {
        const group = all.filter((intent) => intent.sourceId === sourceId);
        if (
          group.length === 0 ||
          group.some((intent) => intent.status !== "completed" || !intent.sourceFileId) ||
          !group.some((intent) => intent.kind === "audio")
        ) {
          continue;
        }
        await app.imports.commit(
          sourceId,
          group.map((intent) => intent.sourceFileId!),
        );
        await db.uploads
          .where("id")
          .anyOf(group.map(({ id }) => id))
          .modify({
            bundleCommitted: true,
          });
        committedAny = true;
      }
      if (committedAny) {
        await Promise.all([app.sync(), app.refreshJobs()]);
        await refreshIntents();
      }
    } catch (error) {
      selectionError = errorMessage(error, msg`Import commit failed`);
    } finally {
      reconcilingBundles = false;
    }
  }

  async function abortCheckpoint(intent: UploadIntent) {
    const created = intent.checkpoint?.created;
    if (created && created.mode !== "existing") {
      await abortUpload(client, created.sourceFileId);
    }
  }

  async function runIntent(
    intent: UploadIntent,
    restart = false,
  ): Promise<UploadFileResult | null> {
    if (!app.user || controllers.has(intent.id)) {
      return null;
    }
    const localFile = intent.file;
    if (!localFile) {
      await databaseFor(client, app.user.id).uploads.update(intent.id, {
        status: "failed",
        error: msg`The local file is no longer available. Remove this entry and select the file again.`,
        checkpoint: null,
      });
      await refreshIntents();
      return null;
    }
    if (restart) {
      try {
        await abortCheckpoint(intent);
      } catch (error) {
        failures[intent.filename] = errorMessage(error, msg`Could not abort the previous upload`);
        return null;
      }
    }
    const controller = new AbortController();
    controllers.set(intent.id, controller);
    const db = databaseFor(client, app.user.id);
    await db.uploads.update(intent.id, {
      status: "uploading",
      error: null,
      ...(restart ? { checkpoint: null } : {}),
    });
    await refreshIntents();
    let result: UploadFileResult | null = null;
    try {
      const file = new File([localFile], intent.filename, { type: intent.mediaType });
      result = await uploadFile(
        client,
        file,
        async (next) => {
          progress[intent.id] = next;
          await db.uploads.update(intent.id, { loaded: next.loaded, total: next.total });
        },
        controller.signal,
        {
          sourceId: intent.sourceId ?? undefined,
          kind: intent.kind,
          cueBinding: intent.cueBinding ?? undefined,
          textEncoding: intent.textEncoding ?? undefined,
          resume: restart ? undefined : cloneCheckpoint(intent.checkpoint),
          onCheckpoint: async (checkpoint) => {
            await db.uploads.update(intent.id, { checkpoint: cloneCheckpoint(checkpoint) });
          },
        },
      );
      if (intent.kind === "audio" || intent.kind === "image") {
        await app.imports.handOver(result.sourceFileId, file);
      }
      await db.uploads.update(intent.id, {
        ...completedUploadHistoryUpdate(intent.total),
        sourceId: result.sourceId,
        sourceFileId: result.sourceFileId,
        bundleCommitted: false,
      });
      delete progress[intent.id];
      try {
        await app.sync();
      } catch (error) {
        // The object and upload record are already complete. A library refresh
        // failure must not downgrade the upload or require the released Blob.
        failures[intent.filename] = errorMessage(error, msg`Sync failed`);
      }
    } catch (error) {
      const paused = controller.signal.aborted;
      await db.uploads.update(intent.id, {
        status: paused ? "paused" : "failed",
        error: paused ? null : errorMessage(error, msg`Upload failed`),
      });
    } finally {
      delete progress[intent.id];
      controllers.delete(intent.id);
      await refreshIntents();
    }
    return result;
  }

  async function enqueue(
    file: File,
    sourceId?: string,
    kind?: UploadKind,
    cueBinding?: CueAudioBinding,
    textEncoding?: CueTextEncoding,
  ): Promise<UploadFileResult | null> {
    const locale = app.user?.locale;
    if (!app.user) {
      throw new LocalizedError(msg`Sign in before uploading`);
    }
    const estimate = await navigator.storage?.estimate();
    const remaining = Math.max(0, (estimate?.quota ?? 0) - (estimate?.usage ?? 0));
    if (estimate?.quota && file.size > remaining * 0.8) {
      throw new LocalizedError(msg`Not enough browser storage to persist this upload for resume`);
    }
    if ((kind ?? uploadKind(file)) === "supplemental" && file.size > 1024 * 1024) {
      throw new LocalizedError(msg`Supplemental files must be 1 MB or smaller`);
    }
    const intent: UploadIntent = {
      id: uuidV7(),
      filename: file.name,
      mediaType: uploadFormat(file).mediaType,
      file,
      status: "queued",
      loaded: 0,
      total: file.size,
      error: null,
      sourceId: sourceId ?? null,
      sourceFileId: null,
      bundleCommitted: false,
      kind: kind ?? uploadKind(file),
      cueBinding: cueBinding ?? null,
      textEncoding: textEncoding ?? null,
      checkpoint: null,
      createdAt: new Date().toISOString(),
    };
    await databaseFor(client, app.user.id).uploads.put(intent);
    await refreshIntents();
    return runIntent(intent);
  }

  async function cancelIntent(id: string) {
    controllers.get(id)?.abort();
    if (app.user) {
      await databaseFor(client, app.user.id).uploads.update(id, { status: "paused" });
      await refreshIntents();
    }
  }

  async function removeIntent(id: string) {
    if (!app.user) {
      return;
    }
    controllers.get(id)?.abort();
    const intent = await databaseFor(client, app.user.id).uploads.get(id);
    if (intent && intent.status !== "completed") {
      try {
        await abortCheckpoint(intent);
      } catch (error) {
        failures[intent.filename] = errorMessage(error, msg`Could not abort the server upload`);
        return;
      }
    }
    await databaseFor(client, app.user.id).uploads.delete(id);
    await refreshIntents();
  }

  async function removeServerPending(sourceFileId: string) {
    await abortUpload(client, sourceFileId);
    serverPending = serverPending.filter((upload) => upload.sourceFileId !== sourceFileId);
  }

  async function accept(files: FileList | File[]) {
    selectionError = null;
    if (!canImport) {
      selectionError = readinessMessage ?? msg`Media processing is temporarily unavailable.`;
      return;
    }
    try {
      const groups = groupUploadSelection([...files]);
      if (!groups.length) {
        throw new LocalizedError(msg`Select at least one audio file with artwork and notes.`);
      }
      for (const group of groups) {
        await processSelection(group);
      }
    } catch (error) {
      selectionError = errorMessage(error, msg`Upload failed`);
    }
  }

  async function processSelection(files: FileList | File[]) {
    const pending = [...files];
    const cuePlans: Array<{
      cueFile: File;
      textEncoding: CueTextEncoding;
      sourceId: string;
      companionFiles: File[];
      audioFiles: Array<{
        file: File;
        cueFileIndex: number;
        cueFileName: string;
      }>;
    }> = [];
    const claimed = new Set<File>();
    for (const cueFile of pending.filter((file) => uploadKind(file) === "cueSheet")) {
      const bytes = await cueFile.arrayBuffer();
      const decoding = detectCueSheetEncoding(bytes);
      const textEncoding = decoding.confident
        ? decoding.encoding
        : await chooseCueEncoding(cueFile.name, decoding);
      if (!textEncoding) {
        throw new LocalizedError(msg`Import cancelled`);
      }
      const cue = parseCueSheet(decodeCueSheet(bytes, textEncoding));
      validateCueSheet(cue);
      const sourceId = createUploadSourceId();
      const audioFiles: Array<{
        file: File;
        cueFileIndex: number;
        cueFileName: string;
      }> = [];
      claimed.add(cueFile);
      for (const [cueFileIndex, section] of cue.files.entries()) {
        const resolution = resolveCueReference(
          section.filename,
          pending.filter((file) => !claimed.has(file)),
        );
        if (resolution.status === "missing") {
          throw new LocalizedError(msg`CUE references an unselected file: ${section.filename}`);
        }
        if (resolution.status === "ambiguous") {
          throw new LocalizedError(
            msg`More than one selected file could replace the CUE reference “${section.filename}”: ${resolution.candidates.map((file) => file.name).join(", ")}`,
          );
        }
        const audio = resolution.file;
        audioFiles.push({ file: audio, cueFileIndex, cueFileName: section.filename });
        claimed.add(audio);
      }
      cuePlans.push({ cueFile, textEncoding, sourceId, companionFiles: [], audioFiles });
    }
    let ordinaryFiles = pending.filter((file) => !claimed.has(file));
    if (cuePlans.length === 1) {
      const companions = ordinaryFiles.filter((file) => uploadKind(file) !== "audio");
      cuePlans[0]!.companionFiles.push(...companions);
      ordinaryFiles = ordinaryFiles.filter((file) => !companions.includes(file));
    }
    claimed.clear();
    pending.length = 0;

    for (const plan of cuePlans) {
      try {
        const completed: UploadFileResult[] = [];
        const cueUpload = await enqueue(
          plan.cueFile,
          plan.sourceId,
          "cueSheet",
          undefined,
          plan.textEncoding,
        );
        if (!cueUpload) {
          throw new LocalizedError(msg`Upload did not complete`);
        }
        completed.push(cueUpload);
        const companions = plan.companionFiles.toSorted(
          (left, right) =>
            Number(uploadKind(right) === "image") - Number(uploadKind(left) === "image"),
        );
        for (const companion of companions) {
          const result = await enqueue(companion, plan.sourceId, uploadKind(companion));
          if (!result) {
            throw new LocalizedError(msg`Upload did not complete`);
          }
          completed.push(result);
        }
        for (const audio of plan.audioFiles) {
          const result = await enqueue(audio.file, plan.sourceId, "audio", {
            cueSheetSourceFileId: cueUpload.sourceFileId,
            cueFileIndex: audio.cueFileIndex,
            cueFileName: audio.cueFileName,
          });
          if (!result) {
            throw new LocalizedError(msg`Upload did not complete`);
          }
          completed.push(result);
        }
        await app.imports.commit(
          plan.sourceId,
          completed.map(({ sourceFileId }) => sourceFileId),
        );
        await databaseFor(client, app.user!.id)
          .uploads.filter((intent) => intent.sourceId === plan.sourceId)
          .modify({ bundleCommitted: true });
        await Promise.all([app.sync(), app.refreshJobs()]);
      } catch (error) {
        failures[plan.cueFile.name] = errorMessage(error, msg`Upload failed`);
      }
    }
    const ordinarySourceId = ordinaryFiles.length > 0 ? createUploadSourceId() : undefined;
    const priority: Record<UploadKind, number> = {
      image: 0,
      supplemental: 1,
      cueSheet: 2,
      audio: 3,
    };
    if (ordinaryFiles.length > 0) {
      if (!ordinaryFiles.some((file) => uploadKind(file) === "audio")) {
        throw new LocalizedError(msg`Select at least one audio file with artwork and notes.`);
      }
      const completed: UploadFileResult[] = [];
      for (const file of ordinaryFiles.toSorted(
        (left, right) => priority[uploadKind(left)] - priority[uploadKind(right)],
      )) {
        const result = await enqueue(file, ordinarySourceId, uploadKind(file));
        if (!result) {
          throw new LocalizedError(msg`Upload did not complete`);
        }
        completed.push(result);
      }
      await app.imports.commit(
        ordinarySourceId!,
        completed.map(({ sourceFileId }) => sourceFileId),
      );
      await databaseFor(client, app.user!.id)
        .uploads.filter((intent) => intent.sourceId === ordinarySourceId)
        .modify({ bundleCommitted: true });
      await Promise.all([app.sync(), app.refreshJobs()]);
    }
  }

  let cueEncodingDialog = $state<HTMLDialogElement>();
  let cueEncodingRequest = $state<{
    filename: string;
    decoding: CueSheetDecoding;
    resolve: (encoding: CueTextEncoding | null) => void;
  } | null>(null);

  /** Asks which encoding a CUE sheet is in when detection could not tell. */
  function chooseCueEncoding(
    filename: string,
    decoding: CueSheetDecoding,
  ): Promise<CueTextEncoding | null> {
    return new Promise((resolve) => {
      cueEncodingRequest = { filename, decoding, resolve };
    });
  }

  $effect(() => {
    if (cueEncodingRequest && cueEncodingDialog && !cueEncodingDialog.open) {
      cueEncodingDialog.showModal();
    }
  });

  let removeDialog = $state<HTMLDialogElement>();
  let pendingRemoveId = $state<string | null>(null);

  /** Removes a finished job from the history; a job with failed files asks first. */
  function askToRemove(job: (typeof app.library.jobs)[number]) {
    if (job.status === "failed" || job.status === "partially_succeeded") {
      pendingRemoveId = job.id;
      removeDialog?.showModal();
    } else {
      void remove(job.id);
    }
  }

  async function remove(jobId: string | null = pendingRemoveId) {
    pendingRemoveId = null;
    if (!jobId) {
      return;
    }
    const filename = app.library.jobs.find((job) => job.id === jobId)?.filename ?? "";
    retrying[jobId] = true;
    try {
      await removeJob(client, jobId);
      delete failures[filename];
      delete jobDetails[jobId];
      await app.refreshJobs();
    } catch (error) {
      failures[filename] = errorMessage(error, msg`Could not remove the import`);
    } finally {
      retrying[jobId] = false;
    }
  }

  async function retry(jobId: string) {
    const filename = app.library.jobs.find((job) => job.id === jobId)?.filename ?? "";
    retrying[jobId] = true;
    try {
      await retryJob(client, jobId);
      await app.imports.resume(jobId);
      delete failures[filename];
      await app.refreshJobs();
      if (jobDetails[jobId]) {
        jobDetails[jobId] = await getJob(client, jobId);
      }
    } catch (error) {
      failures[filename] = errorMessage(error, msg`Retry failed`);
    } finally {
      retrying[jobId] = false;
    }
  }

  async function refreshOpenJobDetails() {
    const openJobIds = Object.keys(jobDetails);
    if (!openJobIds.length) {
      return;
    }
    const refreshed = await Promise.allSettled(openJobIds.map((jobId) => getJob(client, jobId)));
    for (const [index, result] of refreshed.entries()) {
      const jobId = openJobIds[index];
      if (jobId && result.status === "fulfilled" && jobId in jobDetails) {
        jobDetails[jobId] = result.value;
      }
    }
  }

  async function toggleJobDetails(jobId: string) {
    if (jobDetails[jobId]) {
      delete jobDetails[jobId];
      return;
    }
    loadingJobDetails[jobId] = true;
    try {
      const detail = await getJob(client, jobId);
      if (loadingJobDetails[jobId]) {
        jobDetails[jobId] = detail;
      }
    } catch (error) {
      const filename = app.library.jobs.find((job) => job.id === jobId)?.filename ?? "";
      failures[filename] = errorMessage(error, msg`Unable to load jobs`);
    } finally {
      delete loadingJobDetails[jobId];
    }
  }

  async function loadOlderJobs() {
    loadingMoreJobs = true;
    try {
      await app.loadMoreJobs();
    } catch (error) {
      selectionError = errorMessage(error, msg`Unable to load jobs`);
    } finally {
      loadingMoreJobs = false;
    }
  }
  $effect(() => {
    if (app.activeProfile?.kind === "managed") {
      void goto(client.href("/"));
    }
  });
</script>

<svelte:head><title>{$t`Import music`} · Streamist</title></svelte:head>

<div {...style("page-container")}>
  <PageIntro
    title={$t`Import music`}
    description={$t`Select files together or choose a folder to import each album directory separately.`}
  />
  <UploadDropZone
    bind:dragging
    disabled={!canImport}
    onfiles={(files) => {
      app.imports.uploading(() => accept(files));
    }}
  />
  {#if !canImport}
    <div
      {...style("mt-4 p-4 text-muted bg-raised rounded-xl border border-line select-text")}
      role="status"
    >
      <strong {...style("text-ink")}>
        {$t`Media processing is temporarily unavailable`}
      </strong>
      <p {...style("mt-1")}>
        {readinessMessage
          ? typeof readinessMessage === "string"
            ? readinessMessage
            : $t(readinessMessage)
          : $t`A deployment is still completing. This page will enable automatically when it is ready.`}
      </p>
    </div>
  {/if}
  {#if selectionError}
    <div
      {...style(
        "grid mt-4 p-4 grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-3 bg-danger/8 rounded-ui-md border border-danger/40 select-text",
      )}
      role="alert"
      aria-live="assertive"
    >
      <span {...style("upload-kind-icon")} aria-hidden="true">
        <span {...style("icon-lucide--circle-alert text-xl")}></span>
      </span>
      <div>
        <strong>
          {$t`Something went wrong`}
        </strong>
        <p {...style("mt-1 mb-1.5 text-ink")}>
          {typeof selectionError === "string" ? selectionError : $t(selectionError)}
        </p>
        <small {...style("text-muted")}>
          {$t`Select the CUE sheet and every audio file it references in the same file picker.`}
        </small>
      </div>
      <button
        {...style("button-icon")}
        type="button"
        aria-label={$t`Close`}
        onclick={() => (selectionError = null)}
      >
        <span {...style("icon-lucide--x")} aria-hidden="true"></span>
      </button>
    </div>
  {/if}
  {#if intents.length}
    <section {...style("mt-15")}>
      <header {...style("upload-section-header")}>
        <h2>
          {$t`Upload queue`}
        </h2>
      </header>
      <div {...style("border-line border-t")} aria-live="polite">
        {#each displayedIntents as intent}
          {@const active = ["hashing", "uploading", "completing"].includes(intent.status)}
          {@const percent = Math.round(
            ((progress[intent.id]?.loaded ?? intent.loaded) / Math.max(1, intent.total)) * 100,
          )}
          <article {...style("upload-item-row")}>
            <span {...style("upload-kind-icon")}>
              <FileKindIcon kind={intent.kind} />
            </span>
            <div {...style("select-text upload-item-copy")}>
              <strong>
                {intent.filename}
              </strong>
              <span {...style("flex max-w-72 justify-between gap-4 upload-item-meta")}>
                {statusLabel(progress[intent.id]?.phase ?? intent.status)}
                {#if percent < 100}
                  <span {...style("tabular-nums")}>{percent}%</span>
                {/if}
              </span>
              {#if intent.status === "uploading"}
                <div
                  {...style("overflow-hidden h-0.75 w-full max-w-72 bg-raised rounded", {
                    "before:":
                      "block h-full w-(--progress) bg-accent transition-[width] duration-300",
                    "--progress": `${((progress[intent.id]?.loaded ?? intent.loaded) / Math.max(1, intent.total)) * 100}%`,
                  })}
                  role="progressbar"
                  aria-label={$t`Processing ${intent.filename}`}
                  aria-valuemin="0"
                  aria-valuemax="100"
                  aria-valuenow={Math.round(
                    ((progress[intent.id]?.loaded ?? intent.loaded) / Math.max(1, intent.total)) *
                      100,
                  )}
                ></div>
              {/if}
              {#if intent.error}
                <small {...style("text-danger select-text")}>
                  {typeof intent.error === "string" ? intent.error : $t(intent.error)}
                </small>
              {/if}
            </div>
            <!-- Each button keeps its place whatever the upload does, so a double click on
                 Pause lands on Resume and never on Remove. -->
            {#if intent.status === "completed"}
              <span {...style("size-9 flex-none")}></span>
              <span {...style("size-9 flex-none")}></span>
            {:else}
              {#if active}
                <button
                  {...style("button-icon")}
                  type="button"
                  aria-label={$t`Pause ${intent.filename}`}
                  disabled={intent.status !== "uploading"}
                  onclick={() => {
                    void cancelIntent(intent.id);
                  }}
                >
                  <span {...style("icon-lucide--pause text-lg")}></span>
                </button>
              {:else}
                <button
                  {...style("button-icon")}
                  type="button"
                  aria-label={$t`Resume ${intent.filename}`}
                  onclick={() => {
                    void app.imports.uploading(() => runIntent(intent));
                  }}
                >
                  <span {...style("icon-lucide--play text-lg")}></span>
                </button>
              {/if}
              <button
                {...style("button-icon")}
                type="button"
                aria-label={$t`Restart ${intent.filename}`}
                disabled={active}
                onclick={() => {
                  void app.imports.uploading(() => runIntent(intent, true));
                }}
              >
                <span {...style("icon-lucide--rotate-ccw text-lg")}></span>
              </button>
            {/if}
            <button
              {...style("button-icon")}
              type="button"
              aria-label={$t`Remove ${intent.filename}`}
              disabled={active}
              onclick={() => {
                void removeIntent(intent.id);
              }}
            >
              <span {...style("icon-lucide--trash-2 text-lg")}></span>
            </button>
          </article>
        {/each}
      </div>
      {#if hiddenCompletedUploads > 0 || showAllCompletedUploads}
        <button
          {...style("mt-5 button-secondary")}
          type="button"
          aria-expanded={showAllCompletedUploads}
          onclick={() => {
            showAllCompletedUploads = !showAllCompletedUploads;
          }}
        >
          {showAllCompletedUploads
            ? $t`Hide older completed uploads`
            : $plural(hiddenCompletedUploads, {
                one: "Show # older completed upload",
                other: "Show # older completed uploads",
              })}
        </button>
      {/if}
    </section>
  {/if}
  {#if serverPending.length}
    <section {...style("mt-15")}>
      <header {...style("upload-section-header")}>
        <h2>
          {$t`Interrupted uploads`}
        </h2>
      </header>
      <p {...style("text-muted")}>
        {$t`Select the original files again to continue, or discard these items.`}
      </p>
      <div {...style("border-line border-t")}>
        {#each serverPending as pending}
          <article {...style("upload-item-row")}>
            <span {...style("upload-kind-icon")}>
              <span {...style("icon-lucide--file-audio text-lg")}></span>
            </span>
            <div {...style("upload-item-copy")}>
              <strong>
                {pending.filename}
              </strong>
              <span {...style("upload-item-meta")}>
                {$t`Original file required to continue`}
              </span>
            </div>
            <button
              {...style("button-icon")}
              type="button"
              aria-label={$t`Discard ${pending.filename}`}
              onclick={() => {
                void removeServerPending(pending.sourceFileId);
              }}
            >
              <span {...style("icon-lucide--trash-2 text-lg")}></span>
            </button>
          </article>
        {/each}
      </div>
    </section>
  {/if}
  {#if Object.keys(failures).length}
    <div {...style("border-line border-t")} aria-live="polite">
      {#each Object.entries(failures) as [filename, message]}
        <article {...style("upload-item-row")}>
          <span {...style("upload-kind-icon")}>
            <span {...style("icon-lucide--circle-alert text-xl")}></span>
          </span>
          <div {...style("upload-item-copy")}>
            <strong>
              {filename || $t`Import jobs`}
            </strong>
            <span {...style("upload-item-meta")}>
              {typeof message === "string" ? message : $t(message)}
            </span>
          </div>
        </article>
      {/each}
    </div>
  {/if}
  <section {...style("mt-15")}>
    <header {...style("upload-section-header")}>
      <h2>
        {$t`Import jobs`}
      </h2>
    </header>
    <div {...style("border-line border-t")} aria-live="polite">
      {#each app.library.jobs as job}
        {@const jobDate = formatJobDate(job.createdAt)}
        <!-- The row opens and closes its details for a pointer; the chevron does it for the
             keyboard. Its text and buttons keep their own clicks, so text can be selected. -->
        <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
        <article
          {...style(
            "cursor-pointer upload-item-row",
            !!jobDetails[job.id] && "border-b-transparent",
          )}
          onclick={(event) => {
            if ((event.target as Element).closest("button, [data-row-text]")) {
              return;
            }
            void toggleJobDetails(job.id);
          }}
        >
          <span
            {...style(
              "grid size-10 flex-none place-items-center text-pending bg-raised rounded-full",
              "data-[status=failed]:text-danger data-[status=partially\\_succeeded]:text-danger data-[status=succeeded]:text-accent-text",
            )}
            data-status={job.status}
          >
            {#if job.status === "running"}
              <span {...style("icon-lucide--loader-circle text-xl animate-spin")}></span>
            {:else if job.status === "succeeded"}
              <span {...style("icon-lucide--check text-xl")}></span>
            {:else if job.status === "failed" || job.status === "partially_succeeded"}
              <span {...style("icon-lucide--circle-alert text-xl")}></span>
            {:else}
              <span {...style("icon-lucide--file-audio text-xl")}></span>
            {/if}
          </span>
          <!-- Only the words keep their clicks; the space around them opens the row too. -->
          <div {...style("justify-items-start upload-item-copy")}>
            <strong {...style("cursor-auto select-text")} data-row-text>
              {job.filename}
              {#if job.otherFiles}
                <span {...style("font-normal text-muted")}>
                  {$plural(job.otherFiles, { one: "and # more file", other: "and # more files" })}
                </span>
              {/if}
            </strong>
            {#if jobDate}
              <span {...style("cursor-auto select-text upload-item-meta")} data-row-text>
                {jobDate}
              </span>
            {/if}
            {#if job.status === "running"}
              <div
                {...style("overflow-hidden h-0.75 w-full max-w-72 bg-raised rounded", {
                  "before:":
                    "block h-full w-(--progress) bg-accent transition-[width] duration-300",
                  "--progress": `${job.progress}%`,
                })}
                role="progressbar"
                aria-label={$t`Processing ${job.filename}`}
                aria-valuemin="0"
                aria-valuemax="100"
                aria-valuenow={job.progress}
              ></div>
            {/if}
          </div>
          <span
            data-row-text
            {...style(
              "flex-none text-muted cursor-auto select-text max-sm:hidden",
              "data-[status=failed]:text-danger data-[status=partially\\_succeeded]:text-danger data-[status=running]:text-pending data-[status=succeeded]:text-accent-text",
            )}
            data-status={job.status}
          >
            {statusLabel(job.status)}
          </span>
          <!-- Fixed places, as in the upload queue: Remove never moves under the pointer. -->
          {#if job.status === "failed" || job.status === "partially_succeeded"}
            <button
              {...style("button-icon")}
              type="button"
              aria-label={$t`Retry ${job.filename}`}
              disabled={retrying[job.id]}
              onclick={() => {
                void retry(job.id);
              }}
            >
              <span
                {...style("icon-lucide--rotate-ccw text-lg aria-busy:animate-spin")}
                aria-busy={retrying[job.id]}
              ></span>
            </button>
          {:else}
            <span {...style("size-9 flex-none")}></span>
          {/if}
          <button
            {...style("button-icon")}
            type="button"
            aria-label={$t`Remove ${job.filename} from the history`}
            disabled={retrying[job.id] || job.status === "queued" || job.status === "running"}
            onclick={() => {
              askToRemove(job);
            }}
          >
            <span {...style("icon-lucide--trash-2 text-lg")}></span>
          </button>
          <button
            {...style("button-icon")}
            type="button"
            disabled={loadingJobDetails[job.id]}
            aria-label={jobDetails[job.id] ? $t`Hide details` : $t`Show details`}
            aria-expanded={Boolean(jobDetails[job.id])}
            aria-controls={`job-details-${job.id}`}
            onclick={() => {
              void toggleJobDetails(job.id);
            }}
          >
            <span
              {...style(
                "icon-lucide--chevron-down text-lg transition-transform data-[open=true]:rotate-180",
              )}
              data-open={Boolean(jobDetails[job.id])}
            ></span>
          </button>
        </article>
        {#if jobDetails[job.id]}
          {@const detail = jobDetails[job.id]!}
          <ul
            {...style("grid -mt-4 py-2 pr-3 pl-14 border-line border-b select-text max-sm:pl-0")}
            id={`job-details-${job.id}`}
            aria-label={$t`Files of ${job.filename}`}
          >
            {#each detail.files as file}
              <li {...style("flex min-h-12 py-1.5 items-center gap-3 text-sm")}>
                <FileKindIcon kind={file.kind} />
                <div {...style("grid min-w-0 flex-1")}>
                  <span {...style("truncate")}>
                    {file.filename}
                  </span>
                  {#if file.skippedPictures}
                    <small {...style("text-muted")}>
                      {$plural(file.skippedPictures, {
                        one: "# more embedded picture was not imported",
                        other: "# more embedded pictures were not imported",
                      })}
                    </small>
                  {/if}
                  {#if file.failure}
                    <small {...style("text-danger")}>
                      {$t(errorCodeMessage(file.failure.code))}
                    </small>
                  {/if}
                </div>
                <!-- Only what still differs from the job is said. -->
                {#if job.status !== "succeeded" || file.status !== "succeeded"}
                  <span
                    {...style(
                      "flex-none text-muted text-xs",
                      "data-[status=failed]:text-danger data-[status=pending]:text-pending data-[status=running]:text-pending data-[status=succeeded]:text-accent-text",
                    )}
                    data-status={file.status}
                  >
                    {statusLabel(file.status)}
                  </span>
                {/if}
              </li>
            {/each}
          </ul>
        {/if}
      {:else}
        <p {...style("py-6 text-muted")}>
          {$t`Imports you start appear here.`}
        </p>
      {/each}
    </div>
    {#if app.jobsHaveMore}
      <button
        {...style("mt-5 button-secondary")}
        type="button"
        disabled={loadingMoreJobs}
        onclick={() => {
          void loadOlderJobs();
        }}
      >
        {$t`Load older jobs`}
      </button>
    {/if}
  </section>
</div>

{#if cueEncodingRequest}
  {#key cueEncodingRequest}
    <CueEncodingDialog
      bind:element={cueEncodingDialog}
      filename={cueEncodingRequest.filename}
      decoding={cueEncodingRequest.decoding}
      onchoose={(encoding) => {
        cueEncodingRequest?.resolve(encoding);
        cueEncodingRequest = null;
      }}
    />
  {/key}
{/if}

<ConfirmDialog
  bind:element={removeDialog}
  labelledby="remove-job-title"
  title={$t`Remove this import from the history?`}
  message={$t`The files that could not be imported are deleted from the server. Files already in your library are kept.`}
  confirmLabel={$t`Remove`}
  danger
  onconfirm={() => remove()}
/>
