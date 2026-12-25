<script lang="ts">
  import { style } from "stillwind/svelte";

  import WindowButtons from "./WindowButtons.svelte";
</script>

<!-- Drags the window. Whatever lies over it and can be used takes its own area away again, for which
     it has to come later in the document (see title-bar.css). -->
<div
  {...style("fixed inset-x-0 top-0 hidden h-(--app-header-height) title-bar-drag title-bar:block")}
></div>
<div
  {...style(
    "fixed top-0 right-0 z-100 text-ink pointer-events-none [view-transition-name:window-buttons]",
  )}
>
  <WindowButtons />
</div>
