<script lang="ts">
  import { dev } from "$app/env";
  import { goto } from "$app/navigation";
  import type { CueSheetDecoding, CueTextEncoding } from "@streamist/core";
  import { msg, t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";
  import { onMount, untrack } from "svelte";

  import { fixturesEnabled } from "#lib/api.ts";
  import { LocalizedError, errorMessage, type UiMessage } from "#lib/i18n.ts";
  import { getAppData } from "#lib/library/app-data.remote.ts";
  import { dateDisplay } from "#lib/settings/dates.ts";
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

  const app = useApp();
  const client = app.client;
  const uploads = app.uploads;

  let dragging = $state(false);
  let selectionError = $state<UiMessage | null>(null);
  // The first render shows the imports and readiness that the server read with the page.
  const overview = $derived(await getImportOverview());
  const dates = $derived(dateDisplay(app.user?.locale, (await getAppData()).timeZone));
  untrack(() => {
    app.seedImports(overview);
  });
  const mediaTransformAvailable = $derived(app.mediaTransformAvailable);
  const readinessMessage = $derived(app.mediaTransformMessage);
  // Converting on this computer needs nothing of the server's.
  const canImport = $derived(mediaTransformAvailable || app.imports.convertsLocally);

  onMount(() => {
    if (dev && import.meta.env.VITE_USE_FIXTURES === "true") {
      void import("#fixtures").then(({ fixtureUploadIntents }) => {
        uploads.intents = fixtureUploadIntents;
      });
    }
  });

  $effect(() => {
    if (!app.user || fixturesEnabled) {
      return;
    }
    return app.watchReadiness();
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
          planned.push(...(await planSelection(group, chooseCueEncoding)));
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
        onclick={() => {
          selectionError = null;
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
