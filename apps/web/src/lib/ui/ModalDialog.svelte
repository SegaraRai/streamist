<script lang="ts">
  import { style } from "stillwind/svelte";
  import type { Snippet } from "svelte";

  import type { EditDraft } from "#lib/ui/edit-draft.svelte.ts";
  import { closeDialogOnBackdrop } from "#lib/ui/popover.ts";
  import { scrollbar } from "#lib/ui/scrollbar.ts";
  import WindowButtons from "#platform/WindowButtons.svelte";

  let {
    element = $bindable(),
    labelledby,
    wide = false,
    dismissible = true,
    draft,
    children,
  }: {
    element?: HTMLDialogElement | undefined;
    labelledby: string;
    wide?: boolean;
    /**
     * Whether clicking the backdrop closes the dialog. Disabled for edit forms to prevent
     * accidental data loss; Escape and explicit buttons still close the dialog.
     */
    dismissible?: boolean;
    /** The edit form in the dialog; unsaved changes in it are not discarded without asking. */
    draft?: EditDraft;
    children: Snippet;
  } = $props();
</script>

<dialog
  bind:this={element}
  {@attach dismissible && closeDialogOnBackdrop}
  {@attach draft?.guard}
  {@attach scrollbar()}
  {...style(
    "fixed inset-0 overflow-auto overscroll-contain m-auto max-h-[min(48rem,calc(100dvh-2rem))] w-[min(34rem,calc(100vw-2rem))] p-0 text-left text-ink bg-surface rounded-ui-lg border border-line shadow-soft select-text title-bar-below",
    "not-[[open]]:hidden backdrop:bg-black/70 backdrop:backdrop-blur-xs data-[wide=true]:w-[min(62rem,calc(100vw-2rem))] max-split:max-h-[calc(100dvh-1rem)] max-split:w-[calc(100vw-1rem)]",
  )}
  closedby={dismissible ? "any" : "closerequest"}
  aria-labelledby={labelledby}
  data-wide={wide}
>
  <!-- Top-layer dialog backdrops cover the page title bar regardless of z-index. Render a
       full-width drag region and window buttons inside the dialog; dialog menus must follow in
       DOM order to reclaim pointer hit-testing (see title-bar.css). -->
  <div
    {...style(
      "fixed inset-x-0 top-0 hidden h-(--app-header-height) justify-end text-white pointer-events-none title-bar-drag title-bar:flex",
    )}
  >
    <WindowButtons />
  </div>
  {@render children()}
</dialog>
