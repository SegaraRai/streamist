<script lang="ts">
  import { style, type StyleProps } from "stillwind/svelte";

  let { class: className, style: inline }: StyleProps = $props();
</script>

<!-- Bars that rise and fall while a track plays; still where motion is reduced. -->
<span
  {...style("playing-bars", style.forward({ class: className, style: inline ?? null }))}
  aria-hidden="true"
>
  <span></span>
  <span></span>
  <span></span>
</span>
