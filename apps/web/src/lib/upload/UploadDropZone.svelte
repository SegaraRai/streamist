<script lang="ts">
  import { uploadFileAccept } from "@streamist/core/media";
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  let {
    dragging = $bindable(false),
    disabled = false,
    onfiles,
  }: {
    dragging?: boolean;
    disabled?: boolean;
    onfiles: (files: FileList | File[]) => void | Promise<void>;
  } = $props();

  let input: HTMLInputElement;
  let folder: HTMLInputElement;

  function submit(files: FileList | null) {
    if (!disabled && files?.length) {
      void onfiles(files);
    }
  }
</script>

<label
  {...style(
    "grid min-h-64 place-items-center content-center gap-3 text-center text-muted bg-surface border border-accent/30 border-dashed cursor-pointer",
    {
      "max-split:": "min-h-64 p-4",
      "aria-disabled:": "opacity-55 cursor-not-allowed",
      "or(aria-[disabled=false]:ah,data-[dragging=true]):": "bg-accent/6 border-accent",
    },
  )}
  data-dragging={dragging}
  aria-disabled={disabled}
  ondragover={(event) => {
    event.preventDefault();
  }}
  ondragenter={() => {
    dragging = true;
  }}
  ondragleave={() => {
    dragging = false;
  }}
  ondrop={(event) => {
    event.preventDefault();
    dragging = false;
    submit(event.dataTransfer?.files ?? null);
  }}
>
  <input
    bind:this={input}
    {...style("sr-only")}
    type="file"
    multiple
    {disabled}
    accept={uploadFileAccept}
    tabindex="-1"
    aria-hidden="true"
    onchange={(event) => {
      const files = event.currentTarget.files ? [...event.currentTarget.files] : [];
      event.currentTarget.value = "";
      if (files.length) {
        void onfiles(files);
      }
    }}
  />
  <span {...style("grid size-12 flex-none place-items-center text-accent-text")}>
    <span {...style("icon-lucide--cloud-upload text-2xl")}></span>
  </span>
  <strong {...style("text-lg text-ink")}>
    {$t`Drop your music here`}
  </strong>
  <div {...style("flex flex-wrap justify-center gap-2")}>
    <button
      {...style("button-primary")}
      type="button"
      {disabled}
      onclick={(event) => {
        event.preventDefault();
        input.click();
      }}
    >
      {$t`Choose files`}
    </button>
    <button
      {...style("button-secondary")}
      type="button"
      {disabled}
      onclick={(event) => {
        event.preventDefault();
        folder.click();
      }}
    >
      {$t`Choose folder`}
    </button>
  </div>
  <small>
    {$t`Audio, artwork, lyrics (LRC), CUE, LOG, and notes`}
  </small>
</label>

<input
  bind:this={folder}
  {...style("hidden")}
  type="file"
  webkitdirectory
  multiple
  {disabled}
  onchange={(event) => {
    const files = [...(event.currentTarget.files ?? [])];
    event.currentTarget.value = "";
    if (files.length) {
      void onfiles(files);
    }
  }}
/>
