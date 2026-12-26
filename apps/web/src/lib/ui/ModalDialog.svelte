<script lang="ts">
  import { style } from "stillwind/svelte";
  import type { Snippet } from "svelte";

  import { closeDialogOnBackdrop } from "#lib/ui/popover.ts";
  import { scrollbar } from "#lib/ui/scrollbar.ts";
  import WindowButtons from "#platform/WindowButtons.svelte";

  let {
    element = $bindable(),
    labelledby,
    wide = false,
    dismissible = true,
    children,
  }: {
    element?: HTMLDialogElement | undefined;
    labelledby: string;
    wide?: boolean;
    /**
     * Whether a click outside closes it. Off for a form that edits, where a stray click would
     * throw away what was typed; Escape and its own buttons still close it.
     */
    dismissible?: boolean;
    children: Snippet;
  } = $props();
</script>

<dialog
  bind:this={element}
  {@attach dismissible && closeDialogOnBackdrop}
  {@attach scrollbar()}
  {...style(
    "fixed inset-0 overflow-auto overscroll-contain m-auto max-h-[min(48rem,calc(100dvh-2rem))] w-[min(34rem,calc(100vw-2rem))] p-0 text-ink bg-surface rounded-ui-lg border border-line shadow-soft select-text title-bar-below",
    "not-[[open]]:hidden backdrop:bg-black/70 backdrop:backdrop-blur-xs data-[wide=true]:w-[min(62rem,calc(100vw-2rem))] max-split:max-h-[calc(100dvh-1rem)] max-split:w-[calc(100vw-1rem)]",
  )}
  closedby={dismissible ? "any" : "closerequest"}
  aria-labelledby={labelledby}
  data-wide={wide}
>
  <!-- The backdrop is over the title bar of the page, whatever its z-index. This one drags the window
       over its full width and shows the window's buttons. Menus in the dialog have to come after it
       to take their area away again (see title-bar.css). -->
  <div
    {...style(
      "fixed inset-x-0 top-0 hidden h-(--app-header-height) justify-end text-white pointer-events-none title-bar-drag title-bar:flex",
    )}
  >
    <WindowButtons />
  </div>
  {@render children()}
</dialog>
