<script lang="ts">
  import { style } from "stillwind/svelte";
  import type { Snippet } from "svelte";

  import { closeDialogOnBackdrop } from "#lib/ui/popover.ts";
  import { scrollbar } from "#lib/ui/scrollbar.ts";

  let {
    element = $bindable(),
    labelledby,
    wide = false,
    children,
  }: {
    element?: HTMLDialogElement;
    labelledby: string;
    wide?: boolean;
    children: Snippet;
  } = $props();
</script>

<dialog
  bind:this={element}
  {@attach closeDialogOnBackdrop}
  {@attach scrollbar()}
  {...style(
    "fixed inset-0 overflow-auto overscroll-contain m-auto max-h-[min(48rem,calc(100dvh-2rem))] w-[min(34rem,calc(100vw-2rem))] p-0 text-ink bg-surface rounded-ui-lg border border-line shadow-soft select-text",
    "not-[[open]]:hidden backdrop:bg-black/70 backdrop:backdrop-blur-xs data-[wide=true]:w-[min(62rem,calc(100vw-2rem))] max-sm:max-h-[calc(100dvh-1rem)] max-sm:w-[calc(100vw-1rem)]",
  )}
  closedby="any"
  aria-labelledby={labelledby}
  data-wide={wide}
>
  {@render children()}
</dialog>
