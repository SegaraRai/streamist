<script lang="ts">
  import { uploadFileAccept } from "@streamist/core/media";
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import FileDropTarget from "./FileDropTarget.svelte";

  let {
    disabled = false,
    onfiles,
  }: {
    disabled?: boolean;
    onfiles: (files: FileList | File[]) => void | Promise<void>;
  } = $props();

  let input: HTMLInputElement;
  let folder: HTMLInputElement;
</script>

<FileDropTarget
  label={$t`Drop music to import it`}
  refusal={disabled ? $t`Music cannot be imported right now` : null}
  {onfiles}
/>

<label
  {...style("cursor-pointer drop-band max-split:flex-wrap", {
    "aria-disabled:": "opacity-55 cursor-not-allowed",
    "aria-[disabled=false]:ah:": "bg-accent/6 border-accent",
  })}
  aria-disabled={disabled}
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
  <span {...style("icon-lucide--cloud-upload flex-none text-3xl text-accent-text")}></span>
  <span {...style("grid min-w-0 flex-1 gap-0.5")}>
    <strong {...style("text-base text-ink")}>
      <!-- Hide drag-and-drop wording on touch devices. -->
      <span {...style("touch:hidden")}>
        {$t`Drop music to add it`}
      </span>
      <span {...style("not-touch:hidden")}>
        {$t`Choose music to add`}
      </span>
    </strong>
    <small>
      {$t`Audio, artwork, lyrics (LRC), CUE, LOG, and notes`}
    </small>
  </span>
  <div {...style("flex flex-none flex-wrap gap-2 max-split:w-full")}>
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
