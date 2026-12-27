<script lang="ts">
  import { style, type StyleProps } from "stillwind/svelte";

  let { class: className, style: inline }: StyleProps = $props();
</script>

<!-- Animated equalizer bars shown while playing; static under prefers-reduced-motion. -->
<span
  {...style("playing-bars", style.forward({ class: className, style: inline }))}
  aria-hidden="true"
>
  <span></span>
  <span></span>
  <span></span>
</span>
