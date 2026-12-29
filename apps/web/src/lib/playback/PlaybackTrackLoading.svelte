<script lang="ts">
  import { style } from "stillwind/svelte";
</script>

<!-- The shape of a `PlaybackTrackRow` whose track is on its way. -->
<div {...style("flex h-16 px-1 items-center gap-3 border-line border-b")} aria-busy="true">
  <span {...style("size-11 flex-none bg-raised rounded-artwork")}></span>
  <span {...style("h-3 w-40 max-w-2/3 bg-raised rounded-full")}></span>
</div>
