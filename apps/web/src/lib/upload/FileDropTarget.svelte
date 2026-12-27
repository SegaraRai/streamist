<script lang="ts">
  import { style } from "stillwind/svelte";

  let {
    label,
    refusal = null,
    onfiles,
  }: {
    /** Prompt label displayed in the overlay while dragging files over the window. */
    label: string;
    /** Optional error/disabled message shown in place of `label` when drops are disallowed. */
    refusal?: string | null;
    onfiles: (files: File[]) => void;
  } = $props();

  let dragging = $state(false);

  /** Returns true when the drag payload contains files (ignoring links or text selections). */
  function hasFiles(event: DragEvent): boolean {
    return event.dataTransfer?.types.includes("Files") ?? false;
  }

  /** Returns true when a modal dialog (e.g. ImageViewer) is open and should block page drops. */
  function isCovered(): boolean {
    return Boolean(document.querySelector("dialog:modal"));
  }
</script>

<!-- Intercept file drags across the entire window so stray drops do not navigate the browser
     away from the app, even when drops are currently refused. -->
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
    // `relatedTarget === null` indicates the pointer left the browser window.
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
