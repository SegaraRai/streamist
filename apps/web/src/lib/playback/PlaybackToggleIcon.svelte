<script lang="ts">
  import { style, type StyleProps } from "stillwind/svelte";

  let {
    playing,
    class: className,
    style: inline,
  }: StyleProps & {
    playing: boolean;
  } = $props();
</script>

<span
  {...style(
    playing ? "icon-ui--pause" : "icon-ui--play",
    style.forward({ class: className, style: inline ?? null }),
  )}
  aria-hidden="true"
></span>
