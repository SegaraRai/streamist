<script lang="ts">
  import { style } from "stillwind/svelte";

  import WindowButtons from "./WindowButtons.svelte";

  /** How long after the page last moved its title bar drags the window again. */
  const REST_MILLIS = 250;

  let rest: ReturnType<typeof setTimeout> | undefined;

  // WebView2 places the areas that drag in the page rather than in the window. Each frame of a
  // scroll moves them, and the host moves windows of its own after them, on the thread that the
  // wheel comes through: with a fast wheel it falls behind, and the page stops and jumps. So there
  // are none while the page scrolls, nor while the window is resized, which moves them too.
  function liftDragAreas() {
    const { dataset } = document.documentElement;
    if (dataset.titleBar === undefined) {
      return;
    }
    if (rest === undefined) {
      dataset.pageMoving = "";
    }
    clearTimeout(rest);
    rest = setTimeout(() => {
      rest = undefined;
      delete dataset.pageMoving;
    }, REST_MILLIS);
  }
</script>

<svelte:window onscroll={liftDragAreas} onresize={liftDragAreas} />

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
