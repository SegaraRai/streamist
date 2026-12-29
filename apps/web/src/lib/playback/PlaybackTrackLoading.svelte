<script lang="ts">
  import { style } from "stillwind/svelte";
</script>

<!-- The shape of a `PlaybackTrackRow` whose track is on its way. Each bar has the line of its text. -->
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
  <!-- The menu button shows at rest only where there is no pointer to hover with. -->
  <span {...style("hidden mr-3 h-1 w-4 bg-raised rounded-full hoverless:block")}></span>
</div>
