<script lang="ts">
  import { style } from "stillwind/svelte";

  import { LOGO_MARK_PATH } from "#lib/ui/logo-mark.ts";
</script>

<!-- Shown while a whole page loads. It pulses like the splash screen of the apps (`splash.html`). -->
<svg
  {...style("h-8 w-auto flex-none text-accent-text loading-mark")}
  viewBox="0 -38.77 52.77 41.6"
  fill="currentColor"
  aria-hidden="true"
>
  <path d={LOGO_MARK_PATH} />
</svg>
