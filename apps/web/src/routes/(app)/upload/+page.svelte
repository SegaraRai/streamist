<script lang="ts">
  import { goto } from "$app/navigation";
  import type { CueSheetDecoding, CueTextEncoding } from "@streamist/core/cue";
  import { Trans, msg, t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";
  import { onMount, untrack } from "svelte";

  import { seedFixtureUploadIntents } from "#fixtures/upload";
  import { dateDisplay } from "#lib/dates.ts";
  import { LocalizedError, errorMessage, type UiMessage } from "#lib/i18n.ts";
  import { withPage } from "#lib/loading/page-data.ts";
  import PageIntro from "#lib/shell/PageIntro.svelte";
  import { useApp } from "#lib/state.svelte.ts";
  import CueEncodingDialog from "#lib/upload/CueEncodingDialog.svelte";
  import ImportFailures from "#lib/upload/ImportFailures.svelte";
  import ImportJobsSection from "#lib/upload/ImportJobsSection.svelte";
  import { getImportOverview } from "#lib/upload/imports.remote.ts";
  import InterruptedUploads from "#lib/upload/InterruptedUploads.svelte";
  import { planSelection } from "#lib/upload/plan-selection.ts";
  import { groupUploadSelection } from "#lib/upload/upload-groups.ts";
  import type { PlannedImport } from "#lib/upload/upload-plan.ts";
  import UploadDropZone from "#lib/upload/UploadDropZone.svelte";
  import UploadQueueSection from "#lib/upload/UploadQueueSection.svelte";

  /** Delay (ms) before showing the tag-reading status message, to avoid flashing on small selections. */
  const READING_NOTICE_MS = 500;

  const app = useApp();
  const client = app.client;
  const uploads = app.uploads;

  let selectionError = $state<UiMessage | null>(null);
  let leftOut = $state.raw<File[]>([]);
  let copies = $state.raw<File[]>([]);
  let spareCueSheets = $state.raw<File[]>([]);
  let readingTags = $state(false);

  // On client-side navigation, render existing jobs from `app` and keep them updated.
  const overview = $derived(await withPage(getImportOverview));
  const dates = $derived(dateDisplay(app.user?.locale, app.timeZone));

  untrack(() => {
    app.seedImports(overview);
  });

  const mediaTransformAvailable = $derived(app.mediaTransformAvailable);
  const readinessMessage = $derived(app.mediaTransformMessage);
  // Local transcoding does not require server-side media transform readiness.
  const canImport = $derived(mediaTransformAvailable || app.imports.convertsLocally);

  onMount(() => {
    seedFixtureUploadIntents((intents) => {
      uploads.intents = intents;
    });
  });

  $effect(() => {
    if (!app.user) {
      return;
    }
    return app.watchReadiness();
  });

  async function accept(files: FileList | File[]) {
    selectionError = null;
    leftOut = [];
    copies = [];
    spareCueSheets = [];
    if (!canImport) {
      selectionError = readinessMessage ?? msg`Media processing is temporarily unavailable.`;
      return;
    }
    const planned: PlannedImport[] = [];
    const readingNotice = setTimeout(() => {
      readingTags = true;
    }, READING_NOTICE_MS);
    const stopReadingNotice = () => {
      clearTimeout(readingNotice);
      readingTags = false;
    };
    try {
      const groups = groupUploadSelection([...files]);
      if (!groups.length) {
        throw new LocalizedError(msg`Select at least one audio file with artwork and notes.`);
      }
      for (const group of groups) {
        try {
          const selection = await planSelection(group, chooseCueEncoding);
          planned.push(...selection.imports);
          leftOut = [...leftOut, ...selection.leftOut];
          copies = [...copies, ...selection.copies];
          spareCueSheets = [...spareCueSheets, ...selection.spareCueSheets];
        } catch (error) {
          // Continue planning remaining folders if one folder fails.
          selectionError = errorMessage(error, msg`Upload failed`);
        }
      }
      stopReadingNotice();
      await uploads.add(planned);
    } catch (error) {
      selectionError = errorMessage(error, msg`Upload failed`);
    } finally {
      stopReadingNotice();
    }
  }

  let cueEncodingDialog = $state<HTMLDialogElement>();
  let cueEncodingRequest = $state<{
    filename: string;
    decoding: CueSheetDecoding;
    resolve: (encoding: CueTextEncoding | null) => void;
  } | null>(null);

  /** Prompts the user to select a CUE sheet text encoding when automatic detection fails. */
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

  $effect(() => {
    if (app.activeProfile?.kind === "managed") {
      void goto(client.href("/"));
    }
  });
</script>

{#snippet skippedFiles(files: readonly File[], reason: string)}
  {#if files.length}
    <p {...style("mt-1 mb-1.5 text-muted")}>
      {reason}
    </p>
    <ul {...style("wrap-anywhere")}>
      {#each files as file}
        <li>{file.webkitRelativePath || file.name}</li>
      {/each}
    </ul>
  {/if}
{/snippet}

<svelte:head>
  <title>{$t`Import music`} · Streamist</title>
</svelte:head>

<div {...style("page-container")}>
  <PageIntro
    title={$t`Import music`}
    description={$t`Select files or a folder. Files are grouped into separate albums by their tags.`}
  />
  <UploadDropZone disabled={!canImport} onfiles={accept} />
  {#if app.downloadableApp === "windows"}
    <p {...style("mt-3 text-sm text-muted")}>
      <Trans>
        The
        <a {...style("underline underline-offset-2")} href={client.href("/settings#get-app")}>
          Windows app
        </a>
        can transcode imports locally on this computer and supports files longer than four hours.
      </Trans>
    </p>
  {/if}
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
        onclick={() => {
          selectionError = null;
        }}
      >
        <span {...style("icon-lucide--x")} aria-hidden="true"></span>
      </button>
    </div>
  {/if}
  {#if readingTags}
    <p {...style("mt-4 text-muted")} role="status">
      {$t`Reading file tags…`}
    </p>
  {/if}
  {#if leftOut.length || copies.length || spareCueSheets.length}
    <div
      {...style(
        "grid mt-4 p-4 grid-cols-[minmax(0,1fr)_auto] items-start gap-3 bg-raised rounded-xl border border-line select-text",
      )}
      role="status"
    >
      <div>
        <strong>
          {$t`Some files were not imported`}
        </strong>
        {@render skippedFiles(
          leftOut,
          $t`Your selection contains multiple albums, so these files could not be assigned to one. Add them from the corresponding album page.`,
        )}
        {@render skippedFiles(
          copies,
          $t`These files match the name of audio referenced by a CUE sheet in a different format, so they were skipped as duplicates.`,
        )}
        {@render skippedFiles(
          spareCueSheets,
          $t`Another CUE sheet with more detail references the same audio, so these were skipped.`,
        )}
      </div>
      <button
        {...style("button-icon")}
        type="button"
        aria-label={$t`Close`}
        onclick={() => {
          leftOut = [];
          copies = [];
          spareCueSheets = [];
        }}
      >
        <span {...style("icon-lucide--x")} aria-hidden="true"></span>
      </button>
    </div>
  {/if}
  <UploadQueueSection />
  <InterruptedUploads />
  <ImportFailures />
  <ImportJobsSection {dates} />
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
