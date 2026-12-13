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

<svg
  {...style(style.forward({ class: className, style: inline }))}
  viewBox="0 0 24 24"
  aria-hidden="true"
>
  {#if playing}
    <path fill="currentColor" d="M6.75 4.5h3.5v15h-3.5zm7 0h3.5v15h-3.5z" />
  {:else}
    <path fill="currentColor" d="M7 4.25v15.5L19.5 12z" />
  {/if}
</svg>
