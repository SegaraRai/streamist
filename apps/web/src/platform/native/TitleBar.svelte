<script lang="ts">
  import { style } from "stillwind/svelte";

  import WindowButtons from "./WindowButtons.svelte";

  /** Delay in milliseconds after scroll/resize ends before re-enabling title-bar window dragging. */
  const REST_MILLIS = 250;

  let rest: ReturnType<typeof setTimeout> | undefined;

  // WebView2 tracks drag regions in page coordinates rather than window coordinates. Every scroll
  // frame shifts them and forces the host to reposition its overlay windows on the input thread,
  // causing scroll stalls and jumps during fast wheel scrolling. Disable drag regions while
  // scrolling or resizing.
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

<!-- Window drag region. Interactive elements overlapping this bar must appear later in DOM order
     to opt out of dragging (see title-bar.css). -->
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
