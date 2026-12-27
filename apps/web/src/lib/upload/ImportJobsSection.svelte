<script lang="ts">
  import type { Job } from "@streamist/client";
  import type { CueSheetDecoding, CueTextEncoding } from "@streamist/core/cue";
  import type { EmbeddedCueAmbiguity, RetryJobRequest } from "@streamist/core/ingest";
  import type { JobItemId } from "@streamist/core/primitives";
  import { msg, plural, t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";
  import { tick, untrack } from "svelte";

  import { convertJobInCloud, getJob, removeJob, retryJob } from "#lib/api.ts";
  import { formatMoment, type DateDisplay } from "#lib/dates.ts";
  import { errorCodeMessage, errorMessage, type UiMessage } from "#lib/i18n.ts";
  import { useApp } from "#lib/state.svelte.ts";
  import ConfirmDialog from "#lib/ui/ConfirmDialog.svelte";
  import FileKindIcon from "#lib/ui/FileKindIcon.svelte";

  import CueEncodingDialog from "./CueEncodingDialog.svelte";
  import { JobRefreshLoop } from "./job-refresh.ts";
  import { isUnfinished, jobStatusLabel, uploadStatusLabel } from "./status-label.ts";

  let { dates }: { dates: DateDisplay } = $props();

  const app = useApp();
  const client = app.client;

  const failures = $derived(app.uploads.failures);

  let retrying = $state<Record<string, boolean>>({});
  let jobDetails = $state<Record<string, Awaited<ReturnType<typeof getJob>> | undefined>>({});
  let loadingJobDetails = $state<Record<string, boolean>>({});
  /** Per-job error message displayed when fetching job details fails. */
  let detailErrors = $state<Record<string, UiMessage>>({});
  let loadingMoreJobs = $state(false);

  let removeDialog = $state<HTMLDialogElement>();
  let pendingRemoveId = $state<string | null>(null);
  const removesUnfinished = $derived(
    app.library.jobs.some((job) => job.id === pendingRemoveId && isUnfinished(job)),
  );
  let cloudDialog = $state<HTMLDialogElement>();
  let pendingCloudId = $state<string | null>(null);
  let cueDialog = $state<HTMLDialogElement>();
  let pendingCue = $state<{
    jobId: string;
    itemId: JobItemId;
    filename: string;
    decoding: CueSheetDecoding;
  } | null>(null);

  function formatJobDate(value: string): string | null {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : formatMoment(value, dates);
  }

  let loop: JobRefreshLoop | null = null;

  // Keep job statuses in sync with the server via hub notifications, falling back to polling when disconnected.
  $effect(() => {
    if (!app.user) {
      return;
    }
    const current = new JobRefreshLoop(
      async () => {
        await app.refreshJobs();
        return {
          active: app.library.jobs.some(isUnfinished),
        };
      },
      {
        isPaused: () => document.hidden || !navigator.onLine,
        isNotified: () => app.jobsNotified,
      },
    );
    loop = current;
    const wake = () => current.wake();
    document.addEventListener("visibilitychange", wake);
    window.addEventListener("online", wake);
    current.start();
    return () => {
      current.stop();
      loop = null;
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("online", wake);
    };
  });

  $effect(() => {
    if (app.jobsNotices > 0) {
      untrack(() => loop?.wake());
    }
  });

  // Refresh expanded job details whenever the job list updates (e.g. from library sync).
  $effect(() => {
    void app.library.jobs;
    untrack(() => {
      void refreshOpenJobDetails();
    });
  });

  async function convertInCloud() {
    if (pendingCloudId) {
      await convertJobInCloud(client, pendingCloudId);
      await app.refreshJobs();
    }
  }

  /** Returns true if removing this job will delete unimported uploaded files from the server. */
  function losesFiles(job: Job) {
    return isUnfinished(job) || job.status === "failed" || job.status === "partially_succeeded";
  }

  /** Removes a job from history, prompting for confirmation first if unimported files would be deleted. */
  function askToRemove(job: Job) {
    if (losesFiles(job)) {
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

  async function retry(jobId: string, options?: RetryJobRequest) {
    const filename = app.library.jobs.find((job) => job.id === jobId)?.filename ?? "";
    retrying[jobId] = true;
    try {
      await retryJob(client, jobId, options);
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

  async function openEmbeddedCueDialog(
    jobId: string,
    itemId: JobItemId,
    filename: string,
    embeddedCue: EmbeddedCueAmbiguity,
  ) {
    pendingCue = {
      jobId,
      itemId,
      filename,
      decoding: {
        encoding: embeddedCue.encoding,
        text: embeddedCue.readings[0]?.text ?? "",
        confident: false,
        readings: embeddedCue.readings,
      },
    };
    await tick();
    cueDialog?.showModal();
  }

  function handleEmbeddedCueChoice(encoding: CueTextEncoding | null) {
    const current = pendingCue;
    pendingCue = null;
    if (current && encoding) {
      void retry(current.jobId, {
        itemId: current.itemId,
        embeddedCue: {
          mode: "encoding",
          encoding,
        },
      });
    }
  }

  function isEmbeddedCueFailure(code: string): boolean {
    return (
      code === "embedded_cue_encoding_ambiguous" ||
      code === "embedded_cue_invalid" ||
      code === "embedded_cue_out_of_range"
    );
  }

  /** Request sequence counter so only the latest concurrent detail refresh applies. */
  let detailReads = 0;

  async function refreshOpenJobDetails() {
    const openJobIds = Object.keys(jobDetails);
    if (!openJobIds.length) {
      return;
    }
    const read = ++detailReads;
    const refreshed = await Promise.allSettled(openJobIds.map((jobId) => getJob(client, jobId)));
    if (read !== detailReads) {
      return;
    }
    for (const [index, result] of refreshed.entries()) {
      const jobId = openJobIds[index];
      if (jobId && result.status === "fulfilled" && jobId in jobDetails) {
        jobDetails[jobId] = result.value;
      }
    }
  }

  async function toggleJobDetails(jobId: string) {
    if (jobDetails[jobId] || detailErrors[jobId]) {
      delete jobDetails[jobId];
      delete detailErrors[jobId];
      return;
    }
    loadingJobDetails[jobId] = true;
    const listed = app.library.jobs;
    try {
      const detail = await getJob(client, jobId);
      if (loadingJobDetails[jobId]) {
        jobDetails[jobId] = detail;
        if (app.library.jobs !== listed) {
          // Job list changed while fetching details; re-fetch so expanded details stay current.
          void refreshOpenJobDetails();
        }
      }
    } catch (error) {
      detailErrors[jobId] = errorMessage(error, msg`Could not load the details of this import.`);
    } finally {
      delete loadingJobDetails[jobId];
    }
  }

  async function loadOlderJobs() {
    loadingMoreJobs = true;
    try {
      await app.loadMoreJobs();
    } catch (error) {
      // Record list-level load errors under the empty-string key in failures.
      failures[""] = errorMessage(error, msg`Unable to load jobs`);
    } finally {
      loadingMoreJobs = false;
    }
  }
</script>

<section {...style("mt-15 select-text")}>
  <header {...style("section-heading-row")}>
    <h2>
      {$t`Import jobs`}
    </h2>
  </header>
  <div {...style("border-line border-t")} aria-live="polite">
    {#each app.library.jobs as job}
      {const jobDate = $derived(formatJobDate(job.createdAt))}
      <!-- Clicking the row background toggles details; the chevron button handles keyboard toggle.
           Clicks on buttons or `[data-row-text]` are ignored so text remains selectable. -->
      <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
      <article
        {...style(
          "cursor-pointer upload-item-row",
          (!!jobDetails[job.id] || !!detailErrors[job.id]) && "border-b-transparent",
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
            "grid size-10 flex-none place-items-center text-warning bg-raised rounded-full",
            "data-[status=failed]:text-danger data-[status=partially\\_succeeded]:text-danger data-[status=succeeded]:text-success",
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
        <!-- Mark text spans with `data-row-text` so clicking empty row space still toggles details. -->
        <div {...style("justify-items-start upload-item-copy")}>
          <strong {...style("cursor-auto")} data-row-text>
            {job.filename}
            {#if job.otherFiles}
              <span {...style("font-normal text-muted")}>
                {$plural(job.otherFiles, { one: "and # more file", other: "and # more files" })}
              </span>
            {/if}
          </strong>
          {#if jobDate}
            <span {...style("cursor-auto upload-item-meta")} data-row-text>
              {jobDate}
            </span>
          {/if}
          {#if job.status === "running"}
            <div
              {...style("overflow-hidden h-0.75 w-full max-w-72 bg-raised rounded", {
                "before:": "block h-full w-(--progress) bg-accent transition-[width] duration-300",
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
            "flex-none text-muted cursor-auto max-split:hidden",
            "data-[status=failed]:text-danger data-[status=partially\\_succeeded]:text-danger data-[status=running]:text-warning data-[status=succeeded]:text-success",
          )}
          data-status={job.status}
        >
          {$t(jobStatusLabel(job))}
        </span>
        <!-- Reserve a fixed slot for the retry/cloud button so the Remove button never shifts position. -->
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
          {...style(losesFiles(job) ? "button-icon-danger" : "button-icon")}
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
          aria-label={jobDetails[job.id] || detailErrors[job.id]
            ? $t`Hide details`
            : $t`Show details`}
          aria-expanded={Boolean(jobDetails[job.id] || detailErrors[job.id])}
          aria-controls={`job-details-${job.id}`}
          onclick={() => {
            void toggleJobDetails(job.id);
          }}
        >
          <span
            {...style(
              "icon-lucide--chevron-down text-lg transition-transform data-[open=true]:rotate-180",
            )}
            data-open={Boolean(jobDetails[job.id] || detailErrors[job.id])}
          ></span>
        </button>
      </article>
      {#if detailErrors[job.id]}
        {const detailError = $derived(detailErrors[job.id]!)}
        <p
          {...style(
            "-mt-4 py-3 pr-3 pl-14 text-sm text-danger border-line border-b max-split:pl-0",
          )}
          id={`job-details-${job.id}`}
          role="alert"
        >
          {typeof detailError === "string" ? detailError : $t(detailError)}
        </p>
      {:else if jobDetails[job.id]}
        {const detail = $derived(jobDetails[job.id]!)}
        <ul
          {...style("grid -mt-4 py-2 pr-3 pl-14 border-line border-b max-split:pl-0")}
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
                  {#if file.itemId && isEmbeddedCueFailure(file.failure.code)}
                    {const itemId = $derived(file.itemId)}
                    <div {...style("flex mt-1.5 flex-wrap gap-2")}>
                      {#if file.failure.code === "embedded_cue_encoding_ambiguous" && file.embeddedCue}
                        {const embeddedCue = $derived(file.embeddedCue)}
                        <button
                          {...style("text-xs button-secondary button-size-sm")}
                          type="button"
                          disabled={retrying[job.id]}
                          onclick={() => {
                            void openEmbeddedCueDialog(job.id, itemId, file.filename, embeddedCue);
                          }}
                        >
                          {$t`Choose encoding`}
                        </button>
                      {/if}
                      <button
                        {...style("text-xs button-secondary button-size-sm")}
                        type="button"
                        disabled={retrying[job.id]}
                        onclick={() => {
                          void retry(job.id, {
                            itemId,
                            embeddedCue: {
                              mode: "ignore",
                            },
                          });
                        }}
                      >
                        {$t`Ignore CUE sheet`}
                      </button>
                    </div>
                  {/if}
                {/if}
              </div>
              <!-- Omit redundant per-file "Succeeded" badges when the entire job succeeded. -->
              {#if job.status !== "succeeded" || file.status !== "succeeded"}
                <span
                  {...style(
                    "flex-none text-xs text-muted",
                    "data-[status=failed]:text-danger data-[status=pending]:text-warning data-[status=running]:text-warning data-[status=succeeded]:text-success",
                  )}
                  data-status={file.status}
                >
                  {$t(uploadStatusLabel(file.status))}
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
  message={$t`The server will take over the remaining work, and the computer will stop converting it. The server cannot convert audio longer than four hours.`}
  confirmLabel={$t`Convert on the server`}
  onconfirm={convertInCloud}
/>

{#if pendingCue}
  {#key `${pendingCue.jobId}:${pendingCue.itemId}`}
    <CueEncodingDialog
      bind:element={cueDialog}
      filename={pendingCue.filename}
      decoding={pendingCue.decoding}
      onchoose={handleEmbeddedCueChoice}
    />
  {/key}
{/if}
