<script lang="ts">
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { useApp } from "#lib/state.svelte.ts";

  import type { FileUpload } from "./file-uploads.svelte.ts";
  import { fileUploadLabel } from "./status-label.ts";

  const app = useApp();

  let {
    upload,
    layout,
  }: {
    upload: FileUpload;
    /** Display variant: image grid tile, image list row, or attachment list row. */
    layout: "tile" | "image" | "file";
  } = $props();

  // Set if the browser cannot decode the local preview image format (e.g. HEIC).
  let unreadable = $state(false);

  const failed = $derived(upload.status === "failed");
  const active = $derived(!failed && upload.status !== "queued");
  const known = $derived(upload.status === "hashing" || upload.status === "uploading");
  const percent = $derived(Math.round(upload.progress * 100));
  const message = $derived(upload.error ?? fileUploadLabel(upload));
</script>

{#snippet bar()}
  {#if active}
    <div
      {...style("upload-bar", {
        "--progress": `${String(percent)}%`,
      })}
      role="progressbar"
      aria-label={$t`Adding ${upload.name}`}
      aria-valuemin="0"
      aria-valuemax="100"
      aria-valuenow={known ? percent : undefined}
    ></div>
  {/if}
{/snippet}

{#snippet picture()}
  <div {...style("relative overflow-hidden aspect-square bg-hover artwork-shape")}>
    {#if upload.preview && !unreadable}
      <img
        {...style("object-cover size-full select-none", failed ? "opacity-30" : "opacity-50")}
        src={upload.preview}
        loading="lazy"
        decoding="async"
        alt=""
        draggable="false"
        onerror={() => {
          unreadable = true;
        }}
      />
    {:else if !failed}
      <span {...style("grid size-full place-items-center text-muted")}>
        <span
          {...style("icon-lucide--image", layout === "tile" ? "text-4xl" : "text-xl")}
          aria-hidden="true"
        ></span>
      </span>
    {/if}
    {#if failed}
      <span {...style("absolute inset-0 grid place-items-center text-danger")}>
        <span
          {...style("icon-lucide--circle-alert", layout === "tile" ? "text-3xl" : "text-xl")}
          aria-hidden="true"
        ></span>
      </span>
    {:else if layout === "tile"}
      <div {...style("absolute right-3 bottom-3 left-3")}>
        {@render bar()}
      </div>
    {/if}
  </div>
{/snippet}

{#snippet state()}
  <span
    {...style("text-xs tabular-nums", failed ? "text-danger" : "text-muted")}
    role={failed ? "alert" : undefined}
  >
    {typeof message === "string" ? message : $t(message)}
  </span>
{/snippet}

{#snippet actions()}
  <div {...style("flex flex-none items-center gap-0.5")}>
    {#if upload.retryable}
      <button
        {...style("button-icon")}
        type="button"
        aria-label={$t`Try ${upload.name} again`}
        data-tooltip={$t`Try again`}
        onclick={() => {
          void app.files.retry(upload.id);
        }}
      >
        <span {...style("icon-lucide--rotate-ccw text-lg")}></span>
      </button>
    {/if}
    {#if failed || app.files.isCancellable(upload)}
      <button
        {...style("button-icon")}
        type="button"
        aria-label={
          failed ? $t`Remove ${upload.name} from the list` : $t`Cancel adding ${upload.name}`
        }
        data-tooltip={failed ? $t`Remove from the list` : $t`Cancel`}
        onclick={() => {
          void app.files.remove(upload.id);
        }}
      >
        <span {...style("icon-lucide--x text-lg")}></span>
      </button>
    {/if}
  </div>
{/snippet}

{#if layout === "tile"}
  {@render picture()}
  <div {...style("flex min-h-9 min-w-0 items-start gap-1")}>
    <div {...style("grid min-w-0 px-2 pt-1 flex-1 gap-1")}>
      <strong {...style("block truncate text-sm")} title={upload.name}>
        {upload.name}
      </strong>
      {@render state()}
    </div>
    {@render actions()}
  </div>
{:else}
  {#if layout === "image"}
    <div {...style("w-18 flex-none")}>
      {@render picture()}
    </div>
  {:else}
    <span {...style("item-row-icon")}>
      <span
        {...style(failed ? "icon-lucide--circle-alert text-danger" : "icon-lucide--file-up")}
        aria-hidden="true"
      ></span>
    </span>
  {/if}
  <div {...style("grid min-w-0 flex-1 gap-1.5")}>
    <strong {...style("block truncate font-medium")} title={upload.name}>
      {upload.name}
    </strong>
    {@render state()}
    <div {...style("max-w-72")}>
      {@render bar()}
    </div>
  </div>
  {@render actions()}
{/if}
