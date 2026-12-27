<script lang="ts">
  import { style } from "stillwind/svelte";

  let {
    label,
    refusal = null,
    onfiles,
  }: {
    /** What dropping does, shown while files are over the page. */
    label: string;
    /** Why the page takes no files now, shown in place of the label. */
    refusal?: string | null;
    onfiles: (files: File[]) => void;
  } = $props();

  let dragging = $state(false);

  /** Whether files are dragged, rather than a link or text of the page. */
  function hasFiles(event: DragEvent): boolean {
    return event.dataTransfer?.types.includes("Files") ?? false;
  }

  /** An open dialog, such as the image viewer, covers what the files would be added to. */
  function isCovered(): boolean {
    return Boolean(document.querySelector("dialog:modal"));
  }
</script>

<!-- The whole page takes files. One that is dropped where nothing takes it would open in place of the
     page, so this also keeps the ones that it does not add. -->
<svelte:window
  ondragover={(event) => {
    if (!hasFiles(event)) {
      return;
    }
    event.preventDefault();
    dragging = !isCovered();
    event.dataTransfer!.dropEffect = dragging && !refusal ? "copy" : "none";
  }}
  ondragleave={(event) => {
    // Only leaving the window has nothing that the pointer goes on to.
    if (event.relatedTarget === null) {
      dragging = false;
    }
  }}
  ondrop={(event) => {
    if (!hasFiles(event)) {
      return;
    }
    event.preventDefault();
    dragging = false;
    const files = [...(event.dataTransfer?.files ?? [])];
    if (files.length > 0 && !refusal && !isCovered()) {
      onfiles(files);
    }
  }}
/>

{#if dragging}
  <div {...style("fixed inset-0 z-50 grid p-4 bg-canvas/75 backdrop-blur-xl pointer-events-none")}>
    <div
      {...style(
        "grid place-content-center gap-3 text-center text-lg text-ink font-semibold rounded-ui-lg border-2 border-dashed",
        refusal ? "border-line" : "border-accent",
      )}
    >
      <span
        {...style(
          "mx-auto text-4xl",
          refusal
            ? "icon-lucide--circle-alert text-muted"
            : "icon-lucide--cloud-upload text-accent-text",
        )}
      ></span>
      {refusal ?? label}
    </div>
  </div>
{/if}
