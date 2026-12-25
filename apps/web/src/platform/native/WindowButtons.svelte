<script lang="ts">
  import { style } from "stillwind/svelte";
</script>

<!-- Only pictures: the host has windows of its own over them, which take the clicks and say here what
     the pointer does (apps/native/src-tauri/src/title_bar.rs). By keyboard, Alt+Space opens the menu
     of the window as it does in any other app. -->
<div {...style("hidden window-buttons title-bar:flex")} aria-hidden="true">
  <span data-window-part="minimize"></span>
  <span data-window-part="maximize"></span>
  <span data-window-part="close"></span>
</div>
