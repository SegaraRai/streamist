<script lang="ts">
  import { style } from "stillwind/svelte";

  let {
    showDuration = false,
  }: {
    showDuration?: boolean;
  } = $props();
</script>

<!-- Skeleton placeholder for a loading `PlaybackTrackRow`; each bar matches its text line height. -->
<div {...style("flex h-16 min-w-0 px-1 items-center gap-3 border-line border-b")} aria-busy="true">
  <span {...style("size-11 flex-none bg-raised rounded-artwork")}></span>
  <div {...style("grid min-w-0 flex-1")}>
    <span {...style("flex h-lh items-center text-sm leading-tight")}>
      <span {...style("h-3 w-3/5 bg-raised rounded-full")}></span>
    </span>
    <small {...style("flex h-lh items-center")}>
      <span {...style("h-2.5 w-2/5 bg-raised rounded-full")}></span>
    </small>
  </div>
  {#if showDuration}
    <span {...style("h-2.5 w-7 flex-none bg-raised rounded-full")}></span>
  {/if}
  <!-- The menu button takes its space everywhere, but is seen by default only on non-hover (touch) devices. -->
  <span {...style("grid w-9 flex-none place-items-center")}>
    <span {...style("hidden h-1 w-4 bg-raised rounded-full hoverless:block")}></span>
  </span>
</div>
