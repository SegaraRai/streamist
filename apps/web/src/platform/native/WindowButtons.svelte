<script lang="ts">
  import { style } from "stillwind/svelte";
</script>

<!-- Visual placeholders only: the native host overlays real window control hit-targets and reports
     pointer state back to the WebView (apps/native/src-tauri/src/title_bar.rs). Alt+Space opens the
     standard system window menu via keyboard. -->
<div {...style("hidden window-buttons title-bar:flex")} aria-hidden="true">
  <span data-window-part="minimize"></span>
  <span data-window-part="maximize"></span>
  <span data-window-part="close"></span>
</div>
