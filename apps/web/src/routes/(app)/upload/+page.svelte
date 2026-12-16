<script lang="ts">
  import { dev } from "$app/env";
  import { goto } from "$app/navigation";
  import {
    decodeCueSheet,
    detectCueSheetEncoding,
    parseCueSheet,
    resolveCueReference,
    uploadKind,
    validateCueSheet,
    type CueSheetDecoding,
    type CueTextEncoding,
  } from "@streamist/core";
  import { msg, plural, t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";
  import { onMount } from "svelte";

  import {
    convertJobInCloud,
    fixturesEnabled,
    getJob,
    getSystemReadiness,
    removeJob,
    retryJob,
  } from "#lib/api.ts";
  import { errorCodeMessage, errorMessage, LocalizedError, type UiMessage } from "#lib/i18n.ts";
  import PageIntro from "#lib/shell/PageIntro.svelte";
  import { useApp } from "#lib/state.svelte.ts";
  import type { Job } from "#lib/types.ts";
  import ConfirmDialog from "#lib/ui/ConfirmDialog.svelte";
  import FileKindIcon from "#lib/ui/FileKindIcon.svelte";
  import CueEncodingDialog from "#lib/upload/CueEncodingDialog.svelte";
  import { JobRefreshLoop } from "#lib/upload/job-refresh.ts";
  import { groupUploadSelection } from "#lib/upload/upload-groups.ts";
  import {
    completedUploadHistoryUpdate,
    hiddenCompletedUploadCount,
    hiddenWaitingUploadCount,
    visibleUploadIntents,
  } from "#lib/upload/upload-history.ts";
  import type { PlannedFile, PlannedImport } from "#lib/upload/upload-plan.ts";
  import { createUploadSourceId } from "#lib/upload/upload.ts";
  import UploadDropZone from "#lib/upload/UploadDropZone.svelte";

  const app = useApp();
  const client = app.client;

  let dragging = $state(false);
  const uploads = app.uploads;
  const progress = $derived(uploads.progress);
  const failures = $derived(uploads.failures);
  let retrying = $state<Record<string, boolean>>({});
  let selectionError = $state<UiMessage | null>(null);
  let showAllCompletedUploads = $state(false);
  const intents = $derived(uploads.intents);
  const displayedIntents = $derived(visibleUploadIntents(intents, showAllCompletedUploads));
  const hiddenCompletedUploads = $derived(hiddenCompletedUploadCount(intents));
  const hiddenWaitingUploads = $derived(hiddenWaitingUploadCount(intents));
  let jobDetails = $state<Record<string, Awaited<ReturnType<typeof getJob>> | undefined>>({});
  let loadingJobDetails = $state<Record<string, boolean>>({});
  let loadingMoreJobs = $state(false);
  let mediaTransformAvailable = $state(fixturesEnabled);
  let readinessMessage = $state<UiMessage | null>(null);
  // Converting on this computer needs nothing of the server's.
  const canImport = $derived(mediaTransformAvailable || app.imports.convertsLocally);

  onMount(() => {
    if (dev && import.meta.env.VITE_USE_FIXTURES === "true") {
      void import("#fixtures").then(({ fixtureUploadIntents }) => {
        uploads.intents = fixtureUploadIntents;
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

  /** What a job waits for, where that is not the server. */
  function jobStatusLabel(job: Job): string {
    if (job.convertsLocally && job.status === "queued") {
      return $t`Waiting for its computer`;
    }
    if (job.convertsLocally && job.status === "running") {
      return $t`Converting on a computer`;
    }
    return statusLabel(job.status);
  }

  const isUnfinished = (job: Job) => job.status === "queued" || job.status === "running";

  function formatJobDate(value: string): string | null {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date.toLocaleString(app.user?.locale);
  }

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

  async function accept(files: FileList | File[]) {
    selectionError = null;
    if (!canImport) {
      selectionError = readinessMessage ?? msg`Media processing is temporarily unavailable.`;
      return;
    }
    const planned: PlannedImport[] = [];
    try {
      const groups = groupUploadSelection([...files]);
      if (!groups.length) {
        throw new LocalizedError(msg`Select at least one audio file with artwork and notes.`);
      }
      for (const group of groups) {
        try {
          planned.push(...(await planSelection(group)));
        } catch (error) {
          // The other folders do not depend on this one.
          selectionError = errorMessage(error, msg`Upload failed`);
        }
      }
      await uploads.add(planned);
    } catch (error) {
      selectionError = errorMessage(error, msg`Upload failed`);
    }
  }

  /** Splits files that were chosen together into imports: one for each CUE sheet, and the rest. */
  async function planSelection(files: readonly File[]): Promise<PlannedImport[]> {
    const imports: PlannedImport[] = [];
    const claimed = new Set<File>();
    for (const cueFile of files.filter((file) => uploadKind(file) === "cueSheet")) {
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
      claimed.add(cueFile);
      const audio: PlannedFile[] = [];
      for (const [cueFileIndex, section] of cue.files.entries()) {
        const resolution = resolveCueReference(
          section.filename,
          files.filter((file) => !claimed.has(file)),
        );
        if (resolution.status === "missing") {
          throw new LocalizedError(msg`CUE references an unselected file: ${section.filename}`);
        }
        if (resolution.status === "ambiguous") {
          throw new LocalizedError(
            msg`More than one selected file could replace the CUE reference “${section.filename}”: ${resolution.candidates.map((file) => file.name).join(", ")}`,
          );
        }
        audio.push({
          file: resolution.file,
          kind: "audio",
          cueReference: {
            cueFileIndex,
            cueFileName: section.filename,
          },
        });
        claimed.add(resolution.file);
      }
      imports.push({
        sourceId: createUploadSourceId(),
        files: [
          {
            file: cueFile,
            kind: "cueSheet",
            textEncoding,
          },
          ...audio,
        ],
      });
    }
    const rest: PlannedFile[] = files
      .filter((file) => !claimed.has(file))
      .map((file) => ({
        file,
        kind: uploadKind(file),
      }));
    const [only] = imports;
    if (only && imports.length === 1) {
      // What lies beside a single CUE sheet belongs to it, and goes between it and its audio.
      const companions = rest.filter(({ kind }) => kind !== "audio");
      only.files.splice(1, 0, ...companions.toSorted(byPriority));
      rest.splice(0, rest.length, ...rest.filter(({ kind }) => kind === "audio"));
    }
    for (const { file, kind } of [...imports.flatMap((planned) => planned.files), ...rest]) {
      if (kind === "supplemental" && file.size > 1024 * 1024) {
        throw new LocalizedError(msg`Supplemental files must be 1 MB or smaller`);
      }
    }
    if (rest.length) {
      if (!rest.some(({ kind }) => kind === "audio")) {
        throw new LocalizedError(msg`Select at least one audio file with artwork and notes.`);
      }
      imports.push({
        sourceId: createUploadSourceId(),
        files: rest.toSorted(byPriority),
      });
    }
    return imports;
  }

  const priority: Record<PlannedFile["kind"], number> = {
    image: 0,
    supplemental: 1,
    cueSheet: 2,
    audio: 3,
  };
  const byPriority = (left: PlannedFile, right: PlannedFile) =>
    priority[left.kind] - priority[right.kind];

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
  const removesUnfinished = $derived(
    app.library.jobs.some((job) => job.id === pendingRemoveId && isUnfinished(job)),
  );
  let cloudDialog = $state<HTMLDialogElement>();
  let pendingCloudId = $state<string | null>(null);

  async function convertInCloud() {
    if (pendingCloudId) {
      await convertJobInCloud(client, pendingCloudId);
      await app.refreshJobs();
    }
  }

  /** Removes a job from the history; one with files that were not imported asks first. */
  function askToRemove(job: Job) {
    if (isUnfinished(job) || job.status === "failed" || job.status === "partially_succeeded") {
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
  <UploadDropZone bind:dragging disabled={!canImport} onfiles={accept} />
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
          {@const active = intent.status === "uploading" || intent.status === "queued"}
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
                  disabled={intent.status !== "uploading" && intent.status !== "queued"}
                  onclick={() => {
                    void uploads.pause(intent.id);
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
                    void uploads.resume(intent.id);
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
                  void uploads.restart(intent.id);
                }}
              >
                <span {...style("icon-lucide--rotate-ccw text-lg")}></span>
              </button>
            {/if}
            <button
              {...style("button-icon")}
              type="button"
              aria-label={$t`Remove ${intent.filename}`}
              disabled={!uploads.isRemovable(intent)}
              onclick={() => {
                void uploads.remove(intent.id);
              }}
            >
              <span {...style("icon-lucide--trash-2 text-lg")}></span>
            </button>
          </article>
        {/each}
      </div>
      {#if hiddenWaitingUploads > 0}
        <p {...style("mt-5 text-muted")}>
          {$plural(hiddenWaitingUploads, {
            one: "# more file is waiting",
            other: "# more files are waiting",
          })}
        </p>
      {/if}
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
  {#if uploads.elsewhere.length}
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
        {#each uploads.elsewhere as pending}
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
                void uploads.discardElsewhere(pending.sourceFileId);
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
            {jobStatusLabel(job)}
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
          {:else if job.convertsLocally && isUnfinished(job)}
            <button
              {...style("button-icon")}
              type="button"
              aria-label={$t`Convert ${job.filename} on the server`}
              title={$t`Convert on the server`}
              onclick={() => {
                pendingCloudId = job.id;
                cloudDialog?.showModal();
              }}
            >
              <span {...style("icon-lucide--cloud-upload text-lg")}></span>
            </button>
          {:else}
            <span {...style("size-9 flex-none")}></span>
          {/if}
          <button
            {...style("button-icon")}
            type="button"
            aria-label={$t`Remove ${job.filename} from the history`}
            disabled={retrying[job.id] || (isUnfinished(job) && !job.convertsLocally)}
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
                      "flex-none text-xs text-muted",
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
  message={removesUnfinished
    ? $t`The import stops, and the files that are not imported yet are deleted from the server. Files already in your library are kept.`
    : $t`The files that could not be imported are deleted from the server. Files already in your library are kept.`}
  confirmLabel={$t`Remove`}
  danger
  onconfirm={() => remove()}
/>

<ConfirmDialog
  bind:element={cloudDialog}
  labelledby="cloud-job-title"
  title={$t`Convert this import on the server?`}
  message={$t`The server takes over what is left, and the computer that was to convert it stops. The server does not take audio longer than four hours.`}
  confirmLabel={$t`Convert on the server`}
  onconfirm={convertInCloud}
/>
